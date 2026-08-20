const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const crypto = require("node:crypto");
const fsPromises = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  atomicWriteFile,
  createFileOperationGate,
  readUtf8File,
  withRetry,
} = require("./file-operations.cjs");
const { createNativeLogger } = require("./observability.cjs");
const {
  assertTrustedSender: assertTrustedRendererSender,
  createRendererUrlPolicy,
} = require("./security.cjs");
const {
  DESKTOP_ERROR_CODES,
  createDesktopError,
  isAuthorizedPath,
  normalizeAbsolutePath,
  validateCloseDecision,
  validateExportMermaidRequest,
  validateSaveWorkspaceRequest,
  validateWorkspaceFolderRequest,
  validateWorkspaceContent,
} = require("./validation.cjs");

const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;
const WORKSPACE_CHANNELS = Object.freeze({
  open: "workspace:open",
  save: "workspace:save",
  selectFolder: "workspace:select-folder",
  saveFolder: "workspace:save-folder",
  exportMermaid: "workspace:export-mermaid",
  closeRequested: "app:close-requested",
  confirmClose: "app:confirm-close",
});

let mainWindow;
let closeRequestPending = false;
let allowWindowClose = false;
let nativeLogger;
const authorizedWorkspacePaths = new Set();
const authorizedWorkspaceRoots = new Set();
const fileOperationGate = createFileOperationGate();
const isAllowedRendererUrl = createRendererUrlPolicy({
  devServerUrl: DEV_SERVER_URL,
  productionIndexUrl: pathToFileURL(
    path.resolve(__dirname, "..", "dist", "index.html"),
  ).href,
});

function assertTrustedSender(event, expectedChannel) {
  assertTrustedRendererSender(
    event,
    mainWindow,
    expectedChannel,
    isAllowedRendererUrl,
  );
}

function safeFileName(value, fallback) {
  const fileName = path
    .basename(typeof value === "string" ? value : "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .trim();
  return fileName || fallback;
}

function withExtension(filePath, extension) {
  return filePath.toLowerCase().endsWith(extension)
    ? filePath
    : `${filePath}${extension}`;
}

function getNativeLogger() {
  if (!nativeLogger) {
    nativeLogger = createNativeLogger({ logDirectory: app.getPath("logs") });
  }
  return nativeLogger;
}

function operationKey(operation, filePath, content = "") {
  const digest = crypto
    .createHash("sha256")
    .update(content)
    .digest("hex");
  return `${operation}:${filePath}:${digest}`;
}

function fileOperationMessage(operation, error) {
  if (error?.code === "RATE_LIMITED") {
    return error.message;
  }
  if (error?.code === "EACCES" || error?.code === "EPERM") {
    return `Não foi possível ${operation}: o sistema negou a permissão. Verifique a pasta escolhida e tente novamente.`;
  }
  if (error?.code === "ENOSPC") {
    return `Não foi possível ${operation}: não há espaço disponível no disco. Libere espaço e tente novamente.`;
  }
  if (error?.code === "ENOENT") {
    return `Não foi possível ${operation}: o arquivo ou a pasta não está disponível. Verifique o caminho e tente novamente.`;
  }
  return `Não foi possível ${operation}: ocorreu um erro de leitura ou gravação. Tente novamente.`;
}

async function runFileOperation(operation, filePath, content, action) {
  try {
    return await fileOperationGate.run(
      operationKey(operation, filePath, content),
      () => withRetry(action),
    );
  } catch (error) {
    if (error?.name === "DesktopError") throw error;
    void getNativeLogger().error(operation, filePath, error);
    throw createDesktopError(
      error?.code === "RATE_LIMITED"
        ? DESKTOP_ERROR_CODES.RATE_LIMITED
        : DESKTOP_ERROR_CODES.FILE_IO_ERROR,
      fileOperationMessage(operation, error),
    );
  }
}

async function runNativeDialog(operation, action) {
  try {
    return await action();
  } catch (error) {
    void getNativeLogger().error(operation, "<dialog>", error);
    throw createDesktopError(
      DESKTOP_ERROR_CODES.FILE_IO_ERROR,
      fileOperationMessage(operation, error),
    );
  }
}

function wireCloseCoordinator(window) {
  window.on("close", (event) => {
    if (allowWindowClose) {
      allowWindowClose = false;
      closeRequestPending = false;
      return;
    }

    if (window.isDestroyed()) return;
    event.preventDefault();
    if (closeRequestPending) return;

    closeRequestPending = true;
    window.webContents.send(WORKSPACE_CHANNELS.closeRequested);
  });

  window.on("closed", () => {
    closeRequestPending = false;
    allowWindowClose = false;
    if (mainWindow === window) mainWindow = undefined;
  });
}

const IGNORED_WORKSPACE_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  "dist",
  "release",
]);
const MAX_WORKSPACE_SCAN_DEPTH = 32;
const MAX_WORKSPACE_SCAN_ENTRIES = 5_000;
const MAX_WORKSPACE_FILE_SIZE = 1_000_000;

function workspaceNodeId(kind, relativePath) {
  return `${kind}-${crypto
    .createHash("sha256")
    .update(`${kind}:${relativePath}`)
    .digest("hex")
    .slice(0, 24)}`;
}

function normalizeWorkspaceRelativePath(relativePath) {
  return String(relativePath).replace(/\\/g, "/");
}

function getWorkspaceChildPath(rootPath, relativePath) {
  const normalized = normalizeWorkspaceRelativePath(relativePath);
  if (
    normalized
      .split("/")
      .some((segment) => IGNORED_WORKSPACE_DIRECTORIES.has(segment))
  ) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.UNAUTHORIZED_PATH,
      "Esse item é protegido e não pode ser alterado pelo workspace.",
    );
  }
  const candidate = path.resolve(rootPath, ...normalized.split("/"));
  const relative = path.relative(rootPath, candidate);
  if (
    !relative ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
  ) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.UNAUTHORIZED_PATH,
      "O caminho está fora da pasta do workspace selecionado.",
    );
  }
  return candidate;
}

async function assertWorkspaceParentIsLocal(rootPath, entryPath) {
  const rootRealPath = await fsPromises.realpath(rootPath);
  let parentPath = path.dirname(entryPath);

  while (true) {
    try {
      const parentRealPath = await fsPromises.realpath(parentPath);
      const relative = path.relative(rootRealPath, parentRealPath);
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        throw createDesktopError(
          DESKTOP_ERROR_CODES.UNAUTHORIZED_PATH,
          "O item está fora da pasta do workspace selecionado.",
        );
      }
      return;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      const nextParentPath = path.dirname(parentPath);
      if (nextParentPath === parentPath) throw error;
      parentPath = nextParentPath;
    }
  }
}

async function removeWorkspaceEntry(rootPath, entryPath) {
  await assertWorkspaceParentIsLocal(rootPath, entryPath);
  try {
    const stat = await fsPromises.lstat(entryPath);
    if (stat.isSymbolicLink()) {
      await fsPromises.unlink(entryPath);
      return;
    }
    await fsPromises.rm(entryPath, {
      recursive: stat.isDirectory(),
      force: true,
    });
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

async function readWorkspaceEntryContent(filePath) {
  let stat;
  try {
    stat = await fsPromises.stat(filePath);
  } catch {
    return { content: "", editable: false };
  }
  if (stat.size > MAX_WORKSPACE_FILE_SIZE) {
    return { content: "", editable: false };
  }
  try {
    return { content: await readUtf8File(filePath), editable: true };
  } catch {
    return { content: "", editable: false };
  }
}

async function scanWorkspaceDirectory(rootPath, currentPath, context, depth) {
  if (depth > MAX_WORKSPACE_SCAN_DEPTH) return { folders: [], files: [] };
  const entries = await fsPromises.readdir(currentPath, { withFileTypes: true });
  const directories = entries
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !IGNORED_WORKSPACE_DIRECTORIES.has(entry.name),
    )
    .sort((left, right) => left.name.localeCompare(right.name));
  const files = entries
    .filter((entry) => entry.isFile())
    .sort((left, right) => left.name.localeCompare(right.name));

  const folders = [];
  for (const entry of directories) {
    context.entries += 1;
    if (context.entries > MAX_WORKSPACE_SCAN_ENTRIES) {
      throw createDesktopError(
        DESKTOP_ERROR_CODES.INVALID_REQUEST,
        "A pasta selecionada contém itens demais para ser aberta.",
      );
    }
    const fullPath = path.join(currentPath, entry.name);
    const relativePath = normalizeWorkspaceRelativePath(
      path.relative(rootPath, fullPath),
    );
    const children = await scanWorkspaceDirectory(
      rootPath,
      fullPath,
      context,
      depth + 1,
    );
    folders.push({
      id: workspaceNodeId("folder", relativePath),
      name: entry.name,
      relativePath,
      folders: children.folders,
      files: children.files,
    });
  }

  const workspaceFiles = [];
  for (const entry of files) {
    context.entries += 1;
    if (context.entries > MAX_WORKSPACE_SCAN_ENTRIES) {
      throw createDesktopError(
        DESKTOP_ERROR_CODES.INVALID_REQUEST,
        "A pasta selecionada contém itens demais para ser aberta.",
      );
    }
    const fullPath = path.join(currentPath, entry.name);
    const relativePath = normalizeWorkspaceRelativePath(
      path.relative(rootPath, fullPath),
    );
    const source = await readWorkspaceEntryContent(fullPath);
    workspaceFiles.push({
      id: workspaceNodeId("file", relativePath),
      name: entry.name,
      relativePath,
      mermaidSource: source.content,
      editable: source.editable,
    });
  }

  return { folders, files: workspaceFiles };
}

function firstWorkspaceFileId(files, folders) {
  const editableFile = files.find((file) => file.editable !== false);
  if (editableFile) return editableFile.id;
  if (files[0]) return files[0].id;
  for (const folder of folders) {
    const nested = firstWorkspaceFileId(folder.files, folder.folders);
    if (nested) return nested;
  }
  return null;
}

async function loadWorkspaceTree(folderPath) {
  const tree = await scanWorkspaceDirectory(
    folderPath,
    folderPath,
    { entries: 0 },
    0,
  );
  return {
    version: 3,
    files: tree.files,
    folders: tree.folders,
    activeFileId: firstWorkspaceFileId(tree.files, tree.folders),
  };
}

async function selectWorkspaceFolder(event, mode = "open") {
  assertTrustedSender(event, WORKSPACE_CHANNELS.selectFolder);
  if (mode !== "new" && mode !== "open") {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_REQUEST,
      "O modo de seleção do workspace é inválido.",
    );
  }
  const result = await runNativeDialog("selecionar a pasta do workspace", () =>
    dialog.showOpenDialog(mainWindow, {
      title:
        mode === "new"
          ? "Selecionar pasta do novo workspace"
          : "Abrir pasta do workspace",
      properties: ["openDirectory", "createDirectory"],
    }),
  );

  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }

  const folderPath = normalizeAbsolutePath(result.filePaths[0]);
  const stat = await fsPromises.stat(folderPath);
  if (!stat.isDirectory()) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_REQUEST,
      "Selecione uma pasta para ser a área de trabalho.",
    );
  }
  const workspace = await loadWorkspaceTree(folderPath);
  authorizedWorkspaceRoots.add(folderPath);
  return { canceled: false, folderPath, workspace };
}

async function saveWorkspaceFolder(event, request) {
  assertTrustedSender(event, WORKSPACE_CHANNELS.saveFolder);
  validateWorkspaceFolderRequest(request);
  const folderPath = normalizeAbsolutePath(request.folderPath);
  if (!isAuthorizedPath(folderPath, authorizedWorkspaceRoots)) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.UNAUTHORIZED_PATH,
      "A pasta do workspace não foi autorizada pelo seletor do sistema.",
    );
  }

  const stat = await fsPromises.stat(folderPath);
  if (!stat.isDirectory()) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.UNAUTHORIZED_PATH,
      "A área de trabalho selecionada não é uma pasta.",
    );
  }

  const directories = [...request.directories].sort(
    (left, right) => left.split(/[\\/]/).length - right.split(/[\\/]/).length,
  );
  const deletions = [...(request.deletions ?? [])].sort(
    (left, right) => right.split(/[\\/]/).length - left.split(/[\\/]/).length,
  );
  for (const relativePath of deletions) {
    const entryPath = getWorkspaceChildPath(folderPath, relativePath);
    await runFileOperation(
      "excluir um item do workspace",
      entryPath,
      "",
      () => removeWorkspaceEntry(folderPath, entryPath),
    );
  }

  for (const relativePath of directories) {
    const directoryPath = getWorkspaceChildPath(folderPath, relativePath);
    await runFileOperation(
      "criar uma pasta no workspace",
      directoryPath,
      "",
      () => fsPromises.mkdir(directoryPath, { recursive: true }),
    );
  }

  for (const file of request.files) {
    const filePath = getWorkspaceChildPath(folderPath, file.relativePath);
    await runFileOperation(
      "salvar um arquivo do workspace",
      filePath,
      file.content,
      async () => {
        await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
        await atomicWriteFile(filePath, file.content, {
          onWarning: (warning, warningPath, warningError) =>
            void getNativeLogger().warning(
              `salvar um arquivo do workspace:${warning}`,
              warningPath,
              warningError,
            ),
        });
      },
    );
  }

  return { canceled: false, folderPath };
}

function installNavigationGuards(window) {
  const rejectExternalNavigation = (event, url) => {
    if (!isAllowedRendererUrl(url)) event.preventDefault();
  };

  window.webContents.on("will-navigate", rejectExternalNavigation);
  window.webContents.on("will-redirect", rejectExternalNavigation);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
}

async function openWorkspace(event) {
  assertTrustedSender(event, WORKSPACE_CHANNELS.open);
  const result = await runNativeDialog("abrir o workspace", () =>
    dialog.showOpenDialog(mainWindow, {
      title: "Abrir workspace",
      properties: ["openFile"],
      filters: [{ name: "Workspace JSON", extensions: ["json"] }],
    }),
  );

  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }

  const filePath = normalizeAbsolutePath(result.filePaths[0]);
  if (path.extname(filePath).toLowerCase() !== ".json") {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_REQUEST,
      "Selecione um arquivo .json de workspace.",
    );
  }
  const content = await runFileOperation(
    "abrir o workspace",
    filePath,
    "",
    () => readUtf8File(filePath),
  );
  validateWorkspaceContent(content);
  authorizedWorkspacePaths.add(filePath);
  return { canceled: false, filePath, content };
}

async function saveWorkspace(event, request) {
  assertTrustedSender(event, WORKSPACE_CHANNELS.save);
  validateSaveWorkspaceRequest(request);

  let filePath =
    typeof request.filePath === "string" && request.filePath.trim().length > 0
      ? request.filePath
      : null;
  let isSaveAs = false;
  if (!filePath) {
    isSaveAs = true;
    const result = await runNativeDialog("salvar o workspace", () =>
      dialog.showSaveDialog(mainWindow, {
        title: "Salvar workspace",
        defaultPath: safeFileName(request.defaultName, "workspace.json"),
        filters: [{ name: "Workspace JSON", extensions: ["json"] }],
      }),
    );
    if (result.canceled || !result.filePath) return { canceled: true };
    filePath = result.filePath;
  }

  filePath = withExtension(normalizeAbsolutePath(filePath), ".json");
  if (!isSaveAs && !isAuthorizedPath(filePath, authorizedWorkspacePaths)) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.UNAUTHORIZED_PATH,
      "O caminho do workspace não foi autorizado pelo diálogo do sistema.",
    );
  }
  await runFileOperation(
    "salvar o workspace",
    filePath,
    request.content,
    () =>
      atomicWriteFile(filePath, request.content, {
        onWarning: (warning, warningPath, warningError) =>
          void getNativeLogger().warning(
            `salvar o workspace:${warning}`,
            warningPath,
            warningError,
          ),
      }),
  );
  authorizedWorkspacePaths.add(filePath);
  return { canceled: false, filePath };
}

async function exportMermaid(event, request) {
  assertTrustedSender(event, WORKSPACE_CHANNELS.exportMermaid);
  validateExportMermaidRequest(request);

  const result = await runNativeDialog("exportar o Mermaid", () =>
    dialog.showSaveDialog(mainWindow, {
      title: "Exportar Mermaid",
      defaultPath: safeFileName(request.defaultName, "flowchart.mmd"),
      filters: [
        { name: "Mermaid", extensions: ["mmd", "mermaid"] },
        { name: "Todos os arquivos", extensions: ["*"] },
      ],
    }),
  );
  if (result.canceled || !result.filePath) return { canceled: true };

  const selectedPath = normalizeAbsolutePath(result.filePath);
  const extension = path.extname(selectedPath).toLowerCase();
  const filePath = [".mmd", ".mermaid"].includes(extension)
    ? selectedPath
    : `${selectedPath}.mmd`;
  await runFileOperation(
    "exportar o Mermaid",
    filePath,
    request.content,
    () =>
      atomicWriteFile(filePath, request.content, {
        onWarning: (warning, warningPath, warningError) =>
          void getNativeLogger().warning(
            `exportar o Mermaid:${warning}`,
            warningPath,
            warningError,
          ),
      }),
  );
  return { canceled: false, filePath };
}

async function confirmClose(event, decision) {
  assertTrustedSender(event, WORKSPACE_CHANNELS.confirmClose);
  validateCloseDecision(decision);

  if (decision === "cancel") {
    closeRequestPending = false;
    return { accepted: false };
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    closeRequestPending = false;
    return { accepted: false };
  }

  closeRequestPending = false;
  allowWindowClose = true;
  mainWindow.close();
  return { accepted: true };
}

function registerIpcHandlers() {
  ipcMain.handle(WORKSPACE_CHANNELS.open, openWorkspace);
  ipcMain.handle(WORKSPACE_CHANNELS.save, saveWorkspace);
  ipcMain.handle(WORKSPACE_CHANNELS.selectFolder, selectWorkspaceFolder);
  ipcMain.handle(WORKSPACE_CHANNELS.saveFolder, saveWorkspaceFolder);
  ipcMain.handle(WORKSPACE_CHANNELS.exportMermaid, exportMermaid);
  ipcMain.handle(WORKSPACE_CHANNELS.confirmClose, confirmClose);
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,

    backgroundColor: "#020617",
    autoHideMenuBar: true,

    // Não usar:
    fullscreen: false,
    fullscreenable: true,

    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  // Abre maximizada, mantendo minimizar/maximizar/fechar
  mainWindow.maximize();

  wireCloseCoordinator(mainWindow);

  installNavigationGuards(mainWindow);

  if (DEV_SERVER_URL) {
    await mainWindow.loadURL(DEV_SERVER_URL);
  } else {
    await mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
}

app.whenReady().then(() => {
  registerIpcHandlers();
  void createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
