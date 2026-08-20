const { DESKTOP_ERROR_CODES, createDesktopError } = require("./validation.cjs");

function createRendererUrlPolicy({ devServerUrl, productionIndexUrl }) {
  return (url) => {
    if (!url) return false;
    if (url === productionIndexUrl) return true;
    if (!devServerUrl) return false;

    try {
      return new URL(url).origin === new URL(devServerUrl).origin;
    } catch {
      return false;
    }
  };
}

function isExpectedMainFrame(event, mainWindow) {
  const senderFrame = event?.senderFrame;
  const mainFrame = mainWindow?.webContents?.mainFrame;
  if (!senderFrame || !mainFrame) return false;
  if (senderFrame === mainFrame) return true;

  // Electron may expose distinct WebFrameMain wrappers for the same frame.
  // routingId + processId identify the underlying frame without relying on
  // JavaScript object identity.
  return (
    Number.isInteger(event?.frameId) &&
    Number.isInteger(event?.processId) &&
    Number.isInteger(mainFrame.routingId) &&
    Number.isInteger(mainFrame.processId) &&
    event.frameId === mainFrame.routingId &&
    event.processId === mainFrame.processId &&
    senderFrame.routingId === mainFrame.routingId &&
    senderFrame.processId === mainFrame.processId
  );
}

function assertTrustedSender(event, mainWindow, expectedChannel, isAllowedUrl) {
  const senderFrame = event?.senderFrame;
  const senderUrl = senderFrame?.url ?? "";
  if (
    !mainWindow ||
    event?.sender !== mainWindow.webContents ||
    !isExpectedMainFrame(event, mainWindow) ||
    (event?.channel !== undefined && event.channel !== expectedChannel) ||
    !isAllowedUrl(senderUrl)
  ) {
    throw createDesktopError(
      DESKTOP_ERROR_CODES.UNAUTHORIZED_SENDER,
      "Remetente IPC não autorizado.",
    );
  }
}

module.exports = {
  assertTrustedSender,
  createRendererUrlPolicy,
  isExpectedMainFrame,
};
