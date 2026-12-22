// R2 索引层：照片原图仍在 photos/，管理字段集中在 meta/index.json
// 兼容旧版仅写 customMetadata.data 的照片，不重写任何原图字节

import { INDEX_KEY, KEY_PATTERN, normalizeRecord, encodeRecordData } from '../shared/model.js';

async function listPhotoObjects(db) {
  const objects = [];
  let cursor;
  do {
    const page = await db.list({ prefix: 'photos/', include: ['customMetadata'], cursor });
    objects.push(...page.objects);
    cursor = page.truncated ? page.cursor : null;
  } while (cursor);
  return objects.filter((o) => KEY_PATTERN.test(o.key));
}

async function readIndex(db) {
  const obj = await db.get(INDEX_KEY);
  if (!obj) return { map: {}, etag: null };
  try {
    const json = JSON.parse(await obj.text());
    return { map: json?.photos && typeof json.photos === 'object' ? json.photos : {}, etag: obj.httpEtag || obj.etag || null };
  } catch {
    return { map: {}, etag: obj.httpEtag || obj.etag || null };
  }
}

async function writeIndex(db, map, etag) {
  const body = JSON.stringify({ version: 2, updatedAt: new Date().toISOString(), photos: map });
  const opts = { httpMetadata: { contentType: 'application/json;charset=utf-8' } };
  if (etag) opts.onlyIf = { etagMatches: etag };
  await db.put(INDEX_KEY, body, opts);
}

/** 读取全量照片记录（按 order 升序），并自动把历史 R2 对象纳入索引。 */
export async function loadRecords(db) {
  const objects = await listPhotoObjects(db);
  const byKey = new Map(objects.map((o) => [o.key, o]));
  const { map } = await readIndex(db);
  let changed = false;
  const records = [];

  for (const obj of objects) {
    const id = obj.key.split('/')[1].replace(/\.[^.]+$/, '');
    const raw = map[id];
    if (!raw) {
      // 历史照片：从 customMetadata.data 恢复姓名和留言，默认视为已通过审核
      map[id] = normalizeRecord({ id, key: obj.key }, obj);
      changed = true;
    }
    const rec = normalizeRecord(map[id], obj);
    // 索引里残留的旧字段若缺失元数据，补充一次
    if (!map[id].sha256 && rec.etag && map[id].etag !== rec.etag) {
      map[id].etag = rec.etag;
      changed = true;
    }
    records.push(rec);
  }
  // 清理已删除对象在索引中的残留
  for (const id of Object.keys(map)) {
    if (!byKey.has(map[id]?.key) && !objects.some((o) => o.key === map[id]?.key)) {
      delete map[id];
      changed = true;
    }
  }
  if (changed) {
    try { await writeIndex(db, map, null); } catch { /* 并发写入失败时下次读取会重试 */ }
  }
  records.sort((a, b) => (a.order - b.order) || String(a.submittedAt).localeCompare(String(b.submittedAt)));
  return { records, map };
}

/** 在乐观锁保护下修改索引，冲突自动重试；mutator 返回给调用方的结果。 */
export async function mutateIndex(db, mutator, retries = 4) {
  for (let attempt = 0; attempt < retries; attempt++) {
    const objects = await listPhotoObjects(db);
    const byKey = new Map(objects.map((o) => [o.key, o]));
    const { map, etag } = await readIndex(db);
    let changed = false;
    for (const obj of objects) {
      const id = obj.key.split('/')[1].replace(/\.[^.]+$/, '');
      if (!map[id]) {
        map[id] = normalizeRecord({ id, key: obj.key }, obj);
        changed = true;
      }
    }
    const result = await mutator(map, byKey, objects);
    if (result === null) return null;
    try {
      await writeIndex(db, map, etag);
      return result;
    } catch (e) {
      if (attempt === retries - 1) throw e;
      // 412 冲突时重新读取再写
    }
  }
  return null;
}

/** 将索引记录写回对应对象的 customMetadata，便于单对象独立恢复。 */
export async function syncObjectMetadata(db, rec) {
  const obj = await db.get(rec.key);
  if (!obj) return;
  await db.put(rec.key, obj.body, {
    httpMetadata: obj.httpMetadata || { contentType: 'application/octet-stream' },
    customMetadata: { data: encodeRecordData(rec) },
  });
}
