// 自托管 Node 服务端到端测试（文件系统存储 + 同源前后端）
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const dataDir = await mkdtemp(join(tmpdir(), 'xiangban-server-'));
const port = 19787;
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, [join(root, 'server', 'index.mjs')], {
  env: {
    ...process.env,
    PORT: String(port), HOST: '127.0.0.1', XIANGBAN_DATA: dataDir,
    ADMIN_PASSWORD: 'secret-123', SESSION_SECRET: 'test-session-secret', MODERATION: 'off',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let stderr = '';
child.stderr.on('data', (d) => { stderr += d; });

async function ready() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + '/'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server failed to start: ' + stderr);
}

try {
  await ready();
  const page = await (await fetch(base + '/')).text();
  assert(page.includes("const API='';"), '公开页应同源上传');
  assert.equal((await fetch(base + '/admin.js')).status, 200);
  assert.equal((await fetch(base + '/vendor/jszip.min.js')).status, 200);

  const tea = await (await fetch(base + '/tea.jpg')).blob();
  const upload = (id, author, note, check) => {
    const f = new FormData();
    f.append('photo', tea, 'tea.jpg');
    f.append('author', author);
    f.append('note', note);
    if (check) f.append('check', '1');
    return fetch(base + '/upload/' + id.toString(16).padStart(32, '0'), {
      method: 'POST', headers: { Origin: base }, body: f,
    });
  };
  let r = await upload(1, '阿香', '茶席初暖');
  assert.equal(r.status, 200);
  assert.equal((await r.json()).saved, true);
  assert.equal((await upload(2, '', '窗外的光')).status, 200);
  assert.equal((await upload(3, '', '', true)).status, 200);

  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ password: 'secret-123' }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const authed = (p, init = {}) => fetch(base + p, {
    ...init, headers: { ...(init.headers || {}), Cookie: cookie, Origin: base },
  });

  assert.equal((await fetch(base + '/api/photos')).status, 403);
  const data = await (await authed('/api/photos')).json();
  assert.equal(data.photos.length, 2);
  assert.equal(data.photos.find((x) => x.name === '阿香').note, '茶席初暖');
  const key = data.photos[0].key;
  assert.equal((await fetch(base + '/' + key)).status, 403);
  assert.deepEqual(await (await authed('/' + key)).arrayBuffer(), await tea.arrayBuffer());

  const id = data.photos[0].id;
  r = await authed('/api/photos/' + id, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ featured: true, note: '已修订' }),
  });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).photo.note, '已修订');
  assert.equal((await authed('/api/photos/' + id, { method: 'DELETE' })).status, 200);
  assert.equal((await (await authed('/api/photos')).json()).photos.length, 1);
  console.log('PASS server.mjs');
} finally {
  child.kill('SIGTERM');
  await rm(dataDir, { recursive: true, force: true });
}
