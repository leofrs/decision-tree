const fsPromises = require("node:fs/promises");
const path = require("node:path");

function maskPath(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) return "<redacted>";
  const baseName = path.basename(filePath).replace(/[\u0000-\u001f]/g, "_");
  return baseName ? `<redacted>\\${baseName}` : "<redacted>";
}

function createNativeLogger({ logDirectory, fs = fsPromises } = {}) {
  if (typeof logDirectory !== "string" || !logDirectory.trim()) {
    return {
      error: async () => undefined,
      warning: async () => undefined,
    };
  }

  const logPath = path.join(logDirectory, "decision-tree-errors.log");
  let queue = Promise.resolve();

  function append(event, details) {
    const line = `${JSON.stringify({
      timestamp: new Date().toISOString(),
      event,
      ...details,
    })}\n`;
    queue = queue
      .then(async () => {
        await fs.mkdir(logDirectory, { recursive: true });
        await fs.appendFile(logPath, line, "utf8");
      })
      .catch(() => {
        // Diagnostics must never make a file operation fail a second time.
      });
    return queue;
  }

  return {
    error(operation, filePath, error) {
      return append("file-operation-failed", {
        operation,
        filePath: maskPath(filePath),
        errorCode: error?.code ?? "UNKNOWN",
        errorName: error?.name ?? "Error",
      });
    },
    warning(operation, filePath, error) {
      return append("file-operation-warning", {
        operation,
        filePath: maskPath(filePath),
        errorCode: error?.code ?? "UNKNOWN",
        errorName: error?.name ?? "Error",
      });
    },
  };
}

module.exports = { createNativeLogger, maskPath };
