const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const {
  atomicWriteFile,
  createFileOperationGate,
  isRetryableFileError,
  readUtf8File,
  withRetry,
} = require("../electron/file-operations.cjs");
const { createNativeLogger, maskPath } = require("../electron/observability.cjs");
const {
  DESKTOP_ERROR_CODES,
  validateCloseDecision,
} = require("../electron/validation.cjs");

const temporaryDirectories = [];

test.afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, { recursive: true, force: true }),
    ),
  );
});

async function createTemporaryDirectory() {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "decision-tree-slice-3-"),
  );
  temporaryDirectories.push(directory);
  return directory;
}

function errorWithCode(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

test("EC-01: atomicidade substitui o workspace e preserva Unicode", async () => {
  const directory = await createTemporaryDirectory();
  const filePath = path.join(directory, "workspace.json");
  await fs.writeFile(filePath, "versão anterior", "utf8");

  await atomicWriteFile(filePath, "café — fluxo 🚀", {
    randomSuffix: "unicode",
  });

  assert.equal(await fs.readFile(filePath, "utf8"), "café — fluxo 🚀");
  assert.deepEqual(await fs.readdir(directory), ["workspace.json"]);
});

test("EC-01: falha durante a escrita não toca o arquivo anterior", async () => {
  const directory = await createTemporaryDirectory();
  const filePath = path.join(directory, "workspace.json");
  await fs.writeFile(filePath, "conteúdo preservado", "utf8");

  const failingFs = {
    open: async (...args) => {
      const handle = await fs.open(...args);
      return {
        writeFile: async () => {
          throw errorWithCode("ENOSPC");
        },
        sync: () => handle.sync(),
        close: () => handle.close(),
      };
    },
    unlink: (...args) => fs.unlink(...args),
    rename: (...args) => fs.rename(...args),
  };

  await assert.rejects(
    () =>
      atomicWriteFile(filePath, "conteúdo parcial", {
        fs: failingFs,
        randomSuffix: "disk-full",
      }),
    (error) => error.code === "ENOSPC",
  );
  assert.equal(await fs.readFile(filePath, "utf8"), "conteúdo preservado");
  assert.deepEqual(await fs.readdir(directory), ["workspace.json"]);
});

test("EC-01: falha na troca restaura o arquivo anterior", async () => {
  const directory = await createTemporaryDirectory();
  const filePath = path.join(directory, "workspace.json");
  await fs.writeFile(filePath, "conteúdo anterior", "utf8");
  let renameCalls = 0;

  const replacingFs = {
    open: (...args) => fs.open(...args),
    unlink: (...args) => fs.unlink(...args),
    rename: async (...args) => {
      renameCalls += 1;
      if (renameCalls === 1) throw errorWithCode("EPERM");
      if (renameCalls === 3) throw errorWithCode("EIO");
      return fs.rename(...args);
    },
  };

  await assert.rejects(
    () =>
      atomicWriteFile(filePath, "novo conteúdo", {
        fs: replacingFs,
        randomSuffix: "replace-failure",
      }),
    (error) => error.code === "EIO",
  );
  assert.equal(await fs.readFile(filePath, "utf8"), "conteúdo anterior");
  assert.deepEqual(await fs.readdir(directory), ["workspace.json"]);
});

test("EC-02: bytes UTF-8 inválidos são rejeitados antes de substituir o estado", async () => {
  const directory = await createTemporaryDirectory();
  const filePath = path.join(directory, "corrompido.json");
  await fs.writeFile(filePath, Buffer.from([0x7b, 0xc3, 0x28, 0x7d]));

  await assert.rejects(() => readUtf8File(filePath));
  assert.deepEqual(await fs.readdir(directory), ["corrompido.json"]);
});

test("FS-01: retry controlado repete somente erros transitórios", async () => {
  let attempts = 0;
  const result = await withRetry(
    async () => {
      attempts += 1;
      if (attempts < 3) throw errorWithCode("EBUSY");
      return "ok";
    },
    { delayMs: 0, maxDelayMs: 0, sleepFn: async () => undefined },
  );
  assert.equal(result, "ok");
  assert.equal(attempts, 3);
  assert.equal(isRetryableFileError(errorWithCode("EBUSY")), true);
  assert.equal(isRetryableFileError(errorWithCode("EACCES")), false);
});

test("FS-01: gate deduplica chamadas idênticas e limita rajadas", async () => {
  let now = 100;
  const gate = createFileOperationGate({
    maxOperations: 1,
    windowMs: 1_000,
    now: () => now,
  });
  let resolveOperation;
  const first = gate.run(
    "save:workspace",
    () =>
      new Promise((resolve) => {
        resolveOperation = resolve;
      }),
  );
  assert.strictEqual(first, gate.run("save:workspace", () => "não executado"));
  assert.throws(
    () => gate.run("save:other", () => "bloqueado"),
    (error) => error.code === "RATE_LIMITED",
  );

  await new Promise((resolve) => setImmediate(resolve));
  resolveOperation("ok");
  assert.equal(await first, "ok");
  now = 1_101;
  assert.equal(await gate.run("save:other", () => "liberado"), "liberado");
});

test("FT-02: logs locais mascaram caminhos e não vazam diretórios", async () => {
  const directory = await createTemporaryDirectory();
  const logger = createNativeLogger({ logDirectory: directory });
  const privatePath = path.join(directory, "workspace.json");
  await logger.error("salvar", privatePath, errorWithCode("EACCES"));

  const logPath = path.join(directory, "decision-tree-errors.log");
  const log = await fs.readFile(logPath, "utf8");
  assert.equal(maskPath(privatePath), "<redacted>\\workspace.json");
  assert.match(log, /<redacted>\\\\workspace\.json/);
  assert.equal(log.includes(directory), false);
});

test("FS-02: decisões de fechamento aceitas são limitadas à allowlist", () => {
  for (const decision of ["save", "discard", "cancel"]) {
    assert.equal(validateCloseDecision(decision), decision);
  }
  assert.throws(
    () => validateCloseDecision("force"),
    (error) => error.code === DESKTOP_ERROR_CODES.INVALID_CLOSE_DECISION,
  );
});

test("FS-02: preload registra o pedido nativo e confirma a decisão", async () => {
  const source = await fs.readFile(
    path.join(__dirname, "..", "electron", "preload.cjs"),
    "utf8",
  );
  const listeners = new Map();
  const invocations = [];
  let exposedApi;
  const ipcRenderer = {
    invoke: async (...args) => {
      invocations.push(args);
      return { accepted: true };
    },
    on: (channel, listener) => listeners.set(channel, listener),
    removeListener: (channel) => listeners.delete(channel),
  };

  vm.runInNewContext(source, {
    Object,
    require: (moduleName) => {
      assert.equal(moduleName, "electron");
      return {
        contextBridge: {
          exposeInMainWorld: (name, api) => {
            assert.equal(name, "desktop");
            exposedApi = api;
          },
        },
        ipcRenderer,
      };
    },
  });

  let closeRequests = 0;
  const unsubscribe = exposedApi.onCloseRequested(() => {
    closeRequests += 1;
  });
  listeners.get("app:close-requested")();
  assert.equal(closeRequests, 1);
  unsubscribe();
  assert.equal(listeners.has("app:close-requested"), false);

  await exposedApi.confirmClose("discard");
  assert.deepEqual(invocations, [["app:confirm-close", "discard"]]);
});
