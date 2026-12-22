// 文件系统存储：实现 src/worker 所需的 R2 子集，所有照片与元数据留在本机 data/ 目录。
// 不依赖 Cloudflare R2 / KV / 任何外部对象存储。

import { readFile, writeFile, mkdir, rename, unlink, stat, readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { resolve, dirname, join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

const SAFE_KEY = /^(photos\/[a-f0-9]{32}\.(jpeg|png|webp|heic)|checks\/[a-f0-9-]+|meta\/[a-z0-9._-]+)$/;
const MIME = {
  jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic',
  json: 'application/json;charset=utf-8',
};

function guessMime(key) {
  return MIME[String(key).split('.').pop()] || 'application/octet-stream';
}

export function createFsBucket(dataDir) {
  const root = resolve(dataDir);
  const metaFile = join(root, 'meta', 'objects.json');
  let meta = null;
  let metaWriting = Promise.resolve();
  let lock = Promise.resolve();

  const loadMeta = async () => {
    if (meta) return meta;
    try {
      meta = JSON.parse(await readFile(metaFile, 'utf8'));
    } catch {
      meta = {};
    }
    return meta;
  };

  // 串行化所有写操作，替代 R2 的 onlyIf 乐观锁（单进程内强一致）
  const withLock = (fn) => {
    const next = lock.then(fn, fn);
    lock = next.catch(() => {});
    return next;
  };

  const saveMeta = () => {
    metaWriting = metaWriting.then(async () => {
      const tmp = metaFile + '.tmp';
      await mkdir(dirname(metaFile), { recursive: true });
      await writeFile(tmp, JSON.stringify(meta));
      await rename(tmp, metaFile);
    }).catch(() => {});
    return metaWriting;
  };

  const pathOf = (key) => {
    if (!SAFE_KEY.test(key)) throw Object.assign(new Error('invalid key'), { status: 400 });
    const full = resolve(root, key);
    if (relative(root, full).startsWith('..') || full.includes(sep + '..')) {
      throw Object.assign(new Error('invalid key'), { status: 400 });
    }
    return full;
  };

  const objectOf = (key, info) => ({
    key,
    size: info.size || 0,
    etag: info.etag || null,
    httpEtag: info.etag || null,
    uploaded: info.uploaded ? new Date(info.uploaded) : new Date(),
    httpMetadata: info.httpMetadata || { contentType: guessMime(key) },
    customMetadata: info.customMetadata || {},
    get body() { return createReadStream(pathOf(key)); },
    arrayBuffer: async () => {
      const buf = await readFile(pathOf(key));
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
    text: async () => readFile(pathOf(key), 'utf8'),
  });

  return {
    root,
    async get(key) {
      const full = pathOf(key);
      const m = await loadMeta();
      let info = m[key];
      let st;
      try { st = await stat(full); } catch { return null; }
      if (!info) info = { size: st.size, etag: null };
      return objectOf(key, { ...info, size: st.size });
    },

    put(key, value, opts = {}) {
      return withLock(async () => {
        const full = pathOf(key);
        const m = await loadMeta();
        const old = m[key];
        if (opts.onlyIf?.etagDoesNotMatch === '*' && old) {
          throw Object.assign(new Error('precondition failed'), { status: 412 });
        }
        if (opts.onlyIf?.etagMatches && opts.onlyIf.etagMatches !== (old?.etag || null)) {
          throw Object.assign(new Error('precondition failed'), { status: 412 });
        }
        const chunks = [];
        if (typeof value === 'string') chunks.push(Buffer.from(value));
        else if (Buffer.isBuffer(value) || value instanceof Uint8Array) chunks.push(Buffer.from(value));
        else if (value instanceof ArrayBuffer) chunks.push(Buffer.from(value));
        else if (value && typeof value.getReader === 'function') {
          const reader = value.getReader();
          for (;;) {
            const { done, value: c } = await reader.read();
            if (done) break;
            chunks.push(Buffer.from(c));
          }
        } else for await (const c of value) chunks.push(Buffer.from(c));
        const bytes = Buffer.concat(chunks);
        const etag = '"' + createHash('sha256').update(bytes).digest('hex').slice(0, 32) + '"';
        await mkdir(dirname(full), { recursive: true });
        const tmp = full + '.' + process.pid + '.' + Date.now() + '.tmp';
        await writeFile(tmp, bytes);
        await rename(tmp, full);
        m[key] = {
          size: bytes.length,
          etag,
          uploaded: old?.uploaded || new Date().toISOString(),
          httpMetadata: opts.httpMetadata || { contentType: guessMime(key) },
          customMetadata: opts.customMetadata || {},
        };
        await saveMeta();
        return objectOf(key, m[key]);
      });
    },

    delete(key) {
      return withLock(async () => {
        const full = pathOf(key);
        try { await unlink(full); } catch {}
        const m = await loadMeta();
        if (m[key]) { delete m[key]; await saveMeta(); }
      });
    },

    async list({ prefix = '' } = {}) {
      const m = await loadMeta();
      const objects = [];
      // 以磁盘为准，避免对象元数据文件缺失时漏掉历史照片
      const dir = prefix.startsWith('photos/') ? join(root, 'photos') : root;
      let entries = [];
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { entries = []; }
      for (const e of entries) {
        if (!e.isFile()) continue;
        const key = prefix.startsWith('photos/') ? 'photos/' + e.name : relative(root, join(dir, e.name)).split(sep).join('/');
        if (!key.startsWith(prefix) || !SAFE_KEY.test(key)) continue;
        const info = m[key] || {};
        try {
          const st = await stat(pathOf(key));
          objects.push(objectOf(key, { ...info, size: st.size }));
        } catch {}
      }
      return { objects, truncated: false, cursor: null };
    },

    // 供服务端导出脚本生成 manifest.json
    async manifest(scope = 'approved') {
      const { loadRecords } = await import('../src/worker/store.js');
      const { records } = await loadRecords(this);
      const list = scope === 'all' ? records : records.filter((r) => r.status === 'approved');
      return {
        title: process.env.SITE_TITLE || '香伴这一年',
        exportedAt: new Date().toISOString(),
        photos: list.map((r) => ({
          file: r.key,
          name: r.name || '匿名',
          author: r.name || '匿名',
          note: r.note,
          shotAt: r.shotAt,
        })),
      };
    },
  };
}
