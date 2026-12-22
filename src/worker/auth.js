// 管理员鉴权：兼容原 Sites 网关注入的可信邮箱头，也支持独立部署的密码 + 签名 Cookie 登录

const COOKIE = 'xb_session';
const SESSION_TTL = 7 * 24 * 3600; // 7 天
const attempts = new Map(); // 进程级简易登录限流

const enc = new TextEncoder();

function toHex(buf) {
  return [...new Uint8Array(buf)].map((n) => n.toString(16).padStart(2, '0')).join('');
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

async function sha256(text) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function secretFor(env) {
  return env.SESSION_SECRET || `${env.OWNER_EMAIL || ''}|${env.ADMIN_PASSWORD || env.ADMIN_PASSWORD_SHA256 || ''}|xiangban-v2`;
}

function cookieValue(req) {
  const raw = req.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return null;
}

export function authMode(env) {
  if (env.ADMIN_PASSWORD || env.ADMIN_PASSWORD_SHA256) return 'password';
  if (env.OWNER_EMAIL) return 'gateway';
  return 'none';
}

export async function isAdmin(req, env) {
  // 1) 原 Sites 网关注入的可信邮箱：仅当显式声明 TRUST_GATEWAY_HEADER=true 时启用，
  //    防止独立部署时浏览器伪造同名请求头提权
  const email = req.headers.get('oai-authenticated-user-email');
  if (env.TRUST_GATEWAY_HEADER === 'true' && email && env.OWNER_EMAIL
    && email.toLowerCase() === env.OWNER_EMAIL.toLowerCase()) return true;
  // 2) 独立部署的签名会话 Cookie
  const value = cookieValue(req);
  if (!value) return false;
  const [exp, sig] = value.split('.');
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum < Date.now()) return false;
  return equal(sig, await hmac(secretFor(env), String(expNum)));
}

/** 登录表单提交，返回 { ok, reason?, cookie? }。 */
export async function login(req, env) {
  if (authMode(env) !== 'password') return { ok: false, reason: 'unconfigured' };
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  const now = Date.now();
  const recent = (attempts.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (recent.length >= 12) return { ok: false, reason: 'rate_limited' };
  attempts.set(ip, [...recent, now]);

  let password = '';
  try {
    const body = await req.json();
    password = String(body?.password || '');
  } catch {
    return { ok: false, reason: 'bad_request' };
  }
  let valid = false;
  if (env.ADMIN_PASSWORD_SHA256) {
    valid = equal(await sha256(password), String(env.ADMIN_PASSWORD_SHA256).toLowerCase());
  } else if (env.ADMIN_PASSWORD) {
    valid = equal(await sha256(password), await sha256(String(env.ADMIN_PASSWORD)));
  }
  if (!valid) return { ok: false, reason: 'invalid' };
  attempts.delete(ip);
  const exp = Date.now() + SESSION_TTL * 1000;
  const sig = await hmac(secretFor(env), String(exp));
  return {
    ok: true,
    cookie: `${COOKIE}=${exp}.${sig}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL}`,
  };
}

export function logoutCookie() {
  return `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

/** 写操作时拒绝跨站表单提交（网关模式下 Origin 可能是网关域名，仅拒绝显式异源 POST）。 */
export function csrfOk(req, env) {
  const origin = req.headers.get('Origin');
  if (!origin) return true;
  const host = new URL(req.url).origin;
  if (origin === host) return true;
  if (env.GITHUB_ORIGIN && origin === env.GITHUB_ORIGIN) return true;
  // 网关代理场景：Origin 与 Host 一致但协议不同时放行
  try {
    return new URL(origin).host === new URL(req.url).host;
  } catch {
    return false;
  }
}
