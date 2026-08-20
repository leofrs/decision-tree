const path = require("node:path");

const LEGACY_WORKSPACE_VERSION = 1;
const TREE_WORKSPACE_VERSION = 2;
const WORKSPACE_VERSION = 3;

const DESKTOP_ERROR_CODES = Object.freeze({
  INVALID_REQUEST: "INVALID_REQUEST",
  INVALID_WORKSPACE_CONTENT: "INVALID_WORKSPACE_CONTENT",
  INVALID_MERMAID_CONTENT: "INVALID_MERMAID_CONTENT",
  UNAUTHORIZED_SENDER: "UNAUTHORIZED_SENDER",
  UNAUTHORIZED_PATH: "UNAUTHORIZED_PATH",
  FILE_IO_ERROR: "FILE_IO_ERROR",
  RATE_LIMITED: "RATE_LIMITED",
  INVALID_CLOSE_DECISION: "INVALID_CLOSE_DECISION",
});

function createDesktopError(code, message) {
  const error = new Error(message);
  error.name = "DesktopError";
  error.code = code;
  return error;
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object";
}

function isValidId(value) {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)
  );
}

function isSafeName(value) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim().length <= 160 &&
    !/[\\/]/.test(value) &&
    value.trim() !== "." &&
    value.trim() !== ".."
  );
}

function normalizeRelativePath(value) {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (
    !normalized ||
    path.isAbsolute(value) ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    return null;
  }
  return normalized;
}

function validateWorkspaceFile(
  file,
  ids,
  duplicateMessage,
  { requiresRelativePath = false, validateSource = true } = {},
) {
  if (
    !isRecord(file) ||
    !isValidId(file.id) ||
    !isSafeName(file.name) ||
    typeof file.mermaidSource !== "string" ||
    file.mermaidSource.length > 1_000_000 ||
    (requiresRelativePath && normalizeRelativePath(file.relativePath) === null)
  ) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
      "A lista de arquivos salva é inválida.",
    );
  }
  if (ids.has(file.id)) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
      duplicateMessage,
    );
  }
  if (validateSource && file.mermaidSource.trim()) {
    validateMermaidSource(file.mermaidSource);
  }
  ids.add(file.id);
}

function validateWorkspaceFolders(
  folders,
  folderIds,
  fileIds,
  { requiresRelativePath = false, validateSource = true } = {},
) {
  if (!Array.isArray(folders)) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
      "A árvore de pastas do workspace é inválida.",
    );
  }

  folders.forEach((folder) => {
    if (
      !isRecord(folder) ||
      !isValidId(folder.id) ||
      !isSafeName(folder.name) ||
      (requiresRelativePath && normalizeRelativePath(folder.relativePath) === null) ||
      !Array.isArray(folder.files) ||
      !Array.isArray(folder.folders ?? [])
    ) {
      throw createDesktopError(
        DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
        "Uma das pastas do workspace é inválida.",
      );
    }
    if (folderIds.has(folder.id)) {
      throw createDesktopError(
        DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
        "Existem IDs de pastas duplicados.",
      );
    }
    folderIds.add(folder.id);
    folder.files.forEach((file) =>
      validateWorkspaceFile(file, fileIds, "Existem IDs de arquivos duplicados.", {
        requiresRelativePath,
        validateSource,
      }),
    );
    validateWorkspaceFolders(folder.folders ?? [], folderIds, fileIds, {
      requiresRelativePath,
      validateSource,
    });
  });
}

function validateActiveFile(value, fileIds, legacy = false) {
  const field = legacy ? "activeProjectId" : "activeFileId";
  if (
    value[field] !== undefined &&
    value[field] !== null &&
    (typeof value[field] !== "string" || !fileIds.has(value[field]))
  ) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
      legacy
        ? "O projeto ativo salvo é inválido."
        : "O arquivo ativo salvo é inválido.",
    );
  }
}

function validateWorkspaceContent(content) {
  if (typeof content !== "string" || content.length > 5_000_000) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
      "O conteúdo do workspace é inválido.",
    );
  }

  let value;
  try {
    value = JSON.parse(content);
  } catch {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
      "O arquivo não contém um JSON válido.",
    );
  }

  if (
    !isRecord(value) ||
    ![LEGACY_WORKSPACE_VERSION, TREE_WORKSPACE_VERSION, WORKSPACE_VERSION].includes(
      value.version,
    )
  ) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
      "A versão do workspace salvo não é compatível.",
    );
  }

  const fileIds = new Set();
  const folderIds = new Set();

  if (value.version === LEGACY_WORKSPACE_VERSION) {
    if (!Array.isArray(value.projects)) {
      throw createDesktopError(
        DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
        "A lista de projetos salva é inválida.",
      );
    }
    value.projects.forEach((project) =>
      validateWorkspaceFile(project, fileIds, "Existem IDs de projetos duplicados."),
    );
    validateActiveFile(value, fileIds, true);
    return value;
  }

  if (value.version === TREE_WORKSPACE_VERSION) {
    validateWorkspaceFolders(value.folders, folderIds, fileIds);
    validateActiveFile(value, fileIds);
    return value;
  }

  if (!Array.isArray(value.files)) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
      "A lista de arquivos da raiz do workspace é inválida.",
    );
  }
  value.files.forEach((file) =>
    validateWorkspaceFile(file, fileIds, "Existem IDs de arquivos duplicados.", {
      requiresRelativePath: true,
      validateSource: false,
    }),
  );
  validateWorkspaceFolders(value.folders, folderIds, fileIds, {
    requiresRelativePath: true,
    validateSource: false,
  });
  validateActiveFile(value, fileIds);
  return value;
}

function validateMermaidSource(source) {
  const firstStatement = source
    .split(/\r?\n/)
    .map((line) => line.replace(/%%.*$/, "").trim())
    .find(Boolean);
  if (
    !firstStatement ||
    !/^(?:flowchart|graph)\s+(?:TB|TD|BT|LR|RL)\b/i.test(firstStatement)
  ) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_MERMAID_CONTENT,
      "A fonte Mermaid precisa iniciar com flowchart ou graph e uma direção válida.",
    );
  }
}

function validateSaveWorkspaceRequest(request) {
  if (!isRecord(request)) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_REQUEST,
      "Dados de workspace inválidos para salvar.",
    );
  }
  if (
    request.filePath !== undefined &&
    request.filePath !== null &&
    typeof request.filePath !== "string"
  ) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_REQUEST,
      "O caminho do workspace é inválido.",
    );
  }
  if (typeof request.defaultName !== "string") {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_REQUEST,
      "O nome padrão do workspace é inválido.",
    );
  }
  validateWorkspaceContent(request.content);
}

function validateWorkspaceFolderRequest(request) {
  if (
    !isRecord(request) ||
    typeof request.folderPath !== "string" ||
    !path.isAbsolute(request.folderPath) ||
    !Array.isArray(request.files) ||
    !Array.isArray(request.directories) ||
    (request.deletions !== undefined && !Array.isArray(request.deletions)) ||
    request.files.length > 5_000 ||
    request.directories.length > 5_000 ||
    (request.deletions ?? []).length > 5_000
  ) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_REQUEST,
      "Dados inválidos para salvar o workspace selecionado.",
    );
  }

  const paths = new Set();
  request.directories.forEach((relativePath) => {
    const normalized = normalizeRelativePath(relativePath);
    if (!normalized || paths.has(`directory:${normalized}`)) {
      throw createDesktopError(
        DESKTOP_ERROR_CODES.INVALID_REQUEST,
        "Uma das pastas do workspace é inválida.",
      );
    }
    paths.add(`directory:${normalized}`);
  });

  const deletionPaths = new Set();
  (request.deletions ?? []).forEach((relativePath) => {
    const normalized = normalizeRelativePath(relativePath);
    if (!normalized || deletionPaths.has(normalized)) {
      throw createDesktopError(
        DESKTOP_ERROR_CODES.INVALID_REQUEST,
        "Uma das exclusões do workspace é inválida.",
      );
    }
    deletionPaths.add(normalized);
  });

  request.files.forEach((file) => {
    if (
      !isRecord(file) ||
      !normalizeRelativePath(file.relativePath) ||
      typeof file.content !== "string" ||
      file.content.length > 1_000_000
    ) {
      throw createDesktopError(
        DESKTOP_ERROR_CODES.INVALID_REQUEST,
        "Um dos arquivos do workspace é inválido.",
      );
    }
    const normalized = normalizeRelativePath(file.relativePath);
    if (paths.has(`file:${normalized}`) || paths.has(`directory:${normalized}`)) {
      throw createDesktopError(
        DESKTOP_ERROR_CODES.INVALID_REQUEST,
        "Existem caminhos duplicados no workspace.",
      );
    }
    paths.add(`file:${normalized}`);
  });
}

function validateExportMermaidRequest(request) {
  if (
    !isRecord(request) ||
    typeof request.content !== "string" ||
    !request.content.trim() ||
    request.content.length > 1_000_000 ||
    typeof request.defaultName !== "string"
  ) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_MERMAID_CONTENT,
      "O conteúdo Mermaid é inválido para exportar.",
    );
  }
}

function validateCloseDecision(decision) {
  if (!["save", "discard", "cancel"].includes(decision)) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_CLOSE_DECISION,
      "A decisão de fechamento da janela é inválida.",
    );
  }
  return decision;
}

function normalizeAbsolutePath(filePath) {
  if (typeof filePath !== "string" || !path.isAbsolute(filePath)) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.UNAUTHORIZED_PATH,
      "O caminho do arquivo não é autorizado.",
    );
  }
  return path.normalize(path.resolve(filePath));
}

function comparablePath(filePath) {
  const normalized = normalizeAbsolutePath(filePath);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isAuthorizedPath(filePath, authorizedPaths) {
  const candidate = comparablePath(filePath);
  return [...authorizedPaths].some((authorizedPath) => {
    try {
      return comparablePath(authorizedPath) === candidate;
    } catch {
      return false;
    }
  });
}

module.exports = {
  DESKTOP_ERROR_CODES,
  createDesktopError,
  isAuthorizedPath,
  normalizeAbsolutePath,
  validateCloseDecision,
  validateExportMermaidRequest,
  validateMermaidSource,
  validateSaveWorkspaceRequest,
  validateWorkspaceContent,
  validateWorkspaceFolderRequest,
};
