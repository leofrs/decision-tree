import type { WorkspaceState } from "./data/projects";

export type DesktopOpenWorkspaceResult =
  | { canceled: true }
  | { canceled: false; filePath: string; content: string };

export type DesktopErrorCode =
  | "INVALID_REQUEST"
  | "INVALID_WORKSPACE_CONTENT"
  | "INVALID_MERMAID_CONTENT"
  | "UNAUTHORIZED_SENDER"
  | "UNAUTHORIZED_PATH"
  | "FILE_IO_ERROR"
  | "RATE_LIMITED"
  | "INVALID_CLOSE_DECISION";

export type DesktopSaveWorkspaceRequest = {
  filePath: string | null;
  content: string;
  defaultName: string;
};

export type DesktopSaveWorkspaceResult =
  | { canceled: true }
  | { canceled: false; filePath: string };

export type DesktopWorkspaceFolderMode = "new" | "open";

export type DesktopSelectWorkspaceFolderResult =
  | { canceled: true }
  | { canceled: false; folderPath: string; workspace: WorkspaceState };

export type DesktopSaveWorkspaceFolderRequest = {
  folderPath: string;
  directories: string[];
  deletions: string[];
  files: Array<{ relativePath: string; content: string }>;
};

export type DesktopSaveWorkspaceFolderResult =
  | { canceled: true }
  | { canceled: false; folderPath: string };

export type DesktopExportMermaidRequest = {
  content: string;
  defaultName: string;
};

export type DesktopExportMermaidResult =
  | { canceled: true }
  | { canceled: false; filePath: string };

export type DesktopCloseDecision = "save" | "discard" | "cancel";

export type DesktopCloseResult = { accepted: boolean };

export type DesktopApi = {
  openWorkspace: () => Promise<DesktopOpenWorkspaceResult>;
  saveWorkspace: (
    request: DesktopSaveWorkspaceRequest,
  ) => Promise<DesktopSaveWorkspaceResult>;
  selectWorkspaceFolder: (
    mode?: DesktopWorkspaceFolderMode,
  ) => Promise<DesktopSelectWorkspaceFolderResult>;
  saveWorkspaceFolder: (
    request: DesktopSaveWorkspaceFolderRequest,
  ) => Promise<DesktopSaveWorkspaceFolderResult>;
  exportMermaid: (
    request: DesktopExportMermaidRequest,
  ) => Promise<DesktopExportMermaidResult>;
  onCloseRequested: (listener: () => void) => () => void;
  confirmClose: (decision: DesktopCloseDecision) => Promise<DesktopCloseResult>;
};

declare global {
  interface Window {
    desktop?: DesktopApi;
  }
}
