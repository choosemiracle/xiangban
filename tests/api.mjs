// 管理后台、审核、排序、重复识别、登录鉴权与历史数据兼容测试
import worker from '../worker/index.js'
import assert from 'node:assert/strict'
import { createBucket } from './mock-r2.mjs'
import { b64encode, encodeRecordData, normalizeRecord } from '../src/shared/model.js'

const env = {
  OWNER_EMAIL: 'owner@example.org',
  TRUST_GATEWAY_HEADER: 'true',
  ADMIN_PASSWORD: 'xiangban-2026',
  SESSION_SECRET: 'a-long-random-session-secret',
  BUCKET: createBucket(),
}
const base = 'https://test.local'
const req = (p, opts = {}, admin = true) => worker.fetch(
  new Request(base + p, { ...opts, headers: { ...(admin ? { Authorization: 'none' } : {}), ...(opts.headers || {}) } }),
  env,
)
const get = (p, admin = true) => worker.fetch(
  new Request(base + p, { headers: admin ? { 'oai-authenticated-user-email': env.OWNER_EMAIL } : {} }), env,
)
const post = (p, body, admin = true) => worker.fetch(
  new Request(base + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(admin ? { 'oai-authenticated-user-email': env.OWNER_EMAIL } : {}) },
    body: JSON.stringify(body),
  }), env,
)

// 构造带 EXIF DateTimeOriginal 的 JPEG 字节
function exifJpeg(date = '2026:05:01 12:34:56') {
  const text = date + '\0'
  const tiff = new Uint8Array(44 + text.length)
  const dv = new DataView(tiff.buffer)
  dv.setUint8(0, 0x49); dv.setUint8(1, 0x49); dv.setUint16(2, 0x2a, true); dv.setUint32(4, 8, true)
  dv.setUint16(8, 1, true) // IFD0 entries
  dv.setUint16(10, 0x8769, true); dv.setUint16(12, 4, true); dv.setUint32(14, 1, true); dv.setUint32(18, 26, true)
  dv.setUint32(22, 0, true)
  dv.setUint16(26, 1, true) // Exif IFD entries
  dv.setUint16(28, 0x9003, true); dv.setUint16(30, 2, true); dv.setUint32(32, text.length, true); dv.setUint32(36, 44, true)
  dv.setUint32(40, 0, true)
  tiff.set(new TextEncoder().encode(text), 44)
  const app1 = new Uint8Array(6 + tiff.length)
  app1.set([0x45, 0x78, 0x69, 0x66, 0, 0])
  app1.set(tiff, 6)
  const out = new Uint8Array(4 + app1.length + 2)
  out.set([0xff, 0xd8, 0xff, 0xe1])
  out.set(app1, 4)
  out.set([0xff, 0xd9], out.length - 2)
  return out
}

const photoBytes = exifJpeg()
const photoBlob = new Blob([photoBytes], { type: 'image/jpeg' })
async function upload(id, { author = '', note = '', wish = '', bytes = photoBlob, origin = base, sha = '' } = {}) {
  const f = new FormData()
  f.append('photo', bytes, 'p.jpg')
  f.append('author', author)
  f.append('note', note)
  f.append('wish', wish)
  if (sha) f.append('sha256', sha)
  return worker.fetch(new Request(base + '/upload/' + id, { method: 'POST', headers: { Origin: origin }, body: f }), env)
}

// 1) 上传：EXIF 拍摄时间、署名、留言、审核状态、SHA-256
const id1 = 'a'.repeat(32), id2 = 'b'.repeat(32), id3 = 'c'.repeat(32)
const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', photoBytes))].map((n) => n.toString(16).padStart(2, '0')).join('')
let r = await upload(id1, { author: '阿香', note: '茶香还在', wish: '愿香伴年年有今日', sha: digest })
assert.equal(r.status, 200)
assert.equal((await r.json()).status, 'pending')
let data = await (await get('/api/photos')).json()
assert.equal(data.photos.length, 1)
assert.equal(data.photos[0].shotAt, '2026-05-01T12:34:56')
assert.equal(data.photos[0].sha256, digest)
assert.equal(data.photos[0].name, '阿香')
assert.equal(data.photos[0].note, '茶香还在')
assert.equal(data.photos[0].wish, '愿香伴年年有今日')

// 错误 sha256 应拒绝
assert.equal((await upload(id2, { sha: '0'.repeat(64) })).status, 400)

// 2) 重复照片：同内容不同 id
r = await upload(id2, { author: '匿名', note: '同一张' })
assert.equal(r.status, 200)
data = await (await get('/api/photos')).json()
assert.equal(data.duplicates.length, 1)
assert.deepEqual(data.duplicates[0].sort(), [id1, id2].sort())

// 3) 历史数据兼容：只有 customMetadata.data 的旧对象
const legacyId = 'd'.repeat(32)
const legacyBytes = exifJpeg('2025:12:31 08:00:00')
await env.BUCKET.put(`photos/${legacyId}.jpeg`, legacyBytes, {
  customMetadata: { data: b64encode(JSON.stringify({ name: '老友', note: '去年今日' })) },
  httpMetadata: { contentType: 'image/jpeg' },
})
data = await (await get('/api/photos')).json()
assert.equal(data.photos.length, 3)
const legacy = data.photos.find((p) => p.id === legacyId)
assert.equal(legacy.name, '老友')
assert.equal(legacy.note, '去年今日')
assert.equal(legacy.status, 'approved')

// 4) 密码登录与会话 Cookie
assert.equal((await post('/api/login', { password: 'wrong' }, false)).status, 401)
r = await post('/api/login', { password: env.ADMIN_PASSWORD }, false)
assert.equal(r.status, 200)
const cookie = r.headers.get('Set-Cookie').split(';')[0]
assert.match(cookie, /^xb_session=/)
const authed = (p, opts = {}) => worker.fetch(new Request(base + p, { ...opts, headers: { Cookie: cookie, ...(opts.headers || {}) } }), env)
assert.equal((await (await authed('/api/me')).json()).admin, true)
assert.equal((await authed('/' + legacy.key)).status, 200)
assert.equal((await get('/api/photos', false)).status, 403)

// 5) PATCH 编辑 / 精选 / 审核
r = await authed('/api/photos/' + id1, {
  method: 'PATCH', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: '阿香·改', note: '第一杯茶', wish: '愿香伴岁岁常相见', status: 'approved', featured: true, shotAt: '2026-05-02' }),
})
assert.equal(r.status, 200)
assert.equal((await r.json()).photo.featured, true)
assert.equal((await authed('/api/photos')).status, 200)
assert.equal((await (await authed('/api/photos')).json()).photos.find((p) => p.id === id1).wish, '愿香伴岁岁常相见')
// customMetadata 同步更新
const storedObj = await env.BUCKET.get('photos/' + id1 + '.jpeg')
assert.equal(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(storedObj.customMetadata.data), (c) => c.charCodeAt(0)))).name, '阿香·改')

// 6) 批量操作与手动排序
r = await authed('/api/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'approve', ids: [id2] }) })
assert.equal((await r.json()).updated, 1)
r = await authed('/api/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'reorder', ids: [id2, id1, legacyId] }) })
assert.equal(r.status, 200)
data = await (await authed('/api/photos')).json()
assert.deepEqual(data.photos.map((p) => p.id), [id2, id1, legacyId])

// 7) 导出清单与 CSV
const manifest = await (await authed('/api/manifest?scope=approved')).json()
assert.equal(manifest.photos.length, 3)
assert.equal(manifest.photos[0].url, '/photos/' + id2 + '.jpeg')
const csv = await (await authed('/export.csv')).text()
assert.match(csv, /阿香·改.*愿香伴岁岁常相见.*第一杯茶/)
assert.match(csv, /"寄语"|寄语/)

// 8) 删除单个与批量
assert.equal((await authed('/api/photos/' + id3, { method: 'DELETE' })).status, 404)
r = await authed('/api/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'delete', ids: [id2] }) })
assert.equal((await r.json()).deleted.length, 1)
assert.equal(await env.BUCKET.get('photos/' + id2 + '.jpeg'), null)
data = await (await authed('/api/photos')).json()
assert.equal(data.photos.length, 2)

// 9) 静态资源可访问
assert.equal((await get('/admin.css', false)).status, 200)
assert.equal((await get('/vendor/jszip.min.js', false)).status, 200)
assert.equal((await get('/vendor/pptxgenjs.min.js', false)).status, 200)
assert.equal((await get('/tea.jpg', false)).status, 200)
assert.equal((await get('/api/me', false)).status, 200)
assert.equal((await (await get('/api/me', false)).json()).admin, false)

// 10) 未显式信任网关时，伪造 oai-authenticated-user-email 不得提权
const untrusted = { ...env, TRUST_GATEWAY_HEADER: undefined }
const forged = await worker.fetch(new Request(base + '/api/photos', {
  headers: { 'oai-authenticated-user-email': env.OWNER_EMAIL },
}), untrusted)
assert.equal(forged.status, 403)

console.log('PASS api.mjs')
