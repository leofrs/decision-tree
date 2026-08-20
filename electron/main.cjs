const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const crypto = require("node:crypto");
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
  validateWorkspaceContent,
} = require("./validation.cjs");

const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;
const WORKSPACE_CHANNELS = Object.freeze({
  open: "workspace:open",
  save: "workspace:save",
  exportMermaid: "workspace:export-mermaid",
  closeRequested: "app:close-requested",
  confirmClose: "app:confirm-close",
});

let mainWindow;
let closeRequestPending = false;
let allowWindowClose = false;
let nativeLogger;
const authorizedWorkspacePaths = new Set();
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
