import worker from '../worker/index.js'
import {writeFile,mkdir} from 'node:fs/promises'
const backend='https://xiangban-memories-2026.workspace-384571.chatgpt.site'
const get=path=>worker.fetch(new Request(backend+path),{})
await mkdir('docs',{recursive:true})
const page=(await (await get('/')).text()).replaceAll('/tea.jpg','./tea.jpg').replace("fetch('/upload/", "fetch('"+backend+"/upload/")
await writeFile('docs/index.html',page)
await writeFile('docs/tea.jpg',new Uint8Array(await(await get('/tea.jpg')).arrayBuffer()))
