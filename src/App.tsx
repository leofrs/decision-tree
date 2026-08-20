import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import dagre from "@dagrejs/dagre";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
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
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Focus,
  Folder,
  GitBranch,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
  Pencil,
  Plus,
  Radio,
  Save,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { FlowNodeCard } from "./components/FlowNodeCard";
import { RichLabel } from "./components/RichLabel";
import {
  createFlowProject,
  flowRouteOptions,
  flowRoutes,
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
  emptyWorkspace,
  loadWorkspace,
  parseWorkspaceJson,
  saveWorkspace,
  WORKSPACE_STORAGE_KEY,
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

  return nodes.map((node) => {
    const point = graph.node(node.id);
    const { width, height } = getNodeDimensions(node);
    return {
      ...node,
      position: { x: point.x - width / 2, y: point.y - height / 2 },
    };
  });
}

type ProjectSidebarProps = {
  projects: FlowProject[];
  activeProjectId: string | null;
  counts: Map<string, { nodes: number; edges: number }>;
  isCollapsed: boolean;
  onSelectProject: (projectId: string) => void;
  onCreateProject: (name: string) => boolean;
  onToggleCollapsed: () => void;
};

function ProjectSidebar({
  projects,
  activeProjectId,
  counts,
  isCollapsed,
  onSelectProject,
  onCreateProject,
  onToggleCollapsed,
}: ProjectSidebarProps) {
  const [isAdding, setIsAdding] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [error, setError] = useState("");

  const submitProject = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = projectName.trim();
    if (!name) {
      setError("Informe um nome para o projeto.");
      return;
    }
    if (!onCreateProject(name)) return;
    setProjectName("");
    setError("");
    setIsAdding(false);
  };

  return (
    <aside className={`projects-sidebar ${isCollapsed ? "is-collapsed" : ""}`}>
      <div className="projects-sidebar__header">
        <div className="projects-sidebar__brand">
          <span className="projects-sidebar__eyebrow">WORKSPACE</span>
          <h2>Projetos</h2>
        </div>
        <div className="projects-sidebar__header-actions">
          <button
            className="icon-button sidebar-add-button"
            type="button"
            onClick={() => setIsAdding(true)}
            aria-label="Adicionar projeto"
            title="Adicionar projeto"
          >
            <Plus size={17} />
          </button>
          <button
            className="icon-button sidebar-toggle-button"
            type="button"
            onClick={onToggleCollapsed}
            aria-label={isCollapsed ? "Expandir projetos" : "Recolher projetos"}
            aria-expanded={!isCollapsed}
          >
            {isCollapsed ? (
              <ChevronRight size={17} />
            ) : (
              <ChevronLeft size={17} />
            )}
          </button>
        </div>
      </div>

      <p className="projects-sidebar__description">
        Crie um projeto e informe seu próprio flowchart Mermaid.
      </p>

      <div className="projects-list" role="list">
        {projects.map((project) => {
          const projectCounts = counts.get(project.id) ?? {
            nodes: 0,
            edges: 0,
          };
          return (
            <button
              className={`project-item ${project.id === activeProjectId ? "is-active" : ""}`}
              key={project.id}
              type="button"
              onClick={() => onSelectProject(project.id)}
              title={project.name}
              aria-current={project.id === activeProjectId ? "page" : undefined}
            >
              <span className="project-item__icon">
                <Folder size={17} />
              </span>
              <span className="project-item__body">
                <strong>{project.name}</strong>
                <small>
                  {projectCounts.nodes} nós · {projectCounts.edges} conexões
                </small>
              </span>
              <ChevronRight size={15} className="project-item__chevron" />
            </button>
          );
        })}
      </div>

      {isAdding && (
        <form className="project-form" onSubmit={submitProject}>
          <label htmlFor="project-name">Novo projeto</label>
          <input
            id="project-name"
            value={projectName}
            onChange={(event) => {
              setProjectName(event.target.value);
              if (error) setError("");
            }}
            placeholder="Ex.: Atendimento"
            autoFocus
          />
          {error && <span className="project-form__error">{error}</span>}
          <div className="project-form__actions">
            <button className="toolbar-button is-active" type="submit">
              <Plus size={14} /> Adicionar
            </button>
            <button
              className="toolbar-button"
              type="button"
              onClick={() => {
                setProjectName("");
                setError("");
                setIsAdding(false);
              }}
            >
              Cancelar
            </button>
          </div>
        </form>
      )}

      <div className="projects-sidebar__footer">
        <span>{projects.length} projeto(s)</span>
        <span>Salvos localmente</span>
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

  useEffect(() => {
    setDraft(project.mermaidSource);
    setError("");
  }, [project.id]);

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

function initializeWorkspace() {
  try {
    return loadWorkspace(window.localStorage);
  } catch {
    return {
      workspace: emptyWorkspace(),
      warning: "O armazenamento local está indisponível neste navegador.",
    };
  }
}

function FlowCanvas() {
  const appShellRef = useRef<HTMLDivElement>(null);
  const initial = useMemo(initializeWorkspace, []);
  const [workspace, setWorkspace] = useState<WorkspaceState>(initial.workspace);
  const [workspaceMessage, setWorkspaceMessage] = useState(
    initial.warning ?? "",
  );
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

  const activeProject = useMemo(
    () =>
      workspace.projects.find(
        (project) => project.id === workspace.activeProjectId,
      ) ?? null,
    [workspace],
  );
  const activeGraph = useMemo(
    () => parseFlowchart(activeProject?.mermaidSource ?? ""),
    [activeProject],
  );
  const projectCounts = useMemo(
    () =>
      new Map(
        workspace.projects.map((project) => {
          const graph = parseFlowchart(project.mermaidSource);
          return [
            project.id,
            { nodes: graph.nodes.length, edges: graph.edges.length },
          ] as const;
        }),
      ),
    [workspace.projects],
  );

  const resetGraphControls = useCallback(() => {
    setSelectedRoute("all");
    setHighlightMode(null);
    setSearch("");
    setSelectedNodeId(null);
    setShowTelemetry(true);
  }, []);

  useEffect(() => {
    const syncFullscreenState = () => {
      setIsFullscreen(document.fullscreenElement === appShellRef.current);
    };

    document.addEventListener("fullscreenchange", syncFullscreenState);
    syncFullscreenState();
    return () =>
      document.removeEventListener("fullscreenchange", syncFullscreenState);
  }, []);

  useEffect(() => {
    if (!isFullscreen) {
      setIsProjectsVisible(true);
      setIsToolbarVisible(true);
    }
  }, [isFullscreen]);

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
          setWorkspaceMessage("Não foi possível sair da tela cheia.");
        }
      }
      setIsFullscreen(false);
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
      setWorkspaceMessage(
        "Não foi possível ativar a tela cheia neste navegador.",
      );
    }
  }, [isFullscreen]);

  const commitWorkspace = useCallback((next: WorkspaceState) => {
    try {
      saveWorkspace(window.localStorage, next);
      setWorkspace(next);
      setWorkspaceMessage("");
      return true;
    } catch {
      setWorkspaceMessage(
        "Não foi possível salvar no navegador. A alteração não foi aplicada.",
      );
      return false;
    }
  }, []);

  useEffect(() => {
    const receiveExternalWorkspace = (event: StorageEvent) => {
      if (event.key !== WORKSPACE_STORAGE_KEY) return;
      try {
        const next = event.newValue
          ? parseWorkspaceJson(event.newValue)
          : emptyWorkspace();
        setWorkspace(next);
        setWorkspaceMessage("Os projetos foram atualizados por outra aba.");
        resetGraphControls();
      } catch {
        setWorkspaceMessage(
          "Outra aba gravou dados inválidos; a versão atual foi preservada.",
        );
      }
    };
    window.addEventListener("storage", receiveExternalWorkspace);
    return () =>
      window.removeEventListener("storage", receiveExternalWorkspace);
  }, [resetGraphControls]);

  const selectProject = useCallback(
    (projectId: string) => {
      if (!workspace.projects.some((project) => project.id === projectId))
        return;
      if (!commitWorkspace({ ...workspace, activeProjectId: projectId }))
        return;
      resetGraphControls();
    },
    [commitWorkspace, resetGraphControls, workspace],
  );

  const createProject = useCallback(
    (name: string) => {
      const projectId = `project-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const project = createFlowProject(projectId, name);
      const next = {
        ...workspace,
        projects: [...workspace.projects, project],
        activeProjectId: projectId,
      };
      if (!commitWorkspace(next)) return false;
      resetGraphControls();
      setIsEditorOpen(true);
      return true;
    },
    [commitWorkspace, resetGraphControls, workspace],
  );

  const saveMermaidSource = useCallback(
    (source: string) => {
      if (!activeProject) return "Nenhum projeto ativo foi encontrado.";
      try {
        parseFlowchart(source);
      } catch (error) {
        return error instanceof Error
          ? error.message
          : "O Mermaid informado é inválido.";
      }

      const next = {
        ...workspace,
        projects: workspace.projects.map((project) =>
          project.id === activeProject.id
            ? { ...project, mermaidSource: source }
            : project,
        ),
      };
      if (!commitWorkspace(next))
        return "Não foi possível persistir o gráfico no navegador.";
      resetGraphControls();
      setIsEditorOpen(false);
      return null;
    },
    [activeProject, commitWorkspace, resetGraphControls, workspace],
  );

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
    setDirection(activeGraph.direction ?? "TB");
  }, [activeGraph.direction, activeProject?.id]);

  useEffect(() => {
    setEdges(visibleGraph.edges);
    setNodes(layoutGraph(visibleGraph.nodes, visibleGraph.edges, direction));
    if (visibleGraph.nodes.length > 0) {
      requestAnimationFrame(() => fitView({ padding: 0.13, duration: 400 }));
    }
  }, [direction, fitView, isFullscreen, setEdges, setNodes, visibleGraph]);

  useEffect(() => {
    if (
      selectedNodeId &&
      !visibleGraph.nodes.some((node) => node.id === selectedNodeId)
    ) {
      setSelectedNodeId(null);
    }
  }, [selectedNodeId, visibleGraph.nodes]);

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
              ? "drop-shadow(0 0 10px rgba(255,255,255,.16))"
              : undefined,
          transition: "opacity 180ms ease, filter 180ms ease",
        },
      };
    });
  }, [hasHighlightMatches, highlightSets.nodeIds, nodes, search]);
  const styledEdges = useMemo(
    () =>
      edges.map((edge) => {
        const highlighted =
          !hasHighlightMatches || highlightSets.edgeIds.has(edge.id);
        const focusColor =
          hasHighlightMatches && highlightMode
            ? highlightMeta[highlightMode].color
            : undefined;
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
            stroke:
              focusColor ??
              (typeof edge.style?.stroke === "string"
                ? edge.style.stroke
                : undefined) ??
              (edge.data?.telemetry ? "#8b5cf6" : "#64748b"),
            strokeWidth:
              hasHighlightMatches && highlighted
                ? 2.8
                : typeof edge.style?.strokeWidth === "number"
                  ? edge.style.strokeWidth
                  : edge.data?.telemetry
                    ? 1.6
                    : 1.8,
          },
          label: edge.label ? (
            <RichLabel
              value={String(edge.label)}
              className="flow-edge__label"
            />
          ) : (
            edge.label
          ),
          labelStyle: {
            ...edge.labelStyle,
            fill: "#cbd5e1",
            opacity: hasHighlightMatches && !highlighted ? 0.22 : 1,
          },
          labelBgStyle: {
            fill: "#0f172a",
            fillOpacity: 0.95,
            stroke: "#334155",
          },
        };
      }),
    [edges, hasHighlightMatches, highlightMode, highlightSets.edgeIds],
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
  const selectedNode =
    visibleGraph.nodes.find((node) => node.id === selectedNodeId) ?? null;
  const selectedConnections = {
    incoming: selectedNodeId
      ? visibleGraph.edges.filter((edge) => edge.target === selectedNodeId)
      : [],
    outgoing: selectedNodeId
      ? visibleGraph.edges.filter((edge) => edge.source === selectedNodeId)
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
          <h1>{activeProject?.name ?? "Meus projetos de fluxo"}</h1>
          <p>
            {activeProject
              ? "Visualização independente criada a partir do Mermaid deste projeto."
              : "Crie um projeto para começar a modelar seu fluxo."}
          </p>
        </div>
        <div className="topbar__actions">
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
            {isFullscreen ? "Sair da tela cheia" : "Tela cheia"}
          </button>
        </div>
      </header>

      {workspaceMessage && (
        <div className="workspace-message" role="status">
          <AlertTriangle size={15} /> <span>{workspaceMessage}</span>
          <button
            className="icon-button"
            type="button"
            onClick={() => setWorkspaceMessage("")}
            aria-label="Fechar aviso"
          >
            <X size={14} />
          </button>
        </div>
      )}

      <div
        className={`workspace ${isProjectsCollapsed ? "is-projects-collapsed" : ""} ${!isProjectsVisible ? "is-projects-hidden" : ""}`}
      >
        {isProjectsVisible && (
          <ProjectSidebar
            projects={workspace.projects}
            activeProjectId={workspace.activeProjectId}
            counts={projectCounts}
            isCollapsed={isProjectsCollapsed}
            onSelectProject={selectProject}
            onCreateProject={createProject}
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
                    ? "Ocultar menu Projetos"
                    : "Mostrar menu Projetos"
                }
                title={
                  isProjectsVisible
                    ? "Ocultar menu Projetos"
                    : "Mostrar menu Projetos"
                }
              >
                <PanelLeft size={15} />
                <span>Projetos</span>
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
            colorMode="dark"
            nodesConnectable={false}
            edgesReconnectable={false}
            deleteKeyCode={null}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={22}
              size={1.2}
              color="#334155"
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
                nodeStrokeColor="#0f172a"
                nodeStrokeWidth={2}
                maskColor="rgba(2, 6, 23, 0.72)"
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
              <h2>Nenhum projeto criado</h2>
              <p>
                Use o botão <strong>+</strong> no menu Projetos para criar seu
                primeiro gráfico.
              </p>
            </div>
          )}
          {activeProject && activeGraph.nodes.length === 0 && (
            <div className="empty-state">
              <div className="empty-state__icon">
                <GitBranch size={28} />
              </div>
              <h2>Este projeto ainda está vazio</h2>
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
          project={activeProject}
          onCancel={() => setIsEditorOpen(false)}
          onSave={saveMermaidSource}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ReactFlowProvider>
      <FlowCanvas />
    </ReactFlowProvider>
  );
}
