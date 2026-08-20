const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const port = Number(process.env.VITE_PORT ?? 5173);
const devServerUrl = `http://127.0.0.1:${port}`;

function spawnProcess(command, args, options) {
  if (process.platform !== 'win32') return spawn(command, args, options);
  return spawn(
    process.env.ComSpec || 'cmd.exe',
    ['/d', '/s', '/c', command, ...args],
    options,
  );
}

const viteProcess = spawnProcess('npm', ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(port)], {
  cwd: projectRoot,
  stdio: 'inherit',
  windowsHide: true,
});

function waitForServer() {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const check = () => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() - startedAt > 30000) {
          reject(new Error('O servidor Vite não iniciou em 30 segundos.'));
          return;
        }
        setTimeout(check, 250);
      });
    };
    check();
  });
}

async function startElectron() {
  await waitForServer();
  const electronProcess = spawnProcess('electron', ['.'], {
    cwd: projectRoot,
    env: { ...process.env, VITE_DEV_SERVER_URL: devServerUrl },
    stdio: 'inherit',
    windowsHide: true,
  });

  electronProcess.on('exit', (code, signal) => {
    if (!viteProcess.killed) viteProcess.kill();
    process.exit(code ?? (signal ? 1 : 0));
  });
}

viteProcess.once('error', (error) => {
  console.error(error);
  process.exitCode = 1;
});

void startElectron().catch((error) => {
  console.error(error);
  if (!viteProcess.killed) viteProcess.kill();
  process.exitCode = 1;
});
