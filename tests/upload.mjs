import worker from '../worker/index.js'
import assert from 'node:assert/strict'
const rows=new Map(),env={OWNER_EMAIL:'test@example.org',BUCKET:{async put(key,st,options){rows.set(key,{key,arrayBuffer:async()=>st,uploaded:new Date(),body:await new Response(st).arrayBuffer(),...options})},async list(){return {objects:[...rows.values()]}},get:k=>rows.get(k)}}
const base='https://test.local', get=(p,owner=false)=>worker.fetch(new Request(base+p,{headers:owner?{'oai-authenticated-user-email':env.OWNER_EMAIL}:{}}),env)
new Function((await (await get('/')).text()).split('<script>')[1].split('</script>')[0])
const photo=await (await get('/tea.jpg')).blob()
for(let i of [0,1,1,2]){
 const f=new FormData(); f.append('photo',i===2?new Blob(['bad']):photo,'tea.jpg');f.append('author',i?'小李':'');f.append('note',i?'第一杯茶<script>':'')
 const res=await worker.fetch(new Request(base+'/upload/'+String(i).repeat(32),{method:'POST',headers:{Origin:base},body:f}),env)
 assert.equal(res.status,i===2?415:200)
}
assert.equal(rows.size,2)
assert.equal((await get('/admin')).status,403)
const doc=await(await get('/admin',true)).text()
assert(doc.includes('未署名')&&doc.includes('第一杯茶&lt;script&gt;')&&doc.includes('小李'))
for(let k of rows.keys()){assert.equal((await get('/'+k)).status,403);assert.deepEqual(await(await get('/'+k,true)).arrayBuffer(),await photo.arrayBuffer())}
console.log('PASS')
assert.equal((await get('/export.csv')).status,403)
assert.match(await (await get('/export.csv',true)).text(),/小李.*第一杯茶/)
env.BUCKET.delete=k=>rows.delete(k)
const data=new FormData();data.append('photo',photo,'tea.jpg');data.append('note','测试留言');data.append('check','1')
for(const origin of ['https://choosemiracle.github.io','https://not-allowed.example']){
const r=await worker.fetch(new Request(base+'/upload/'+'b'.repeat(32),{method:'POST',headers:{Origin:origin},body:data}),env)
assert.equal(r.status,origin.endsWith('.io')?200:403)
assert.equal(r.headers.get('access-control-allow-origin'),origin.endsWith('.io')?origin:null)
}
assert.equal(rows.size,2)
