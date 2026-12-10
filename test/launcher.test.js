'use strict';
// Launcher health check: a running launchd service is only reused when it answers.
// The fake servers run in child processes because the probe blocks this process.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');

const { probeServer, waitForServer } = require(path.join(__dirname, '..', 'src', 'goco-standalone.js'));

// Starts `node -e code`; the child writes its port as the first line on stdout.
function startChild(code, t) {
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  return new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', chunk => {
      out += chunk;
      const line = out.split('\n')[0];
      if (out.includes('\n')) resolve(Number(line));
    });
    child.on('error', reject);
    child.on('exit', code => reject(new Error(`child exited early (${code})`)));
  });
}

function freePort() {
  return new Promise(resolve => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const HEALTHY = `require('http').createServer((q, s) => s.end('ok')).listen(0, '127.0.0.1', function () {
  require('fs').writeSync(1, this.address().port + '\\n');
});`;

// Same shape as the real failure: the socket listens, then the event loop spins forever.
const HUNG = `require('http').createServer((q, s) => s.end('ok')).listen(0, '127.0.0.1', function () {
  require('fs').writeSync(1, this.address().port + '\\n');
  for (;;) {}
});`;

test('probeServer: a server that answers is ok', async t => {
  const port = await startChild(HEALTHY, t);
  assert.equal(probeServer(port, 2), 'ok');
});

test('probeServer: a listening server whose event loop is stuck is hung', async t => {
  const port = await startChild(HUNG, t);
  assert.equal(probeServer(port, 1), 'hung');
});

test('probeServer: a port nobody listens on is refused', async () => {
  assert.equal(probeServer(await freePort(), 1), 'refused');
});

test('waitForServer: waits for a service that is still starting', async t => {
  const port = await freePort();
  const late = `setTimeout(() => require('http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1'), 700);
require('fs').writeSync(1, '${port}\\n');`;
  await startChild(late, t);
  assert.equal(waitForServer(port, { attempts: 10, delayMs: 200, timeoutSeconds: 1 }), 'ok');
});

test('waitForServer: reports a hung service without retrying forever', async t => {
  const port = await startChild(HUNG, t);
  const started = Date.now();
  assert.equal(waitForServer(port, { attempts: 10, delayMs: 200, timeoutSeconds: 1 }), 'hung');
  assert.ok(Date.now() - started < 3000, 'hung is final and must not be retried');
});
