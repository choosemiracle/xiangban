// R2 未开通时的应急存储层：用 Workers KV 实现 R2 的 get/put/delete/list 子集。
// 业务代码（api.js / store.js / pages.js）完全不感知底层差异；
// 开通 R2 后只需在 wrangler.toml 中把 PHOTOS_KV 绑定换回 [[r2_buckets]] BUCKET 即可无缝迁移。

const MIME = {
  jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic',
  json: 'application/json;charset=utf-8',
};

function guessMime(key) {
  const ext = String(key).split('.').pop();
  return MIME[ext] || 'application/octet-stream';
}

async function toBytes(value) {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  if (typeof value === 'string') return new TextEncoder().encode(value).buffer;
  if (value && typeof value.arrayBuffer === 'function') return value.arrayBuffer();
  if (value && typeof value.getReader === 'function') {
    const reader = value.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      chunks.push(bytes);
      total += bytes.byteLength;
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.byteLength; }
    return out.buffer;
  }
  throw new Error('unsupported value');
}

function toObject(entry) {
  return {
    key: entry.key,
    size: entry.value.byteLength,
    etag: entry.etag,
    httpMetadata: entry.httpMetadata,
    customMetadata: entry.customMetadata,
    body: new Blob([entry.value]).stream(),
    arrayBuffer: async () => entry.value,
    text: async () => new TextDecoder().decode(entry.value),
  };
}

export function createKvBucket(kv) {
  // KV 为最终一致（通常 <60s）；同 isolate 内保留短缓存让「刚传完就打开后台」立即可见
  const mem = new Map();
  const remember = (key, entry) => mem.set(key, { ...entry, at: Date.now() });
  const recall = (key) => {
    const e = mem.get(key);
    if (e && Date.now() - e.at < 60_000) return e;
    mem.delete(key);
    return null;
  };

  return {
    async get(key) {
      const cached = recall(key);
      if (cached) return toObject(cached);
      const { value, metadata } = await kv.getWithMetadata(key, 'arrayBuffer');
      if (value === null) return null;
      const entry = {
        key,
        value,
        etag: metadata?.etag || null,
        httpMetadata: { contentType: metadata?.contentType || guessMime(key) },
        customMetadata: metadata?.data ? { data: metadata.data } : {},
      };
      remember(key, entry);
      return toObject(entry);
    },

    async put(key, value, opts = {}) {
      if (opts.onlyIf?.etagDoesNotMatch === '*' && await this.get(key)) {
        throw new Error('precondition failed');
      }
      const buffer = await toBytes(value);
      const etag = '"' + await sha256Short(buffer) + '"';
      const meta = {
        data: opts.customMetadata?.data || null,
        contentType: opts.httpMetadata?.contentType || guessMime(key),
        etag,
        size: buffer.byteLength,
        uploaded: new Date().toISOString(),
      };
      await kv.put(key, buffer, { metadata: meta });
      remember(key, {
        key, value: buffer, etag,
        httpMetadata: { contentType: meta.contentType },
        customMetadata: meta.data ? { data: meta.data } : {},
      });
    },

    async delete(key) {
      mem.delete(key);
      await kv.delete(key);
    },

    async list({ prefix = '', cursor } = {}) {
      const page = await kv.list({ prefix, cursor, limit: 1000 });
      const objects = page.keys.map((k) => ({
        key: k.name,
        etag: k.metadata?.etag || null,
        size: k.metadata?.size || 0,
        uploaded: k.metadata?.uploaded ? new Date(k.metadata.uploaded) : undefined,
        httpMetadata: { contentType: k.metadata?.contentType || guessMime(k.name) },
        customMetadata: k.metadata?.data ? { data: k.metadata.data } : {},
      }));
      return { objects, truncated: !page.list_complete, cursor: page.cursor };
    },
  };
}

async function sha256Short(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].slice(0, 16).map((n) => n.toString(16).padStart(2, '0')).join('');
}
