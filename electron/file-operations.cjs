const crypto = require("node:crypto");
const fsPromises = require("node:fs/promises");
const path = require("node:path");

const RETRYABLE_FILE_ERROR_CODES = new Set([
  "EAGAIN",
  "EBUSY",
  "EMFILE",
  "ENFILE",
  "ETXTBSY",
]);

function isRetryableFileError(error) {
  return Boolean(error && RETRYABLE_FILE_ERROR_CODES.has(error.code));
}

function sleep(delayMs) {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

async function withRetry(
  operation,
  {
    attempts = 3,
    delayMs = 80,
    maxDelayMs = 600,
    shouldRetry = isRetryableFileError,
    sleepFn = sleep,
  } = {},
) {
  const totalAttempts = Math.max(1, Math.floor(attempts));
  let attempt = 0;

  while (true) {
    try {
      return await operation();
    } catch (error) {
      attempt += 1;
      if (attempt >= totalAttempts || !shouldRetry(error)) throw error;

      const backoff = Math.min(
        Math.max(0, delayMs) * 2 ** (attempt - 1),
        Math.max(0, maxDelayMs),
      );
      await sleepFn(backoff);
    }
  }
}

function createTemporaryPath(filePath, randomSuffix = null) {
  const directory = path.dirname(filePath);
  const baseName = path.basename(filePath).replace(/[\u0000-\u001f]/g, "_");
  const suffix =
    randomSuffix ?? crypto.randomBytes(8).toString("hex");
  return path.join(
    directory,
    `.${baseName}.${process.pid}.${suffix}.tmp`,
  );
}

async function unlinkIfPresent(fs, filePath) {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

async function replaceExistingFile(
  fs,
  temporaryPath,
  targetPath,
  onWarning,
) {
  try {
    await fs.rename(temporaryPath, targetPath);
    return;
  } catch (error) {
    if (!new Set(["EEXIST", "ENOTEMPTY", "EPERM"]).has(error?.code)) {
      throw error;
    }
  }

  // Windows may reject rename(temp, existingTarget). Move the old file aside,
  // install the fully-written temp file, and restore the old file on failure.
  const backupPath = `${targetPath}.${process.pid}.${crypto
    .randomBytes(6)
    .toString("hex")}.bak`;
  let backupCreated = false;
  try {
    try {
      await fs.rename(targetPath, backupPath);
      backupCreated = true;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }

    await fs.rename(temporaryPath, targetPath);
    if (backupCreated) {
      try {
        await fs.unlink(backupPath);
      } catch (error) {
        onWarning?.("backup-cleanup-failed", backupPath, error);
      }
    }
  } catch (error) {
    if (backupCreated) {
      try {
        await fs.rename(backupPath, targetPath);
      } catch (restoreError) {
        onWarning?.("backup-restore-failed", targetPath, restoreError);
      }
    }
    throw error;
  }
}

async function atomicWriteFile(
  filePath,
  content,
  {
    fs = fsPromises,
    randomSuffix = null,
    onWarning,
  } = {},
) {
  if (typeof content !== "string") {
    throw new TypeError("O conteúdo precisa ser uma string UTF-8.");
  }

  const targetPath = path.resolve(filePath);
  const temporaryPath = createTemporaryPath(targetPath, randomSuffix);
  let handle = null;
  let committed = false;

  try {
    handle = await fs.open(temporaryPath, "wx", 0o600);
    await handle.writeFile(content, "utf8");
    if (typeof handle.sync === "function") await handle.sync();
    await handle.close();
    handle = null;

    await replaceExistingFile(fs, temporaryPath, targetPath, onWarning);
    committed = true;
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // The original write error is more useful to the caller.
      }
    }
    if (!committed) {
      try {
        await unlinkIfPresent(fs, temporaryPath);
      } catch (error) {
        onWarning?.("temporary-cleanup-failed", temporaryPath, error);
      }
    }
  }
}

async function readUtf8File(filePath, { fs = fsPromises } = {}) {
  const content = await fs.readFile(path.resolve(filePath));
  return new TextDecoder("utf-8", { fatal: true }).decode(content);
}

function createFileOperationGate({
  maxOperations = 8,
  windowMs = 4_000,
  now = () => Date.now(),
} = {}) {
  const timestamps = [];
  const inFlight = new Map();

  function prune(currentTime) {
    while (
      timestamps.length > 0 &&
      currentTime - timestamps[0] >= windowMs
    ) {
      timestamps.shift();
    }
  }

  return {
    run(key, operation) {
      const existing = inFlight.get(key);
      if (existing) return existing;

      const currentTime = now();
      prune(currentTime);
      if (timestamps.length >= maxOperations) {
        const error = new Error(
          "Muitas operações de arquivo em sequência. Aguarde um instante e tente novamente.",
        );
        error.code = "RATE_LIMITED";
        throw error;
      }
      timestamps.push(currentTime);

      const promise = Promise.resolve()
        .then(operation)
        .finally(() => inFlight.delete(key));
      inFlight.set(key, promise);
      return promise;
    },
  };
}

module.exports = {
  RETRYABLE_FILE_ERROR_CODES,
  atomicWriteFile,
  createFileOperationGate,
  createTemporaryPath,
  isRetryableFileError,
  readUtf8File,
  withRetry,
};
