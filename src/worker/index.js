import { ID_PATTERN, KEY_PATTERN, GITHUB_ORIGIN, EXT_MIME } from '../shared/model.js';
import { handleUpload, handleAdminApi } from './api.js';
import { handlePage } from './pages.js';
import { authMode, isAdmin } from './auth.js';
import { createKvBucket } from './kv-adapter.js';

const reject = (status) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });

export default {
  async fetch(req, env) {
    // R2 未开通时自动回退到 Workers KV，业务代码无需改动
    if (!env.BUCKET && env.PHOTOS_KV) env = { ...env, BUCKET: createKvBucket(env.PHOTOS_KV) };
    const u = new URL(req.url);
    const p = u.pathname;
    const allowOrigin = env.GITHUB_ORIGIN || GITHUB_ORIGIN;

    // 预检请求（GitHub Pages 跨域上传）
    if (req.method === 'OPTIONS' && /^\/upload\/[a-f0-9]{32}$/.test(p)) {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': allowOrigin,
          'Access-Control-Allow-Methods': 'POST,OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Vary': 'Origin',
          'Access-Control-Max-Age': '86400',
        },
      });
    }

    let res;
    try {
      res = await route(req, env, u, p, allowOrigin);
    } catch (err) {
      // 不向客户端泄露内部错误详情
      return reject(err?.status || 500);
    }

    if (p.startsWith('/upload/') && req.headers.get('Origin') === allowOrigin) {
      res.headers.set('Access-Control-Allow-Origin', allowOrigin);
      res.headers.set('Vary', 'Origin');
    }
    return res;
  },
};

async function route(req, env, u, p, allowOrigin) {
  // 公开上传
  if (req.method === 'POST' && /^\/upload\/[a-f0-9]{32}$/.test(p)) {
    return handleUpload(req, env, p.slice(8));
  }
  // 登录状态查询（未登录也返回 200，后台据此显示登录表单）
  if (p === '/api/me' && req.method === 'GET') {
    return new Response(JSON.stringify({
      admin: await isAdmin(req, env),
      mode: authMode(env),
      moderation: env.MODERATION !== 'off',
    }), { headers: { 'Content-Type': 'application/json;charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  // 管理员 API（内部逐项鉴权）
  if (p.startsWith('/api/') || p === '/export.csv') {
    const r = await handleAdminApi(req, env, p);
    if (r) return r;
  }
  // 私有原图：仅管理员可读取
  if (req.method === 'GET' && p.startsWith('/photos/')) {
    const key = p.slice(1);
    if (!KEY_PATTERN.test(key)) return reject(404);
    if (!await isAdmin(req, env)) return reject(403);
    const obj = await env.BUCKET.get(key);
    if (!obj) return reject(404);
    return new Response(obj.body, {
      headers: {
        'Content-Type': obj.httpMetadata?.contentType || EXT_MIME[key.split('.').pop()] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private,no-store',
      },
    });
  }
  if (req.method === 'GET') {
    const page = handlePage(p);
    if (page) return page;
  }
  return reject(404);
}
