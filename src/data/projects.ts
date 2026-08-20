import { createFlowProject, parseFlowchart, type FlowProject } from "./flow";

export const LEGACY_WORKSPACE_VERSION = 1;
export const TREE_WORKSPACE_VERSION = 2;
export const WORKSPACE_VERSION = 3;

export type WorkspaceFile = FlowProject & {
  /** Path relative to the selected workspace folder. */
  relativePath: string;
  /** Binary or unreadable files stay visible but are not written by the app. */
  editable?: boolean;
};

export type WorkspaceFolder = {
  id: string;
  name: string;
  /** Path relative to the selected workspace folder. */
  relativePath: string;
  folders: WorkspaceFolder[];
  files: WorkspaceFile[];
};

export type WorkspaceState = {
  version: typeof WORKSPACE_VERSION;
  /** Files placed directly at the workspace root. */
  files: WorkspaceFile[];
  /** Folders placed directly at the workspace root. */
  folders: WorkspaceFolder[];
  activeFileId: string | null;
};

export type WorkspaceValidationCode =
  | "INVALID_JSON"
  | "INVALID_WORKSPACE"
  | "INCOMPATIBLE_VERSION"
  | "INVALID_PROJECT"
  | "INVALID_FOLDER"
  | "DUPLICATE_PROJECT_ID"
  | "DUPLICATE_FOLDER_ID"
  | "DUPLICATE_FILE_ID"
  | "INVALID_ACTIVE_PROJECT"
  | "INVALID_ACTIVE_FILE";

export class WorkspaceValidationError extends Error {
  readonly code: WorkspaceValidationCode;

  constructor(code: WorkspaceValidationCode, message: string) {
    super(message);
    this.name = "WorkspaceValidationError";
    this.code = code;
  }
}

export function emptyWorkspace(): WorkspaceState {
  return { version: WORKSPACE_VERSION, files: [], folders: [], activeFileId: null };
}

export function createWorkspaceFile(
  id: string,
  name: string,
  relativePath: string,
  mermaidSource = "",
): WorkspaceFile {
  return {
    ...createFlowProject(id, name),
    relativePath,
    editable: true,
    mermaidSource,
  };
}

export function createWorkspaceFolder(
  id: string,
  name: string,
  relativePath: string,
): WorkspaceFolder {
  return { id, name: name.trim(), relativePath, folders: [], files: [] };
}

export function flattenWorkspaceFiles(workspace: WorkspaceState): WorkspaceFile[] {
  const files: WorkspaceFile[] = [...workspace.files];
  const visit = (folders: WorkspaceFolder[]) => {
    folders.forEach((folder) => {
      files.push(...folder.files);
      visit(folder.folders);
    });
  };
  visit(workspace.folders);
  return files;
}

function isValidId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)
  );
}

function isSafeName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim().length <= 160 &&
    !/[\\/]/.test(value) &&
    value.trim() !== "." &&
    value.trim() !== ".."
  );
}

function normalizeRelativePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/^[\\/]/.test(value)) return null;
  const normalized = value.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized || normalized.split("/").some((part) => !part || part === "." || part === "..")) {
    return null;
  }
  if (/^[A-Za-z]:/.test(normalized)) return null;
  return normalized;
}

function isWorkspaceFile(value: unknown): value is WorkspaceFile {
  if (!value || typeof value !== "object") return false;
  const file = value as Record<string, unknown>;
  return (
    isValidId(file.id) &&
    isSafeName(file.name) &&
    typeof file.mermaidSource === "string" &&
    file.mermaidSource.length <= 1_000_000 &&
    normalizeRelativePath(file.relativePath) !== null
  );
}

function validateMermaid(file: WorkspaceFile) {
  if (!file.mermaidSource.trim() || !/\.(?:mmd|mermaid)$/i.test(file.relativePath)) return;
  try {
    parseFlowchart(file.mermaidSource);
  } catch (error) {
    throw new WorkspaceValidationError(
      "INVALID_PROJECT",
      error instanceof Error
        ? `O arquivo "${file.name.trim()}" contém Mermaid inválido: ${error.message}`
        : `O arquivo "${file.name.trim()}" contém Mermaid inválido.`,
    );
  }
}

function normalizeFile(
  value: unknown,
  relativePath: string | undefined,
  fileIds: Set<string>,
): WorkspaceFile {
  if (!value || typeof value !== "object") {
    throw new WorkspaceValidationError(
      "INVALID_PROJECT",
      "Um dos arquivos do workspace é inválido.",
    );
  }
  const candidate = value as Record<string, unknown>;
  const candidatePath = normalizeRelativePath(candidate.relativePath ?? relativePath);
  if (!isWorkspaceFile({ ...candidate, relativePath: candidatePath })) {
    throw new WorkspaceValidationError(
      "INVALID_PROJECT",
      "Um dos arquivos do workspace é inválido.",
    );
  }
  if (fileIds.has(candidate.id as string)) {
    throw new WorkspaceValidationError(
      "DUPLICATE_FILE_ID",
      "Existem IDs de arquivos duplicados.",
    );
  }
  fileIds.add(candidate.id as string);
  const file = createWorkspaceFile(
    candidate.id as string,
    candidate.name as string,
    candidatePath as string,
    candidate.mermaidSource as string,
  );
  file.editable = candidate.editable !== false;
  validateMermaid(file);
  return file;
}

function normalizeFolder(
  value: unknown,
  parentPath: string,
  folderIds: Set<string>,
  fileIds: Set<string>,
): WorkspaceFolder {
  if (!value || typeof value !== "object") {
    throw new WorkspaceValidationError(
      "INVALID_FOLDER",
      "Uma das pastas do workspace é inválida.",
    );
  }
  const candidate = value as Record<string, unknown>;
  if (!isValidId(candidate.id) || !isSafeName(candidate.name)) {
    throw new WorkspaceValidationError(
      "INVALID_FOLDER",
      "Uma das pastas do workspace é inválida.",
    );
  }
  if (folderIds.has(candidate.id)) {
    throw new WorkspaceValidationError(
      "DUPLICATE_FOLDER_ID",
      "Existem IDs de pastas duplicados.",
    );
  }
  folderIds.add(candidate.id);

  const folderPath =
    normalizeRelativePath(candidate.relativePath) ??
    `${parentPath}/${candidate.name.trim()}`;
  const filesValue = candidate.files ?? [];
  const foldersValue = candidate.folders ?? [];
  if (!Array.isArray(filesValue) || !Array.isArray(foldersValue)) {
    throw new WorkspaceValidationError(
      "INVALID_FOLDER",
      `A pasta "${candidate.name.trim()}" contém uma árvore inválida.`,
    );
  }

  return {
    id: candidate.id,
    name: candidate.name.trim(),
    relativePath: folderPath,
    files: filesValue.map((file) =>
      normalizeFile(file, `${folderPath}/arquivo.mmd`, fileIds),
    ),
    folders: foldersValue.map((folder) =>
      normalizeFolder(folder, folderPath, folderIds, fileIds),
    ),
  };
}

function firstFileId(files: WorkspaceFile[], folders: WorkspaceFolder[]): string | null {
  if (files[0]) return files[0].id;
  for (const folder of folders) {
    const nested = firstFileId(folder.files, folder.folders);
    if (nested) return nested;
  }
  return null;
}

function normalizeActiveFile(
  requestedActiveId: unknown,
  fileIds: Set<string>,
  files: WorkspaceFile[],
  folders: WorkspaceFolder[],
): string | null {
  if (
    requestedActiveId !== undefined &&
    requestedActiveId !== null &&
    typeof requestedActiveId !== "string"
  ) {
    throw new WorkspaceValidationError(
      "INVALID_ACTIVE_FILE",
      "O arquivo ativo salvo é inválido.",
    );
  }
  if (typeof requestedActiveId === "string" && !fileIds.has(requestedActiveId)) {
    throw new WorkspaceValidationError(
      "INVALID_ACTIVE_FILE",
      "O arquivo ativo salvo não existe na árvore do workspace.",
    );
  }
  return typeof requestedActiveId === "string"
    ? requestedActiveId
    : firstFileId(files, folders);
}

function normalizeLegacyWorkspace(candidate: Record<string, unknown>): WorkspaceState {
  if (!Array.isArray(candidate.projects)) {
    throw new WorkspaceValidationError(
      "INVALID_PROJECT",
      "A lista de projetos salva é inválida.",
    );
  }
  const fileIds = new Set<string>();
  const files = candidate.projects.map((project, index) =>
    normalizeFile(project, `Projetos/${index + 1}.mmd`, fileIds),
  );
  const folder = createWorkspaceFolder("folder-general", "Projetos", "Projetos");
  folder.files = files;
  return {
    version: WORKSPACE_VERSION,
    files: [],
    folders: files.length ? [folder] : [],
    activeFileId: normalizeActiveFile(
      candidate.activeProjectId,
      fileIds,
      [],
      files.length ? [folder] : [],
    ),
  };
}

function normalizeTreeWorkspace(candidate: Record<string, unknown>): WorkspaceState {
  const fileIds = new Set<string>();
  const folderIds = new Set<string>();
  const rootFilesValue = candidate.files ?? [];
  const foldersValue = candidate.folders;
  if (!Array.isArray(rootFilesValue) || !Array.isArray(foldersValue)) {
    throw new WorkspaceValidationError(
      "INVALID_WORKSPACE",
      "A árvore do workspace é inválida.",
    );
  }
  const rootFiles = rootFilesValue.map((file, index) =>
    normalizeFile(file, `arquivo-${index + 1}.mmd`, fileIds),
  );
  const folders = foldersValue.map((folder) =>
    normalizeFolder(folder, "", folderIds, fileIds),
  );
  return {
    version: WORKSPACE_VERSION,
    files: rootFiles,
    folders,
    activeFileId: normalizeActiveFile(
      candidate.activeFileId,
      fileIds,
      rootFiles,
      folders,
    ),
  };
}

export function parseWorkspaceJson(raw: string): WorkspaceState {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    throw new WorkspaceValidationError(
      "INVALID_JSON",
      "O arquivo não contém um JSON válido.",
    );
  }
  if (!value || typeof value !== "object") {
    throw new WorkspaceValidationError(
      "INVALID_WORKSPACE",
      "O workspace salvo não é um objeto válido.",
    );
  }

  const candidate = value as Record<string, unknown>;
  if (candidate.version === LEGACY_WORKSPACE_VERSION) {
    return normalizeLegacyWorkspace(candidate);
  }
  if (candidate.version === TREE_WORKSPACE_VERSION) {
    const folders = Array.isArray(candidate.folders)
      ? candidate.folders.map((folder) => ({
          ...(folder as Record<string, unknown>),
          folders: [],
        }))
      : candidate.folders;
    return normalizeTreeWorkspace({ ...candidate, files: [], folders });
  }
  if (candidate.version === WORKSPACE_VERSION) {
    return normalizeTreeWorkspace(candidate);
  }
  throw new WorkspaceValidationError(
    "INCOMPATIBLE_VERSION",
    "A versão do workspace salvo não é compatível.",
  );
}

export function serializeWorkspaceJson(workspace: WorkspaceState): string {
  const canonicalWorkspace = parseWorkspaceJson(JSON.stringify(workspace));
  return `${JSON.stringify(canonicalWorkspace, null, 2)}\n`;
}
