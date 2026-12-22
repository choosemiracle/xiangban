// 香伴这一年 · 自托管 Node 服务
// 前后端、原图、元数据、导出任务全部在本机；不依赖 GitHub Pages / Cloudflare / 外部存储。

import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../src/worker/index.js';
import { createFsBucket } from './storage.mjs';
import { isAdmin, csrfOk } from '../src/worker/auth.js';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const dataDir = resolve(process.env.XIANGBAN_DATA || join(root, 'data'));
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const EXPORT_SCRIPT = join(root, 'tools', 'export', 'export.py');
const jobsDir = join(dataDir, 'exports');

const env = {
  BUCKET: createFsBucket(dataDir),
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || '',
  SESSION_SECRET: process.env.SESSION_SECRET || '',
  OWNER_EMAIL: process.env.OWNER_EMAIL || '',
  TRUST_GATEWAY_HEADER: process.env.TRUST_GATEWAY_HEADER || '',
  MODERATION: process.env.MODERATION === 'off' ? 'off' : 'true',
  SITE_TITLE: process.env.SITE_TITLE || '香伴这一年',
  GITHUB_ORIGIN: process.env.GITHUB_ORIGIN || 'https://memory.inwardlight.space',
};

if (!env.SESSION_SECRET) {
  console.error('请先设置 SESSION_SECRET（随机长字符串）');
  process.exit(1);
}
if (!env.ADMIN_PASSWORD && !env.OWNER_EMAIL) {
  console.error('请先设置 ADMIN_PASSWORD 或 OWNER_EMAIL');
  process.exit(1);
}

await mkdir(jobsDir, { recursive: true });
await mkdir(join(dataDir, 'bgm'), { recursive: true });

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json;charset=utf-8', 'Cache-Control': 'no-store' },
});
const reject = (status) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });

const JOB_ID = /^[a-f0-9-]{36}$/;
const jobs = new Map();

function jobFile(id) { return join(jobsDir, id + '.json'); }
async function saveJob(id) { await writeFile(jobFile(id), JSON.stringify(jobs.get(id))); }
async function getJob(id) {
  if (jobs.has(id)) return jobs.get(id);
  try { const j = JSON.parse(await readFile(jobFile(id), 'utf8')); jobs.set(id, j); return j; }
  catch { return null; }
}

async function runExportJob(id, opts) {
  const job = jobs.get(id);
  try {
    // 每次导出前刷新 manifest，确保审核/排序/留言为最新
    const manifest = await env.BUCKET.manifest(opts.scope === 'all' ? 'all' : 'approved');
    await writeFile(join(dataDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    const stem = join(jobsDir, id);
    const args = [
      '--dir', dataDir, '--aspect', opts.aspect, '--interval', String(opts.interval),
      '--out', stem + '.mp4', '--pdf', stem + '.pdf',
    ];
    if (opts.bgm) args.push('--bgm', join(dataDir, 'bgm', opts.bgm));
    const code = await new Promise((done) => {
      const p = spawn('python3', [EXPORT_SCRIPT, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      let log = '';
      p.stdout.on('data', (d) => { log += d; });
      p.stderr.on('data', (d) => { log += d; });
      p.on('error', () => done(127));
      p.on('exit', (c) => {
        if (c !== 0) console.error('[export]', id, log.slice(-2000));
        done(c);
      });
    });
    if (code !== 0) throw new Error('导出命令执行失败（请确认已安装 FFmpeg 与 Pillow）');
    job.status = 'done';
    await saveJob(id);
  } catch (e) {
    job.status = 'error';
    job.error = String(e.message || e);
    await saveJob(id);
  }
}

async function handleExportApi(req, env, p) {
  if (!p.startsWith('/api/export/')) return null;
  if (!await isAdmin(req, env)) return reject(403);
  if (!csrfOk(req, env)) return reject(403);

  // 列出可选背景音乐
  if (p === '/api/export/bgm' && req.method === 'GET') {
    const { readdir } = await import('node:fs/promises');
    let files = [];
    try { files = (await readdir(join(dataDir, 'bgm'))).filter((f) => /\.(mp3|m4a|wav|aac|ogg)$/i.test(f)); }
    catch {}
    return json({ bgm: files });
  }

  if (p === '/api/export/job' && req.method === 'POST') {
    let body;
    try { body = await req.json(); } catch { return reject(400); }
    const aspect = body.aspect === '9:16' ? '9:16' : '16:9';
    const interval = Math.min(30, Math.max(1, Number(body.interval) || 4));
    const bgm = typeof body.bgm === 'string' && /^[\w.\-]+\.(mp3|m4a|wav|aac|ogg)$/i.test(body.bgm) ? body.bgm : '';
    const id = randomUUID();
    const job = { id, status: 'running', kind: body.kind === 'pdf' ? 'pdf' : 'video', aspect, interval, createdAt: new Date().toISOString() };
    jobs.set(id, job);
    await saveJob(id);
    runExportJob(id, { aspect, interval, bgm, scope: body.scope });
    return json({ job }, 202);
  }

  const m = /^\/api\/export\/job\/([a-f0-9-]{36})(?:\/(download|video|pdf))?$/.exec(p);
  if (m) {
    const id = m[1];
    if (!JOB_ID.test(id)) return reject(400);
    const job = await getJob(id);
    if (!job) return reject(404);
    const kind = m[2];
    if (!kind) return json({ job });
    if (job.status !== 'done') return reject(409);
    const ext = kind === 'pdf' || (kind === 'download' && job.kind === 'pdf') ? '.pdf' : '.mp4';
    const file = join(jobsDir, id) + ext;
    try {
      const st = await stat(file);
      const stream = Readable.toWeb(createReadStream(file));
      return new Response(stream, {
        headers: {
          'Content-Type': kind === 'pdf' ? 'application/pdf' : 'video/mp4',
          'Content-Length': String(st.size),
          'Content-Disposition': 'attachment; filename="xiangban-' + id.slice(0, 8) + '.' + (kind === 'pdf' ? 'pdf' : 'mp4') + '"',
          'Cache-Control': 'private,no-store',
        },
      });
    } catch { return reject(404); }
  }
  return null;
}

export function startServer() {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
      else if (v) headers.set(k, v);
    }
    const u = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const request = new Request(u, { method: req.method, headers, body });

    let r;
    try {
      r = await handleExportApi(request, env, u.pathname);
      if (!r) r = await worker.fetch(request, env);
    } catch (err) {
      console.error('[server]', req.method, u.pathname, err);
      r = reject(500);
    }
    r.headers.forEach((v, k) => res.appendHeader(k, v));
    if (!r.headers.has('x-content-type-options')) res.appendHeader('X-Content-Type-Options', 'nosniff');
    res.writeHead(r.status);
    if (!r.body || req.method === 'HEAD') { res.end(); return; }
    Readable.fromWeb(r.body).pipe(res);
  });
  server.listen(PORT, HOST, () => {
    console.log(`香伴这一年已启动：http://${HOST}:${PORT} · 数据目录 ${dataDir}`);
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) startServer();
