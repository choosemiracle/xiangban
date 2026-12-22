// 内存模拟 R2 桶（支持条件写、customMetadata、list 分页）
export function createBucket() {
  const rows = new Map();
  const etagOf = async (bytes) => {
    const h = await crypto.subtle.digest('SHA-256', bytes);
    return '"' + [...new Uint8Array(h)].map((n) => n.toString(16).padStart(2, '0')).join('') + '"';
  };
  return {
    rows,
    async put(key, value, options = {}) {
      const bytes = value instanceof Uint8Array ? value
        : value instanceof ArrayBuffer ? new Uint8Array(value)
          : new Uint8Array(await new Response(value).arrayBuffer());
      const existing = rows.get(key);
      if (options.onlyIf?.etagDoesNotMatch === '*' && existing) {
        const e = new Error('Precondition failed'); e.status = 412; throw e;
      }
      const etag = await etagOf(bytes);
      if (options.onlyIf?.etagMatches && options.onlyIf.etagMatches !== (existing?.etag || etag)) {
        const e = new Error('Precondition failed'); e.status = 412; throw e;
      }
      rows.set(key, {
        key, bytes, etag, httpEtag: etag,
        customMetadata: options.customMetadata || {},
        httpMetadata: options.httpMetadata || {},
        size: bytes.length, uploaded: existing?.uploaded || new Date(),
      });
    },
    async get(key) {
      const r = rows.get(key);
      if (!r) return null;
      return {
        ...r,
        text: async () => new TextDecoder().decode(r.bytes),
        arrayBuffer: async () => r.bytes.slice().buffer,
        body: r.bytes.slice(),
      };
    },
    async delete(key) { rows.delete(key); },
    async list({ prefix = '', cursor } = {}) {
      const all = [...rows.values()].filter((o) => o.key.startsWith(prefix))
        .map((o) => ({ key: o.key, size: o.size, etag: o.etag, uploaded: o.uploaded, customMetadata: o.customMetadata }));
      const start = Number(cursor || 0);
      const page = all.slice(start, start + 100);
      return { objects: page, truncated: start + 100 < all.length, cursor: String(start + 100) };
    },
  };
}
