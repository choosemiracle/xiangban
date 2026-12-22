// Workers KV 应急存储层回归测试：与 R2 路径共用同一套上传与管理 API
import worker from '../worker/index.js'
import assert from 'node:assert/strict'

function createKv() {
  const rows = new Map()
  return {
    rows,
    async put(key, value, { metadata } = {}) {
      const buf = value instanceof ArrayBuffer ? value.slice(0)
        : ArrayBuffer.isView(value) ? value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
          : new Uint8Array(await new Response(value).arrayBuffer()).buffer
      rows.set(key, { value: buf, metadata: metadata || null })
    },
    async getWithMetadata(key) {
      const r = rows.get(key)
      return r ? { value: r.value.slice(0), metadata: r.metadata } : { value: null, metadata: null }
    },
    async delete(key) { rows.delete(key) },
    async list({ prefix = '', cursor } = {}) {
      const all = [...rows.entries()].filter(([k]) => k.startsWith(prefix))
        .map(([name, r]) => ({ name, metadata: r.metadata }))
      const start = Number(cursor || 0)
      return { keys: all.slice(start, start + 100), list_complete: start + 100 >= all.length, cursor: String(start + 100) }
    },
  }
}

const env = {
  PHOTOS_KV: createKv(),
  OWNER_EMAIL: 'owner@example.org',
  ADMIN_PASSWORD: 'secret-123',
  SESSION_SECRET: 'test-session-secret',
  MODERATION: 'off',
}
const base = 'https://test.local'
const photo = await (await worker.fetch(new Request(base + '/tea.jpg'), env)).blob()
const upload = (n, opts = {}) => {
  const f = new FormData()
  f.append('photo', photo, 'tea.jpg')
  f.append('author', opts.author || '')
  f.append('note', opts.note || '')
  if (opts.check) f.append('check', '1')
  return worker.fetch(new Request(base + '/upload/' + n.toString(16).padStart(32, '0'), {
    method: 'POST', headers: { Origin: base }, body: f,
  }), env)
}

let r = await upload(1, { note: '茶席初暖' })
assert.equal(r.status, 200)
assert.equal((await r.json()).saved, true)
r = await upload(2, { author: '阿香', note: '围坐时的光' })
assert.equal(r.status, 200)
r = await upload(3, { check: true })
assert.equal(r.status, 200)

const login = await worker.fetch(new Request(base + '/api/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
}), env)
assert.equal(login.status, 200)
const cookie = login.headers.get('Set-Cookie').split(';')[0]
const authed = (p, init = {}) => worker.fetch(new Request(base + p, {
  ...init, headers: { ...(init.headers || {}), Cookie: cookie, Origin: base },
}), env)

const data = await (await authed('/api/photos')).json()
assert.equal(data.photos.length, 2)
assert.equal(data.photos.find((x) => x.name === '阿香').note, '围坐时的光')
const key = data.photos[0].key
const img = await authed('/' + key)
assert.equal(img.status, 200)
assert.deepEqual(await img.arrayBuffer(), await photo.arrayBuffer())

const id = data.photos[0].id
r = await authed('/api/photos/' + id, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ note: '更新后的留言', featured: true }),
})
assert.equal(r.status, 200)
assert.equal((await r.json()).photo.note, '更新后的留言')

r = await authed('/api/photos/' + id, { method: 'DELETE' })
assert.equal(r.status, 200)
const after = await (await authed('/api/photos')).json()
assert.equal(after.photos.length, 1)
assert.equal(env.PHOTOS_KV.rows.has(key), false)
console.log('PASS kv.mjs')
