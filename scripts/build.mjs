import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFile(resolve(root, p), 'utf8');

// 后端地址：--backend=... 或 XIANGBAN_BACKEND 或历史默认地址
const arg = process.argv.find((a) => a.startsWith('--backend='));
const apiBase = (arg ? arg.slice(10) : process.env.XIANGBAN_BACKEND || 'https://xiangban-memories-2026.workspace-384571.chatgpt.site').replace(/\/$/, '');

// 1) 生成内联资源模块
const [adminHtml, adminCss, adminJs, uploadHtml, vendorJszip, vendorPptx, banner] = await Promise.all([
  read('src/web/admin.html'), read('src/web/admin.css'), read('src/web/admin.js'),
  read('src/web/upload.html'), read('vendor/jszip.min.js'), read('vendor/pptxgenjs.min.js'),
  read('src/worker/banner.js'),
]);
const teaLiteral = banner.match(/'([^']+)'/)?.[1];
if (!teaLiteral) throw new Error('src/worker/banner.js 中未找到横幅数据');
const assets = [
  '// 由 scripts/build.mjs 自动生成，请勿手改',
  `export const adminHtml = ${JSON.stringify(adminHtml)};`,
  `export const adminCss = ${JSON.stringify(adminCss)};`,
  `export const adminJs = ${JSON.stringify(adminJs)};`,
  `export const uploadHtml = ${JSON.stringify(uploadHtml)};`,
  `export const vendorJszip = ${JSON.stringify(vendorJszip)};`,
  `export const vendorPptx = ${JSON.stringify(vendorPptx)};`,
  `export const tea = ${JSON.stringify(teaLiteral)};`,
].join('\n');
await writeFile(resolve(root, 'src/worker/assets.js'), assets);

// 2) 打包 Worker 单文件
const result = await esbuild.build({
  entryPoints: [resolve(root, 'src/worker/index.js')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  write: false,
  legalComments: 'none',
  minify: false,
});
const bundled = result.outputFiles[0].text;
await mkdir(resolve(root, 'dist/server'), { recursive: true });
await mkdir(resolve(root, 'dist/.openai'), { recursive: true });
await writeFile(resolve(root, 'dist/server/index.js'), bundled);
// 兼容原有发布流程（直接复制 worker/index.js）
await writeFile(resolve(root, 'worker/index.js'), bundled);
const manifest = existsSync(resolve(root, '.openai/hosting.json'))
  ? resolve(root, '.openai/hosting.json')
  : resolve(root, 'hosting.example.json');
await copyFile(manifest, resolve(root, 'dist/.openai/hosting.json'));

// 3) 生成 GitHub Pages 静态文件
await mkdir(resolve(root, 'docs'), { recursive: true });
const publicPage = uploadHtml.replaceAll('{{API_BASE}}', apiBase);
await writeFile(resolve(root, 'docs/index.html'), publicPage);
const checkHtml = await read('src/web/check.html');
await writeFile(resolve(root, 'docs/check.html'), checkHtml.replaceAll('{{API_BASE}}', apiBase));
await writeFile(resolve(root, 'docs/tea.jpg'), Uint8Array.from(atob(teaLiteral), (c) => c.charCodeAt(0)));

console.log(`Build OK · backend=${apiBase} · worker=${(bundled.length / 1024).toFixed(0)} KB`);
