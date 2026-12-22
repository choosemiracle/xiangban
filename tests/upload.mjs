// 兼容原有上传/隐私/探针回归测试
import worker from '../worker/index.js'
import assert from 'node:assert/strict'
import { createBucket } from './mock-r2.mjs'

const env = { OWNER_EMAIL: 'test@example.org', TRUST_GATEWAY_HEADER: 'true', ADMIN_PASSWORD: 'secret-123', SESSION_SECRET: 'test-session-secret', BUCKET: createBucket() }
const base = 'https://test.local'
const get = (p, owner = false) => worker.fetch(new Request(base + p, { headers: owner ? { 'oai-authenticated-user-email': env.OWNER_EMAIL } : {} }), env)

// 前端脚本必须语法有效
const uploadPage = await (await get('/')).text()
new Function(uploadPage.split('<script>')[1].split('</script>')[0])
// 首页文案、最多 3 张、寄语栏
assert(uploadPage.includes('一炷香、一幅字、一杯茶、一顿饭、一次围坐、一个欢笑的瞬间'))
assert(uploadPage.includes('const MAX_PHOTOS=3'))
assert(uploadPage.includes('最多 3 张'))
assert(uploadPage.includes('id="wish"'))
assert(uploadPage.includes('你对香伴的寄语'))
const adminPage = await (await get('/admin')).text()
assert(adminPage.includes('/admin.js'))
const adminJs = await (await get('/admin.js')).text()
new Function(adminJs)

const photo = await (await get('/tea.jpg')).blob()
const form = (i, bad = false, check = false) => {
  const f = new FormData()
  f.append('photo', bad ? new Blob(['bad']) : photo, 'tea.jpg')
  f.append('author', i ? '小李' : '')
  f.append('note', i ? '第一杯茶<script>' : '')
  if (check) f.append('check', '1')
  return f
}
// 匿名、署名、非法格式、重复提交（同 id 幂等）
for (const i of [0, 1, 1, 2]) {
  const res = await worker.fetch(new Request(base + '/upload/' + String(i).repeat(32), {
    method: 'POST', headers: { Origin: base }, body: form(i, i === 2),
  }), env)
  assert.equal(res.status, i === 2 ? 415 : 200)
}
const photoKeys = () => [...env.BUCKET.rows.keys()].filter((k) => k.startsWith('photos/'))
assert.equal(photoKeys().length, 2)
assert.equal((await get('/admin')).status, 200)
assert.equal((await get('/api/photos')).status, 403)
for (const k of photoKeys()) {
  assert.equal((await get('/' + k)).status, 403)
  assert.deepEqual(await (await get('/' + k, true)).arrayBuffer(), await photo.arrayBuffer())
}
// 上传检查探针（保持旧版 docs/check.html 可用）
const probe = new FormData()
probe.append('photo', photo, 'tea.jpg')
probe.append('note', '测试留言')
probe.append('check', '1')
for (const origin of [base, 'https://choosemiracle.github.io', 'https://not-allowed.example']) {
  const r = await worker.fetch(new Request(base + '/upload/' + 'b'.repeat(32), {
    method: 'POST', headers: { Origin: origin }, body: probe,
  }), env)
  assert.equal(r.status, origin.includes('not-allowed') ? 403 : 200)
  assert.equal(r.headers.get('access-control-allow-origin'), origin === 'https://choosemiracle.github.io' ? origin : null)
}
assert.equal(photoKeys().length, 2) // 探针临时对象已清理
console.log('PASS upload.mjs')
