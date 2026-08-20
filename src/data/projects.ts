import { parseFlowchart, type FlowProject } from './flow';

export const WORKSPACE_VERSION = 1;

export type WorkspaceValidationCode =
  | 'INVALID_JSON'
  | 'INVALID_WORKSPACE'
  | 'INCOMPATIBLE_VERSION'
  | 'INVALID_PROJECT'
  | 'DUPLICATE_PROJECT_ID'
  | 'INVALID_ACTIVE_PROJECT';

export type WorkspaceState = {
  version: typeof WORKSPACE_VERSION;
  projects: FlowProject[];
  activeProjectId: string | null;
};

export class WorkspaceValidationError extends Error {
  readonly code: WorkspaceValidationCode;

  constructor(code: WorkspaceValidationCode, message: string) {
    super(message);
    this.name = 'WorkspaceValidationError';
    this.code = code;
  }
}

export function emptyWorkspace(): WorkspaceState {
  return { version: WORKSPACE_VERSION, projects: [], activeProjectId: null };
}

function isProject(value: unknown): value is FlowProject {
  if (!value || typeof value !== 'object') return false;
  const project = value as Record<string, unknown>;
  return (
    typeof project.id === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(project.id) &&
    typeof project.name === 'string' &&
    project.name.trim().length > 0 &&
    project.name.trim().length <= 160 &&
    typeof project.mermaidSource === 'string' &&
    project.mermaidSource.length <= 1_000_000
  );
}

export function parseWorkspaceJson(raw: string): WorkspaceState {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    throw new WorkspaceValidationError(
      'INVALID_JSON',
      'O arquivo não contém um JSON válido.',
    );
  }

  if (!value || typeof value !== 'object') {
    throw new WorkspaceValidationError(
      'INVALID_WORKSPACE',
      'O workspace salvo não é um objeto válido.',
    );
  }

  const candidate = value as Record<string, unknown>;
  if (candidate.version !== WORKSPACE_VERSION) {
    throw new WorkspaceValidationError(
      'INCOMPATIBLE_VERSION',
      'A versão do workspace salvo não é compatível.',
    );
  }
  if (!Array.isArray(candidate.projects) || !candidate.projects.every(isProject)) {
    throw new WorkspaceValidationError(
      'INVALID_PROJECT',
      'A lista de projetos salva é inválida.',
    );
  }

  const projects = candidate.projects as FlowProject[];
  const ids = new Set(projects.map((project) => project.id));
  if (ids.size !== projects.length) {
    throw new WorkspaceValidationError(
      'DUPLICATE_PROJECT_ID',
      'Existem IDs de projetos duplicados.',
    );
  }

  projects.forEach((project) => {
    if (!project.mermaidSource.trim()) return;
    try {
      parseFlowchart(project.mermaidSource);
    } catch (error) {
      throw new WorkspaceValidationError(
        'INVALID_PROJECT',
        error instanceof Error
          ? `O projeto "${project.name.trim()}" contém Mermaid inválido: ${error.message}`
          : `O projeto "${project.name.trim()}" contém Mermaid inválido.`,
      );
    }
  });

  const requestedActiveId = candidate.activeProjectId;
  if (
    requestedActiveId !== undefined &&
    requestedActiveId !== null &&
    typeof requestedActiveId !== 'string'
  ) {
    throw new WorkspaceValidationError(
      'INVALID_ACTIVE_PROJECT',
      'O projeto ativo salvo é inválido.',
    );
  }

  if (
    typeof requestedActiveId === 'string' &&
    !ids.has(requestedActiveId)
  ) {
    throw new WorkspaceValidationError(
      'INVALID_ACTIVE_PROJECT',
      'O projeto ativo salvo não existe na lista de projetos.',
    );
  }

  const activeProjectId =
    typeof requestedActiveId === 'string' && ids.has(requestedActiveId)
      ? requestedActiveId
      : projects[0]?.id ?? null;

  return {
    version: WORKSPACE_VERSION,
    projects: projects.map((project) => ({ ...project, name: project.name.trim() })),
    activeProjectId,
  };
}

export function serializeWorkspaceJson(workspace: WorkspaceState): string {
  const canonicalWorkspace = parseWorkspaceJson(JSON.stringify(workspace));
  return `${JSON.stringify(canonicalWorkspace, null, 2)}\n`;
}
