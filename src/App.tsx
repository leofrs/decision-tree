import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import dagre from "@dagrejs/dagre";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type NodeMouseHandler,
} from "@xyflow/react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FilePlus2,
  Focus,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  LoaderCircle,
  Maximize2,
  Moon,
  Minimize2,
  PanelLeft,
  PanelRight,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { FlowNodeCard } from "./components/FlowNodeCard";
import { RichLabel } from "./components/RichLabel";
import {
  flowRouteOptions,
  flowRoutes,
  labelToPlainText,
  parseFlowchart,
  type FlowCategory,
  type FlowDirection,
  type FlowEdge,
  type FlowGraph,
  type FlowNode,
  type FlowProject,
  type FlowRouteId,
} from "./data/flow";
import {
  createWorkspaceFile,
  createWorkspaceFolder,
  flattenWorkspaceFiles,
  type WorkspaceFile,
  type WorkspaceFolder,
  type WorkspaceState,
} from "./data/projects";

const nodeTypes = { flowNode: FlowNodeCard };

const categoryMeta: Record<FlowCategory, { label: string; color: string }> = {
  startEnd: { label: "Início / Fim", color: "#0f172a" },
  primary: { label: "Fluxo principal", color: "#059669" },
  decision: { label: "Decisão", color: "#d97706" },
  alternative: { label: "Alternativo / Exceção", color: "#0284c7" },
  async: { label: "Assíncrono / Telemetria", color: "#7c3aed" },
  error: { label: "Erro", color: "#dc2626" },
  generic: { label: "Nó Mermaid", color: "#475569" },
};

type HighlightMode = Exclude<FlowRouteId, "all">;

const highlightMeta: Record<HighlightMode, { color: string }> = {
  happy: { color: "#10b981" },
  error: { color: "#ef4444" },
  alternative: { color: "#38bdf8" },
  async: { color: "#a78bfa" },
};

const DECISION_SIZE = 190;

function getNodeDimensions(node: FlowNode) {
  const lines = Math.max(1, node.data.title.split("\n").length);
  if (node.data.shape === "diamond")
    return { width: DECISION_SIZE, height: DECISION_SIZE };
  if (node.data.category === "startEnd" || node.data.shape === "stadium") {
    return { width: 150, height: 62 };
  }
  if (node.data.shape === "circle" || node.data.shape === "doubleCircle") {
    return { width: 165, height: 165 };
  }
  return { width: 250, height: Math.max(96, Math.min(170, 74 + lines * 16)) };
}

type GraphSets = { nodeIds: Set<string>; edgeIds: Set<string> };

function addPathToSets(
  sourceId: string,
  targetId: string,
  sets: GraphSets,
  outgoingEdges: Map<string, FlowEdge[]>,
) {
  if (sourceId === targetId) {
    sets.nodeIds.add(sourceId);
    return;
  }

  const queue = [sourceId];
  const visited = new Set(queue);
  const parentNode = new Map<string, string>();
  const parentEdge = new Map<string, FlowEdge>();

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    for (const edge of outgoingEdges.get(currentId) ?? []) {
      if (visited.has(edge.target)) continue;
      visited.add(edge.target);
      parentNode.set(edge.target, currentId);
      parentEdge.set(edge.target, edge);
      if (edge.target === targetId) {
        queue.length = 0;
        break;
      }
      queue.push(edge.target);
    }
  }

  if (!visited.has(targetId)) return;
  let currentId = targetId;
  sets.nodeIds.add(currentId);
  while (currentId !== sourceId) {
    const edge = parentEdge.get(currentId);
    const parentId = parentNode.get(currentId);
    if (!edge || !parentId) return;
    sets.edgeIds.add(edge.id);
    sets.nodeIds.add(edge.source);
    sets.nodeIds.add(edge.target);
    currentId = parentId;
  }
}

function getRouteSets(graph: FlowGraph, routeId: FlowRouteId): GraphSets {
  if (routeId === "all") {
    return {
      nodeIds: new Set(graph.nodes.map((node) => node.id)),
      edgeIds: new Set(graph.edges.map((edge) => edge.id)),
    };
  }

  const isRouteNode = (node: FlowNode) => {
    if (routeId === "happy") {
      return (
        node.data.category === "startEnd" ||
        node.data.category === "primary" ||
        node.data.category === "decision" ||
        node.data.category === "generic" ||
        node.id.startsWith("FS")
      );
    }
    if (routeId === "error") return node.data.category === "error";
    if (routeId === "alternative") return node.data.category === "alternative";
    return node.data.category === "async";
  };

  const focusNodeIds = new Set(
    graph.nodes.filter(isRouteNode).map((node) => node.id),
  );
  if (routeId === "happy") {
    return {
      nodeIds: focusNodeIds,
      edgeIds: new Set(
        graph.edges
          .filter(
            (edge) =>
              focusNodeIds.has(edge.source) &&
              focusNodeIds.has(edge.target) &&
              !edge.data?.telemetry,
          )
          .map((edge) => edge.id),
      ),
    };
  }

  const sets: GraphSets = {
    nodeIds: new Set(focusNodeIds),
    edgeIds: new Set(),
  };
  const outgoingEdges = new Map<string, FlowEdge[]>();
  graph.edges.forEach((edge) => {
    const outgoing = outgoingEdges.get(edge.source) ?? [];
    outgoing.push(edge);
    outgoingEdges.set(edge.source, outgoing);
    if (focusNodeIds.has(edge.source) || focusNodeIds.has(edge.target)) {
      sets.edgeIds.add(edge.id);
      sets.nodeIds.add(edge.source);
      sets.nodeIds.add(edge.target);
    }
  });

  if (graph.nodes.some((node) => node.id === "START")) {
    focusNodeIds.forEach((nodeId) =>
      addPathToSets("START", nodeId, sets, outgoingEdges),
    );
  }
  if (graph.nodes.some((node) => node.id === "END")) {
    focusNodeIds.forEach((nodeId) =>
      addPathToSets(nodeId, "END", sets, outgoingEdges),
    );
  }
  return sets;
}

function getVisibleGraph(
  graph: FlowGraph,
  routeId: FlowRouteId,
  showTelemetry: boolean,
): FlowGraph {
  const sets = getRouteSets(graph, routeId);
  return {
    nodes: graph.nodes.filter((node) => sets.nodeIds.has(node.id)),
    edges: graph.edges.filter(
      (edge) =>
        sets.edgeIds.has(edge.id) &&
        sets.nodeIds.has(edge.source) &&
        sets.nodeIds.has(edge.target) &&
        (showTelemetry || !edge.data?.telemetry),
    ),
  };
}

function layoutGraph(
  nodes: FlowNode[],
  edges: FlowEdge[],
  direction: FlowDirection,
) {
  if (nodes.length === 0) return [];
  const graph = new dagre.graphlib.Graph();
  graph.setDefaultEdgeLabel(() => ({}));
  graph.setGraph({
    rankdir: direction === "TD" ? "TB" : direction,
    nodesep:
      direction === "TB" || direction === "TD" || direction === "BT" ? 70 : 95,
    ranksep:
      direction === "TB" || direction === "TD" || direction === "BT"
        ? 115
        : 150,
    edgesep: 35,
    marginx: 40,
    marginy: 40,
    acyclicer: "greedy",
  });

  nodes.forEach((node) => {
    graph.setNode(node.id, getNodeDimensions(node));
  });
  edges.forEach((edge) => graph.setEdge(edge.source, edge.target));
  dagre.layout(graph);

  const targetPosition =
    direction === "LR"
      ? Position.Left
      : direction === "RL"
        ? Position.Right
        : direction === "BT"
          ? Position.Bottom
          : Position.Top;
  const sourcePosition =
    direction === "LR"
      ? Position.Right
      : direction === "RL"
        ? Position.Left
        : direction === "BT"
          ? Position.Top
          : Position.Bottom;

  return nodes.map((node) => {
    const point = graph.node(node.id);
    const { width, height } = getNodeDimensions(node);
    return {
      ...node,
      position: { x: point.x - width / 2, y: point.y - height / 2 },
      sourcePosition,
      targetPosition,
    };
  });
}

type ProjectSidebarProps = {
  workspaceName: string;
  files: WorkspaceFile[];
  folders: WorkspaceFolder[];
  activeFileId: string | null;
  isCollapsed: boolean;
  onSelectFile: (fileId: string) => void;
  onCreateFolder: (parentFolderId: string | null, name: string) => string | null;
  onCreateFile: (parentFolderId: string | null, name: string) => boolean;
  onDeleteFolder: (folderId: string) => boolean;
  onDeleteFile: (fileId: string) => boolean;
  onToggleCollapsed: () => void;
};

type WorkspaceFolderTreeProps = {
  folder: WorkspaceFolder;
  activeFileId: string | null;
  targetFolderId: string | null;
  expandedFolderIds: Set<string>;
  onToggleFolder: (folderId: string) => void;
  onSelectFile: (fileId: string) => void;
  onStartAdding: (kind: "folder" | "file", parentFolderId: string | null) => void;
  onDeleteFolder: (folderId: string) => boolean;
  onDeleteFile: (fileId: string) => boolean;
};

function WorkspaceFolderTree({
  folder,
  activeFileId,
  targetFolderId,
  expandedFolderIds,
  onToggleFolder,
  onSelectFile,
  onStartAdding,
  onDeleteFolder,
  onDeleteFile,
}: WorkspaceFolderTreeProps) {
  const isExpanded = expandedFolderIds.has(folder.id);
  const isTarget = folder.id === targetFolderId;
  const hasChildren = folder.folders.length > 0 || folder.files.length > 0;

  return (
    <div className="tree-folder" role="treeitem" aria-expanded={isExpanded}>
      <div className={`tree-item tree-item--folder ${isTarget ? "is-target" : ""}`}>
        <button
          className="tree-item__toggle"
          type="button"
          onClick={() => onToggleFolder(folder.id)}
          aria-label={isExpanded ? `Recolher ${folder.name}` : `Expandir ${folder.name}`}
          aria-expanded={isExpanded}
        >
          {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <button
          className="tree-item__main"
          type="button"
          onClick={() => onToggleFolder(folder.id)}
          title={folder.relativePath}
        >
          <span className="tree-item__icon">
            {isExpanded ? <FolderOpen size={16} /> : <Folder size={16} />}
          </span>
          <span className="tree-item__body">
            <strong>{folder.name}</strong>
            <small>{folder.folders.length} pastas · {folder.files.length} arquivos</small>
          </span>
        </button>
        <button
          className="tree-item__action"
          type="button"
          onClick={() => onStartAdding("folder", folder.id)}
          aria-label={`Nova subpasta em ${folder.name}`}
          title={`Nova subpasta em ${folder.name}`}
        >
          <FolderPlus size={14} />
        </button>
        <button
          className="tree-item__action"
          type="button"
          onClick={() => onStartAdding("file", folder.id)}
          aria-label={`Novo arquivo em ${folder.name}`}
          title={`Novo arquivo em ${folder.name}`}
        >
          <FilePlus2 size={14} />
        </button>
        <button
          className="tree-item__action tree-item__action--delete"
          type="button"
          onClick={() => {
            const detail = hasChildren
              ? "A pasta e todo o conteúdo dela serão removidos do workspace quando você salvar."
              : "A pasta será removida do workspace quando você salvar.";
            if (window.confirm(`Excluir a pasta "${folder.name}"?\n\n${detail}`)) {
              onDeleteFolder(folder.id);
            }
          }}
          aria-label={`Excluir pasta ${folder.name}`}
          title={`Excluir pasta ${folder.name}`}
        >
          <Trash2 size={14} />
        </button>
      </div>

      {isExpanded && (
        <div className="tree-children tree-children--files" role="group">
          {folder.folders.map((childFolder) => (
            <WorkspaceFolderTree
              key={childFolder.id}
              folder={childFolder}
              activeFileId={activeFileId}
              targetFolderId={targetFolderId}
              expandedFolderIds={expandedFolderIds}
              onToggleFolder={onToggleFolder}
              onSelectFile={onSelectFile}
              onStartAdding={onStartAdding}
              onDeleteFolder={onDeleteFolder}
              onDeleteFile={onDeleteFile}
            />
          ))}
          {folder.files.map((file) => (
            <WorkspaceFileTreeItem
              key={file.id}
              file={file}
              activeFileId={activeFileId}
              onSelectFile={onSelectFile}
              onDeleteFile={onDeleteFile}
            />
          ))}
          {!hasChildren && (
            <div className="tree-empty tree-empty--folder">
              <span>Pasta vazia</span>
              <button type="button" onClick={() => onStartAdding("file", folder.id)}>
                Adicionar arquivo
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type WorkspaceFileTreeItemProps = {
  file: WorkspaceFile;
  activeFileId: string | null;
  onSelectFile: (fileId: string) => void;
  onDeleteFile: (fileId: string) => boolean;
};

function WorkspaceFileTreeItem({
  file,
  activeFileId,
  onSelectFile,
  onDeleteFile,
}: WorkspaceFileTreeItemProps) {
  return (
    <div
      className={`tree-item tree-item--file ${file.id === activeFileId ? "is-active" : ""}`}
      aria-current={file.id === activeFileId ? "page" : undefined}
      role="treeitem"
    >
      <button
        className="tree-item__main"
        type="button"
        onClick={() => onSelectFile(file.id)}
        title={file.relativePath}
      >
        <span className="tree-item__icon">
          <FileCode2 size={15} />
        </span>
        <span className="tree-item__body">
          <strong>{file.name}</strong>
          <small>{file.editable === false ? "Arquivo não editável" : "Arquivo Mermaid"}</small>
        </span>
      </button>
      <button
        className="tree-item__action tree-item__action--delete"
        type="button"
        onClick={() => {
          if (
            window.confirm(
              `Excluir o arquivo "${file.name}"?\n\nO arquivo será removido do workspace quando você salvar.`,
            )
          ) {
            onDeleteFile(file.id);
          }
        }}
        aria-label={`Excluir arquivo ${file.name}`}
        title={`Excluir arquivo ${file.name}`}
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
}

function collectFolderIds(folders: WorkspaceFolder[], target = new Set<string>()) {
  folders.forEach((folder) => {
    target.add(folder.id);
    collectFolderIds(folder.folders, target);
  });
  return target;
}

function findWorkspaceFolder(
  folders: WorkspaceFolder[],
  folderId: string | null,
): WorkspaceFolder | null {
  if (!folderId) return null;
  for (const folder of folders) {
    if (folder.id === folderId) return folder;
    const nested = findWorkspaceFolder(folder.folders, folderId);
    if (nested) return nested;
  }
  return null;
}

function isWorkspacePathWithin(parentPath: string, candidatePath: string) {
  const parent = parentPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const candidate = candidatePath.replace(/\\/g, "/").replace(/\/+$/, "");
  return candidate === parent || candidate.startsWith(`${parent}/`);
}

function countWorkspaceFolders(folders: WorkspaceFolder[]): number {
  return folders.reduce(
    (total, folder) => total + 1 + countWorkspaceFolders(folder.folders),
    0,
  );
}

function ProjectSidebar({
  workspaceName,
  files,
  folders,
  activeFileId,
  isCollapsed,
  onSelectFile,
  onCreateFolder,
  onCreateFile,
  onDeleteFolder,
  onDeleteFile,
  onToggleCollapsed,
}: ProjectSidebarProps) {
  const [isAdding, setIsAdding] = useState<"folder" | "file" | null>(null);
  const [itemName, setItemName] = useState("");
  const [error, setError] = useState("");
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(
    () => collectFolderIds(folders),
  );
  const [targetFolderId, setTargetFolderId] = useState<string | null>(null);

  const fileCount = flattenWorkspaceFiles({
    version: 3,
    files,
    folders,
    activeFileId,
  }).length;
  const folderCount = countWorkspaceFolders(folders);
  const targetFolder = findWorkspaceFolder(folders, targetFolderId);

  const selectWorkspaceRoot = () => {
    setTargetFolderId(null);
    setIsAdding(null);
    setError("");
  };

  const startAdding = (kind: "folder" | "file", parentFolderId: string | null) => {
    setTargetFolderId(parentFolderId);
    if (parentFolderId) {
      setExpandedFolderIds((current) => new Set(current).add(parentFolderId));
    }
    setIsAdding(kind);
    setItemName("");
    setError("");
  };

  const submitItem = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = itemName.trim();
    if (!name) {
      setError(`Informe um nome para ${isAdding === "folder" ? "a pasta" : "o arquivo"}.`);
      return;
    }
    if (name.length > 160 || /[\\/]/.test(name) || name === "." || name === "..") {
      setError("Use um nome simples, sem barras, com no máximo 160 caracteres.");
      return;
    }
    if (isAdding === "folder") {
      const folderId = onCreateFolder(targetFolderId, name);
      if (!folderId) return;
    }
    if (isAdding === "file" && !onCreateFile(targetFolderId, name)) return;
    setItemName("");
    setError("");
    setIsAdding(null);
  };

  const toggleFolder = (folderId: string) => {
    setTargetFolderId(folderId);
    setExpandedFolderIds((current) => {
      const next = new Set(current);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  };

  const deleteFolder = (folderId: string) => {
    const folder = findWorkspaceFolder(folders, folderId);
    if (!folder || !onDeleteFolder(folderId)) return false;

    if (
      targetFolder &&
      isWorkspacePathWithin(folder.relativePath, targetFolder.relativePath)
    ) {
      selectWorkspaceRoot();
    }
    setExpandedFolderIds((current) => {
      const next = new Set(current);
      collectFolderIds([folder]).forEach((id) => next.delete(id));
      return next;
    });
    return true;
  };

  const deleteFile = (fileId: string) => onDeleteFile(fileId);

  const selectRootFromEmptyArea = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("button, .tree-folder, .tree-item")) return;
    selectWorkspaceRoot();
  };

  return (
    <aside className={`projects-sidebar ${isCollapsed ? "is-collapsed" : ""}`}>
      <div className="projects-sidebar__header">
        <div className="projects-sidebar__brand">
          <h2 title={workspaceName}>{workspaceName}</h2>
        </div>
        <div className="projects-sidebar__header-actions">
          <button
            className="icon-button sidebar-add-button"
            type="button"
            onClick={() => startAdding("folder", targetFolderId)}
            aria-label="Nova pasta"
            title={targetFolder ? `Nova subpasta em ${targetFolder.name}` : "Nova pasta na raiz"}
          >
            <FolderPlus size={17} />
          </button>
          <button
            className="icon-button sidebar-file-button"
            type="button"
            onClick={() => startAdding("file", targetFolderId)}
            aria-label="Novo arquivo"
            title={targetFolder ? `Novo arquivo em ${targetFolder.name}` : "Novo arquivo na raiz"}
          >
            <FilePlus2 size={17} />
          </button>
          <button
            className="icon-button sidebar-toggle-button"
            type="button"
            onClick={onToggleCollapsed}
            aria-label={isCollapsed ? "Expandir Explorer" : "Recolher Explorer"}
            aria-expanded={!isCollapsed}
          >
            {isCollapsed ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}
          </button>
        </div>
      </div>

      <p className="projects-sidebar__description">
        Selecione uma pasta na árvore para definir onde novos itens serão criados.
      </p>

      <button
        className={`workspace-location ${targetFolderId === null ? "is-active" : ""}`}
        type="button"
        onClick={selectWorkspaceRoot}
        aria-pressed={targetFolderId === null}
        title="Selecionar a raiz do workspace para criar itens"
      >
        <span className="workspace-location__icon" aria-hidden="true">
          <FolderOpen size={15} />
        </span>
        <span className="workspace-location__body">
          <small>CRIAR EM</small>
          <strong>{targetFolder?.relativePath ?? "Raiz do workspace"}</strong>
        </span>
        <CheckCircle2 className="workspace-location__status" size={15} />
      </button>

      <div
        className="workspace-tree"
        role="tree"
        aria-label="Arquivos do workspace"
        onClick={selectRootFromEmptyArea}
      >
        <div className="tree-children tree-children--root" role="group">
          {folders.map((folder) => (
            <WorkspaceFolderTree
              key={folder.id}
              folder={folder}
              activeFileId={activeFileId}
              targetFolderId={targetFolderId}
              expandedFolderIds={expandedFolderIds}
              onToggleFolder={toggleFolder}
              onSelectFile={onSelectFile}
              onStartAdding={startAdding}
              onDeleteFolder={deleteFolder}
              onDeleteFile={deleteFile}
            />
          ))}
          {files.map((file) => (
            <WorkspaceFileTreeItem
              key={file.id}
              file={file}
              activeFileId={activeFileId}
              onSelectFile={onSelectFile}
              onDeleteFile={deleteFile}
            />
          ))}
          {!folders.length && !files.length && (
            <div className="tree-empty">
              <span>Esta pasta está vazia.</span>
              <button type="button" onClick={() => startAdding("folder", null)}>
                Criar primeira pasta
              </button>
              <button type="button" onClick={() => startAdding("file", null)}>
                Criar arquivo na raiz
              </button>
            </div>
          )}
        </div>
      </div>

      {isAdding && (
        <form className="project-form" onSubmit={submitItem}>
          <label htmlFor="workspace-item-name">
            {isAdding === "folder" ? "Nova pasta" : "Novo arquivo"} em{" "}
            <strong>{targetFolder?.relativePath ?? "raiz do workspace"}</strong>
          </label>
          <input
            id="workspace-item-name"
            value={itemName}
            onChange={(event) => {
              setItemName(event.target.value);
              if (error) setError("");
            }}
            placeholder={isAdding === "folder" ? "Ex.: Atendimento" : "Ex.: fluxo-de-aprovacao"}
            autoFocus
          />
          {error && <span className="project-form__error">{error}</span>}
          <div className="project-form__actions">
            <button className="toolbar-button is-active" type="submit">
              <Plus size={14} /> Criar
            </button>
            <button
              className="toolbar-button"
              type="button"
              onClick={() => {
                setItemName("");
                setError("");
                setIsAdding(null);
              }}
            >
              Cancelar
            </button>
          </div>
        </form>
      )}

      <div className="projects-sidebar__footer">
        <span>{folderCount} pasta(s) · {fileCount} arquivo(s)</span>
        <span className="projects-sidebar__footer-name" title={workspaceName}>
          {workspaceName}
        </span>
      </div>
    </aside>
  );
}

type MermaidEditorProps = {
  project: FlowProject;
  onCancel: () => void;
  onSave: (source: string) => string | null;
};

function MermaidEditor({ project, onCancel, onSave }: MermaidEditorProps) {
  const [draft, setDraft] = useState(project.mermaidSource);
  const [error, setError] = useState("");

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const saveError = onSave(draft);
    if (saveError) setError(saveError);
  };

  return (
    <div className="editor-backdrop" role="presentation">
      <form className="mermaid-editor" onSubmit={submit}>
        <div className="mermaid-editor__header">
          <div>
            <span className="topbar__eyebrow">FLOWCHART MERMAID</span>
            <h2>Editar {project.name}</h2>
          </div>
          <button
            className="icon-button icon-button--large"
            type="button"
            onClick={onCancel}
            aria-label="Fechar editor"
          >
            <X size={18} />
          </button>
        </div>

        <p className="mermaid-editor__help">
          Cole um flowchart Mermaid completo. São aceitos formas, HTML/Markdown
          seguro nos rótulos, subgraphs, classes, estilos, direções, conexões
          encadeadas e telemetria <code>{"-.->"}</code>.
        </p>
        <textarea
          aria-label="Código Mermaid do gráfico"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            if (error) setError("");
          }}
          placeholder={
            "flowchart TD\n  START([Início]) --> FP01[FP-01: Primeira etapa]\n  FP01 --> GD01{GD-01: Está correto?}\n  GD01 -->|Sim| END([Fim])\n  GD01 -->|Não| ER01[ER-01: Corrigir]"
          }
          spellCheck={false}
          autoFocus
        />
        {error && (
          <div className="mermaid-editor__error" role="alert">
            {error}
          </div>
        )}
        <div className="mermaid-editor__actions">
          <button className="toolbar-button" type="button" onClick={onCancel}>
            Cancelar
          </button>
          <button className="toolbar-button is-active" type="submit">
            <Save size={15} /> Validar e salvar
          </button>
        </div>
      </form>
    </div>
  );
}

function fileNameFromPath(filePath: string | null) {
  if (!filePath) return "Workspace não selecionado";
  return filePath.split(/[\\/]/).filter(Boolean).pop() ?? filePath;
}

type PendingWorkspaceAction = "new" | "open";

type WorkspaceMessageTone = "info" | "success" | "error";

function getDesktopApi() {
  const desktop = window.desktop;
  if (
    !desktop ||
    typeof desktop.selectWorkspaceFolder !== "function" ||
    typeof desktop.saveWorkspaceFolder !== "function" ||
    typeof desktop.exportMermaid !== "function"
  ) {
    return null;
  }
  return desktop;
}

const STARTUP_LOADING_DURATION_MS = 2000;

type AppScreen = "loading" | "dashboard" | "workspace";
type Theme = "dark" | "light";

const THEME_STORAGE_KEY = "decision-tree-theme";

function getInitialTheme(): Theme {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === "light"
      ? "light"
      : "dark";
  } catch {
    return "dark";
  }
}

type ThemeToggleProps = {
  theme: Theme;
  onToggle: () => void;
};

function ThemeToggle({ theme, onToggle }: ThemeToggleProps) {
  const isDark = theme === "dark";
  const targetLabel = isDark ? "Ativar modo claro" : "Ativar modo escuro";

  return (
    <button
      className="theme-toggle"
      type="button"
      onClick={onToggle}
      aria-label={targetLabel}
      aria-pressed={!isDark}
      title={targetLabel}
    >
      {isDark ? <Sun size={15} /> : <Moon size={15} />}
      <span>{isDark ? "Claro" : "Escuro"}</span>
    </button>
  );
}

type WorkspaceLaunch = {
  workspace: WorkspaceState;
  folderPath: string;
};

function updateWorkspaceFolderTree(
  folders: WorkspaceFolder[],
  folderId: string,
  update: (folder: WorkspaceFolder) => WorkspaceFolder,
): WorkspaceFolder[] {
  return folders.map((folder) => {
    if (folder.id === folderId) return update(folder);
    return {
      ...folder,
      folders: updateWorkspaceFolderTree(folder.folders, folderId, update),
    };
  });
}

function updateWorkspaceFileTree(
  folders: WorkspaceFolder[],
  fileId: string,
  update: (file: WorkspaceFile) => WorkspaceFile,
): WorkspaceFolder[] {
  return folders.map((folder) => ({
    ...folder,
    files: folder.files.map((file) =>
      file.id === fileId ? update(file) : file,
    ),
    folders: updateWorkspaceFileTree(folder.folders, fileId, update),
  }));
}

function removeWorkspaceFolderTree(
  folders: WorkspaceFolder[],
  folderId: string,
): { folders: WorkspaceFolder[]; removedFolder: WorkspaceFolder | null } {
  let removedFolder: WorkspaceFolder | null = null;
  const nextFolders: WorkspaceFolder[] = [];

  folders.forEach((folder) => {
    if (folder.id === folderId) {
      removedFolder = folder;
      return;
    }
    const nested = removeWorkspaceFolderTree(folder.folders, folderId);
    if (nested.removedFolder) removedFolder = nested.removedFolder;
    nextFolders.push({ ...folder, folders: nested.folders });
  });

  return { folders: nextFolders, removedFolder };
}

function removeWorkspaceFileTree(
  folders: WorkspaceFolder[],
  fileId: string,
): { folders: WorkspaceFolder[]; removedFile: WorkspaceFile | null } {
  let removedFile: WorkspaceFile | null = null;
  const nextFolders = folders.map((folder) => {
    const file = folder.files.find((candidate) => candidate.id === fileId);
    if (file) removedFile = file;
    const nested = removeWorkspaceFileTree(folder.folders, fileId);
    if (nested.removedFile) removedFile = nested.removedFile;
    return {
      ...folder,
      files: folder.files.filter((candidate) => candidate.id !== fileId),
      folders: nested.folders,
    };
  });

  return { folders: nextFolders, removedFile };
}

function addDeletedWorkspacePath(
  currentPaths: string[],
  relativePath: string,
) {
  if (currentPaths.some((path) => isWorkspacePathWithin(path, relativePath))) {
    return currentPaths;
  }
  return [
    ...currentPaths.filter((path) => !isWorkspacePathWithin(relativePath, path)),
    relativePath,
  ];
}

function collectWorkspaceDirectories(folders: WorkspaceFolder[]): string[] {
  return folders.flatMap((folder) => [
    folder.relativePath,
    ...collectWorkspaceDirectories(folder.folders),
  ]);
}

function workspaceHasChild(
  workspace: WorkspaceState,
  parentFolderId: string | null,
  name: string,
) {
  const parent = parentFolderId
    ? findWorkspaceFolder(workspace.folders, parentFolderId)
    : null;
  const files = parent ? parent.files : workspace.files;
  const folders = parent ? parent.folders : workspace.folders;
  return (
    files.some((file) => file.name.toLowerCase() === name.toLowerCase()) ||
    folders.some((folder) => folder.name.toLowerCase() === name.toLowerCase())
  );
}

function fileNameWithMermaidExtension(name: string) {
  return /\.(?:mmd|mermaid)$/i.test(name) ? name : `${name}.mmd`;
}

function parseGraphSafely(source: string): FlowGraph {
  try {
    return parseFlowchart(source);
  } catch {
    return { nodes: [], edges: [] };
  }
}

function StartupLoading() {
  return (
    <main className="startup-screen" aria-busy="true" aria-live="polite">
      <div className="startup-screen__content">
        <div className="startup-screen__mark" aria-hidden="true">
          <GitBranch size={30} strokeWidth={2.2} />
        </div>
        <span className="startup-screen__eyebrow">DECISION TREE</span>
        <h1>Preparando seu workspace</h1>
        <p>Carregando seus fluxos e ferramentas de visualização.</p>
        <div className="startup-screen__progress" aria-hidden="true">
          <span />
        </div>
        <div className="startup-screen__status">
          <LoaderCircle className="is-spinning" size={15} />
          <span>Inicializando aplicação...</span>
        </div>
      </div>
    </main>
  );
}

type DashboardProps = {
  onUseWorkspace: (launch: WorkspaceLaunch) => void;
};

function Dashboard({
  onUseWorkspace,
}: DashboardProps) {
  const [isOpening, setIsOpening] = useState(false);
  const [error, setError] = useState("");

  const selectWorkspaceFolder = async (mode: "new" | "open") => {
    if (isOpening) return;

    const desktop = getDesktopApi();
    if (!desktop) {
      setError(
        "Abra esta aplicação pelo Electron para selecionar uma pasta de workspace.",
      );
      return;
    }

    setError("");
    setIsOpening(true);
    try {
      const result = await desktop.selectWorkspaceFolder(mode);
      if (result.canceled) return;

      onUseWorkspace({
        workspace: result.workspace,
        folderPath: result.folderPath,
      });
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Não foi possível selecionar a pasta do workspace.",
      );
    } finally {
      setIsOpening(false);
    }
  };

  return (
    <main className="dashboard" aria-labelledby="dashboard-title">
      <div className="dashboard__glow dashboard__glow--primary" />
      <div className="dashboard__glow dashboard__glow--secondary" />
      <div className="dashboard__content">
        <header className="dashboard__header">
          <div className="dashboard__mark" aria-hidden="true">
            <GitBranch size={28} strokeWidth={2.2} />
          </div>
          <div>
            <span className="dashboard__eyebrow">DECISION TREE / DASHBOARD</span>
            <h1 id="dashboard-title">Como você quer começar?</h1>
            <p>
              Selecione uma pasta para ser a área de trabalho e organize seus
              fluxos dentro dela.
            </p>
          </div>
        </header>

        <div className="dashboard__cards">
          <button
            className="dashboard-card dashboard-card--primary"
            type="button"
            onClick={() => void selectWorkspaceFolder("new")}
            disabled={isOpening}
          >
            <span className="dashboard-card__icon" aria-hidden="true">
              <FolderPlus size={23} />
            </span>
            <span className="dashboard-card__body">
              <strong>Selecionar pasta</strong>
              <span>Escolha a pasta central do novo workspace.</span>
            </span>
            <ArrowRight className="dashboard-card__arrow" size={19} />
          </button>

          <button
            className="dashboard-card"
            type="button"
            onClick={() => void selectWorkspaceFolder("open")}
            disabled={isOpening}
            aria-busy={isOpening}
          >
            <span className="dashboard-card__icon" aria-hidden="true">
              {isOpening ? (
                <LoaderCircle className="is-spinning" size={23} />
              ) : (
                <FolderOpen size={23} />
              )}
            </span>
            <span className="dashboard-card__body">
              <strong>Abrir workspace existente</strong>
              <span>Selecione uma pasta já organizada com seus fluxos.</span>
            </span>
            <ArrowRight className="dashboard-card__arrow" size={19} />
          </button>
        </div>

        {error && (
          <div className="dashboard__error" role="alert">
            <AlertTriangle size={15} />
            <span>{error}</span>
          </div>
        )}

        <p className="dashboard__hint">
          A pasta selecionada permanece no seu computador e sob seu controle.
        </p>
      </div>
    </main>
  );
}

type DiscardChangesModalProps = {
  action: PendingWorkspaceAction;
  onConfirm: () => void;
  onCancel: () => void;
};

function DiscardChangesModal({
  action,
  onConfirm,
  onCancel,
}: DiscardChangesModalProps) {
  const operation = action === "open" ? "abrir outro workspace" : "criar um novo workspace";

  return (
    <div className="confirm-backdrop" role="presentation">
      <section
        className="confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="discard-changes-title"
      >
        <div className="confirm-dialog__icon" aria-hidden="true">
          <AlertTriangle size={21} />
        </div>
        <div>
          <span className="topbar__eyebrow">ALTERAÇÕES PENDENTES</span>
          <h2 id="discard-changes-title">Descartar alterações?</h2>
          <p>
            Existem alterações não salvas. Se você continuar para {operation},
            elas serão perdidas.
          </p>
        </div>
        <div className="confirm-dialog__actions">
          <button className="toolbar-button" type="button" onClick={onCancel}>
            Cancelar
          </button>
          <button
            className="toolbar-button toolbar-button--danger"
            type="button"
            onClick={onConfirm}
          >
            Descartar alterações
          </button>
        </div>
      </section>
    </div>
  );
}

type CloseDecision = "save" | "discard" | "cancel";

type CloseRequestModalProps = {
  isDirty: boolean;
  isBusy: boolean;
  isSaving: boolean;
  error: string;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
  onRetry: () => void;
};

function CloseRequestModal({
  isDirty,
  isBusy,
  isSaving,
  error,
  onSave,
  onDiscard,
  onCancel,
  onRetry,
}: CloseRequestModalProps) {
  const primaryLabel = isDirty ? "Salvar e fechar" : "Fechar aplicação";

  return (
    <div className="confirm-backdrop" role="presentation">
      <section
        className="confirm-dialog close-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-dialog-title"
        aria-describedby="close-dialog-description"
      >
        <div className="confirm-dialog__icon" aria-hidden="true">
          {isSaving ? (
            <LoaderCircle className="is-spinning" size={21} />
          ) : (
            <AlertTriangle size={21} />
          )}
        </div>
        <div>
          <span className="topbar__eyebrow">FECHAMENTO DA APLICAÇÃO</span>
          <h2 id="close-dialog-title">
            {isDirty ? "Salvar alterações antes de sair?" : "Fechar aplicação?"}
          </h2>
          <p id="close-dialog-description">
            {isBusy
              ? "Uma operação de arquivo está em andamento. Aguarde antes de decidir o fechamento."
              : isDirty
                ? "Há alterações não salvas neste workspace."
                : "Não há alterações pendentes neste workspace."}
          </p>
          {error && (
            <div className="close-dialog__error" role="alert">
              <AlertTriangle size={14} />
              <span>{error}</span>
            </div>
          )}
          {error && !isBusy && isDirty && (
            <button
              className="workspace-message__retry close-dialog__retry"
              type="button"
              onClick={onRetry}
            >
              <RefreshCw size={13} /> Tentar salvar novamente
            </button>
          )}
        </div>
        <div className="confirm-dialog__actions">
          <button
            className="toolbar-button"
            type="button"
            onClick={onCancel}
            disabled={isSaving}
          >
            Cancelar
          </button>
          {isDirty && (
            <button
              className="toolbar-button toolbar-button--danger"
              type="button"
              onClick={onDiscard}
              disabled={isBusy}
            >
              Descartar
            </button>
          )}
          <button
            className="toolbar-button is-active"
            type="button"
            onClick={isDirty ? onSave : onDiscard}
            disabled={isBusy}
            aria-busy={isSaving}
          >
            {isSaving ? (
              <LoaderCircle className="is-spinning" size={15} />
            ) : isDirty ? (
              <Save size={15} />
            ) : (
              <CheckCircle2 size={15} />
            )}{" "}
            {isSaving ? "Salvando..." : primaryLabel}
          </button>
        </div>
      </section>
    </div>
  );
}

type FlowCanvasProps = {
  launch: WorkspaceLaunch;
  theme: Theme;
};

function FlowCanvas({ launch, theme }: FlowCanvasProps) {
  const appShellRef = useRef<HTMLDivElement>(null);
  const [workspace, setWorkspace] = useState<WorkspaceState>(
    () => launch.workspace,
  );
  const [workspaceFolderPath, setWorkspaceFolderPath] = useState<string>(
    () => launch.folderPath,
  );
  const [deletedWorkspacePaths, setDeletedWorkspacePaths] = useState<string[]>(
    [],
  );
  const [isDirty, setIsDirty] = useState(false);
  const [workspaceMessage, setWorkspaceMessage] = useState("");
  const [workspaceMessageTone, setWorkspaceMessageTone] =
    useState<WorkspaceMessageTone>("info");
  const [pendingWorkspaceAction, setPendingWorkspaceAction] =
    useState<PendingWorkspaceAction | null>(null);
  const [workspaceOperation, setWorkspaceOperation] = useState<
    "opening" | "saving" | "exporting" | "saving-before-close" | null
  >(null);
  const [retryOperation, setRetryOperation] = useState<
    "open" | "save" | "export" | null
  >(null);
  const [isCloseDialogOpen, setIsCloseDialogOpen] = useState(false);
  const [closeDialogError, setCloseDialogError] = useState("");
  const workspaceRevisionRef = useRef(0);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [direction, setDirection] = useState<FlowDirection>("TB");
  const [showTelemetry, setShowTelemetry] = useState(true);
  const [selectedRoute, setSelectedRoute] = useState<FlowRouteId>("all");
  const [highlightMode, setHighlightMode] = useState<HighlightMode | null>(
    null,
  );
  const [search, setSearch] = useState("");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [isProjectsCollapsed, setIsProjectsCollapsed] = useState(false);
  const [isToolbarCollapsed, setIsToolbarCollapsed] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isProjectsVisible, setIsProjectsVisible] = useState(true);
  const [isToolbarVisible, setIsToolbarVisible] = useState(true);
  const isWorkspaceBusy = workspaceOperation !== null;

  const workspaceFiles = useMemo(
    () => flattenWorkspaceFiles(workspace),
    [workspace],
  );
  const activeProject = useMemo(
    () =>
      workspaceFiles.find((file) => file.id === workspace.activeFileId) ?? null,
    [workspace.activeFileId, workspaceFiles],
  );
  const activeGraph = useMemo(
    () => parseGraphSafely(activeProject?.mermaidSource ?? ""),
    [activeProject],
  );

  const showWorkspaceMessage = useCallback(
    (message: string, tone: WorkspaceMessageTone = "info") => {
      setWorkspaceMessage(message);
      setWorkspaceMessageTone(tone);
    },
    [],
  );

  const clearWorkspaceMessage = useCallback(() => {
    setWorkspaceMessage("");
    setWorkspaceMessageTone("info");
    setRetryOperation(null);
  }, []);

  const markWorkspacePathDeleted = useCallback((relativePath: string) => {
    setDeletedWorkspacePaths((currentPaths) =>
      addDeletedWorkspacePath(currentPaths, relativePath),
    );
  }, []);

  const resetGraphControls = useCallback(() => {
    setSelectedRoute("all");
    setHighlightMode(null);
    setSearch("");
    setSelectedNodeId(null);
    setShowTelemetry(true);
  }, []);

  useEffect(() => {
    const syncFullscreenState = () => {
      const nextIsFullscreen = document.fullscreenElement === appShellRef.current;
      setIsFullscreen(nextIsFullscreen);
      if (!nextIsFullscreen) {
        setIsProjectsVisible(true);
        setIsToolbarVisible(true);
      }
    };

    document.addEventListener("fullscreenchange", syncFullscreenState);
    syncFullscreenState();
    return () =>
      document.removeEventListener("fullscreenchange", syncFullscreenState);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const shell = appShellRef.current;
    if (!shell) return;

    if (isFullscreen) {
      if (
        typeof shell.requestFullscreen === "function" &&
        typeof document.exitFullscreen === "function"
      ) {
        try {
          await document.exitFullscreen();
        } catch {
          showWorkspaceMessage(
            "Não foi possível sair da tela cheia.",
            "error",
          );
        }
      }
      setIsFullscreen(false);
      setIsProjectsVisible(true);
      setIsToolbarVisible(true);
      return;
    }

    if (typeof shell.requestFullscreen !== "function") {
      setIsFullscreen(true);
      return;
    }

    try {
      await shell.requestFullscreen();
      setIsFullscreen(true);
    } catch {
      showWorkspaceMessage(
        "Não foi possível ativar a tela cheia neste navegador.",
        "error",
      );
    }
  }, [isFullscreen, showWorkspaceMessage]);

  const commitWorkspace = useCallback(
    (next: WorkspaceState) => {
      if (workspaceOperation) {
        showWorkspaceMessage(
          "Aguarde a operação de arquivo terminar antes de alterar o workspace.",
          "info",
        );
        return false;
      }
      workspaceRevisionRef.current += 1;
      setWorkspace(next);
      setIsDirty(true);
      clearWorkspaceMessage();
      return true;
    },
    [
      clearWorkspaceMessage,
      showWorkspaceMessage,
      workspaceOperation,
    ],
  );

  const selectFile = useCallback(
    (fileId: string) => {
      const file = workspaceFiles.find((item) => item.id === fileId);
      if (!file) return;
      if (!commitWorkspace({ ...workspace, activeFileId: fileId }))
        return;
      setDirection(parseGraphSafely(file.mermaidSource).direction ?? "TB");
      resetGraphControls();
    },
    [commitWorkspace, resetGraphControls, workspace, workspaceFiles],
  );

  const createFolder = useCallback(
    (parentFolderId: string | null, name: string) => {
      if (workspaceHasChild(workspace, parentFolderId, name)) {
        showWorkspaceMessage(
          `Já existe um item chamado "${name}" nessa pasta.`,
          "error",
        );
        return null;
      }
      const folderId = `folder-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const parentFolder = parentFolderId
        ? findWorkspaceFolder(workspace.folders, parentFolderId)
        : null;
      if (parentFolderId && !parentFolder) return null;
      const relativePath = parentFolder
        ? `${parentFolder.relativePath}/${name.trim()}`
        : name.trim();
      const folder = createWorkspaceFolder(folderId, name, relativePath);
      const next = {
        ...workspace,
        folders: parentFolderId
          ? updateWorkspaceFolderTree(workspace.folders, parentFolderId, (parent) => ({
              ...parent,
              folders: [...parent.folders, folder],
            }))
          : [...workspace.folders, folder],
      };
      if (!commitWorkspace(next)) return null;
      showWorkspaceMessage(`Pasta criada: ${relativePath}.`, "success");
      return folderId;
    },
    [commitWorkspace, showWorkspaceMessage, workspace],
  );

  const createFile = useCallback(
    (parentFolderId: string | null, name: string) => {
      const fileName = fileNameWithMermaidExtension(name.trim());
      if (workspaceHasChild(workspace, parentFolderId, fileName)) {
        showWorkspaceMessage(
          `Já existe um item chamado "${fileName}" nessa pasta.`,
          "error",
        );
        return false;
      }
      const fileId = `file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const parentFolder = parentFolderId
        ? findWorkspaceFolder(workspace.folders, parentFolderId)
        : null;
      if (parentFolderId && !parentFolder) return false;
      const relativePath = parentFolder
        ? `${parentFolder.relativePath}/${fileName}`
        : fileName;
      const file = createWorkspaceFile(fileId, fileName, relativePath);
      const next = {
        ...workspace,
        files: parentFolderId
          ? workspace.files
          : [...workspace.files, file],
        folders: parentFolderId
          ? updateWorkspaceFolderTree(workspace.folders, parentFolderId, (parent) => ({
              ...parent,
              files: [...parent.files, file],
            }))
          : workspace.folders,
        activeFileId: fileId,
      };
      if (!commitWorkspace(next)) return false;
      setDirection("TB");
      resetGraphControls();
      setIsEditorOpen(true);
      return true;
    },
    [
      commitWorkspace,
      resetGraphControls,
      showWorkspaceMessage,
      workspace,
    ],
  );

  const deleteFolder = useCallback(
    (folderId: string) => {
      const result = removeWorkspaceFolderTree(workspace.folders, folderId);
      if (!result.removedFolder) return false;

      const removedFiles = flattenWorkspaceFiles({
        version: 3,
        files: [],
        folders: [result.removedFolder],
        activeFileId: null,
      });
      const activeWasDeleted = removedFiles.some(
        (file) => file.id === workspace.activeFileId,
      );
      const nextFolders = result.folders;
      const nextFiles = flattenWorkspaceFiles({
        ...workspace,
        folders: nextFolders,
      });
      const next = {
        ...workspace,
        folders: nextFolders,
        activeFileId: activeWasDeleted
          ? nextFiles[0]?.id ?? null
          : workspace.activeFileId,
      };
      if (!commitWorkspace(next)) return false;

      markWorkspacePathDeleted(result.removedFolder.relativePath);
      if (activeWasDeleted) {
        setIsEditorOpen(false);
        setDirection(
          parseGraphSafely(nextFiles[0]?.mermaidSource ?? "").direction ??
            "TB",
        );
        resetGraphControls();
      }
      showWorkspaceMessage(
        `Pasta removida: ${result.removedFolder.relativePath}. Salve o workspace para aplicar a exclusão no disco.`,
        "success",
      );
      return true;
    },
    [
      commitWorkspace,
      markWorkspacePathDeleted,
      resetGraphControls,
      showWorkspaceMessage,
      workspace,
    ],
  );

  const deleteFile = useCallback(
    (fileId: string) => {
      const rootFile = workspace.files.find((file) => file.id === fileId) ?? null;
      const nestedResult = removeWorkspaceFileTree(workspace.folders, fileId);
      const removedFile = rootFile ?? nestedResult.removedFile;
      if (!removedFile) return false;

      const nextFiles = rootFile
        ? workspace.files.filter((file) => file.id !== fileId)
        : workspace.files;
      const nextWorkspaceFiles = flattenWorkspaceFiles({
        ...workspace,
        files: nextFiles,
        folders: nestedResult.folders,
      });
      const next = {
        ...workspace,
        files: nextFiles,
        folders: nestedResult.folders,
        activeFileId:
          workspace.activeFileId === fileId
            ? nextWorkspaceFiles[0]?.id ?? null
            : workspace.activeFileId,
      };
      if (!commitWorkspace(next)) return false;

      markWorkspacePathDeleted(removedFile.relativePath);
      if (workspace.activeFileId === fileId) {
        setIsEditorOpen(false);
        setDirection(
          parseGraphSafely(nextWorkspaceFiles[0]?.mermaidSource ?? "").direction ??
            "TB",
        );
        resetGraphControls();
      }
      showWorkspaceMessage(
        `Arquivo removido: ${removedFile.relativePath}. Salve o workspace para aplicar a exclusão no disco.`,
        "success",
      );
      return true;
    },
    [
      commitWorkspace,
      markWorkspacePathDeleted,
      resetGraphControls,
      showWorkspaceMessage,
      workspace,
    ],
  );

  const saveMermaidSource = useCallback(
    (source: string) => {
      if (!activeProject) return "Nenhum arquivo ativo foi encontrado.";
      if (!source.trim()) return "Informe um Mermaid antes de salvar.";
      let parsedGraph: FlowGraph;
      try {
        parsedGraph = parseFlowchart(source);
      } catch (error) {
        return error instanceof Error
          ? error.message
          : "O Mermaid informado é inválido.";
      }

      const next = {
        ...workspace,
        files: workspace.files.map((file) =>
          file.id === activeProject.id
            ? { ...file, mermaidSource: source, editable: true }
            : file,
        ),
        folders: updateWorkspaceFileTree(
          workspace.folders,
          activeProject.id,
          (file) => ({ ...file, mermaidSource: source, editable: true }),
        ),
      };
      if (!commitWorkspace(next))
        return "Não foi possível persistir o gráfico no navegador.";
      setDirection(parsedGraph.direction ?? "TB");
      resetGraphControls();
      setIsEditorOpen(false);
      return null;
    },
    [activeProject, commitWorkspace, resetGraphControls, workspace],
  );

  const openWorkspaceFolder = useCallback(
    async (mode: "new" | "open", skipDirtyGuard = false) => {
      if (workspaceOperation) {
        showWorkspaceMessage(
          "Aguarde a operação de arquivo terminar antes de abrir outro workspace.",
          "info",
        );
        return false;
      }
      const desktop = getDesktopApi();
      if (!desktop) {
        showWorkspaceMessage(
          "Abra esta aplicação pelo Electron para acessar arquivos.",
          "error",
        );
        return false;
      }
      if (!skipDirtyGuard && isDirty) {
        setPendingWorkspaceAction(mode === "new" ? "new" : "open");
        return false;
      }

      setRetryOperation(null);
      setWorkspaceMessage("");
      setWorkspaceMessageTone("info");
      setWorkspaceOperation("opening");
      try {
        const result = await desktop.selectWorkspaceFolder(mode);
        if (result.canceled) {
          showWorkspaceMessage("Abertura cancelada.", "info");
          return false;
        }

        const next = result.workspace;
        workspaceRevisionRef.current += 1;
        setWorkspace(next);
        setWorkspaceFolderPath(result.folderPath);
        setDeletedWorkspacePaths([]);
        setIsDirty(false);
        const nextActiveFile = flattenWorkspaceFiles(next).find(
          (file) => file.id === next.activeFileId,
        );
        setDirection(
          parseGraphSafely(nextActiveFile?.mermaidSource ?? "").direction ??
            "TB",
        );
        setIsEditorOpen(false);
        showWorkspaceMessage(
          `Workspace selecionado: ${fileNameFromPath(result.folderPath)}.`,
          "success",
        );
        resetGraphControls();
        return true;
      } catch (error) {
        setRetryOperation("open");
        showWorkspaceMessage(
          error instanceof Error
            ? error.message
            : "Não foi possível abrir o workspace.",
          "error",
        );
        return false;
      } finally {
        setWorkspaceOperation(null);
      }
    },
    [
      isDirty,
      resetGraphControls,
      showWorkspaceMessage,
      workspaceOperation,
    ],
  );

  const createNewWorkspace = useCallback(() => {
    void openWorkspaceFolder("new");
  }, [openWorkspaceFolder]);

  const openWorkspaceFromFolder = useCallback(() => {
    void openWorkspaceFolder("open");
  }, [openWorkspaceFolder]);

  const confirmDiscardChanges = useCallback(() => {
    const action = pendingWorkspaceAction;
    setPendingWorkspaceAction(null);
    if (action === "new") void openWorkspaceFolder("new", true);
    if (action === "open") void openWorkspaceFolder("open", true);
  }, [openWorkspaceFolder, pendingWorkspaceAction]);

  const cancelDiscardChanges = useCallback(() => {
    setPendingWorkspaceAction(null);
    showWorkspaceMessage("Operação cancelada; suas alterações foram preservadas.");
  }, [showWorkspaceMessage]);

  const saveWorkspaceToFolder = useCallback(async (forClose = false) => {
    if (workspaceOperation) {
      const message =
        "Aguarde a operação de arquivo terminar antes de salvar.";
      if (forClose) setCloseDialogError(message);
      else showWorkspaceMessage(message, "info");
      return false;
    }
    const desktop = getDesktopApi();
    if (!desktop) {
      const message =
        "Abra esta aplicação pelo Electron para acessar arquivos.";
      if (forClose) setCloseDialogError(message);
      else showWorkspaceMessage(message, "error");
      return false;
    }

    const revisionAtStart = workspaceRevisionRef.current;
    const deletedPathsAtStart = [...deletedWorkspacePaths];
    setRetryOperation(null);
    setWorkspaceMessage("");
    setWorkspaceMessageTone("info");
    if (forClose) setCloseDialogError("");
    setWorkspaceOperation(forClose ? "saving-before-close" : "saving");
    try {
      const result = await desktop.saveWorkspaceFolder({
        folderPath: workspaceFolderPath,
        directories: collectWorkspaceDirectories(workspace.folders),
        deletions: deletedPathsAtStart,
        files: flattenWorkspaceFiles(workspace)
          .filter((file) => file.editable !== false)
          .map((file) => ({
            relativePath: file.relativePath,
            content: file.mermaidSource,
          })),
      });
      if (result.canceled) {
        if (forClose) {
          setCloseDialogError(
            "Salvamento cancelado. Escolha um caminho para continuar fechando.",
          );
        } else {
          showWorkspaceMessage("Salvamento cancelado.", "info");
        }
        return false;
      }

      setWorkspaceFolderPath(result.folderPath);
      setDeletedWorkspacePaths((currentPaths) =>
        currentPaths.filter((path) => !deletedPathsAtStart.includes(path)),
      );
      const changedDuringSave =
        workspaceRevisionRef.current !== revisionAtStart;
      setIsDirty(changedDuringSave);
      if (changedDuringSave && forClose) {
        setCloseDialogError(
          "O workspace mudou durante o salvamento. Salve novamente antes de fechar.",
        );
        return false;
      }

      showWorkspaceMessage(
        changedDuringSave
          ? "O arquivo foi salvo, mas existem novas alterações pendentes."
          : "Workspace salvo: " + fileNameFromPath(result.folderPath) + ".",
        "success",
      );
      if (forClose) {
        if (typeof desktop.confirmClose !== "function") {
          setCloseDialogError(
            "A ponte de fechamento não está disponível. A janela foi mantida aberta.",
          );
          return false;
        }
        try {
          await desktop.confirmClose("save");
          setIsCloseDialogOpen(false);
          return true;
        } catch (error) {
          setCloseDialogError(
            error instanceof Error
              ? error.message
              : "Não foi possível confirmar o fechamento.",
          );
          return false;
        }
      }
      return true;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Não foi possível salvar o workspace.";
      if (forClose) {
        setCloseDialogError(message);
      } else {
        setRetryOperation("save");
        showWorkspaceMessage(message, "error");
      }
      return false;
    } finally {
      setWorkspaceOperation(null);
    }
  }, [
    showWorkspaceMessage,
    deletedWorkspacePaths,
    workspace,
    workspaceFolderPath,
    workspaceOperation,
  ]);

  const exportActiveMermaid = useCallback(async () => {
    if (workspaceOperation) {
      showWorkspaceMessage(
        "Aguarde a operação de arquivo terminar antes de exportar.",
        "info",
      );
      return false;
    }
    const desktop = getDesktopApi();
    if (!desktop) {
      showWorkspaceMessage(
        "Abra esta aplicação pelo Electron para acessar arquivos.",
        "error",
      );
      return false;
    }

    if (!activeProject) {
      showWorkspaceMessage(
        "Crie uma pasta e selecione um arquivo antes de exportar.",
        "error",
      );
      return false;
    }
    if (!activeProject.mermaidSource.trim()) {
      showWorkspaceMessage("Informe um Mermaid antes de exportar.", "error");
      return false;
    }

    try {
      parseFlowchart(activeProject.mermaidSource);
    } catch (error) {
      showWorkspaceMessage(
        error instanceof Error
          ? error.message
          : "O Mermaid ativo é inválido e não pode ser exportado.",
        "error",
      );
      return false;
    }

    setRetryOperation(null);
    setWorkspaceMessage("");
    setWorkspaceMessageTone("info");
    setWorkspaceOperation("exporting");
    try {
      const result = await desktop.exportMermaid({
        content: activeProject.mermaidSource,
        defaultName: activeProject.name + ".mmd",
      });
      if (result.canceled) {
        showWorkspaceMessage("Exportação cancelada.", "info");
        return false;
      }
      showWorkspaceMessage(
        "Mermaid exportado: " + fileNameFromPath(result.filePath) + ".",
        "success",
      );
      return true;
    } catch (error) {
      setRetryOperation("export");
      showWorkspaceMessage(
        error instanceof Error
          ? error.message
          : "Não foi possível exportar o Mermaid.",
        "error",
      );
      return false;
    } finally {
      setWorkspaceOperation(null);
    }
  }, [activeProject, showWorkspaceMessage, workspaceOperation]);

  const retryWorkspaceOperation = useCallback(() => {
    const operation = retryOperation;
    if (!operation || workspaceOperation) return;
    setRetryOperation(null);
    if (operation === "open") void openWorkspaceFromFolder();
    if (operation === "save") void saveWorkspaceToFolder();
    if (operation === "export") void exportActiveMermaid();
  }, [
    exportActiveMermaid,
    openWorkspaceFromFolder,
    retryOperation,
    saveWorkspaceToFolder,
    workspaceOperation,
  ]);

  const confirmNativeClose = useCallback(
    async (decision: CloseDecision) => {
      const desktop = window.desktop;
      if (!desktop || typeof desktop.confirmClose !== "function") {
        setCloseDialogError(
          "A ponte de fechamento não está disponível. A janela foi mantida aberta.",
        );
        return false;
      }
      try {
        await desktop.confirmClose(decision);
        if (decision === "cancel") {
          setCloseDialogError("");
          setIsCloseDialogOpen(false);
        }
        return true;
      } catch (error) {
        setCloseDialogError(
          error instanceof Error
            ? error.message
            : "Não foi possível concluir a decisão de fechamento.",
        );
        return false;
      }
    },
    [],
  );

  const discardAndClose = useCallback(async () => {
    if (workspaceOperation) return;
    const confirmed = await confirmNativeClose("discard");
    if (confirmed) setIsCloseDialogOpen(false);
  }, [confirmNativeClose, workspaceOperation]);

  const cancelClose = useCallback(async () => {
    await confirmNativeClose("cancel");
  }, [confirmNativeClose]);

  const saveAndClose = useCallback(() => {
    void saveWorkspaceToFolder(true);
  }, [saveWorkspaceToFolder]);

  const retryCloseSave = useCallback(() => {
    void saveWorkspaceToFolder(true);
  }, [saveWorkspaceToFolder]);

  useEffect(() => {
    const desktop = window.desktop;
    if (!desktop || typeof desktop.onCloseRequested !== "function") return;
    return desktop.onCloseRequested(() => {
      setCloseDialogError("");
      setIsCloseDialogOpen(true);
    });
  }, []);

  useEffect(() => {
    const fileName = fileNameFromPath(workspaceFolderPath);
    document.title =
      (isDirty ? "● " : "") + fileName + " — Decision Tree";
  }, [isDirty, workspaceFolderPath]);

  useEffect(() => {
    const handleKeyboardShortcut = (event: KeyboardEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;

      const key = event.key.toLowerCase();
      if (!['n', 'o', 's'].includes(key)) return;
      event.preventDefault();

      if (key === 'n') createNewWorkspace();
      if (key === 'o') void openWorkspaceFromFolder();
      if (key === 's') void saveWorkspaceToFolder();
    };

    window.addEventListener('keydown', handleKeyboardShortcut);
    return () => window.removeEventListener('keydown', handleKeyboardShortcut);
  }, [createNewWorkspace, openWorkspaceFromFolder, saveWorkspaceToFolder]);

  const visibleGraph = useMemo(
    () => getVisibleGraph(activeGraph, selectedRoute, showTelemetry),
    [activeGraph, selectedRoute, showTelemetry],
  );
  const highlightSets = useMemo(
    () =>
      highlightMode
        ? getRouteSets(activeGraph, highlightMode)
        : { nodeIds: new Set<string>(), edgeIds: new Set<string>() },
    [activeGraph, highlightMode],
  );
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>([]);
  const { fitView, setCenter } = useReactFlow();

  useEffect(() => {
    setEdges(visibleGraph.edges);
    setNodes(layoutGraph(visibleGraph.nodes, visibleGraph.edges, direction));
    if (visibleGraph.nodes.length > 0) {
      requestAnimationFrame(() => fitView({ padding: 0.13, duration: 400 }));
    }
  }, [direction, fitView, isFullscreen, setEdges, setNodes, visibleGraph]);

  const hasHighlightMatches = Boolean(
    highlightMode &&
    (nodes.some((node) => highlightSets.nodeIds.has(node.id)) ||
      edges.some((edge) => highlightSets.edgeIds.has(edge.id))),
  );
  const styledNodes = useMemo(() => {
    const term = search.trim().toLowerCase();
    return nodes.map((node) => {
      const matches =
        !term ||
        node.id.toLowerCase().includes(term) ||
        node.data.label.toLowerCase().includes(term);
      const highlighted =
        !hasHighlightMatches || highlightSets.nodeIds.has(node.id);
      const dimmed =
        (term && !matches) || (hasHighlightMatches && !highlighted);
      return {
        ...node,
        style: {
          opacity: dimmed ? 0.16 : 1,
          filter:
            (term && matches) || (hasHighlightMatches && highlighted)
              ? `drop-shadow(0 0 10px rgba(${theme === "dark" ? "255,255,255" : "15,23,42"},.16))`
              : undefined,
          transition: "opacity 180ms ease, filter 180ms ease",
        },
      };
    });
  }, [hasHighlightMatches, highlightSets.nodeIds, nodes, search, theme]);
  const styledEdges = useMemo(
    () =>
      edges.map((edge) => {
        const highlighted =
          !hasHighlightMatches || highlightSets.edgeIds.has(edge.id);
        const focusColor =
          hasHighlightMatches && highlightMode
            ? highlightMeta[highlightMode].color
            : undefined;
        const edgeStroke =
          focusColor ??
          (typeof edge.style?.stroke === "string"
            ? edge.style.stroke
            : undefined) ??
          (edge.data?.telemetry ? "#8b5cf6" : "#64748b");
        return {
          ...edge,
          animated: Boolean(hasHighlightMatches && highlighted),
          style: {
            ...edge.style,
            opacity:
              hasHighlightMatches && !highlighted
                ? 0.12
                : typeof edge.style?.opacity === "number"
                  ? edge.style.opacity
                  : 1,
            stroke: edgeStroke,
            strokeWidth:
              hasHighlightMatches && highlighted
                ? 2.8
                : typeof edge.style?.strokeWidth === "number"
                  ? edge.style.strokeWidth
                  : edge.data?.telemetry
                    ? 1.6
                    : 1.8,
          },
          // React Flow measures edge labels with SVG getBBox(). A React
          // element tree inside <text> can remain hidden forever, so edge
          // labels must be plain text while node labels stay rich.
          label: edge.label ? labelToPlainText(String(edge.label)) : edge.label,
          markerEnd:
            edge.markerEnd && typeof edge.markerEnd === "object"
              ? {
                  ...edge.markerEnd,
                  color: edgeStroke,
                  width: 16,
                  height: 16,
                  strokeWidth: 1.4,
                }
              : edge.markerEnd,
          labelStyle: {
            ...edge.labelStyle,
            fontSize: 12,
            fontWeight: 800,
            fill: theme === "dark" ? "#cbd5e1" : "#334155",
            opacity: hasHighlightMatches && !highlighted ? 0.22 : 1,
          },
          labelBgStyle: {
            fill: theme === "dark" ? "#0f172a" : "#ffffff",
            fillOpacity: 0.95,
            stroke: theme === "dark" ? "#334155" : "#cbd5e1",
          },
        };
      }),
    [edges, hasHighlightMatches, highlightMode, highlightSets.edgeIds, theme],
  );

  const toggleHighlight = (mode: HighlightMode) => {
    setHighlightMode((current) => (current === mode ? null : mode));
    if (mode === "async") setShowTelemetry(true);
  };
  const selectRoute = (routeId: FlowRouteId) => {
    if (!flowRouteOptions.includes(routeId)) return;
    setSelectedRoute(routeId);
    if (flowRoutes[routeId].requiresTelemetry) setShowTelemetry(true);
  };
  const effectiveSelectedNodeId =
    selectedNodeId &&
    visibleGraph.nodes.some((node) => node.id === selectedNodeId)
      ? selectedNodeId
      : null;
  const selectedNode =
    visibleGraph.nodes.find((node) => node.id === effectiveSelectedNodeId) ??
    null;
  const selectedConnections = {
    incoming: effectiveSelectedNodeId
      ? visibleGraph.edges.filter(
          (edge) => edge.target === effectiveSelectedNodeId,
        )
      : [],
    outgoing: effectiveSelectedNodeId
      ? visibleGraph.edges.filter(
          (edge) => edge.source === effectiveSelectedNodeId,
        )
      : [],
  };
  const focusNode = (nodeId: string) => {
    const node = nodes.find((item) => item.id === nodeId);
    if (!node) return;
    setSelectedNodeId(nodeId);
    const { width, height } = getNodeDimensions(node);
    setCenter(node.position.x + width / 2, node.position.y + height / 2, {
      zoom: 1.35,
      duration: 500,
    });
  };
  const searchResults = nodes
    .filter((node) => {
      const term = search.trim().toLowerCase();
      return (
        term &&
        (node.id.toLowerCase().includes(term) ||
          node.data.label.toLowerCase().includes(term))
      );
    })
    .slice(0, 8);
  const onNodeClick: NodeMouseHandler<FlowNode> = (_, node) =>
    setSelectedNodeId(node.id);

  return (
    <div
      ref={appShellRef}
      className={`app-shell ${isFullscreen ? "is-fullscreen" : ""}`}
    >
      <header className="topbar">
        <div>
          <div className="topbar__eyebrow">SYSTEM FLOW / REACT FLOW</div>
          <h1>{activeProject?.name ?? "Workspace vazio"}</h1>
          <p>
            {activeProject
              ? "Visualização independente criada a partir do Mermaid deste arquivo."
              : "Crie uma pasta e um arquivo para começar a modelar seu fluxo."}
          </p>
        </div>
        <div className="topbar__actions">
          <div className="workspace-actions" role="group" aria-label="Arquivo">
            <button
              className="toolbar-button"
              type="button"
              onClick={createNewWorkspace}
              disabled={isWorkspaceBusy || isCloseDialogOpen}
              title="Selecionar novo workspace (Ctrl/Cmd+N)"
            >
              <FolderPlus size={15} /> Novo
            </button>
            <button
              className="toolbar-button"
              type="button"
              onClick={openWorkspaceFromFolder}
              disabled={isWorkspaceBusy || isCloseDialogOpen}
              title="Abrir pasta de workspace (Ctrl/Cmd+O)"
            >
              <FolderOpen size={15} /> Abrir
            </button>
            <button
              className="toolbar-button"
              type="button"
              onClick={() => void saveWorkspaceToFolder()}
              disabled={isWorkspaceBusy || isCloseDialogOpen}
              title="Salvar arquivos do workspace (Ctrl/Cmd+S)"
            >
              <Save size={15} /> Salvar
            </button>
            <button
              className="toolbar-button"
              type="button"
              onClick={() => void exportActiveMermaid()}
              disabled={isWorkspaceBusy || isCloseDialogOpen}
              title="Exportar Mermaid"
            >
              <Download size={15} /> Exportar
            </button>
          </div>
          <div className="workspace-file-status" aria-live="polite">
            <span>{fileNameFromPath(workspaceFolderPath)}</span>
            <strong className={isDirty ? "is-dirty" : ""}>
              {isDirty ? "Alterações não salvas" : "Salvo"}
            </strong>
          </div>
          <div className="legend">
            {(
              Object.entries(categoryMeta) as Array<
                [FlowCategory, (typeof categoryMeta)[FlowCategory]]
              >
            ).map(([category, meta]) => (
              <div className="legend__item" key={category}>
                <span
                  className="legend__dot"
                  style={{ background: meta.color }}
                />
                <span>{meta.label}</span>
              </div>
            ))}
          </div>
          <button
            className="toolbar-button fullscreen-button"
            type="button"
            onClick={toggleFullscreen}
            aria-pressed={isFullscreen}
            aria-label={
              isFullscreen ? "Sair da tela cheia" : "Ativar tela cheia"
            }
            title={isFullscreen ? "Sair da tela cheia" : "Ativar tela cheia"}
            >
              {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            <span className="fullscreen-button__label">
              {isFullscreen ? "Sair da tela cheia" : "Tela cheia"}
            </span>
          </button>
        </div>
      </header>

      {(workspaceMessage || isWorkspaceBusy) && (
        <div
          className={
            "workspace-message " +
            (isWorkspaceBusy
              ? "workspace-message--loading"
              : "workspace-message--" + workspaceMessageTone)
          }
          role={
            !isWorkspaceBusy && workspaceMessageTone === "error"
              ? "alert"
              : "status"
          }
          aria-busy={isWorkspaceBusy}
        >
          {isWorkspaceBusy ? (
            <LoaderCircle className="is-spinning" size={15} />
          ) : workspaceMessageTone === "success" ? (
            <CheckCircle2 size={15} />
          ) : (
            <AlertTriangle size={15} />
          )}
          <span>
            {isWorkspaceBusy
              ? workspaceOperation === "opening"
                ? "Abrindo workspace..."
                : workspaceOperation === "saving" ||
                    workspaceOperation === "saving-before-close"
                  ? "Salvando workspace..."
                  : "Exportando Mermaid..."
              : workspaceMessage}
          </span>
          {!isWorkspaceBusy && retryOperation && (
            <button
              className="workspace-message__retry"
              type="button"
              onClick={retryWorkspaceOperation}
            >
              <RefreshCw size={13} /> Tentar novamente
            </button>
          )}
          {!isWorkspaceBusy && (
            <button
              className="icon-button"
              type="button"
              onClick={clearWorkspaceMessage}
              aria-label="Fechar aviso"
            >
              <X size={14} />
            </button>
          )}
        </div>
      )}

      {pendingWorkspaceAction && (
        <DiscardChangesModal
          action={pendingWorkspaceAction}
          onConfirm={confirmDiscardChanges}
          onCancel={cancelDiscardChanges}
        />
      )}

      {isCloseDialogOpen && (
        <CloseRequestModal
          isDirty={isDirty}
          isBusy={isWorkspaceBusy}
          isSaving={workspaceOperation === "saving-before-close"}
          error={closeDialogError}
          onSave={saveAndClose}
          onDiscard={() => void discardAndClose()}
          onCancel={() => void cancelClose()}
          onRetry={retryCloseSave}
        />
      )}

      <div
        className={`workspace ${isProjectsCollapsed ? "is-projects-collapsed" : ""} ${!isProjectsVisible ? "is-projects-hidden" : ""}`}
      >
        {isProjectsVisible && (
          <ProjectSidebar
            key={workspaceFolderPath}
            workspaceName={fileNameFromPath(workspaceFolderPath)}
            files={workspace.files}
            folders={workspace.folders}
            activeFileId={workspace.activeFileId}
            isCollapsed={isProjectsCollapsed}
            onSelectFile={selectFile}
            onCreateFolder={createFolder}
            onCreateFile={createFile}
            onDeleteFolder={deleteFolder}
            onDeleteFile={deleteFile}
            onToggleCollapsed={() => setIsProjectsCollapsed((value) => !value)}
          />
        )}

        <div className="flow-region">
          {isFullscreen && (
            <div
              className="fullscreen-panel-controls"
              role="group"
              aria-label="Visibilidade dos menus laterais"
            >
              <span className="fullscreen-panel-controls__label">
                Menus laterais
              </span>
              <button
                className={`fullscreen-panel-control ${isProjectsVisible ? "is-visible" : "is-hidden"}`}
                type="button"
                onClick={() => setIsProjectsVisible((value) => !value)}
                aria-pressed={isProjectsVisible}
                aria-label={
                  isProjectsVisible
                    ? "Ocultar Explorer"
                    : "Mostrar Explorer"
                }
                title={
                  isProjectsVisible
                    ? "Ocultar Explorer"
                    : "Mostrar Explorer"
                }
              >
                <PanelLeft size={15} />
                <span>Explorer</span>
                {isProjectsVisible ? <Eye size={13} /> : <EyeOff size={13} />}
              </button>
              <button
                className={`fullscreen-panel-control ${isToolbarVisible ? "is-visible" : "is-hidden"}`}
                type="button"
                onClick={() => setIsToolbarVisible((value) => !value)}
                aria-pressed={isToolbarVisible}
                aria-label={
                  isToolbarVisible
                    ? "Ocultar menu Controles"
                    : "Mostrar menu Controles"
                }
                title={
                  isToolbarVisible
                    ? "Ocultar menu Controles"
                    : "Mostrar menu Controles"
                }
              >
                <PanelRight size={15} />
                <span>Controles</span>
                {isToolbarVisible ? <Eye size={13} /> : <EyeOff size={13} />}
              </button>
            </div>
          )}
          <ReactFlow
            nodes={styledNodes}
            edges={styledEdges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={onNodeClick}
            onPaneClick={() => setSelectedNodeId(null)}
            fitView
            fitViewOptions={{ padding: 0.13 }}
            minZoom={0.12}
            maxZoom={2.2}
            colorMode={theme}
            nodesConnectable={false}
            edgesReconnectable={false}
            deleteKeyCode={null}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={22}
              size={1.2}
              color={theme === "dark" ? "#334155" : "#cbd5e1"}
            />
            {activeGraph.nodes.length > 0 && (
              <Controls showInteractive position="bottom-left" />
            )}
            {activeGraph.nodes.length > 0 && (
              <MiniMap
                pannable
                zoomable
                position="bottom-right"
                nodeColor={(node) =>
                  categoryMeta[
                    (node.data?.category as FlowCategory) ?? "primary"
                  ].color
                }
                nodeStrokeColor={theme === "dark" ? "#0f172a" : "#ffffff"}
                nodeStrokeWidth={2}
                maskColor={
                  theme === "dark"
                    ? "rgba(2, 6, 23, 0.72)"
                    : "rgba(255, 255, 255, 0.72)"
                }
              />
            )}

            {activeProject && isToolbarVisible && (
              <Panel
                position="top-right"
                className={`flow-toolbar ${isToolbarCollapsed ? "is-collapsed" : ""}`}
              >
                <div className="flow-toolbar__header">
                  <span className="flow-toolbar__title">Controles</span>
                  <button
                    className="icon-button flow-toolbar__toggle"
                    type="button"
                    onClick={() => setIsToolbarCollapsed((value) => !value)}
                    aria-label={
                      isToolbarCollapsed
                        ? "Expandir controles"
                        : "Recolher controles"
                    }
                  >
                    {isToolbarCollapsed ? (
                      <ChevronLeft size={17} />
                    ) : (
                      <ChevronRight size={17} />
                    )}
                  </button>
                </div>
                <div className="flow-toolbar__content">
                  <button
                    className="toolbar-button editor-button"
                    type="button"
                    onClick={() => setIsEditorOpen(true)}
                  >
                    <Pencil size={15} /> Editar gráfico
                  </button>
                  {activeGraph.nodes.length > 0 && (
                    <>
                      <div className="route-selector">
                        <div className="route-selector__label">
                          <GitBranch size={14} /> Exibir rota
                        </div>
                        <select
                          value={selectedRoute}
                          onChange={(event) =>
                            selectRoute(event.target.value as FlowRouteId)
                          }
                          aria-label="Selecionar rota do gráfico"
                        >
                          {flowRouteOptions.map((routeId) => (
                            <option key={routeId} value={routeId}>
                              {flowRoutes[routeId].label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="search-box">
                        <Search size={16} />
                        <input
                          value={search}
                          onChange={(event) => setSearch(event.target.value)}
                          placeholder="Buscar nó ou conteúdo..."
                        />
                        {search && (
                          <button
                            className="icon-button"
                            type="button"
                            onClick={() => setSearch("")}
                            aria-label="Limpar busca"
                          >
                            <X size={15} />
                          </button>
                        )}
                      </div>
                      {searchResults.length > 0 && (
                        <div className="search-results">
                          {searchResults.map((node) => (
                            <button
                              type="button"
                              key={node.id}
                              onClick={() => focusNode(node.id)}
                            >
                              <span>{node.data.code}</span>
                              <small>{node.data.title}</small>
                            </button>
                          ))}
                        </div>
                      )}
                      {activeGraph.subgraphs &&
                        activeGraph.subgraphs.length > 0 && (
                          <div className="subgraph-list">
                            <div className="toolbar-section-label">
                              Agrupamentos
                            </div>
                            {activeGraph.subgraphs.map((subgraph) => (
                              <div
                                className="subgraph-list__item"
                                key={subgraph.id}
                                title={
                                  subgraph.parentId
                                    ? `Dentro de ${subgraph.parentId}`
                                    : undefined
                                }
                              >
                                <span>{subgraph.label}</span>
                                <small>{subgraph.nodeIds.length} nós</small>
                              </div>
                            ))}
                          </div>
                        )}
                      <div className="toolbar-row">
                        <button
                          className={`toolbar-button ${direction === "TB" ? "is-active" : ""}`}
                          type="button"
                          onClick={() => setDirection("TB")}
                        >
                          <ArrowDown size={15} /> Vertical
                        </button>
                        <button
                          className={`toolbar-button ${direction === "LR" ? "is-active" : ""}`}
                          type="button"
                          onClick={() => setDirection("LR")}
                        >
                          <ArrowRight size={15} /> Horizontal
                        </button>
                        <select
                          className="toolbar-direction"
                          value={direction}
                          onChange={(event) =>
                            setDirection(event.target.value as FlowDirection)
                          }
                          aria-label="Direção do layout"
                        >
                          <option value="TB">Cima para baixo</option>
                          <option value="TD">Cima para baixo (TD)</option>
                          <option value="BT">Baixo para cima</option>
                          <option value="LR">Esquerda para direita</option>
                          <option value="RL">Direita para esquerda</option>
                        </select>
                        <button
                          className="toolbar-button"
                          type="button"
                          onClick={() =>
                            fitView({ padding: 0.13, duration: 500 })
                          }
                        >
                          <Focus size={15} /> Enquadrar
                        </button>
                      </div>
                      <div className="toolbar-section-label">
                        Evidenciar fluxo
                      </div>
                      <div className="toolbar-row toolbar-row--paths">
                        <button
                          className={`toolbar-button toolbar-button--happy ${highlightMode === "happy" ? "is-active" : ""}`}
                          type="button"
                          onClick={() => toggleHighlight("happy")}
                        >
                          <Sparkles size={15} /> Caminho feliz
                        </button>
                        <button
                          className={`toolbar-button toolbar-button--error ${highlightMode === "error" ? "is-active" : ""}`}
                          type="button"
                          onClick={() => toggleHighlight("error")}
                        >
                          <AlertTriangle size={15} /> Erro
                        </button>
                        <button
                          className={`toolbar-button toolbar-button--alternative ${highlightMode === "alternative" ? "is-active" : ""}`}
                          type="button"
                          onClick={() => toggleHighlight("alternative")}
                        >
                          <GitBranch size={15} /> Alternativo / Exceção
                        </button>
                        <button
                          className={`toolbar-button toolbar-button--async ${highlightMode === "async" ? "is-active" : ""}`}
                          type="button"
                          onClick={() => toggleHighlight("async")}
                        >
                          <Radio size={15} /> Assíncrono / Telemetria
                        </button>
                      </div>
                      <div className="toolbar-row">
                        <button
                          className={`toolbar-button ${showTelemetry ? "is-active" : ""}`}
                          type="button"
                          onClick={() => setShowTelemetry((value) => !value)}
                        >
                          {showTelemetry ? (
                            <Eye size={15} />
                          ) : (
                            <EyeOff size={15} />
                          )}{" "}
                          Telemetria
                        </button>
                      </div>
                    </>
                  )}
                  <div className="toolbar-stats">
                    <span>
                      <strong>{visibleGraph.nodes.length}</strong> nós
                    </span>
                    <span>
                      <strong>{visibleGraph.edges.length}</strong> conexões
                    </span>
                  </div>
                </div>
              </Panel>
            )}
          </ReactFlow>

          {!activeProject && (
            <div className="empty-state">
              <div className="empty-state__icon">
                <Folder size={28} />
              </div>
              <h2>Nenhum arquivo criado</h2>
              <p>
                Crie uma pasta no Explorer e adicione seu primeiro arquivo de
                fluxo.
              </p>
            </div>
          )}
          {activeProject && activeGraph.nodes.length === 0 && (
            <div className="empty-state">
              <div className="empty-state__icon">
                <GitBranch size={28} />
              </div>
              <h2>Este arquivo ainda está vazio</h2>
              <p>
                Informe um flowchart Mermaid para criar uma visualização
                exclusiva.
              </p>
              <button
                className="toolbar-button is-active"
                type="button"
                onClick={() => setIsEditorOpen(true)}
              >
                <Pencil size={15} /> Inserir Mermaid
              </button>
            </div>
          )}

          {selectedNode && (
            <aside className="details-panel">
              <div className="details-panel__header">
                <div>
                  <span
                    className="details-panel__badge"
                    style={{
                      background:
                        categoryMeta[selectedNode.data.category].color,
                    }}
                  >
                    {categoryMeta[selectedNode.data.category].label}
                  </span>
                  <h2>{selectedNode.data.code}</h2>
                </div>
                <button
                  className="icon-button icon-button--large"
                  type="button"
                  onClick={() => setSelectedNodeId(null)}
                  aria-label="Fechar detalhes"
                >
                  <X size={18} />
                </button>
              </div>
              <p className="details-panel__title">
                <RichLabel value={selectedNode.data.richTitle} />
              </p>
              <section>
                <h3>Identificação</h3>
                <dl>
                  <div>
                    <dt>ID interno</dt>
                    <dd>{selectedNode.id}</dd>
                  </div>
                  <div>
                    <dt>Categoria</dt>
                    <dd>{categoryMeta[selectedNode.data.category].label}</dd>
                  </div>
                </dl>
              </section>
              {selectedNode.data.subgraphLabels.length > 0 && (
                <section>
                  <h3>Subgraphs</h3>
                  <p className="details-panel__meta">
                    {selectedNode.data.subgraphLabels.join(" / ")}
                  </p>
                </section>
              )}
              <section>
                <h3>Entradas ({selectedConnections.incoming.length})</h3>
                <div className="connection-list">
                  {selectedConnections.incoming.length === 0 && (
                    <span className="connection-empty">Nenhuma</span>
                  )}
                  {selectedConnections.incoming.map((edge) => (
                    <button
                      type="button"
                      key={edge.id}
                      onClick={() => focusNode(edge.source)}
                    >
                      <span>{edge.source}</span>
                      <small>
                        <RichLabel
                          value={
                            edge.data?.label ?? String(edge.label ?? "Fluxo")
                          }
                        />
                      </small>
                    </button>
                  ))}
                </div>
              </section>
              <section>
                <h3>Saídas ({selectedConnections.outgoing.length})</h3>
                <div className="connection-list">
                  {selectedConnections.outgoing.length === 0 && (
                    <span className="connection-empty">Nenhuma</span>
                  )}
                  {selectedConnections.outgoing.map((edge) => (
                    <button
                      type="button"
                      key={edge.id}
                      onClick={() => focusNode(edge.target)}
                    >
                      <span>{edge.target}</span>
                      <small>
                        <RichLabel
                          value={
                            edge.data?.label ?? String(edge.label ?? "Fluxo")
                          }
                        />
                      </small>
                    </button>
                  ))}
                </div>
              </section>
            </aside>
          )}
        </div>
      </div>

      {isEditorOpen && activeProject && (
        <MermaidEditor
          key={activeProject.id}
          project={activeProject}
          onCancel={() => setIsEditorOpen(false)}
          onSave={saveMermaidSource}
        />
      )}
    </div>
  );
}

export default function App() {
  const [screen, setScreen] = useState<AppScreen>("loading");
  const [workspaceLaunch, setWorkspaceLaunch] =
    useState<WorkspaceLaunch | null>(null);
  const [theme, setTheme] = useState<Theme>(getInitialTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // A restricted storage context should not prevent the theme from working.
    }
  }, [theme]);

  useEffect(() => {
    const timeoutId = window.setTimeout(
      () => setScreen("dashboard"),
      STARTUP_LOADING_DURATION_MS,
    );
    return () => window.clearTimeout(timeoutId);
  }, []);

  useEffect(() => {
    if (screen === "workspace") return;

    const desktop = window.desktop;
    if (
      !desktop ||
      typeof desktop.onCloseRequested !== "function" ||
      typeof desktop.confirmClose !== "function"
    ) {
      return;
    }

    return desktop.onCloseRequested(() => {
      void desktop.confirmClose("discard").catch(() => undefined);
    });
  }, [screen]);

  const useWorkspace = useCallback((launch: WorkspaceLaunch) => {
    setWorkspaceLaunch(launch);
    setScreen("workspace");
  }, []);

  return (
    <div className="app-theme" data-theme={theme}>
      {screen === "loading" ? (
        <StartupLoading />
      ) : screen === "dashboard" || !workspaceLaunch ? (
        <Dashboard
          onUseWorkspace={useWorkspace}
        />
      ) : (
        <ReactFlowProvider>
          <FlowCanvas launch={workspaceLaunch} theme={theme} />
        </ReactFlowProvider>
      )}
      <ThemeToggle
        theme={theme}
        onToggle={() =>
          setTheme((currentTheme) =>
            currentTheme === "dark" ? "light" : "dark",
          )
        }
      />
    </div>
  );
}
