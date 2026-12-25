'use strict';

/**
 * Altare 个人站 + AALC 纯内存远程控制台（零依赖单文件 Node.js 服务）
 * - 仅使用 Node.js 内置模块：http / fs / path / crypto
 * - 纯内存态、运行期零磁盘写入（容器重启后状态清空，自动重救重置为关）
 * - 监听 process.env.PORT（默认 3000），绑定 HOST（默认 0.0.0.0）
 * - AALC_REMOTE_TOKEN 未设置、过短（< 16）或为占位符时：
 *     首页 / 与 /health 正常提供；所有受保护 /aalc/api/* 返回 503 拒绝服务，绝不默认放行。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- 配置解析与校验 ----------

function parsePort(raw) {
  const str = String(raw ?? '3000').trim();
  if (!/^\d{1,5}$/.test(str)) {
    throw new Error(`[CONFIG] 无效的 PORT 环境变量: "${str}"`);
  }
  const port = Number(str);
  if (port < 1 || port > 65535) {
    throw new Error(`[CONFIG] PORT 超出范围 (1-65535): ${port}`);
  }
  return port;
}

function normalizeBasePath(raw) {
  const trimmed = String(raw ?? '/aalc').trim().replace(/\/+$/, '');
  if (!trimmed) return '/aalc';
  if (!/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(trimmed)) {
    throw new Error(`[CONFIG] 无效的 AALC_BASE_PATH: "${trimmed}"`);
  }
  return trimmed;
}

function validateRemoteToken(raw) {
  if (typeof raw !== 'string') {
    return { valid: false, reason: 'unset' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, reason: 'empty' };
  }
  if (trimmed.length < 16) {
    return { valid: false, reason: 'too_short' };
  }
  if (trimmed.length > 256) {
    return { valid: false, reason: 'too_long' };
  }
  if (/[\s\x00-\x1f\x7f]/.test(trimmed)) {
    return { valid: false, reason: 'invalid_chars' };
  }
  const placeholderPattern = /(请替换|替换|随机口令|口令|placeholder|replace|changeme|your[_-]?token|example|sample|default|todo|secret[_-]?here|^<.*>$)/i;
  if (placeholderPattern.test(trimmed)) {
    return { valid: false, reason: 'placeholder' };
  }
  if (new Set(trimmed).size < 4) {
    return { valid: false, reason: 'low_entropy' };
  }
  if (/^(0123456789abcdef)+$/i.test(trimmed) || /^(1234567890)+$/.test(trimmed)) {
    return { valid: false, reason: 'predictable' };
  }
  return { valid: true, token: trimmed };
}

const PORT = parsePort(process.env.PORT);
const HOST = (process.env.HOST || '0.0.0.0').trim() || '0.0.0.0';
const BASE_PATH = normalizeBasePath(process.env.AALC_BASE_PATH);
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';
const COOKIE_SECURE_MODE = (() => {
  const m = String(process.env.COOKIE_SECURE || 'auto').trim().toLowerCase();
  if (m === 'always' || m === 'never' || m === 'auto') return m;
  return 'auto';
})();

const TOKEN_CHECK = validateRemoteToken(process.env.AALC_REMOTE_TOKEN);
const TOKEN_CONFIGURED = TOKEN_CHECK.valid;
const HMAC_KEY = crypto.randomBytes(32);
const EXPECTED_TOKEN_DIGEST = TOKEN_CONFIGURED
  ? crypto.createHmac('sha256', HMAC_KEY).update(TOKEN_CHECK.token, 'utf8').digest()
  : null;

const SESSION_ID = crypto.randomBytes(12).toString('hex');
const STARTED_AT = Date.now();
const COOKIE_NAME = 'aalc_sid';
const COOKIE_PATH = BASE_PATH || '/';

const ALLOWED_ACTIONS = new Set(['start', 'stop', 'restart_aalc', 'rescue_all', 'screenshot']);
const MAX_URL_LENGTH = 2048;
const MAX_AUTH_HEADER_BYTES = 512;
const MAX_LOGIN_BYTES = 1024;
const MAX_COMMAND_BYTES = 1024;
const MAX_CONFIG_BYTES = 1024;
const MAX_REPORT_BYTES = 32 * 1024;
const MAX_SHOT_BYTES = 350 * 1024;
const MIN_SHOT_BYTES = 128;
const BODY_TIMEOUT_MS = 10_000;
const CMD_TTL_SEC = 60;
const SAME_ACTION_COOLDOWN_MS = 1500;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 20;
const MAX_LOG_LINES = 20;
const MAX_LOG_LINE_LEN = 300;
const MAX_TRACKED_IPS = 2000;

// ---------- 静态资源白名单预加载（运行期零磁盘读） ----------

const PUBLIC_DIR = path.resolve(__dirname, 'public');

function loadStaticAsset(relPath, contentType, cacheControl) {
  const fullPath = path.resolve(PUBLIC_DIR, relPath);
  if (!fullPath.startsWith(PUBLIC_DIR + path.sep)) {
    throw new Error(`[STATIC] 非法静态资源路径: ${relPath}`);
  }
  const st = fs.lstatSync(fullPath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`[STATIC] 静态资源必须是普通文件（不允许符号链接）: ${relPath}`);
  }
  return {
    buf: fs.readFileSync(fullPath),
    contentType,
    cacheControl,
  };
}

const STATIC_ROUTES = new Map([
  ['/', loadStaticAsset('index.html', 'text/html; charset=utf-8', 'no-store')],
  ['/index.html', loadStaticAsset('index.html', 'text/html; charset=utf-8', 'no-store')],
  ['/styles.css', loadStaticAsset('styles.css', 'text/css; charset=utf-8', 'no-cache')],
  ['/favicon.svg', loadStaticAsset('favicon.svg', 'image/svg+xml; charset=utf-8', 'public, max-age=3600')],
  [`${BASE_PATH}/`, loadStaticAsset('aalc/index.html', 'text/html; charset=utf-8', 'no-store')],
  [`${BASE_PATH}/index.html`, loadStaticAsset('aalc/index.html', 'text/html; charset=utf-8', 'no-store')],
  [`${BASE_PATH}/aalc.js`, loadStaticAsset('aalc/aalc.js', 'application/javascript; charset=utf-8', 'no-cache')],
  // Apex 子页（显式逐文件白名单；loadStaticAsset 内含路径穿越与符号链接防护）
  ['/apex/', loadStaticAsset('apex/index.html', 'text/html; charset=utf-8', 'no-store')],
  ['/apex/index.html', loadStaticAsset('apex/index.html', 'text/html; charset=utf-8', 'no-store')],
  ['/apex/style.css', loadStaticAsset('apex/style.css', 'text/css; charset=utf-8', 'no-cache')],
  ['/apex/app.js', loadStaticAsset('apex/app.js', 'application/javascript; charset=utf-8', 'no-cache')],
  ['/apex/alter.js', loadStaticAsset('apex/alter.js', 'application/javascript; charset=utf-8', 'no-cache')],
  ['/apex/news.json', loadStaticAsset('apex/news.json', 'application/json; charset=utf-8', 'no-cache')],
  ['/apex/assets/apex-logo.svg', loadStaticAsset('apex/assets/apex-logo.svg', 'image/svg+xml; charset=utf-8', 'public, max-age=3600')],
  ['/apex/assets/apex-logo-mini.png', loadStaticAsset('apex/assets/apex-logo-mini.png', 'image/png', 'public, max-age=3600')],
  ['/apex/assets/hero-keyart.jpg', loadStaticAsset('apex/assets/hero-keyart.jpg', 'image/jpeg', 'public, max-age=3600')],
  ['/apex/assets/alter-portrait.png', loadStaticAsset('apex/assets/alter-portrait.png', 'image/png', 'public, max-age=3600')],
  ['/apex/assets/alter-vs-wraith.jpg', loadStaticAsset('apex/assets/alter-vs-wraith.jpg', 'image/jpeg', 'public, max-age=3600')],
  ['/apex/assets/map-broken-moon.jpg', loadStaticAsset('apex/assets/map-broken-moon.jpg', 'image/jpeg', 'public, max-age=3600')],
  ['/apex/assets/map-e-district.jpg', loadStaticAsset('apex/assets/map-e-district.jpg', 'image/jpeg', 'public, max-age=3600')],
  ['/apex/assets/map-kings-canyon.jpg', loadStaticAsset('apex/assets/map-kings-canyon.jpg', 'image/jpeg', 'public, max-age=3600')],
  ['/apex/assets/map-olympus.jpg', loadStaticAsset('apex/assets/map-olympus.jpg', 'image/jpeg', 'public, max-age=3600')],
  ['/apex/assets/map-storm-point.jpg', loadStaticAsset('apex/assets/map-storm-point.jpg', 'image/jpeg', 'public, max-age=3600')],
  ['/apex/assets/map-worlds-edge.jpg', loadStaticAsset('apex/assets/map-worlds-edge.jpg', 'image/jpeg', 'public, max-age=3600')],
]);

const NOT_FOUND_PAGE = loadStaticAsset('404.html', 'text/html; charset=utf-8', 'no-store');

// ---------- 内存态数据 ----------

const state = {
  status: null,
  lastReportAt: 0,
  pendingCommand: null,
  lastDeliveredCommand: null,
  lastCommandResult: null,
  lastCommandIssuedAt: 0,
  lastCommandIssuedAction: '',
  cmdSeq: 0,
  autoRescueEnabled: false,
  autoRescueUpdatedAt: 0,
  screenshotBuf: null,
  screenshotAt: 0,
  screenshotBytes: 0,
};

// Map<sha256(sidHex), { createdAt, lastSeenAt }>
const sessions = new Map();

// ---------- 日志与基础安全工具 ----------

function logEvent(level, event, detail) {
  const ts = new Date().toISOString();
  const suffix = detail ? ` ${detail}` : '';
  const line = `[${ts}] [${level}] ${event}${suffix}`;
  if (level === 'WARN' || level === 'ERROR') {
    process.stderr.write(line + '\n');
  } else {
    process.stdout.write(line + '\n');
  }
}

function nowSec() {
  return Date.now() / 1000;
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function verifyToken(candidate) {
  if (!TOKEN_CONFIGURED || !EXPECTED_TOKEN_DIGEST) return false;
  if (typeof candidate !== 'string') return false;
  if (candidate.length === 0 || Buffer.byteLength(candidate, 'utf8') > 512) return false;
  const actualDigest = crypto.createHmac('sha256', HMAC_KEY).update(candidate, 'utf8').digest();
  return crypto.timingSafeEqual(EXPECTED_TOKEN_DIGEST, actualDigest);
}

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function sanitizeText(val, maxLen) {
  if (typeof val !== 'string') return '';
  let s = val
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/[\u202a-\u202e\u2066-\u2069\u200e\u200f]/g, '')
    .replace(/\r/g, '')
    .trimEnd();
  if (s.length > maxLen) {
    s = s.slice(0, maxLen) + '…';
  }
  return s;
}

function clampInt(val, min, max, fallback = 0) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  const n = Math.trunc(val);
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function clampNumber(val, min, max, fallback = 0, decimals = 1) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  const clamped = Math.min(max, Math.max(min, val));
  const f = 10 ** decimals;
  return Math.round(clamped * f) / f;
}

function sanitizeCommandResult(raw) {
  if (!isPlainObject(raw)) return null;
  const action = sanitizeText(String(raw.action ?? ''), 32);
  if (!action || (!ALLOWED_ACTIONS.has(action) && action !== 'auto_rescue')) return null;
  const out = {
    action,
    ok: typeof raw.ok === 'boolean' ? raw.ok : true,
    message: sanitizeText(String(raw.message ?? ''), 240),
    at: sanitizeText(String(raw.at ?? ''), 32),
  };
  if (typeof raw.session_id === 'string' && /^[a-f0-9]{16,32}$/i.test(raw.session_id)) {
    out.session_id = raw.session_id.toLowerCase();
  }
  if (typeof raw.seq === 'number' && Number.isInteger(raw.seq) && raw.seq >= 0 && raw.seq <= 1_000_000_000) {
    out.seq = raw.seq;
  }
  return out;
}

function sanitizeStatus(raw) {
  if (!isPlainObject(raw)) return null;

  const logTailRaw = Array.isArray(raw.log_tail) ? raw.log_tail : [];
  const logTail = [];
  for (let i = Math.max(0, logTailRaw.length - MAX_LOG_LINES); i < logTailRaw.length; i++) {
    const line = sanitizeText(typeof logTailRaw[i] === 'string' ? logTailRaw[i] : '', MAX_LOG_LINE_LEN);
    if (line.length > 0) logTail.push(line);
  }

  let recentTimes = [];
  if (Array.isArray(raw.recent_times)) {
    recentTimes = raw.recent_times
      .slice(-10)
      .filter((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 86400)
      .map((x) => clampNumber(x, 0, 86400, 0, 1));
  } else if (typeof raw.recent_times === 'number' && Number.isFinite(raw.recent_times) && raw.recent_times >= 0) {
    recentTimes = [clampNumber(raw.recent_times, 0, 86400, 0, 1)];
  }

  const lastLogAt = sanitizeText(typeof raw.log_updated_at === 'string' ? raw.log_updated_at : '', 32);

  return {
    aalc_running: Boolean(raw.aalc_running),
    game_running: Boolean(raw.game_running),
    aalc_mem_mb: clampInt(raw.aalc_mem_mb, 0, 131072, 0),
    game_mem_mb: clampInt(raw.game_mem_mb, 0, 131072, 0),
    hard_mirror: Boolean(raw.hard_mirror),
    target_count: clampInt(raw.target_count, 0, 9999, 0),
    normal_count: clampInt(raw.normal_count, 0, 99999, 0),
    hard_count: clampInt(raw.hard_count, 0, 99999, 0),
    avg_sec: clampNumber(raw.avg_sec, 0, 86400, 0, 1),
    recent_times: recentTimes,
    log_age_sec: typeof raw.log_age_sec === 'number' && Number.isFinite(raw.log_age_sec)
      ? clampInt(raw.log_age_sec, -1, 86400 * 30, -1)
      : -1,
    log_updated_at: lastLogAt,
    stalled: Boolean(raw.stalled),
    log_tail: logTail,
    auto_rescue_enabled: Boolean(raw.auto_rescue_enabled),
    auto_rescue_tripped: Boolean(raw.auto_rescue_tripped),
    allow_remote_auto_rescue_toggle: typeof raw.allow_remote_auto_rescue_toggle === 'boolean'
      ? raw.allow_remote_auto_rescue_toggle
      : true,
    agent_version: sanitizeText(typeof raw.agent_version === 'string' ? raw.agent_version : '', 32),
  };
}

function isValidJpeg(buf) {
  if (!Buffer.isBuffer(buf)) return false;
  if (buf.length < MIN_SHOT_BYTES || buf.length > MAX_SHOT_BYTES) return false;
  return (
    buf[0] === 0xff &&
    buf[1] === 0xd8 &&
    buf[2] === 0xff &&
    buf[buf.length - 2] === 0xff &&
    buf[buf.length - 1] === 0xd9
  );
}

// ---------- 纯内存限流器 ----------

class SlidingWindowLimiter {
  constructor(maxHits, windowMs, blockMs = 0) {
    this.maxHits = maxHits;
    this.windowMs = windowMs;
    this.blockMs = blockMs;
    this.buckets = new Map();
  }

  _pruneIfNeeded(now) {
    if (this.buckets.size < MAX_TRACKED_IPS) return;
    for (const [k, entry] of this.buckets) {
      const oldestKeep = now - this.windowMs;
      if (entry.blockedUntil <= now && (entry.hits.length === 0 || entry.hits[entry.hits.length - 1] < oldestKeep)) {
        this.buckets.delete(k);
      }
    }
    if (this.buckets.size >= MAX_TRACKED_IPS) {
      const firstKey = this.buckets.keys().next().value;
      if (firstKey !== undefined) this.buckets.delete(firstKey);
    }
  }

  _getEntry(key, now) {
    let entry = this.buckets.get(key);
    if (!entry) {
      this._pruneIfNeeded(now);
      entry = { hits: [], blockedUntil: 0 };
      this.buckets.set(key, entry);
    }
    const cutoff = now - this.windowMs;
    while (entry.hits.length > 0 && entry.hits[0] <= cutoff) {
      entry.hits.shift();
    }
    return entry;
  }

  isBlocked(key) {
    const entry = this.buckets.get(key);
    if (!entry) return { blocked: false, retryAfterSec: 0 };
    const now = Date.now();
    if (entry.blockedUntil > now) {
      return { blocked: true, retryAfterSec: Math.ceil((entry.blockedUntil - now) / 1000) };
    }
    return { blocked: false, retryAfterSec: 0 };
  }

  consume(key) {
    const now = Date.now();
    const entry = this._getEntry(key, now);
    if (entry.blockedUntil > now) {
      return { allowed: false, retryAfterSec: Math.ceil((entry.blockedUntil - now) / 1000) };
    }
    if (entry.hits.length >= this.maxHits) {
      if (this.blockMs > 0) {
        entry.blockedUntil = now + this.blockMs;
        return { allowed: false, retryAfterSec: Math.ceil(this.blockMs / 1000) };
      }
      const waitMs = Math.max(1000, this.windowMs - (now - entry.hits[0]));
      return { allowed: false, retryAfterSec: Math.ceil(waitMs / 1000) };
    }
    entry.hits.push(now);
    return { allowed: true, retryAfterSec: 0 };
  }

  record(key) {
    const now = Date.now();
    const entry = this._getEntry(key, now);
    entry.hits.push(now);
    if (entry.hits.length >= this.maxHits && this.blockMs > 0) {
      entry.blockedUntil = now + this.blockMs;
    }
  }

  clear(key) {
    this.buckets.delete(key);
  }

  cleanup(now) {
    const cutoff = now - this.windowMs;
    for (const [k, entry] of this.buckets) {
      while (entry.hits.length > 0 && entry.hits[0] <= cutoff) {
        entry.hits.shift();
      }
      if (entry.blockedUntil <= now && entry.hits.length === 0) {
        this.buckets.delete(k);
      }
    }
  }
}

const limiters = {
  authFail: new SlidingWindowLimiter(8, 10 * 60_000, 10 * 60_000),
  globalApi: new SlidingWindowLimiter(120, 60_000, 15_000),
  login: new SlidingWindowLimiter(12, 60_000, 60_000),
  command: new SlidingWindowLimiter(12, 60_000, 15_000),
  config: new SlidingWindowLimiter(12, 60_000, 15_000),
  report: new SlidingWindowLimiter(30, 60_000, 0),
  shotPost: new SlidingWindowLimiter(10, 60_000, 0),
  shotGet: new SlidingWindowLimiter(20, 60_000, 0),
};

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const l of Object.values(limiters)) l.cleanup(now);
  for (const [k, s] of sessions) {
    if (now - s.lastSeenAt > SESSION_TTL_MS) sessions.delete(k);
  }
}, 5 * 60_000);
cleanupTimer.unref();

// ---------- HTTP 安全响应头与工具 ----------

const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
});

function getClientIp(req) {
  if (TRUST_PROXY) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.length > 0 && xff.length <= 256) {
      const first = xff.split(',')[0].trim();
      if (/^[a-fA-F0-9:.]{3,45}$/.test(first)) return first;
    }
  }
  return req.socket.remoteAddress || 'unknown';
}

function isHttpsRequest(req) {
  if (COOKIE_SECURE_MODE === 'always') return true;
  if (COOKIE_SECURE_MODE === 'never') return false;
  if (req.socket && req.socket.encrypted) return true;
  const xfp = req.headers['x-forwarded-proto'];
  if (typeof xfp === 'string') {
    const first = xfp.split(',')[0].trim().toLowerCase();
    if (first === 'https') return true;
  }
  return false;
}

function sendBytes(res, code, buf, contentType, extraHeaders = {}, headOnly = false) {
  if (res.writableEnded || res.destroyed) return;
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': String(buf.length),
    ...extraHeaders,
  };
  res.writeHead(code, headers);
  if (headOnly) {
    res.end();
  } else {
    res.end(buf);
  }
}

function sendJson(res, code, obj, extraHeaders = {}, headOnly = false) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  sendBytes(res, code, buf, 'application/json; charset=utf-8', {
    'Cache-Control': 'no-store',
    ...extraHeaders,
  }, headOnly);
}

function parseCookies(req) {
  const raw = req.headers['cookie'];
  const out = Object.create(null);
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096) return out;
  const parts = raw.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === COOKIE_NAME && /^[a-f0-9]{64}$/.test(v)) {
      out[k] = v;
    }
  }
  return out;
}

function createSession(req) {
  const now = Date.now();
  // 清理过期会话并限制最大并发会话数
  for (const [k, s] of sessions) {
    if (now - s.lastSeenAt > SESSION_TTL_MS) sessions.delete(k);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (oldest === undefined) break;
    sessions.delete(oldest);
  }
  const sid = crypto.randomBytes(32).toString('hex');
  sessions.set(sha256Hex(sid), { createdAt: now, lastSeenAt: now });
  const secureFlag = isHttpsRequest(req) ? '; Secure' : '';
  return `${COOKIE_NAME}=${sid}; Path=${COOKIE_PATH}; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secureFlag}`;
}

function clearSession(req) {
  const cookies = parseCookies(req);
  const sid = cookies[COOKIE_NAME];
  if (sid) {
    sessions.delete(sha256Hex(sid));
  }
  const secureFlag = isHttpsRequest(req) ? '; Secure' : '';
  return `${COOKIE_NAME}=; Path=${COOKIE_PATH}; HttpOnly; SameSite=Strict; Max-Age=0${secureFlag}`;
}

function checkSameOrigin(req) {
  const sfs = req.headers['sec-fetch-site'];
  if (typeof sfs === 'string' && sfs === 'cross-site') {
    return false;
  }
  const origin = req.headers['origin'];
  if (typeof origin !== 'string' || origin === '') return true;
  if (origin === 'null') return false;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const candidates = [];
  const host = typeof req.headers['host'] === 'string' ? req.headers['host'].trim().toLowerCase() : '';
  if (host) candidates.push(host);
  const xfHost = req.headers['x-forwarded-host'];
  if (typeof xfHost === 'string' && xfHost.trim() !== '') {
    candidates.push(xfHost.split(',')[0].trim().toLowerCase());
  }
  if (candidates.length === 0) return false;
  return candidates.includes(parsed.host.toLowerCase());
}

function checkAuth(req, ip) {
  const block = limiters.authFail.isBlocked(ip);
  if (block.blocked) {
    return { ok: false, status: 429, error: 'TOO_MANY_AUTH_FAILURES', retryAfterSec: block.retryAfterSec };
  }

  // 1. 优先校验 Bearer Token（电脑端代理 / curl）
  const auth = req.headers['authorization'];
  if (typeof auth === 'string' && auth.length > 0) {
    if (auth.length > MAX_AUTH_HEADER_BYTES) {
      limiters.authFail.record(ip);
      return { ok: false, status: 401, error: 'UNAUTHORIZED' };
    }
    const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (!m || !verifyToken(m[1])) {
      limiters.authFail.record(ip);
      return { ok: false, status: 401, error: 'UNAUTHORIZED' };
    }
    limiters.authFail.clear(ip);
    return { ok: true, mode: 'bearer' };
  }

  // 2. 校验 HttpOnly 会话 Cookie（浏览器控制台）
  const cookies = parseCookies(req);
  const sid = cookies[COOKIE_NAME];
  if (sid) {
    const key = sha256Hex(sid);
    const entry = sessions.get(key);
    const now = Date.now();
    if (entry && now - entry.lastSeenAt <= SESSION_TTL_MS) {
      entry.lastSeenAt = now;
      return { ok: true, mode: 'cookie' };
    }
    if (entry) sessions.delete(key);
  }

  return { ok: false, status: 401, error: 'UNAUTHORIZED' };
}

function hasContentType(req, expected) {
  const raw = req.headers['content-type'];
  if (typeof raw !== 'string') return false;
  const media = raw.split(';')[0].trim().toLowerCase();
  return media === expected;
}

function readBody(req, maxBytes, timeoutMs = BODY_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let total = 0;
    let timer = null;
    const chunks = [];

    const finishErr = (code, errCode) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      const err = new Error(errCode);
      err.httpStatus = code;
      reject(err);
    };

    const clHeader = req.headers['content-length'];
    if (clHeader !== undefined) {
      if (typeof clHeader !== 'string' || !/^\d+$/.test(clHeader.trim())) {
        finishErr(400, 'INVALID_CONTENT_LENGTH');
        return;
      }
      const declared = Number(clHeader.trim());
      if (!Number.isSafeInteger(declared) || declared < 0) {
        finishErr(400, 'INVALID_CONTENT_LENGTH');
        return;
      }
      if (declared > maxBytes) {
        finishErr(413, 'PAYLOAD_TOO_LARGE');
        return;
      }
    }

    timer = setTimeout(() => {
      req.pause();
      finishErr(408, 'REQUEST_TIMEOUT');
    }, timeoutMs);

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        req.pause();
        finishErr(413, 'PAYLOAD_TOO_LARGE');
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks, total));
    });

    req.on('aborted', () => finishErr(400, 'REQUEST_ABORTED'));
    req.on('error', () => finishErr(400, 'REQUEST_ERROR'));
  });
}

async function readJsonBody(req, maxBytes) {
  if (!hasContentType(req, 'application/json')) {
    const err = new Error('UNSUPPORTED_MEDIA_TYPE');
    err.httpStatus = 415;
    throw err;
  }
  const buf = await readBody(req, maxBytes);
  if (buf.length === 0) {
    const err = new Error('EMPTY_BODY');
    err.httpStatus = 400;
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(buf.toString('utf8'));
  } catch {
    const err = new Error('INVALID_JSON');
    err.httpStatus = 400;
    throw err;
  }
  if (!isPlainObject(parsed)) {
    const err = new Error('JSON_OBJECT_REQUIRED');
    err.httpStatus = 400;
    throw err;
  }
  return parsed;
}

function handleBodyError(res, err) {
  const code = err && Number.isInteger(err.httpStatus) ? err.httpStatus : 400;
  const errCode = (err && typeof err.message === 'string' && /^[A-Z0-9_]+$/.test(err.message))
    ? err.message
    : 'BAD_REQUEST';
  const extra = (code === 413 || code === 408) ? { Connection: 'close' } : {};
  sendJson(res, code, { ok: false, error: errCode }, extra);
  if (code === 413 || code === 408) {
    res.on('finish', () => {
      if (res.socket && !res.socket.destroyed) res.socket.destroy();
    });
  }
}

function clearExpiredCmd() {
  if (state.pendingCommand && nowSec() > state.pendingCommand.expires_at) {
    state.pendingCommand = null;
  }
}

function normalizeRequestPath(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > MAX_URL_LENGTH) {
    return null;
  }
  if (rawUrl[0] !== '/') return null;
  if (/[\x00-\x1f\x7f\\]/.test(rawUrl)) return null;
  const qIdx = rawUrl.indexOf('?');
  const rawPath = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
  if (rawPath.includes('//') || rawPath.includes('\\')) return null;

  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (/[\x00-\x1f\x7f\\]/.test(decoded) || decoded.includes('//')) return null;
  const segments = decoded.split('/');
  for (const seg of segments) {
    if (seg === '.' || seg === '..') return null;
  }
  return rawPath;
}

function sendNotConfigured(res) {
  sendJson(res, 503, {
    ok: false,
    error: 'AALC_NOT_CONFIGURED',
    message: '服务端未正确配置环境变量 AALC_REMOTE_TOKEN（需长度 >= 16 且非占位符），接口已拒绝服务。',
  });
}

function sendRateLimited(res, retryAfterSec) {
  sendJson(res, 429, {
    ok: false,
    error: 'RATE_LIMITED',
    retry_after_sec: retryAfterSec,
  }, {
    'Retry-After': String(Math.max(1, retryAfterSec)),
  });
}

// ---------- 路由处理 ----------

async function handleAalcApi(req, res, sub, method, isHead, ip) {
  // 健康检查：始终可访问，不暴露任何口令信息
  if ((method === 'GET' || isHead) && sub === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      aalc_configured: TOKEN_CONFIGURED,
    }, {}, isHead);
    return;
  }

  // 前端会话探测：不返数据、不报错刷屏，仅告知配置与登录态
  if (method === 'GET' && sub === '/api/session') {
    if (!TOKEN_CONFIGURED) {
      sendJson(res, 200, { ok: true, configured: false, authenticated: false });
      return;
    }
    const cookies = parseCookies(req);
    const sid = cookies[COOKIE_NAME];
    let authenticated = false;
    if (sid) {
      const entry = sessions.get(sha256Hex(sid));
      if (entry && Date.now() - entry.lastSeenAt <= SESSION_TTL_MS) {
        entry.lastSeenAt = Date.now();
        authenticated = true;
      }
    }
    sendJson(res, 200, { ok: true, configured: true, authenticated });
    return;
  }

  // 禁止跨域浏览器请求与 OPTIONS 预检
  if (method === 'OPTIONS') {
    sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, POST, HEAD' });
    return;
  }
  if (!checkSameOrigin(req)) {
    sendJson(res, 403, { ok: false, error: 'CROSS_ORIGIN_DENIED' });
    return;
  }

  // 全局 API 限流
  const gLim = limiters.globalApi.consume(ip);
  if (!gLim.allowed) {
    sendRateLimited(res, gLim.retryAfterSec);
    return;
  }

  // 登出可随时调用
  if (method === 'POST' && sub === '/api/logout') {
    if (req.headers['x-aalc-ui'] !== '1') {
      sendJson(res, 403, { ok: false, error: 'CSRF_HEADER_REQUIRED' });
      return;
    }
    const setCookie = clearSession(req);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': setCookie });
    return;
  }

  // 以下全部接口严格要求 AALC_REMOTE_TOKEN 已正确配置
  if (!TOKEN_CONFIGURED) {
    sendNotConfigured(res);
    return;
  }

  // 控制台登录（换发 HttpOnly 会话 Cookie，浏览器不存原始口令）
  if (method === 'POST' && sub === '/api/login') {
    if (req.headers['x-aalc-ui'] !== '1') {
      sendJson(res, 403, { ok: false, error: 'CSRF_HEADER_REQUIRED' });
      return;
    }
    const block = limiters.authFail.isBlocked(ip);
    if (block.blocked) {
      sendRateLimited(res, block.retryAfterSec);
      return;
    }
    const lLim = limiters.login.consume(ip);
    if (!lLim.allowed) {
      sendRateLimited(res, lLim.retryAfterSec);
      return;
    }
    let data;
    try {
      data = await readJsonBody(req, MAX_LOGIN_BYTES);
    } catch (err) {
      handleBodyError(res, err);
      return;
    }
    const candidate = typeof data.token === 'string' ? data.token.trim() : '';
    if (!verifyToken(candidate)) {
      limiters.authFail.record(ip);
      logEvent('WARN', 'AUTH_LOGIN_FAILED', `ip=${ip}`);
      sendJson(res, 401, { ok: false, error: 'UNAUTHORIZED' });
      return;
    }
    limiters.authFail.clear(ip);
    const setCookie = createSession(req);
    sendJson(res, 200, { ok: true, authenticated: true }, { 'Set-Cookie': setCookie });
    return;
  }

  // 鉴权（Bearer 或 HttpOnly Cookie）
  const auth = checkAuth(req, ip);
  if (!auth.ok) {
    if (auth.status === 429) {
      sendRateLimited(res, auth.retryAfterSec);
    } else {
      sendJson(res, 401, { ok: false, error: 'UNAUTHORIZED' });
    }
    return;
  }

  // Cookie 会话发起的写操作额外要求自定义头（纵深 CSRF 防护）
  if (auth.mode === 'cookie' && method === 'POST' && req.headers['x-aalc-ui'] !== '1') {
    sendJson(res, 403, { ok: false, error: 'CSRF_HEADER_REQUIRED' });
    return;
  }

  clearExpiredCmd();

  if (method === 'GET' && sub === '/api/status') {
    sendJson(res, 200, {
      ok: true,
      session_id: SESSION_ID,
      server_time: nowSec(),
      status: state.status,
      last_report_at: state.lastReportAt,
      pending_command: state.pendingCommand,
      last_delivered_command: state.lastDeliveredCommand,
      last_command_result: state.lastCommandResult,
      auto_rescue_enabled: state.autoRescueEnabled,
      auto_rescue_updated_at: state.autoRescueUpdatedAt,
      screenshot_at: state.screenshotAt,
      screenshot_bytes: state.screenshotBytes,
    });
    return;
  }

  if (method === 'POST' && sub === '/api/report') {
    const rLim = limiters.report.consume(ip);
    if (!rLim.allowed) {
      sendRateLimited(res, rLim.retryAfterSec);
      return;
    }
    let raw;
    try {
      raw = await readJsonBody(req, MAX_REPORT_BYTES);
    } catch (err) {
      handleBodyError(res, err);
      return;
    }
    const clean = sanitizeStatus(raw);
    if (!clean) {
      sendJson(res, 400, { ok: false, error: 'INVALID_STATUS' });
      return;
    }
    state.status = clean;
    state.lastReportAt = nowSec();
    const cmdRes = sanitizeCommandResult(raw.last_command_result);
    if (cmdRes) {
      state.lastCommandResult = cmdRes;
    }

    clearExpiredCmd();
    const cmd = state.pendingCommand;
    state.pendingCommand = null;
    if (cmd) {
      state.lastDeliveredCommand = {
        id: cmd.id,
        session_id: cmd.session_id,
        seq: cmd.seq,
        action: cmd.action,
        delivered_at: nowSec(),
      };
    }

    sendJson(res, 200, {
      ok: true,
      session_id: SESSION_ID,
      server_time: nowSec(),
      command: cmd,
      config: {
        auto_rescue_enabled: state.autoRescueEnabled,
      },
    });
    return;
  }

  if (method === 'POST' && sub === '/api/command') {
    const cLim = limiters.command.consume(ip);
    if (!cLim.allowed) {
      sendRateLimited(res, cLim.retryAfterSec);
      return;
    }
    let data;
    try {
      data = await readJsonBody(req, MAX_COMMAND_BYTES);
    } catch (err) {
      handleBodyError(res, err);
      return;
    }
    const action = typeof data.action === 'string' ? data.action.trim() : '';
    if (!ALLOWED_ACTIONS.has(action)) {
      sendJson(res, 400, { ok: false, error: 'UNSUPPORTED_ACTION' });
      return;
    }
    const nowMs = Date.now();
    if (action === state.lastCommandIssuedAction && nowMs - state.lastCommandIssuedAt < SAME_ACTION_COOLDOWN_MS) {
      sendRateLimited(res, 2);
      return;
    }
    const replacedAction = state.pendingCommand ? state.pendingCommand.action : null;
    state.cmdSeq += 1;
    const createdAt = nowSec();
    state.pendingCommand = {
      id: crypto.randomBytes(12).toString('hex'),
      session_id: SESSION_ID,
      seq: state.cmdSeq,
      action,
      created_at: createdAt,
      expires_at: createdAt + CMD_TTL_SEC,
    };
    state.lastCommandIssuedAt = nowMs;
    state.lastCommandIssuedAction = action;
    logEvent('INFO', 'CMD_QUEUED', `action=${action} seq=${state.cmdSeq}`);
    sendJson(res, 200, {
      ok: true,
      command: state.pendingCommand,
      replaced_action: replacedAction,
    });
    return;
  }

  if (method === 'POST' && sub === '/api/config') {
    const cfgLim = limiters.config.consume(ip);
    if (!cfgLim.allowed) {
      sendRateLimited(res, cfgLim.retryAfterSec);
      return;
    }
    let data;
    try {
      data = await readJsonBody(req, MAX_CONFIG_BYTES);
    } catch (err) {
      handleBodyError(res, err);
      return;
    }
    if (typeof data.auto_rescue_enabled !== 'boolean') {
      sendJson(res, 400, { ok: false, error: 'INVALID_AUTO_RESCUE_VALUE' });
      return;
    }
    state.autoRescueEnabled = data.auto_rescue_enabled;
    state.autoRescueUpdatedAt = nowSec();
    logEvent('INFO', 'CONFIG_UPDATED', `auto_rescue_enabled=${state.autoRescueEnabled}`);
    sendJson(res, 200, {
      ok: true,
      auto_rescue_enabled: state.autoRescueEnabled,
      auto_rescue_updated_at: state.autoRescueUpdatedAt,
    });
    return;
  }

  if (method === 'POST' && sub === '/api/screenshot') {
    const sLim = limiters.shotPost.consume(ip);
    if (!sLim.allowed) {
      sendRateLimited(res, sLim.retryAfterSec);
      return;
    }
    if (!hasContentType(req, 'image/jpeg')) {
      sendJson(res, 415, { ok: false, error: 'UNSUPPORTED_MEDIA_TYPE' });
      return;
    }
    let buf;
    try {
      buf = await readBody(req, MAX_SHOT_BYTES);
    } catch (err) {
      handleBodyError(res, err);
      return;
    }
    if (!isValidJpeg(buf)) {
      sendJson(res, 400, { ok: false, error: 'INVALID_JPEG' });
      return;
    }
    state.screenshotBuf = buf;
    state.screenshotAt = Math.floor(nowSec());
    state.screenshotBytes = buf.length;
    logEvent('INFO', 'SHOT_UPDATED', `bytes=${buf.length}`);
    sendJson(res, 200, {
      ok: true,
      screenshot_at: state.screenshotAt,
      screenshot_bytes: state.screenshotBytes,
    });
    return;
  }

  if (method === 'GET' && sub === '/api/screenshot') {
    const gShotLim = limiters.shotGet.consume(ip);
    if (!gShotLim.allowed) {
      sendRateLimited(res, gShotLim.retryAfterSec);
      return;
    }
    if (!state.screenshotBuf) {
      sendJson(res, 404, { ok: false, error: 'NO_SCREENSHOT' });
      return;
    }
    sendBytes(res, 200, state.screenshotBuf, 'image/jpeg', {
      'Cache-Control': 'no-store',
    });
    return;
  }

  sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
}

async function handleRequest(req, res) {
  const method = (req.method || 'GET').toUpperCase();
  const isHead = method === 'HEAD';
  const ip = getClientIp(req);

  const pathname = normalizeRequestPath(req.url || '/');
  if (pathname === null) {
    sendJson(res, 400, { ok: false, error: 'INVALID_PATH' });
    return;
  }

  if (pathname === '/favicon.ico' && (method === 'GET' || isHead)) {
    res.writeHead(204, SECURITY_HEADERS);
    res.end();
    return;
  }

  // 顶层健康检查
  if (pathname === '/health' && (method === 'GET' || isHead)) {
    sendJson(res, 200, {
      ok: true,
      service: 'personal-site',
      uptime_sec: Math.floor((Date.now() - STARTED_AT) / 1000),
      aalc_configured: TOKEN_CONFIGURED,
    }, {}, isHead);
    return;
  }

  // /aalc -> /aalc/ 固定重定向（不透传查询串）
  if (pathname === BASE_PATH && (method === 'GET' || isHead)) {
    res.writeHead(302, {
      ...SECURITY_HEADERS,
      Location: `${BASE_PATH}/`,
      'Cache-Control': 'no-store',
    });
    res.end();
    return;
  }

  // /apex -> /apex/ 固定重定向（不透传查询串）
  if (pathname === '/apex' && (method === 'GET' || isHead)) {
    res.writeHead(302, {
      ...SECURITY_HEADERS,
      Location: '/apex/',
      'Cache-Control': 'no-store',
    });
    res.end();
    return;
  }

  // 静态白名单资源
  if (method === 'GET' || isHead) {
    const asset = STATIC_ROUTES.get(pathname);
    if (asset) {
      sendBytes(res, 200, asset.buf, asset.contentType, {
        'Cache-Control': asset.cacheControl,
      }, isHead);
      return;
    }
  }

  // AALC API
  if (pathname.startsWith(`${BASE_PATH}/api/`)) {
    const sub = pathname.slice(BASE_PATH.length);
    await handleAalcApi(req, res, sub, method, isHead, ip);
    return;
  }

  if (method === 'OPTIONS') {
    sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, HEAD' });
    return;
  }

  const accept = typeof req.headers['accept'] === 'string' ? req.headers['accept'] : '';
  if ((method === 'GET' || isHead) && accept.includes('text/html')) {
    sendBytes(res, 404, NOT_FOUND_PAGE.buf, NOT_FOUND_PAGE.contentType, {
      'Cache-Control': NOT_FOUND_PAGE.cacheControl,
    }, isHead);
    return;
  }

  sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
}

// ---------- 创建并启动 HTTP 服务 ----------

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    logEvent('ERROR', 'UNHANDLED_REQUEST_ERROR', err && err.code ? String(err.code) : 'unknown');
    if (!res.headersSent && !res.writableEnded) {
      sendJson(res, 500, { ok: false, error: 'INTERNAL_ERROR' });
    } else if (!res.destroyed) {
      res.destroy();
    }
  });
});

server.headersTimeout = 15_000;
server.requestTimeout = 20_000;
server.keepAliveTimeout = 5_000;
server.maxHeadersCount = 64;

server.listen(PORT, HOST, () => {
  logEvent('INFO', 'SERVER_STARTED', `http://${HOST}:${PORT} basePath=${BASE_PATH} session=${SESSION_ID.slice(0, 8)} trustProxy=${TRUST_PROXY}`);
  if (!TOKEN_CONFIGURED) {
    logEvent('WARN', 'AALC_TOKEN_UNAVAILABLE', `reason=${TOKEN_CHECK.reason} (${BASE_PATH}/api/* will return 503 until AALC_REMOTE_TOKEN >= 16 chars and non-placeholder is configured)`);
  }
});

function shutdown(signal) {
  logEvent('INFO', 'SHUTDOWN', `signal=${signal}`);
  clearInterval(cleanupTimer);
  const forceTimer = setTimeout(() => process.exit(1), 5000);
  forceTimer.unref();
  server.close(() => {
    clearTimeout(forceTimer);
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
