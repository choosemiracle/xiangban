// 页面与静态资源（由 build.mjs 内联打包，保证 Worker 单文件可独立部署）

import { adminHtml, adminCss, adminJs, uploadHtml, vendorJszip, vendorPptx, tea } from './assets.js';

const html = (s) => new Response(s, {
  headers: {
    'Content-Type': 'text/html;charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  },
});
const asset = (s, type, cache = 'public,max-age=86400') => new Response(s, {
  headers: { 'Content-Type': type, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' },
});

/** 生成 GitHub Pages 用的公开上传页：注入当前 Worker 后端地址。 */
export function buildPublicPage(apiBase) {
  return uploadHtml.replaceAll('{{API_BASE}}', apiBase.replace(/\/$/, ''));
}

export function handlePage(p) {
  if (p === '/' || p === '/index.html') return html(buildPublicPage(''));
  if (p === '/admin') return html(adminHtml);
  if (p === '/admin.css') return asset(adminCss, 'text/css;charset=utf-8');
  if (p === '/admin.js') return asset(adminJs, 'application/javascript;charset=utf-8');
  if (p === '/vendor/jszip.min.js') return asset(vendorJszip, 'application/javascript;charset=utf-8', 'public,max-age=604800');
  if (p === '/vendor/pptxgenjs.min.js') return asset(vendorPptx, 'application/javascript;charset=utf-8', 'public,max-age=604800');
  if (p === '/tea.jpg') return asset(Uint8Array.from(atob(tea), (c) => c.charCodeAt(0)), 'image/jpeg');
  return null;
}
