const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

test('網站使用指定 PORT，資料庫不可用時健康檢查與前端仍可回應', { timeout: 15000 }, async t => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));

  const child = spawn(process.execPath, ['backend/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env, PORT: String(port), MCP_ENABLED:'false',
      DB_HOST: '127.0.0.1', DB_PORT: '1', DB_USER: 'health-check',
      DB_PASSWORD: '', DB_NAME: 'unreachable_health_check', DB_SSL: 'false', DB_SSL_CA: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server startup timed out')), 8000);
    let output = '';
    const finish = error => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    child.once('error', finish);
    child.once('exit', code => finish(new Error(`Server exited before request: ${code}`)));
    child.stderr.resume();
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes(`listening on 0.0.0.0:${port}`)) finish();
    });
  });

  const health = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) });
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, service: 'brewfolio' });
  const page = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3000) });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<script src="\/journal\.js"><\/script>/);
  const script = await fetch(`http://127.0.0.1:${port}/journal.js`);
  assert.equal(script.status, 200);
  assert.match(await script.text(), /const API = '\/api';/);
  assert.doesNotMatch(html, /http:\/\/\$\{window\.location\.hostname\}:3001/);
});
