const path = require("node:path");

const WORKSPACE_VERSION = 1;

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

  if (!isRecord(value) || value.version !== WORKSPACE_VERSION) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
      "A versão do workspace salvo não é compatível.",
    );
  }

  if (!Array.isArray(value.projects)) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
      "A lista de projetos salva é inválida.",
    );
  }

  const ids = new Set();
  value.projects.forEach((project) => {
    if (
      !isRecord(project) ||
      typeof project.id !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(project.id) ||
      typeof project.name !== "string" ||
      project.name.trim().length === 0 ||
      project.name.trim().length > 160 ||
      typeof project.mermaidSource !== "string" ||
      project.mermaidSource.length > 1_000_000
    ) {
      throw createDesktopError(
        DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
        "A lista de projetos salva é inválida.",
      );
    }
    if (ids.has(project.id)) {
      throw createDesktopError(
        DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
        "Existem IDs de projetos duplicados.",
      );
    }
    if (project.mermaidSource.trim()) validateMermaidSource(project.mermaidSource);
    ids.add(project.id);
  });

  if (
    value.activeProjectId !== undefined &&
    value.activeProjectId !== null &&
    (typeof value.activeProjectId !== "string" ||
      !ids.has(value.activeProjectId))
  ) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
      "O projeto ativo salvo é inválido.",
    );
  }

  return value;
}

function validateMermaidSource(source) {
  const firstStatement = source
    .split(/\r?\n/)
    .map((line) => line.replace(/%%.*$/, "").trim())
    .find(Boolean);
  if (!firstStatement || !/^(?:flowchart|graph)\s+(?:TB|TD|BT|LR|RL)\b/i.test(firstStatement)) {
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
  if (!['save', 'discard', 'cancel'].includes(decision)) {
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
  validateExportMermaidRequest,
  validateCloseDecision,
  validateMermaidSource,
  validateSaveWorkspaceRequest,
  validateWorkspaceContent,
};
