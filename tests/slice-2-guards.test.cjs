const assert = require("node:assert/strict");
const test = require("node:test");

const {
  DESKTOP_ERROR_CODES,
  isAuthorizedPath,
  validateExportMermaidRequest,
  validateSaveWorkspaceRequest,
  validateWorkspaceFolderRequest,
  validateWorkspaceContent,
} = require("../electron/validation.cjs");
const {
  assertTrustedSender,
  createRendererUrlPolicy,
} = require("../electron/security.cjs");

function validWorkspace(overrides = {}) {
  return JSON.stringify({
    version: 1,
    projects: [
      {
        id: "project-1",
        name: "Atendimento",
        mermaidSource: "flowchart TD\n  START([Início]) --> END([Fim])",
      },
    ],
    activeProjectId: "project-1",
    ...overrides,
  });
}

test("TC-01/TC-04: payload válido e caminho previamente autorizado passam", () => {
  validateWorkspaceContent(validWorkspace());
  validateSaveWorkspaceRequest({
    filePath: "C:\\workspaces\\flow.json",
    content: validWorkspace(),
    defaultName: "flow.json",
  });
  validateExportMermaidRequest({
    content: "flowchart TD\n  A --> B",
    defaultName: "flow.mmd",
  });
  assert.equal(
    isAuthorizedPath(
      "C:\\workspaces\\flow.json",
      new Set(["C:\\workspaces\\flow.json"]),
    ),
    true,
  );
});

test("TC-03: versão, projeto, ID e Mermaid inválidos são bloqueados", () => {
  assert.throws(
    () => validateWorkspaceContent(validWorkspace({ version: 2 })),
    (error) => error.code === DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
  );
  assert.throws(
    () =>
      validateWorkspaceContent(
        validWorkspace({
          projects: [
            {
              id: "project-1",
              name: "Atendimento",
              mermaidSource: "graph TD\n A --> B",
            },
            {
              id: "project-1",
              name: "Duplicado",
              mermaidSource: "flowchart TD\n A --> B",
            },
          ],
        }),
      ),
    (error) => error.code === DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
  );
  assert.throws(
    () =>
      validateWorkspaceContent(
        validWorkspace({
          projects: [
            {
              id: "project-1",
              name: "Atendimento",
              mermaidSource: "não é Mermaid",
            },
          ],
        }),
      ),
    (error) => error.code === DESKTOP_ERROR_CODES.INVALID_MERMAID_CONTENT,
  );
});

test("TC-02/TC-05: requests incompletos e caminho não autorizado são rejeitados", () => {
  assert.throws(
    () =>
      validateSaveWorkspaceRequest({
        content: "{}",
        defaultName: "flow.json",
      }),
    (error) => error.code === DESKTOP_ERROR_CODES.INVALID_WORKSPACE_CONTENT,
  );
  assert.throws(
    () =>
      validateExportMermaidRequest({ content: " ", defaultName: "flow.mmd" }),
    (error) => error.code === DESKTOP_ERROR_CODES.INVALID_MERMAID_CONTENT,
  );
  assert.equal(
    isAuthorizedPath(
      "C:\\other\\flow.json",
      new Set(["C:\\workspaces\\flow.json"]),
    ),
    false,
  );
});

test("TC-06: workspace é uma pasta raiz com arquivos soltos e pastas aninhadas", () => {
  const workspaceFolder = JSON.stringify({
    version: 3,
    files: [
      {
        id: "root-readme",
        name: "README.md",
        relativePath: "README.md",
        mermaidSource: "texto livre",
      },
    ],
    folders: [
      {
        id: "folder-flows",
        name: "flows",
        relativePath: "flows",
        files: [
          {
            id: "flow-approval",
            name: "approval.mmd",
            relativePath: "flows/approval.mmd",
            mermaidSource: "flowchart TD\n  A --> B",
          },
        ],
        folders: [
          {
            id: "folder-admin",
            name: "admin",
            relativePath: "flows/admin",
            files: [],
            folders: [],
          },
        ],
      },
    ],
    activeFileId: "flow-approval",
  });

  validateWorkspaceContent(workspaceFolder);
  validateWorkspaceFolderRequest({
    folderPath: "C:\\workspaces\\decision-tree",
    directories: ["flows", "flows/admin"],
    deletions: ["old-flows", "flows/obsolete.mmd"],
    files: [
      { relativePath: "README.md", content: "texto livre" },
      {
        relativePath: "flows/approval.mmd",
        content: "flowchart TD\n  A --> B",
      },
    ],
  });
  assert.throws(
    () =>
      validateWorkspaceFolderRequest({
        folderPath: "C:\\workspaces\\decision-tree",
        directories: [],
        deletions: ["..\\outside"],
        files: [{ relativePath: "..\\outside.mmd", content: "x" }],
      }),
    (error) => error.code === DESKTOP_ERROR_CODES.INVALID_REQUEST,
  );
  assert.throws(
    () =>
      validateWorkspaceFolderRequest({
        folderPath: "C:\\workspaces\\decision-tree",
        directories: [],
        deletions: ["flows/old.mmd", "flows/old.mmd"],
        files: [],
      }),
    (error) => error.code === DESKTOP_ERROR_CODES.INVALID_REQUEST,
  );
});

test("GD-04: apenas o frame, canal e origem esperados podem invocar IPC", () => {
  const mainFrame = {
    url: "http://127.0.0.1:5173/",
    processId: 7,
    routingId: 42,
  };
  const senderFrame = {
    url: "http://127.0.0.1:5173/",
    processId: 7,
    routingId: 42,
  };
  const webContents = { mainFrame };
  const mainWindow = { webContents };
  const isAllowedUrl = createRendererUrlPolicy({
    devServerUrl: "http://127.0.0.1:5173",
    productionIndexUrl: "file:///app/dist/index.html",
  });
  const trustedEvent = {
    sender: webContents,
    senderFrame,
    frameId: 42,
    processId: 7,
    channel: "workspace:open",
  };

  assert.doesNotThrow(() =>
    assertTrustedSender(
      trustedEvent,
      mainWindow,
      "workspace:open",
      isAllowedUrl,
    ),
  );
  for (const mutation of [
    { channel: "workspace:other" },
    { sender: {} },
    { senderFrame: { url: "https://evil.example" } },
  ]) {
    assert.throws(
      () =>
        assertTrustedSender(
          { ...trustedEvent, ...mutation },
          mainWindow,
          "workspace:open",
          isAllowedUrl,
        ),
      (error) => error.code === DESKTOP_ERROR_CODES.UNAUTHORIZED_SENDER,
    );
  }

  const eventWithoutChannel = { ...trustedEvent };
  delete eventWithoutChannel.channel;
  assert.doesNotThrow(() =>
    assertTrustedSender(
      eventWithoutChannel,
      mainWindow,
      "workspace:open",
      isAllowedUrl,
    ),
  );
});
