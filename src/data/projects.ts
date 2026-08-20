import { parseFlowchart, type FlowProject } from './flow';

export const WORKSPACE_STORAGE_KEY = 'meet-flow-workspace';
export const WORKSPACE_VERSION = 1;

export type WorkspaceState = {
  version: typeof WORKSPACE_VERSION;
  projects: FlowProject[];
  activeProjectId: string | null;
};

export type LoadedWorkspace = {
  workspace: WorkspaceState;
  warning: string | null;
};

export function emptyWorkspace(): WorkspaceState {
  return { version: WORKSPACE_VERSION, projects: [], activeProjectId: null };
}

function isProject(value: unknown): value is FlowProject {
  if (!value || typeof value !== 'object') return false;
  const project = value as Record<string, unknown>;
  return (
    typeof project.id === 'string' &&
    project.id.length > 0 &&
    typeof project.name === 'string' &&
    project.name.trim().length > 0 &&
    typeof project.mermaidSource === 'string'
  );
}

export function parseWorkspaceJson(raw: string): WorkspaceState {
  const value = JSON.parse(raw) as unknown;
  if (!value || typeof value !== 'object') {
    throw new Error('O workspace salvo não é um objeto válido.');
  }

  const candidate = value as Record<string, unknown>;
  if (candidate.version !== WORKSPACE_VERSION) {
    throw new Error('A versão do workspace salvo não é compatível.');
  }
  if (!Array.isArray(candidate.projects) || !candidate.projects.every(isProject)) {
    throw new Error('A lista de projetos salva é inválida.');
  }

  const projects = candidate.projects as FlowProject[];
  const ids = new Set(projects.map((project) => project.id));
  if (ids.size !== projects.length) {
    throw new Error('Existem IDs de projetos duplicados.');
  }
  projects.forEach((project) => parseFlowchart(project.mermaidSource));

  const requestedActiveId = candidate.activeProjectId;
  if (requestedActiveId !== null && typeof requestedActiveId !== 'string') {
    throw new Error('O projeto ativo salvo é inválido.');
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

export function loadWorkspace(storage: Storage): LoadedWorkspace {
  const raw = storage.getItem(WORKSPACE_STORAGE_KEY);
  if (!raw) return { workspace: emptyWorkspace(), warning: null };

  try {
    return { workspace: parseWorkspaceJson(raw), warning: null };
  } catch {
    return {
      workspace: emptyWorkspace(),
      warning:
        'Os projetos salvos não puderam ser carregados. Um workspace vazio foi aberto.',
    };
  }
}

export function saveWorkspace(storage: Storage, workspace: WorkspaceState) {
  storage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(workspace));
}
