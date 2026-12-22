// 上传接口与管理后台 API

import {
  MAX_PHOTO_BYTES, MAX_AUTHOR_LEN, MAX_NOTE_LEN, MAX_WISH_LEN, ID_PATTERN, KEY_PATTERN,
  STATUS, GITHUB_ORIGIN, detectExt, EXT_MIME, cleanText, encodeRecordData,
  escapeHtml, duplicateGroups, normalizeRecord,
} from '../shared/model.js';
import { EXIF_SCAN_BYTES, readExifDate } from './exif.js';
import { loadRecords, mutateIndex, syncObjectMetadata } from './store.js';
import { authMode, csrfOk, isAdmin, login, logoutCookie } from './auth.js';

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json;charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
const reject = (status, text) => new Response(text || null, { status, headers: { 'Cache-Control': 'no-store' } });

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((n) => n.toString(16).padStart(2, '0')).join('');
}

function validSha(v) {
  return typeof v === 'string' && /^[a-f0-9]{64}$/i.test(v) ? v.toLowerCase() : null;
}

/** 公开上传：保留原图字节，幂等；每张照片独立提交以便进度与失败重试。 */
export async function handleUpload(req, env, id) {
  const u = new URL(req.url);
  const origin = req.headers.get('Origin');
  const allowOrigin = env.GITHUB_ORIGIN || GITHUB_ORIGIN;
  if (![allowOrigin, u.origin].includes(origin)) return reject(403);
  if (Number(req.headers.get('Content-Length')) > MAX_PHOTO_BYTES + 1024 * 1024) return reject(413);

  const form = await req.formData().catch(() => null);
  const file = form?.get('photo');
  if (!file?.size || file.size > MAX_PHOTO_BYTES) return reject(413);

  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const ext = detectExt(head);
  if (!ext) return reject(415);

  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = await sha256Hex(bytes);

  // 保留旧 check=1 的读写一致性探针
  const probe = form.get('check') === '1';
  if (probe) {
    if (file.size > 180000) return reject(413);
    const key = 'checks/' + crypto.randomUUID();
    const info = { name: cleanText(form.get('author'), MAX_AUTHOR_LEN), note: cleanText(form.get('note'), MAX_NOTE_LEN) };
    const data = encodeRecordData(info);
    await env.BUCKET.put(key, bytes, { customMetadata: { data }, httpMetadata: { contentType: EXT_MIME[ext] } });
    try {
      const r = await env.BUCKET.get(key);
      const stored = new Uint8Array(await r.arrayBuffer());
      if (!r || r.customMetadata?.data !== data || stored.length !== bytes.length || !stored.every((v, i) => v === bytes[i])) {
        return reject(500);
      }
    } finally {
      await env.BUCKET.delete(key);
    }
    return json({ saved: true, check: true });
  }

  const key = `photos/${id}.${ext}`;
  const existing = await env.BUCKET.get(key);
  if (existing) return json({ saved: true, id, status: 'existing' }); // 重试幂等

  const clientSha = validSha(form.get('sha256'));
  if (clientSha && clientSha !== sha256) return reject(400, '文件校验失败，请重试');

  const exifDate = readExifDate(bytes.slice(0, EXIF_SCAN_BYTES));
  const shotAt = exifDate || cleanText(form.get('shotAt'), 40) || null;
  const fileModified = Number(form.get('fileModified')) || null;
  const width = Number(form.get('width')) || null;
  const height = Number(form.get('height')) || null;
  const now = new Date().toISOString();
  const status = env.MODERATION === 'off' ? STATUS.APPROVED : STATUS.PENDING;
  const rec = {
    id, key, ext,
    name: cleanText(form.get('author'), MAX_AUTHOR_LEN),
    note: cleanText(form.get('note'), MAX_NOTE_LEN),
    wish: cleanText(form.get('wish'), MAX_WISH_LEN),
    status, featured: false,
    order: Date.now(),
    shotAt, submittedAt: now, updatedAt: now,
    size: bytes.length, sha256, fileModified, width, height,
  };

  await env.BUCKET.put(key, bytes, {
    onlyIf: { etagDoesNotMatch: '*' },
    customMetadata: { data: encodeRecordData(rec) },
    httpMetadata: { contentType: EXT_MIME[ext] },
  });

  // 索引写入失败不影响照片已成功保存（下次读取会自动合并）
  try {
    await mutateIndex(env.BUCKET, (map) => { map[id] = rec; return rec; });
  } catch { /* 忽略索引并发冲突，后台读取时自愈 */ }
  return json({ saved: true, id, status });
}

function csvCell(v) {
  const s = String(v ?? '');
  return '"' + (/^[\s]*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
}

function buildCsv(records) {
  const header = ['文件名', '姓名', '寄语', '留言', '拍摄时间', '提交时间（北京时间）', '审核状态', '精选'];
  const lines = records.map((r) => [
    r.key.slice(7), r.name || '匿名', r.wish, r.note, r.shotAt || '',
    r.submittedAt ? new Date(r.submittedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '',
    r.status, r.featured ? '是' : '否',
  ].map(csvCell).join(','));
  return '\uFEFF' + header.map(csvCell).join(',') + '\r\n' + lines.join('\r\n');
}

/** 鉴权与管理员 API。返回 null 表示路由未匹配。 */
export async function handleAdminApi(req, env, p) {
  const u = new URL(req.url);
  if (p === '/api/login' && req.method === 'POST') {
    const r = await login(req, env);
    return r.ok
      ? json({ ok: true }, 200, { 'Set-Cookie': r.cookie })
      : json({ ok: false, reason: r.reason }, r.reason === 'rate_limited' ? 429 : 401);
  }
  if (p === '/api/logout' && req.method === 'POST') {
    return json({ ok: true }, 200, { 'Set-Cookie': logoutCookie() });
  }

  // 以下全部必须管理员身份
  if (!await isAdmin(req, env)) return reject(403);
  // 网关可信邮箱已由网关注入，不额外做同源检查；密码会话Cookie需防跨站写操作
  const gatewayAuth = env.TRUST_GATEWAY_HEADER === 'true'
    && env.OWNER_EMAIL
    && req.headers.get('oai-authenticated-user-email')?.toLowerCase() === env.OWNER_EMAIL.toLowerCase();
  if (!gatewayAuth && !csrfOk(req, env)) return reject(403);
  const { records } = await loadRecords(env.BUCKET);

  if (p === '/api/me' && req.method === 'GET') {
    return json({ admin: true, mode: authMode(env), moderation: env.MODERATION !== 'off', count: records.length });
  }

  if (p === '/api/photos' && req.method === 'GET') {
    return json({
      photos: records,
      duplicates: duplicateGroups(records),
      moderation: env.MODERATION !== 'off',
      title: env.SITE_TITLE || '香伴这一年',
    });
  }

  if (p === '/api/manifest' && req.method === 'GET') {
    const scope = u.searchParams.get('scope') || 'approved';
    const list = scope === 'all' ? records : records.filter((r) => r.status === STATUS.APPROVED);
    return json({
      title: env.SITE_TITLE || '香伴这一年',
      exportedAt: new Date().toISOString(),
      baseUrl: u.origin,
      photos: list.map((r) => ({ ...r, file: 'photos/' + r.key.slice(7), url: '/' + r.key })),
    });
  }

  if (p === '/export.csv' && req.method === 'GET') {
    const scope = u.searchParams.get('scope') || 'all';
    const list = scope === 'approved' ? records.filter((r) => r.status === STATUS.APPROVED) : records;
    return new Response(buildCsv(list), {
      headers: {
        'Content-Type': 'text/csv;charset=utf-8',
        'Content-Disposition': 'attachment; filename="xiangban.csv"',
        'Cache-Control': 'no-store',
      },
    });
  }

  if (req.method === 'PATCH' && p.startsWith('/api/photos/')) {
    const id = p.slice('/api/photos/'.length);
    if (!ID_PATTERN.test(id)) return reject(400);
    let body;
    try { body = await req.json(); } catch { return reject(400); }
    const updated = await mutateIndex(env.BUCKET, (map) => {
      const rec = map[id];
      if (!rec) return null;
      if ('name' in body) rec.name = cleanText(body.name, MAX_AUTHOR_LEN);
      if ('note' in body) rec.note = cleanText(body.note, MAX_NOTE_LEN);
      if ('wish' in body) rec.wish = cleanText(body.wish, MAX_WISH_LEN);
      if ('status' in body && Object.values(STATUS).includes(body.status)) rec.status = body.status;
      if ('featured' in body) rec.featured = !!body.featured;
      if ('shotAt' in body) rec.shotAt = cleanText(body.shotAt, 40) || null;
      if ('order' in body && Number.isFinite(Number(body.order))) rec.order = Number(body.order);
      rec.updatedAt = new Date().toISOString();
      return normalizeRecord(rec);
    });
    if (!updated) return reject(404);
    await syncObjectMetadata(env.BUCKET, updated);
    return json({ photo: updated });
  }

  if (req.method === 'DELETE' && p.startsWith('/api/photos/')) {
    const id = p.slice('/api/photos/'.length);
    if (!ID_PATTERN.test(id)) return reject(400);
    const removed = await mutateIndex(env.BUCKET, (map, byKey) => {
      const rec = map[id];
      if (!rec) return null;
      delete map[id];
      return rec;
    });
    if (!removed) return reject(404);
    await env.BUCKET.delete(removed.key);
    return json({ deleted: true, id });
  }

  if (p === '/api/batch' && req.method === 'POST') {
    let body;
    try { body = await req.json(); } catch { return reject(400); }
    const ids = Array.isArray(body.ids) ? body.ids.filter((x) => ID_PATTERN.test(String(x))).map(String) : [];
    const action = String(body.action || '');
    if (!ids.length) return json({ updated: 0 });
    if (!['approve', 'reject', 'feature', 'unfeature', 'delete', 'reorder'].includes(action)) return reject(400);

    const result = await mutateIndex(env.BUCKET, (map) => {
      const now = new Date().toISOString();
      if (action === 'reorder') {
        const base = Math.min(...ids.map((id) => Number(map[id]?.order) || 0), Date.now());
        ids.forEach((id, i) => { if (map[id]) { map[id].order = base + i; map[id].updatedAt = now; } });
        return { updated: ids.length, ids, deleted: [] };
      }
      const deleted = [];
      let updated = 0;
      for (const id of ids) {
        const rec = map[id];
        if (!rec) continue;
        if (action === 'delete') { delete map[id]; deleted.push(rec.key); }
        else if (action === 'approve') { rec.status = STATUS.APPROVED; rec.updatedAt = now; }
        else if (action === 'reject') { rec.status = STATUS.REJECTED; rec.updatedAt = now; }
        else if (action === 'feature') { rec.featured = true; rec.updatedAt = now; }
        else if (action === 'unfeature') { rec.featured = false; rec.updatedAt = now; }
        else continue;
        updated++;
      }
      return { updated, ids, deleted };
    });
    if (!result) return reject(404);
    for (const key of result.deleted) await env.BUCKET.delete(key);
    return json(result);
  }

  return null;
}

/** 兼容旧版 /admin 与 /export.csv 的直接访问重定向到后台页面。 */
export { escapeHtml };
