// 前后端共享的常量与数据规范化，纯 JS（无 Node / 浏览器专有 API）

export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;
export const MAX_AUTHOR_LEN = 40;
export const MAX_NOTE_LEN = 200;
export const MAX_WISH_LEN = 500;
export const ID_PATTERN = /^[a-f0-9]{32}$/;
export const KEY_PATTERN = /^photos\/[a-f0-9]{32}\.(jpeg|png|webp|heic)$/;
export const INDEX_KEY = 'meta/index.json';
export const DEFAULT_BACKEND = 'https://xiangban-memories-2026.workspace-384571.chatgpt.site';
export const GITHUB_ORIGIN = 'https://choosemiracle.github.io';

export const STATUS = Object.freeze({
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
});

/** 通过文件头魔数识别原图格式，不做任何重编码。 */
export function detectExt(bytes) {
  const h = String.fromCharCode(...bytes.slice(0, 16));
  if (h.startsWith('\xff\xd8\xff')) return 'jpeg';
  if (h.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (h.startsWith('RIFF') && h.slice(8, 12) === 'WEBP') return 'webp';
  if (/^ftyp(heic|heix|hevc|hevx|mif1|msf1)/.test(h.slice(4))) return 'heic';
  return null;
}

export const EXT_MIME = Object.freeze({
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
});

export function b64encode(text) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

export function b64decode(text) {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
  } catch {
    return '{}';
  }
}

/** 旧版 R2 customMetadata.data 只含 { name, note }；保持解码兼容。 */
export function decodeLegacyData(encoded) {
  if (!encoded) return {};
  try {
    const obj = JSON.parse(b64decode(encoded));
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}

/** 写入 R2 customMetadata.data：保留旧字段，附加管理字段，仍是 base64 纯 ASCII。 */
export function encodeRecordData(rec) {
  return b64encode(JSON.stringify({
    name: rec.name || '',
    note: rec.note || '',
    wish: rec.wish || '',
    status: rec.status || STATUS.APPROVED,
    featured: !!rec.featured,
    order: rec.order || 0,
    shotAt: rec.shotAt || null,
    submittedAt: rec.submittedAt || null,
    updatedAt: rec.updatedAt || null,
    sha256: rec.sha256 || null,
    fileModified: rec.fileModified || null,
    width: rec.width || null,
    height: rec.height || null,
  }));
}

export function cleanText(v, max) {
  return String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
}

/** 从 R2 对象列表条目与索引记录融合出标准照片记录。 */
export function normalizeRecord(raw, object = null) {
  const key = raw.key || object?.key || '';
  const parts = key.split('/');
  const id = (parts[1] || '').replace(/\.[^.]+$/, '');
  const ext = (parts[1] || '').split('.').pop();
  const legacy = decodeLegacyData(object?.customMetadata?.data);
  const uploaded = object?.uploaded ? new Date(object.uploaded) : null;
  const submittedAt = raw.submittedAt || (uploaded ? uploaded.toISOString() : null);
  return {
    id,
    key,
    ext,
    name: cleanText(raw.name ?? legacy.name, MAX_AUTHOR_LEN),
    // 匿名提交时 name 为 ''，前端展示为「匿名」
    note: cleanText(raw.note ?? legacy.note, MAX_NOTE_LEN),
    // 寄语是整次投稿的一句话，同一批照片会各存一份，便于后台逐张查看与导出
    wish: cleanText(raw.wish, MAX_WISH_LEN),
    status: [STATUS.PENDING, STATUS.APPROVED, STATUS.REJECTED].includes(raw.status)
      ? raw.status
      : STATUS.APPROVED, // 历史照片默认已通过，保证原有数据不丢失
    featured: !!raw.featured,
    order: Number.isFinite(Number(raw.order)) ? Number(raw.order)
      : (uploaded ? uploaded.getTime() : Date.now()),
    shotAt: typeof raw.shotAt === 'string' && raw.shotAt ? raw.shotAt : null,
    submittedAt,
    updatedAt: raw.updatedAt || submittedAt,
    size: Number(raw.size ?? object?.size ?? 0),
    sha256: raw.sha256 || null,
    fileModified: Number(raw.fileModified) || null,
    width: Number(raw.width) || null,
    height: Number(raw.height) || null,
    etag: object?.etag || raw.etag || null,
  };
}

export function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** 判断是否为重复照片（优先 SHA-256，历史照片回退 R2 ETag + 大小）。 */
export function duplicateKey(rec) {
  if (rec.sha256) return 'sha:' + rec.sha256;
  if (rec.etag && rec.size) return 'etag:' + rec.etag.replace(/["']/g, '') + ':' + rec.size;
  return null;
}

export function duplicateGroups(records) {
  const groups = new Map();
  for (const r of records) {
    const k = duplicateKey(r);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r.id);
  }
  return [...groups.values()].filter((ids) => ids.length > 1);
}
