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

// Apex 轮换可选官方 API Key：仅服务端环境变量读取，绝不下发前端/写日志。
// 未设置时走免 Key 公开页解析；设置 APEX_API_KEY 后自动优先官方 JSON API。
const APEX_API_KEY = (() => {
  const raw = process.env.APEX_API_KEY || process.env.ALS_API_KEY || '';
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed.length >= 8 && trimmed.length <= 256 && !/[\s\x00-\x1f\x7f]/.test(trimmed) ? trimmed : '';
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

const ALLOWED_ACTIONS = new Set(['start', 'stop', 'restart_aalc', 'rescue_all', 'screenshot', 'apply_config']);
const ALLOWED_PRESET_IDS = new Set([
  '1_fast_normal_burn',
  '2_fast_no_shop',
  '3_save_starlight',
  '4_weekly_hard',
]);
const ALLOWED_APPLY_MODES = new Set(['save_only', 'stop_apply_start']);
const ALLOWED_RESULT_CODES = new Set([
  'OK',
  'DRY_RUN',
  'CONFLICT',
  'AALC_RUNNING',
  'CONFIG_WRITE_DISABLED',
  'VALIDATION_FAILED',
  'WRITE_FAILED_ROLLED_BACK',
  'LOCK_BUSY',
  'STOP_TIMEOUT',
  'RESTART_FAILED',
  'INTERNAL_ERROR',
]);
const ALLOWED_COMMAND_TOP_KEYS = new Set(['action', 'params']);
const ALLOWED_APPLY_PARAM_KEYS = new Set([
  'preset_id',
  'set_mirror_count',
  'apply_mode',
  'dry_run',
  'expected_config_hash',
]);
const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const HASH_RE = /^[a-f0-9]{16}$/;
const PRESET_ID_RE = /^[A-Za-z0-9_-]{1,48}$/;
const BACKUP_ID_RE = /^\d{8}_\d{6}_(local|remote)(_\d+)?$/;
const SAFE_IDENT_RE = /^[A-Za-z0-9_-]{1,24}$/;
const SAFE_TEAM_ID_RE = /^[A-Za-z0-9_-]{1,16}$/;

const MAX_URL_LENGTH = 2048;
const MAX_AUTH_HEADER_BYTES = 512;
const MAX_LOGIN_BYTES = 1024;
const MAX_COMMAND_BYTES = 2048;
const MAX_CONFIG_BYTES = 1024;
const MAX_REPORT_BYTES = 32 * 1024;
const MAX_SHOT_BYTES = 350 * 1024;
const MAX_STREAM_FRAME_BYTES = 200 * 1024;
const MAX_STREAM_CONTROL_BYTES = 1024;
const MIN_SHOT_BYTES = 128;

function parseClampedEnvMs(name, fallback, min, max) {
  const raw = process.env[name];
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const val = Number(trimmed);
  if (!Number.isSafeInteger(val) || val <= 0) return fallback;
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

const STREAM_TTL_MS = parseClampedEnvMs('AALC_STREAM_TTL_MS', 120_000, 100, 600_000);
const STREAM_KEEPALIVE_MS = parseClampedEnvMs('AALC_STREAM_KEEPALIVE_MS', 90_000, 100, 600_000);
const STREAM_VIEWER_TIMEOUT_MS = parseClampedEnvMs('AALC_STREAM_VIEWER_TIMEOUT_MS', 20_000, 100, 300_000);
const BODY_TIMEOUT_MS = 10_000;
const CMD_TTL_SEC = 60;
const SAME_ACTION_COOLDOWN_MS = 1500;
const CONFIG_APPLY_COOLDOWN_MS = 5000;
const MIN_MIRROR_COUNT = 1;
const MAX_MIRROR_COUNT = 50;
const MAX_PRESETS = 16;
const MAX_BACKUPS = 10;
const MAX_DIFF_ITEMS = 40;
const MAX_SKIPPED_KEYS = 40;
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
  lastConfigResult: null,
  lastCommandIssuedAt: 0,
  lastCommandIssuedAction: '',
  lastConfigApplyAt: 0,
  cmdSeq: 0,
  autoRescueEnabled: false,
  autoRescueUpdatedAt: 0,
  screenshotBuf: null,
  screenshotAt: 0,
  screenshotBytes: 0,
  stream: {
    active: false,
    expiresAt: 0,
    fullscreen: false,
    lastViewerAt: 0,
    frameBuf: null,
    frameSeq: 0,
    frameAt: 0,
    frameBytes: 0,
  },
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

function sanitizeSingleLine(val, maxLen) {
  return sanitizeText(val, maxLen).replace(/\n/g, ' ').trim();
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

function hasForbiddenProtoKeys(obj) {
  if (obj === null || typeof obj !== 'object') return false;
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) return true;
  }
  return false;
}

function sanitizeBitArray(raw, expectedLen) {
  if (!Array.isArray(raw) || raw.length !== expectedLen) return null;
  const out = [];
  for (let i = 0; i < expectedLen; i++) {
    const v = raw[i];
    if (typeof v !== 'number' || !Number.isInteger(v) || (v !== 0 && v !== 1)) {
      return null;
    }
    out.push(v);
  }
  return out;
}

function sanitizeConfigSnapshot(raw) {
  if (!isPlainObject(raw)) return null;
  const out = {};
  let hasAny = false;

  if (typeof raw.set_mirror_count === 'number' && Number.isInteger(raw.set_mirror_count)
      && raw.set_mirror_count >= MIN_MIRROR_COUNT && raw.set_mirror_count <= 9999) {
    out.set_mirror_count = raw.set_mirror_count;
    hasAny = true;
  }
  for (const bk of ['hard_mirror', 'no_weekly_bonuses', 'floor_3_exit', 'mirror_keyboard_navigation', 'background_click', 'use_post_message']) {
    if (typeof raw[bk] === 'boolean') {
      out[bk] = raw[bk];
      hasAny = true;
    }
  }
  if (typeof raw.win_input_type === 'string' && SAFE_IDENT_RE.test(raw.win_input_type)) {
    out.win_input_type = raw.win_input_type;
    hasAny = true;
  }
  if (typeof raw.team_id === 'string' && SAFE_TEAM_ID_RE.test(raw.team_id)) {
    out.team_id = raw.team_id;
    hasAny = true;
  }

  if (isPlainObject(raw.team)) {
    const teamOut = {};
    let hasTeam = false;
    for (const tk of ['avoid_skill_3', 'use_starlight', 'do_not_buy', 'do_not_fuse', 'do_not_sell', 'do_not_heal']) {
      if (typeof raw.team[tk] === 'boolean') {
        teamOut[tk] = raw.team[tk];
        hasTeam = true;
      }
    }
    const ignoreShop = sanitizeBitArray(raw.team.ignore_shop, 5);
    if (ignoreShop !== null) {
      teamOut.ignore_shop = ignoreShop;
      hasTeam = true;
    }
    const openingBonus = sanitizeBitArray(raw.team.opening_bonus, 10);
    if (openingBonus !== null) {
      teamOut.opening_bonus = openingBonus;
      hasTeam = true;
    }
    if (hasTeam) {
      out.team = teamOut;
      hasAny = true;
    }
  }

  return hasAny ? out : null;
}

function sanitizeAvailablePresets(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < raw.length && out.length < MAX_PRESETS; i++) {
    const item = raw[i];
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!PRESET_ID_RE.test(id) || !ALLOWED_PRESET_IDS.has(id) || seen.has(id)) continue;
    seen.add(id);
    const entry = {
      id,
      name: sanitizeSingleLine(typeof item.name === 'string' ? item.name : id, 64) || id,
      description: sanitizeSingleLine(typeof item.description === 'string' ? item.description : '', 160),
      has_weekly_warning: Boolean(item.has_weekly_warning),
      has_hard_mirror_warning: Boolean(item.has_hard_mirror_warning),
      has_starlight_warning: Boolean(item.has_starlight_warning),
    };
    if (typeof item.schema_version === 'number' && Number.isInteger(item.schema_version)
        && item.schema_version >= 1 && item.schema_version <= 99) {
      entry.schema_version = item.schema_version;
    }
    out.push(entry);
  }
  return out;
}

function sanitizeAvailableBackups(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < raw.length && out.length < MAX_BACKUPS; i++) {
    const item = raw[i];
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!BACKUP_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    const source = item.source === 'local' || item.source === 'remote' ? item.source : 'remote';
    const entry = {
      id,
      created_at: sanitizeSingleLine(typeof item.created_at === 'string' ? item.created_at : '', 32),
      source,
      summary: sanitizeSingleLine(typeof item.summary === 'string' ? item.summary : '', 120),
    };
    if (typeof item.seq === 'number' && Number.isInteger(item.seq) && item.seq >= 0 && item.seq <= 1_000_000_000) {
      entry.seq = item.seq;
    }
    if (typeof item.preset_id === 'string' && PRESET_ID_RE.test(item.preset_id) && ALLOWED_PRESET_IDS.has(item.preset_id)) {
      entry.preset_id = item.preset_id;
    }
    out.push(entry);
  }
  return out;
}

function formatDiffScalar(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  if (typeof val === 'string') return sanitizeSingleLine(val, 80);
  if (Array.isArray(val) && val.length <= 16 && val.every((x) => x === 0 || x === 1)) {
    return `[${val.join(', ')}]`;
  }
  return '';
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
  if (action === 'apply_config') {
    if (typeof raw.code === 'string' && ALLOWED_RESULT_CODES.has(raw.code)) {
      out.code = raw.code;
    }
    if (typeof raw.dry_run === 'boolean') {
      out.dry_run = raw.dry_run;
    }
    if (typeof raw.apply_mode === 'string' && ALLOWED_APPLY_MODES.has(raw.apply_mode)) {
      out.apply_mode = raw.apply_mode;
    }
    if (typeof raw.preset_id === 'string' && PRESET_ID_RE.test(raw.preset_id) && ALLOWED_PRESET_IDS.has(raw.preset_id)) {
      out.preset_id = raw.preset_id;
    }
    if (typeof raw.old_config_hash === 'string' && HASH_RE.test(raw.old_config_hash)) {
      out.old_config_hash = raw.old_config_hash;
    }
    if (typeof raw.new_config_hash === 'string' && HASH_RE.test(raw.new_config_hash)) {
      out.new_config_hash = raw.new_config_hash;
    }
    if (typeof raw.backup_id === 'string' && BACKUP_ID_RE.test(raw.backup_id)) {
      out.backup_id = raw.backup_id;
    }
    if (Array.isArray(raw.diff)) {
      const diffOut = [];
      for (let i = 0; i < raw.diff.length && diffOut.length < MAX_DIFF_ITEMS; i++) {
        const d = raw.diff[i];
        if (!isPlainObject(d)) continue;
        const key = sanitizeSingleLine(typeof d.key === 'string' ? d.key : '', 64);
        if (!key) continue;
        diffOut.push({
          key,
          from: formatDiffScalar(d.from),
          to: formatDiffScalar(d.to),
        });
      }
      out.diff = diffOut;
    }
    if (Array.isArray(raw.skipped_keys)) {
      const skOut = [];
      for (let i = 0; i < raw.skipped_keys.length && skOut.length < MAX_SKIPPED_KEYS; i++) {
        const sk = raw.skipped_keys[i];
        if (typeof sk !== 'string') continue;
        const clean = sanitizeSingleLine(sk, 64);
        if (clean) skOut.push(clean);
      }
      out.skipped_keys = skOut;
    }
  }
  return out;
}

function validateApplyConfigPayload(data) {
  if (hasForbiddenProtoKeys(data)) {
    return { ok: false, error: 'FORBIDDEN_KEY' };
  }
  for (const key of Object.getOwnPropertyNames(data)) {
    if (!ALLOWED_COMMAND_TOP_KEYS.has(key)) {
      return { ok: false, error: 'UNKNOWN_FIELD' };
    }
  }
  const params = data.params;
  if (!isPlainObject(params)) {
    return { ok: false, error: 'INVALID_PARAMS' };
  }
  if (hasForbiddenProtoKeys(params)) {
    return { ok: false, error: 'FORBIDDEN_KEY' };
  }
  const paramKeys = Object.getOwnPropertyNames(params);
  for (const key of paramKeys) {
    if (!ALLOWED_APPLY_PARAM_KEYS.has(key)) {
      return { ok: false, error: 'DISALLOWED_CONFIG_KEY' };
    }
  }

  const out = {};
  const hasOwn = (k) => Object.prototype.hasOwnProperty.call(params, k);

  if (hasOwn('preset_id')) {
    const pid = params.preset_id;
    if (typeof pid !== 'string' || !PRESET_ID_RE.test(pid) || !ALLOWED_PRESET_IDS.has(pid)) {
      return { ok: false, error: 'INVALID_PRESET_ID' };
    }
    out.preset_id = pid;
  }

  if (hasOwn('set_mirror_count')) {
    const cnt = params.set_mirror_count;
    if (typeof cnt !== 'number' || !Number.isInteger(cnt) || cnt < MIN_MIRROR_COUNT || cnt > MAX_MIRROR_COUNT) {
      return { ok: false, error: 'INVALID_MIRROR_COUNT' };
    }
    out.set_mirror_count = cnt;
  }

  if (out.preset_id === undefined && out.set_mirror_count === undefined) {
    return { ok: false, error: 'EMPTY_CONFIG_CHANGE' };
  }

  if (!hasOwn('apply_mode') || typeof params.apply_mode !== 'string' || !ALLOWED_APPLY_MODES.has(params.apply_mode)) {
    return { ok: false, error: 'INVALID_APPLY_MODE' };
  }
  out.apply_mode = params.apply_mode;

  if (hasOwn('dry_run')) {
    if (typeof params.dry_run !== 'boolean') {
      return { ok: false, error: 'INVALID_DRY_RUN' };
    }
    out.dry_run = params.dry_run;
  } else {
    out.dry_run = false;
  }

  if (hasOwn('expected_config_hash')) {
    const h = params.expected_config_hash;
    if (typeof h !== 'string' || !HASH_RE.test(h)) {
      return { ok: false, error: 'INVALID_CONFIG_HASH' };
    }
    out.expected_config_hash = h;
  } else if (!out.dry_run) {
    return { ok: false, error: 'MISSING_CONFIG_HASH' };
  }

  return { ok: true, params: out };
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
  const configHash = typeof raw.config_hash === 'string' && HASH_RE.test(raw.config_hash)
    ? raw.config_hash
    : '';
  const configMtime = sanitizeSingleLine(typeof raw.config_mtime === 'string' ? raw.config_mtime : '', 32);
  const configSnapshot = sanitizeConfigSnapshot(raw.config_snapshot);
  const availablePresets = sanitizeAvailablePresets(raw.available_presets);
  const availableBackups = sanitizeAvailableBackups(raw.available_backups);

  const out = {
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
    allow_remote_config_write: raw.allow_remote_config_write === true,
    config_hash: configHash,
    config_mtime: configMtime,
    config_snapshot: configSnapshot,
    available_presets: availablePresets,
    available_backups: availableBackups,
    agent_version: sanitizeText(typeof raw.agent_version === 'string' ? raw.agent_version : '', 32),
  };
  if (typeof raw.exit_mode === 'number' && Number.isInteger(raw.exit_mode) && raw.exit_mode >= 0 && raw.exit_mode <= 9) {
    out.exit_mode = raw.exit_mode;
  }
  return out;
}

function isValidJpeg(buf, maxBytes = MAX_SHOT_BYTES) {
  if (!Buffer.isBuffer(buf)) return false;
  if (buf.length < MIN_SHOT_BYTES || buf.length > maxBytes) return false;
  return (
    buf[0] === 0xff &&
    buf[1] === 0xd8 &&
    buf[2] === 0xff &&
    buf[buf.length - 2] === 0xff &&
    buf[buf.length - 1] === 0xd9
  );
}

function clearStreamSession() {
  const s = state.stream;
  s.active = false;
  s.expiresAt = 0;
  s.fullscreen = false;
  s.lastViewerAt = 0;
  s.frameBuf = null;
  s.frameAt = 0;
  s.frameBytes = 0;
}

function refreshStreamState(nowMs = Date.now()) {
  const s = state.stream;
  if (!s.active) {
    if (s.frameBuf !== null) {
      s.frameBuf = null;
      s.frameAt = 0;
      s.frameBytes = 0;
    }
    return false;
  }
  if (nowMs >= s.expiresAt) {
    logEvent('INFO', 'STREAM_EXPIRED');
    clearStreamSession();
    return false;
  }
  if (s.lastViewerAt > 0 && nowMs - s.lastViewerAt > STREAM_VIEWER_TIMEOUT_MS) {
    logEvent('INFO', 'STREAM_VIEWER_TIMEOUT');
    clearStreamSession();
    return false;
  }
  return true;
}

function getStreamDesired(nowMs = Date.now()) {
  const s = state.stream;
  if (!s.active) {
    return {
      active: false,
      expires_at: 0,
      remaining_sec: 0,
      fullscreen: false,
    };
  }
  return {
    active: true,
    expires_at: s.expiresAt / 1000,
    remaining_sec: Math.max(0, Math.ceil((s.expiresAt - nowMs) / 1000)),
    fullscreen: s.fullscreen,
  };
}

function getStreamSummary(nowMs = Date.now()) {
  const desired = getStreamDesired(nowMs);
  const s = state.stream;
  return {
    ...desired,
    frame_seq: s.frameSeq,
    frame_at: s.frameAt > 0 ? s.frameAt / 1000 : 0,
  };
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
  configApply: new SlidingWindowLimiter(6, 60_000, 15_000),
  config: new SlidingWindowLimiter(12, 60_000, 15_000),
  report: new SlidingWindowLimiter(30, 60_000, 0),
  shotPost: new SlidingWindowLimiter(10, 60_000, 0),
  shotGet: new SlidingWindowLimiter(20, 60_000, 0),
  streamControl: new SlidingWindowLimiter(30, 60_000, 0),
  streamFrameGet: new SlidingWindowLimiter(300, 60_000, 0),
  streamFramePost: new SlidingWindowLimiter(240, 60_000, 0),
  streamDesired: new SlidingWindowLimiter(60, 60_000, 0),
  rotationGet: new SlidingWindowLimiter(30, 60_000, 0),
  shopGet: new SlidingWindowLimiter(30, 60_000, 0),
  predatorGet: new SlidingWindowLimiter(30, 60_000, 0),
  serversGet: new SlidingWindowLimiter(30, 60_000, 0),
  newsGet: new SlidingWindowLimiter(30, 60_000, 0),
};

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const l of Object.values(limiters)) l.cleanup(now);
  for (const [k, s] of sessions) {
    if (now - s.lastSeenAt > SESSION_TTL_MS) sessions.delete(k);
  }
  refreshStreamState(now);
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


// ---------- Apex 地图轮换代理缓存（/apex/api/rotation） ----------
// 数据源：有 APEX_API_KEY 时优先 ALS 官方 JSON API；否则解析 ALS 公开轮换页（免 Key），
// 并用 ApexRanked 公开排位 JSON 交叉校验/兜底。纯内存缓存 + 单飞合并 + 失败退避，
// 上游请求礼貌限频（正常 TTL 最长 10 分钟），Key 只走 Authorization 头、不进 URL/日志/响应。

const ROTATION_ENDPOINTS = {
  alsApi: 'https://api.apexlegendsstatus.com/maprotation?version=2',
  alsHtml: 'https://apexlegendsstatus.com/current-map',
  apexRankedJson: 'https://apexranked.com/api/ranked-map',
};
const ROTATION_TIMEOUT_MS = 10_000;
const ROTATION_MAX_BYTES = 2 * 1024 * 1024;
const ROTATION_USER_AGENT = 'a5uk-personal-site/1.0 (+apex rotation; polite polling)';

const BR_MAP_META = {
  'kings canyon': { mapId: 'kings-canyon', zh: '王者峽谷', en: 'Kings Canyon' },
  "world's edge": { mapId: 'worlds-edge', zh: '世界邊緣', en: "World's Edge" },
  'worlds edge': { mapId: 'worlds-edge', zh: '世界邊緣', en: "World's Edge" },
  olympus: { mapId: 'olympus', zh: '奧林匹斯', en: 'Olympus' },
  'storm point': { mapId: 'storm-point', zh: '暴風點', en: 'Storm Point' },
  'broken moon': { mapId: 'broken-moon', zh: '殘月', en: 'Broken Moon' },
  'e-district': { mapId: 'e-district', zh: '電流區', en: 'E-District' },
  'e district': { mapId: 'e-district', zh: '電流區', en: 'E-District' },
  district: { mapId: 'e-district', zh: '電流區', en: 'E-District' },
};
const SMALL_MAP_META = {
  'skull town': { zh: '骷髏鎮', parentMap: 'Kings Canyon' },
  skulltown: { zh: '骷髏鎮', parentMap: 'Kings Canyon' },
  thunderdome: { zh: '雷鳴擂台', parentMap: 'Kings Canyon' },
  'caustic treatment': { zh: '腐蝕治療', parentMap: 'Kings Canyon' },
  artillery: { zh: '砲兵陣地', parentMap: 'Kings Canyon' },
  fragment: { zh: '碎片', parentMap: "World's Edge" },
  'fragment east': { zh: '破碎東方', parentMap: "World's Edge" },
  'fragment west': { zh: '破碎西方', parentMap: "World's Edge" },
  monument: { zh: '紀念碑', parentMap: "World's Edge" },
  'lava siphon': { zh: '岩漿虹吸管', parentMap: "World's Edge" },
  'thermal station': { zh: '熱能塔', parentMap: "World's Edge" },
  estates: { zh: '住宅', parentMap: 'Olympus' },
  gardens: { zh: '花園', parentMap: 'Olympus' },
  'hammond labs': { zh: '漢蒙實驗室', parentMap: 'Olympus' },
  barometer: { zh: '晴雨表', parentMap: 'Storm Point' },
  "wattson's pylon": { zh: '華森的塔', parentMap: 'Storm Point' },
  'wattsons pylon': { zh: '華森的塔', parentMap: 'Storm Point' },
  'zeus station': { zh: '宙斯站', parentMap: 'Storm Point' },
  'production yard': { zh: '生產廠', parentMap: 'Broken Moon' },
  'the core': { zh: '核心', parentMap: 'Broken Moon' },
  core: { zh: '核心', parentMap: 'Broken Moon' },
  'party crasher': { zh: '派對破壞者', parentMap: null },
  'phase runner': { zh: '相位穿梭器', parentMap: null },
  overflow: { zh: '熔岩溢流', parentMap: null },
  encore: { zh: '安可', parentMap: null },
  'habitat 4': { zh: '棲息地 4', parentMap: null },
  habitat: { zh: '棲息地 4', parentMap: null },
  'drop-off': { zh: '裝卸港', parentMap: null },
  'drop off': { zh: '裝卸港', parentMap: null },
  'winter express': { zh: '冬季特快', parentMap: "World's Edge" },
  'three strikes': { zh: '三振出局', parentMap: null },
  'straight shot': { zh: '直接开火', parentMap: null },
};
const ROTATION_MODE_LABELS_ZH = {
  battle_royale: '匹配 BR', ranked: '排位', mixtape: '混战', wildcard: '自由模式 · 外卡', ltm: '限时活动',
};
const ROTATION_SUBMODE_ZH = {
  control: '控制', tdm: '团队死斗', 'team deathmatch': '团队死斗', 'gun run': '枪战升级',
  lockdown: '封锁', wildcard: '外卡', freestyle: '自由模式', 'winter express': '冬季快车',
  arenas: '竞技场', 'big tdm': '大型团队死斗',
};
const ROTATION_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—' };

function rotationDecodeEntities(input) {
  return String(input || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return ROTATION_ENTITIES[lower] ?? match;
  });
}
function rotationCleanText(raw) {
  return rotationDecodeEntities(String(raw || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}
function rotationNormKey(s) {
  return String(s || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
}
function rotationSplitTitle(rawTitle, explicitSubMode = '') {
  const title = rotationCleanText(rawTitle);
  let map = title;
  let subMode = rotationCleanText(explicitSubMode);
  const match = title.match(/^(.+?)\s+-\s+(.+)$/);
  if (match) {
    if (!subMode) { map = match[1].trim(); subMode = match[2].trim(); }
    else if (ROTATION_SUBMODE_ZH[rotationNormKey(match[1])]) { subMode = match[1].trim(); map = match[2].trim(); }
    else { map = match[1].trim(); subMode = match[2].trim(); }
  }
  return { map, subMode };
}
function rotationLookupMap(mapName) {
  const key = rotationNormKey(mapName);
  const br = BR_MAP_META[key];
  if (br) return { map: br.en, mapZh: br.zh, mapId: br.mapId, parentMap: br.en, parentMapZh: br.zh };
  const small = SMALL_MAP_META[key];
  if (small) {
    const parent = small.parentMap ? BR_MAP_META[rotationNormKey(small.parentMap)] : null;
    return {
      map: mapName, mapZh: small.zh, mapId: parent ? parent.mapId : null,
      parentMap: parent ? parent.en : null, parentMapZh: parent ? parent.zh : null,
    };
  }
  return { map: mapName, mapZh: mapName, mapId: null, parentMap: null, parentMapZh: null };
}
function rotationFormatTimer(secs) {
  const s = Math.max(0, Math.floor(secs));
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
function rotationFormatBangkok(unixSec) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(unixSec * 1000));
  const get = (t) => (parts.find((p) => p.type === t) || {}).value || '00';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}
function rotationBuildSlot({ rawTitle, start, end, nowSec, explicitSubMode = '', extra = {} }) {
  const plausible = (n) => Number.isFinite(n) && n > 1_577_836_800 && n < 2_051_222_400;
  if (!plausible(start) || !plausible(end) || end <= start) return null;
  const { map: rawMap, subMode } = rotationSplitTitle(rawTitle, explicitSubMode);
  if (!rawMap) return null;
  const info = rotationLookupMap(rawMap);
  const slot = {
    raw: rotationCleanText(rawTitle),
    map: info.map, mapZh: info.mapZh, mapId: info.mapId,
    parentMap: info.parentMap, parentMapZh: info.parentMapZh,
    subMode: subMode || null,
    subModeZh: subMode ? (ROTATION_SUBMODE_ZH[rotationNormKey(subMode)] ?? subMode) : null,
    start, end,
    startIso: new Date(start * 1000).toISOString(),
    endIso: new Date(end * 1000).toISOString(),
    startBangkok: rotationFormatBangkok(start),
    endBangkok: rotationFormatBangkok(end),
    durationSecs: end - start,
    durationMins: Math.round((end - start) / 60),
    ...extra,
  };
  if (nowSec >= start && nowSec < end) {
    slot.remainingSecs = end - nowSec;
    slot.remainingMins = Math.ceil((end - nowSec) / 60);
    slot.remainingTimer = rotationFormatTimer(end - nowSec);
  } else if (nowSec < start) {
    slot.startsInSecs = start - nowSec;
    slot.startsInMins = Math.ceil((start - nowSec) / 60);
  }
  return slot;
}
async function rotationFetchText(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': ROTATION_USER_AGENT, Accept: 'text/html,application/json;q=0.9,*/*;q=0.8', ...headers },
    signal: AbortSignal.timeout(ROTATION_TIMEOUT_MS),
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} (${new URL(url).hostname})`);
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > ROTATION_MAX_BYTES) throw new Error('upstream payload too large');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > ROTATION_MAX_BYTES) throw new Error('upstream payload too large');
  return buf.toString('utf8');
}
async function rotationFetchJson(url, headers = {}) {
  const text = await rotationFetchText(url, { Accept: 'application/json', ...headers });
  return JSON.parse(text);
}
async function rotationFetchFromAlsApi(nowSec) {
  const data = await rotationFetchJson(ROTATION_ENDPOINTS.alsApi, { Authorization: APEX_API_KEY });
  if (!data || typeof data !== 'object') throw new Error('ALS API returned non-object payload');
  const convertPair = (modeId, block) => {
    if (!block || !block.current) return null;
    const mk = (entry) => {
      if (!entry) return null;
      const rawMap = entry.map || '';
      const eventName = entry.eventName || '';
      const rawTitle = eventName && !String(rawMap).includes(' - ') ? `${rawMap} - ${eventName}` : rawMap;
      return rotationBuildSlot({
        rawTitle, start: Number(entry.start), end: Number(entry.end), nowSec,
        explicitSubMode: eventName, extra: entry.code ? { code: String(entry.code).slice(0, 64) } : {},
      });
    };
    const current = mk(block.current);
    const next = mk(block.next);
    if (!current) return null;
    return { modeId, labelZh: ROTATION_MODE_LABELS_ZH[modeId] || modeId, current, next, upcoming: next ? [next] : [] };
  };
  const modes = {};
  const br = convertPair('battle_royale', data.battle_royale);
  const ranked = convertPair('ranked', data.ranked);
  const ltm = convertPair('ltm', data.ltm);
  if (br) modes.battle_royale = br;
  if (ranked) modes.ranked = ranked;
  if (ltm) modes.mixtape = { ...ltm, modeId: 'mixtape', labelZh: ROTATION_MODE_LABELS_ZH.mixtape };
  if (!modes.battle_royale && !modes.ranked) throw new Error('ALS API response missing battle_royale and ranked');
  return {
    sourceMode: 'als-api-v2', source: 'Apex Legends Status API (version=2)',
    sourceUrl: ROTATION_ENDPOINTS.alsApi, attribution: 'Data from apexlegendsstatus.com',
    modes, degraded: false,
  };
}
function rotationClassifyAlsCard(route, heading) {
  const r = String(route || '').toLowerCase();
  const h = rotationNormKey(heading);
  if (r.includes('/battle_royale/pubs') || h === 'br pubs') return 'battle_royale';
  if (r.includes('/battle_royale/ranked') || h === 'br ranked') return 'ranked';
  if (r.includes('/mixtape') || h === 'mixtape') return 'mixtape';
  if (r.includes('/wildcard') || h === 'freestyle' || h === 'wildcard') return 'wildcard';
  return 'ltm';
}
function rotationParseAlsHtml(html, nowSec) {
  const parts = html.split(/class="[^"]*\bcurmap-overview-card\b[^"]*"/i);
  if (parts.length < 2) throw new Error('ALS HTML layout changed: no curmap-overview-card blocks');
  const modes = {};
  for (let i = 1; i < parts.length; i++) {
    const rawBlock = parts[i];
    const cardEnd = rawBlock.search(/<footer\b|<script\b/i);
    const block = cardEnd >= 0 ? rawBlock.slice(0, cardEnd) : rawBlock;
    const routeMatch = block.match(/location\.href\s*=\s*['"]([^'"]+)['"]/i);
    const headingMatch = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
    const currentMatch = block.match(/<div class="col-xxl-9[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/i);
    const timerMatch = block.match(/data-start="(\d+)"\s+data-end="(\d+)"/i);
    if (!headingMatch || !currentMatch || !timerMatch) continue;
    const heading = rotationCleanText(headingMatch[1]);
    const modeId = rotationClassifyAlsCard(routeMatch ? routeMatch[1] : '', heading);
    const current = rotationBuildSlot({
      rawTitle: rotationCleanText(currentMatch[1]),
      start: Number(timerMatch[1]), end: Number(timerMatch[2]), nowSec,
      extra: /LTM is ending after this map/i.test(block) ? { endingAfterCurrent: true } : {},
    });
    if (!current) continue;
    const upcoming = [];
    const nextRegex = /<div class="curmap-next-map"[^>]*>([\s\S]*?)<\/div>/gi;
    let m;
    while ((m = nextRegex.exec(block)) !== null) {
      const nameMatch = m[1].match(/<h4>([\s\S]*?)<\/h4>/i);
      const tsList = [...m[1].matchAll(/data-tz="(\d+)"/gi)].map((x) => Number(x[1]));
      if (!nameMatch || tsList.length < 2) continue;
      const slot = rotationBuildSlot({ rawTitle: rotationCleanText(nameMatch[1]), start: tsList[0], end: tsList[1], nowSec });
      if (slot) upcoming.push(slot);
    }
    const modeObj = {
      modeId, labelZh: ROTATION_MODE_LABELS_ZH[modeId] || heading, labelEn: heading,
      current, next: upcoming[0] ?? null, upcoming,
    };
    if (modeId === 'ltm') {
      if (!modes.ltm) modes.ltm = modeObj;
      else { if (!Array.isArray(modes.ltmExtra)) modes.ltmExtra = []; modes.ltmExtra.push(modeObj); }
    } else {
      modes[modeId] = modeObj;
    }
  }
  if (!modes.battle_royale && !modes.ranked) throw new Error('ALS HTML parsed zero core BR/Ranked cards');
  return {
    sourceMode: 'als-html', source: 'Apex Legends Status public rotation page (no-key)',
    sourceUrl: ROTATION_ENDPOINTS.alsHtml, attribution: 'Data from apexlegendsstatus.com',
    modes, degraded: false,
  };
}
async function rotationFetchApexRanked(nowSec) {
  const data = await rotationFetchJson(ROTATION_ENDPOINTS.apexRankedJson);
  if (!data || !data.current || !data.next) throw new Error('ApexRanked JSON missing current/next');
  const parseEntry = (entry) => rotationBuildSlot({
    rawTitle: entry.name || entry.slug || '',
    start: Math.floor(Date.parse(entry.starts_at) / 1000),
    end: Math.floor(Date.parse(entry.ends_at) / 1000),
    nowSec,
    extra: entry.map_id ? { engineMapId: String(entry.map_id).slice(0, 64) } : {},
  });
  const current = parseEntry(data.current);
  const next = parseEntry(data.next);
  const upcoming = Array.isArray(data.upcoming)
    ? data.upcoming.filter((e) => e && !e.is_current).map(parseEntry).filter(Boolean)
    : (next ? [next] : []);
  if (!current) throw new Error('ApexRanked JSON current slot invalid');
  return {
    modeId: 'ranked', labelZh: ROTATION_MODE_LABELS_ZH.ranked, labelEn: 'BR Ranked',
    current, next: next ?? upcoming[0] ?? null, upcoming,
  };
}
async function fetchRotationUpstream(nowMs = Date.now()) {
  const nowSec = Math.floor(nowMs / 1000);
  const warnings = [];
  let result = null;
  if (APEX_API_KEY) {
    try {
      result = await rotationFetchFromAlsApi(nowSec);
    } catch (err) {
      warnings.push(`als-api-v2 failed: ${err && err.message ? err.message : 'unknown'}`);
    }
  }
  if (!result) {
    try {
      const html = await rotationFetchText(ROTATION_ENDPOINTS.alsHtml);
      result = rotationParseAlsHtml(html, nowSec);
    } catch (err) {
      warnings.push(`als-html failed: ${err && err.message ? err.message : 'unknown'}`);
    }
  }
  let crossCheck = null;
  try {
    const rankedMode = await rotationFetchApexRanked(nowSec);
    if (!result) {
      result = {
        sourceMode: 'apexranked-ranked-only',
        source: 'ApexRanked public ranked-map JSON (degraded: ranked only)',
        sourceUrl: ROTATION_ENDPOINTS.apexRankedJson,
        attribution: 'Ranked schedule from apexranked.com',
        modes: { ranked: rankedMode }, degraded: true,
      };
      crossCheck = { status: 'used-as-fallback', sourceUrl: ROTATION_ENDPOINTS.apexRankedJson };
    } else if (!result.modes.ranked) {
      result.modes.ranked = rankedMode;
      result.degraded = true;
      crossCheck = { status: 'filled-missing-ranked', sourceUrl: ROTATION_ENDPOINTS.apexRankedJson };
    } else {
      const a = result.modes.ranked.current;
      const b = rankedMode.current;
      const mapMatches = rotationNormKey(a.map) === rotationNormKey(b.map);
      const startMatches = a.start === b.start;
      const endMatches = a.end === b.end;
      crossCheck = {
        status: mapMatches && startMatches && endMatches ? 'matched' : 'mismatch',
        sourceUrl: ROTATION_ENDPOINTS.apexRankedJson, mapMatches, startMatches, endMatches,
      };
      if (crossCheck.status === 'mismatch') warnings.push('Ranked cross-check mismatch between ALS and ApexRanked');
    }
  } catch (err) {
    warnings.push(`apexranked cross-check failed: ${err && err.message ? err.message : 'unknown'}`);
    crossCheck = { status: 'unavailable', sourceUrl: ROTATION_ENDPOINTS.apexRankedJson };
    if (!result) throw new Error(`All rotation sources failed: ${warnings.join(' | ')}`);
  }
  return {
    ok: true, schemaVersion: 1, isSample: false,
    fetchedAt: new Date(nowMs).toISOString(),
    fetchedAtBangkok: `${rotationFormatBangkok(nowSec)} +07:00`,
    sourceMode: result.sourceMode, source: result.source, sourceUrl: result.sourceUrl,
    attribution: result.attribution, degraded: Boolean(result.degraded),
    crossCheck, warnings, recommendedPollSecs: 600, modes: result.modes,
  };
}

const rotationCache = { data: null, fetchedAtMs: 0, expiresAtMs: 0, backoffUntilMs: 0, inflight: null };

function rotationTtlMs(payload, nowMs) {
  const nowSec = Math.floor(nowMs / 1000);
  let minRemaining = Infinity;
  for (const key of ['battle_royale', 'ranked', 'mixtape']) {
    const cur = payload && payload.modes && payload.modes[key] && payload.modes[key].current;
    if (cur && Number.isFinite(cur.end)) minRemaining = Math.min(minRemaining, cur.end - nowSec);
  }
  if (!Number.isFinite(minRemaining)) return 600_000;
  // 最长缓存 10 分钟；临近换图时缩短到换图后不久，避免长期卡旧图，下限 30 秒防抖。
  const ttlSec = Math.min(600, Math.max(30, minRemaining + 2));
  return ttlSec * 1000;
}

async function getRotationCached() {
  const nowMs = Date.now();
  if (rotationCache.data && nowMs < rotationCache.expiresAtMs) {
    return { ...rotationCache.data, stale: false, cached: true };
  }
  if (nowMs < rotationCache.backoffUntilMs) {
    return rotationCache.data ? { ...rotationCache.data, stale: true, cached: true } : null;
  }
  if (!rotationCache.inflight) {
    rotationCache.inflight = (async () => {
      try {
        const payload = await fetchRotationUpstream(Date.now());
        const fetchedMs = Date.now();
        rotationCache.data = payload;
        rotationCache.fetchedAtMs = fetchedMs;
        rotationCache.expiresAtMs = fetchedMs + rotationTtlMs(payload, fetchedMs);
        rotationCache.backoffUntilMs = 0;
        logEvent('INFO', 'APEX_ROTATION_FETCHED', `source=${payload.sourceMode} degraded=${payload.degraded}`);
        return { ...payload, stale: false, cached: false };
      } catch (err) {
        rotationCache.backoffUntilMs = Date.now() + 60_000;
        logEvent('WARN', 'APEX_ROTATION_FETCH_FAILED', err && err.message ? String(err.message).slice(0, 200) : 'unknown');
        return rotationCache.data ? { ...rotationCache.data, stale: true, cached: true } : null;
      } finally {
        rotationCache.inflight = null;
      }
    })();
  }
  return rotationCache.inflight;
}

// ---------- Apex 第一批免 Key 数据代理缓存（shop / predator / servers / news） ----------
// 全部同源代理 + 纯内存缓存 + 单飞合并 + 失败退避返 stale/503，零外部依赖，不下发外部图片 URL。

const BATCH1_ENDPOINTS = {
  shop: 'https://itemshop.gg/api/v1/shop/apex-legends',
  predator: 'https://apexlegendsstatus.com/points-for-predator',
  servers: 'https://apexlegendsstatus.com/',
  steamNews: 'https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=1172470&count=20&maxlength=400&feeds=steam_community_announcements&format=json',
};

const HOUR_MS = 3_600_000;
const FIVE_MIN_MS = 300_000;
const SIX_HOURS_MS = 6 * HOUR_MS;
const BATCH1_BACKOFF_MS = 60_000;

// 沿用前端现有繁中传奇译名；未映射项保留英文，不硬译。
const LEGEND_ZH_MAP = {
  alter: '變幻',
  bangalore: '邦加羅爾',
  revenant: '亡靈',
  wraith: '惡靈',
  pathfinder: '探路者',
  bloodhound: '尋血犬',
  valkyrie: '瓦爾基里',
  wattson: '華森',
  lifeline: '生命線',
};

function createUpstreamCache({ name, ttlMs, backoffMs = BATCH1_BACKOFF_MS, fetcher }) {
  const cache = { data: null, fetchedAtMs: 0, expiresAtMs: 0, backoffUntilMs: 0, inflight: null };
  return async function getCached() {
    const nowMs = Date.now();
    if (cache.data && nowMs < cache.expiresAtMs) {
      return { ...cache.data, stale: false, cached: true };
    }
    if (nowMs < cache.backoffUntilMs) {
      return cache.data ? { ...cache.data, stale: true, cached: true } : null;
    }
    if (!cache.inflight) {
      cache.inflight = (async () => {
        try {
          const payload = await fetcher(Date.now());
          const fetchedMs = Date.now();
          cache.data = payload;
          cache.fetchedAtMs = fetchedMs;
          cache.expiresAtMs = fetchedMs + ttlMs;
          cache.backoffUntilMs = 0;
          logEvent('INFO', `APEX_${name}_FETCHED`, 'ok=true');
          return { ...payload, stale: false, cached: false };
        } catch (err) {
          cache.backoffUntilMs = Date.now() + backoffMs;
          const msg = err && err.message ? String(err.message).slice(0, 200) : 'unknown';
          logEvent('WARN', `APEX_${name}_FETCH_FAILED`, msg);
          return cache.data ? { ...cache.data, stale: true, cached: true } : null;
        } finally {
          cache.inflight = null;
        }
      })();
    }
    return cache.inflight;
  };
}

function safeIsoString(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ms = Date.parse(raw.trim());
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function parseIntLoose(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.trunc(raw);
  const cleaned = String(raw || '').replace(/,/g, '').match(/-?\d+/);
  if (!cleaned) return null;
  const n = Number.parseInt(cleaned[0], 10);
  return Number.isSafeInteger(n) ? n : null;
}

function safeHexColor(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : null;
}

function normalizeRarityKey(rawName) {
  const k = String(rawName || '').trim().toLowerCase();
  if (k === 'heirloom') return 'heirloom';
  if (k === 'mythic') return 'mythic';
  if (k === 'legendary') return 'legendary';
  if (k === 'epic') return 'epic';
  if (k === 'rare') return 'rare';
  if (k === 'common') return 'common';
  return 'unknown';
}

function mapShopTypeZh(rawType) {
  const t = rotationCleanText(rawType);
  if (!t) return null;
  const skinMatch = t.match(/^(.+?)\s+Skin$/i);
  if (skinMatch) {
    const subj = skinMatch[1].trim();
    const mapped = LEGEND_ZH_MAP[subj.toLowerCase()];
    return mapped ? `${mapped} 造型` : `${subj} 造型`;
  }
  return t;
}

function parseShopPayload(json, nowMs) {
  const root = json && isPlainObject(json.data) ? json.data : (isPlainObject(json) ? json : null);
  if (!root || !Array.isArray(root.sections)) {
    throw new Error('itemshop.gg payload missing data.sections');
  }
  const sections = [];
  let itemCount = 0;

  for (const rawSec of root.sections) {
    if (!isPlainObject(rawSec) || !Array.isArray(rawSec.items)) continue;
    const secTitle = sanitizeText(rotationCleanText(rawSec.title || 'Featured'), 120) || 'Featured';
    const secEndsAt = safeIsoString(rawSec.endsAt);
    const items = [];

    for (const rawItem of rawSec.items) {
      if (!isPlainObject(rawItem)) continue;
      const name = sanitizeText(rotationCleanText(rawItem.name || ''), 140);
      if (!name) continue;
      const rawType = rawItem.type ? sanitizeText(rotationCleanText(rawItem.type), 80) : null;
      const rawRarity = isPlainObject(rawItem.rarity) ? rawItem.rarity : null;
      const rarityName = rawRarity && rawRarity.name ? sanitizeText(rotationCleanText(rawRarity.name), 32) : null;
      const rarityKey = normalizeRarityKey(rarityName);
      const rarityColor = rawRarity ? safeHexColor(rawRarity.color) : null;

      const rawPrice = isPlainObject(rawItem.price) ? rawItem.price : null;
      const amount = rawPrice && typeof rawPrice.amount === 'number' && Number.isFinite(rawPrice.amount) && rawPrice.amount >= 0
        ? Math.trunc(rawPrice.amount)
        : null;
      const regular = rawPrice && typeof rawPrice.regular === 'number' && Number.isFinite(rawPrice.regular) && rawPrice.regular >= 0
        ? Math.trunc(rawPrice.regular)
        : null;
      const currency = rawPrice && rawPrice.currency ? sanitizeText(rotationCleanText(rawPrice.currency), 40) : null;
      const priceLabel = rawPrice && rawPrice.label ? sanitizeText(rotationCleanText(rawPrice.label), 40) : null;

      const rawAvail = isPlainObject(rawItem.availability) ? rawItem.availability : null;
      const availFrom = rawAvail ? safeIsoString(rawAvail.from) : null;
      const availUntil = (rawAvail ? safeIsoString(rawAvail.until) : null) || secEndsAt;
      const untilLabel = rawAvail && rawAvail.untilLabel ? sanitizeText(rotationCleanText(rawAvail.untilLabel), 64) : null;

      const badge = typeof rawItem.badge === 'string' && rawItem.badge.trim()
        ? sanitizeText(rotationCleanText(rawItem.badge), 32)
        : null;

      items.push({
        id: sanitizeText(String(rawItem.id || rawItem.itemKey || name), 160),
        name,
        type: rawType || null,
        typeZh: rawType ? mapShopTypeZh(rawType) : null,
        rarity: {
          name: rarityName,
          key: rarityKey,
          color: rarityColor,
        },
        price: {
          amount,
          currency,
          label: priceLabel,
          regular,
        },
        availability: {
          from: availFrom,
          until: availUntil,
          untilLabel,
        },
        badge,
        soldOut: Boolean(rawItem.soldOut),
        isBundle: Boolean(rawItem.bundle),
      });
      itemCount += 1;
    }

    if (items.length > 0) {
      sections.push({
        title: secTitle,
        upcoming: Boolean(rawSec.upcoming),
        endsAt: secEndsAt,
        items,
      });
    }
  }

  if (sections.length === 0 || itemCount === 0) {
    throw new Error('itemshop.gg parsed zero shop items');
  }

  const nowSec = Math.floor(nowMs / 1000);
  const rawMeta = isPlainObject(json && json.meta) ? json.meta : null;
  const rawAttr = rawMeta && isPlainObject(rawMeta.attribution) ? rawMeta.attribution : null;
  const attrUrl = rawAttr && typeof rawAttr.url === 'string' && isSafeHttpUrl(rawAttr.url)
    ? rawAttr.url
    : 'https://itemshop.gg/apex-legends';

  return {
    ok: true,
    schemaVersion: 1,
    fetchedAt: new Date(nowMs).toISOString(),
    fetchedAtBangkok: `${rotationFormatBangkok(nowSec)} +07:00`,
    shopDate: typeof root.shopDate === 'string' ? sanitizeText(root.shopDate, 32) : null,
    updatedAt: safeIsoString(root.updatedAt),
    expiresAt: safeIsoString(root.expiresAt),
    upstreamStale: Boolean(root.stale),
    itemCount,
    sourceUrl: BATCH1_ENDPOINTS.shop,
    attribution: {
      text: rawAttr && typeof rawAttr.text === 'string' ? sanitizeText(rawAttr.text, 64) : 'Data from itemshop.gg',
      url: attrUrl,
    },
    sections,
  };
}

function parsePredatorHtml(html, nowMs) {
  const splitMatch = html.match(/<option[^>]*selected[^>]*>([\s\S]*?)<\/option>/i);
  const rawSplit = splitMatch ? rotationCleanText(splitMatch[1]) : '';
  const splitClean = rawSplit.replace(/^Current split\s*\((.+)\)$/i, '$1').trim() || null;

  const updatedMatch = html.match(/<span class="pfp-section__hint"[^>]*>([\s\S]*?)<\/span>/i);
  const updatedLabel = updatedMatch ? sanitizeText(rotationCleanText(updatedMatch[1]), 80) : null;

  const cardParts = html.split(/<div class="pfp-card">/i);
  if (cardParts.length < 2) {
    throw new Error('ALS predator HTML changed: no pfp-card blocks');
  }

  const PLAT_LABELS = { PC: 'PC', PS4: 'PlayStation', X1: 'Xbox', SWITCH: 'Switch' };
  const platforms = [];

  for (let i = 1; i < cardParts.length; i++) {
    const rawBlock = cardParts[i];
    const cutoff = rawBlock.search(/<\/div>\s*<\/div>\s*<\/div>|<div class="pfp-section">/i);
    const block = cutoff >= 0 ? rawBlock.slice(0, cutoff + 20) : rawBlock.slice(0, 1500);

    const keyMatch = block.match(/pfp-pi--(PC|PS4|X1|SWITCH)\b/i);
    const platNameMatch = block.match(/<div class="pfp-card__plat"[^>]*>([\s\S]*?)<\/div>/i);
    const key = keyMatch ? keyMatch[1].toUpperCase() : '';
    const platLabel = (key && PLAT_LABELS[key]) || (platNameMatch ? rotationCleanText(platNameMatch[1]) : '');
    if (!platLabel) continue;

    const valMatch = block.match(/<div class="pfp-card__val"[^>]*>([\s\S]*?)<\/div>/i);
    const rp = valMatch ? parseIntLoose(rotationCleanText(valMatch[1])) : null;
    if (rp === null || rp < 0) continue;

    const deltaMatch = block.match(/<span class="pfp-delta\s+pfp-delta--(up|down|eq)[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    const deltaDir = deltaMatch ? deltaMatch[1].toLowerCase() : 'unknown';
    const deltaText = deltaMatch ? sanitizeText(rotationCleanText(deltaMatch[2]), 64) : null;
    let delta24h = null;
    if (deltaDir === 'eq') {
      delta24h = 0;
    } else if (deltaText) {
      const mag = parseIntLoose(deltaText);
      if (mag !== null) delta24h = deltaDir === 'down' ? -Math.abs(mag) : Math.abs(mag);
    }

    let sevenDaysAgoRp = null;
    let mastersAndPreds = null;
    const rowRe = /<div class="pfp-card__row"[^>]*>\s*<span>([\s\S]*?)<\/span>\s*<b>([\s\S]*?)<\/b>\s*<\/div>/gi;
    let rm;
    while ((rm = rowRe.exec(block)) !== null) {
      const k = rotationCleanText(rm[1]).toLowerCase();
      const v = parseIntLoose(rotationCleanText(rm[2]));
      if (k.includes('7 days')) sevenDaysAgoRp = v;
      else if (k.includes('master')) mastersAndPreds = v;
    }

    platforms.push({
      key: key || platLabel.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12),
      label: sanitizeText(platLabel, 32),
      rp,
      deltaDir,
      delta24h,
      deltaText,
      sevenDaysAgoRp,
      mastersAndPreds,
    });
  }

  if (platforms.length === 0) {
    throw new Error('ALS predator HTML parsed zero platform cards');
  }

  const nowSec = Math.floor(nowMs / 1000);
  return {
    ok: true,
    schemaVersion: 1,
    fetchedAt: new Date(nowMs).toISOString(),
    fetchedAtBangkok: `${rotationFormatBangkok(nowSec)} +07:00`,
    sourceUrl: BATCH1_ENDPOINTS.predator,
    attribution: {
      text: 'Data from apexlegendsstatus.com',
      url: BATCH1_ENDPOINTS.predator,
    },
    split: splitClean ? sanitizeText(splitClean, 64) : null,
    updatedLabel,
    platforms,
  };
}

function classifyServerLevel(stateCls, stateRaw) {
  const c = String(stateCls || '').toLowerCase();
  const s = String(stateRaw || '').toLowerCase();
  const hay = `${c} ${s}`;
  if (c === 'up' || /\b(running|operational|ok)\b/.test(s)) return 'up';
  if (/(down|outage|offline|critical|fail|error)/.test(hay)) return 'down';
  if (/(slow|warn|degraded|partial|issue|high|latency|unstable|maintenance)/.test(hay)) return 'warn';
  return 'unknown';
}

function serverLevelSeverity(level) {
  if (level === 'down') return 3;
  if (level === 'warn') return 2;
  if (level === 'up') return 1;
  return 0;
}

function worstServerLevel(levels) {
  let worst = 'unknown';
  let bestSev = 0;
  for (const lvl of levels) {
    const sev = serverLevelSeverity(lvl);
    if (sev > bestSev) {
      bestSev = sev;
      worst = lvl;
    }
  }
  return worst;
}

const SERVER_LEVEL_LABELS_ZH = {
  up: '正常',
  warn: '波动',
  down: '故障',
  unknown: '未知',
};

function mapServerServiceZh(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('crossplay')) return '跨平台验证';
  if (n.includes('lobby') || n.includes('matchmaking')) return '大厅与匹配';
  if (n.includes('pc/desktop') || n.includes('origin login')) return 'PC 登录';
  if (n.includes('player accounts')) return '玩家账户';
  if (n.includes('psn') || n.includes('xbox')) return '主机网络';
  if (n.includes('als website')) return 'ALS 站点';
  return sanitizeText(name, 48);
}

function parseServersHtml(html, nowMs) {
  const gridStart = html.indexOf('<div class="v2-status-grid">');
  if (gridStart < 0) {
    throw new Error('ALS home HTML changed: no v2-status-grid');
  }
  const bottomStart = html.indexOf('<div class="v2-status-bottom">', gridStart);
  const gridHtml = bottomStart > gridStart ? html.slice(gridStart, bottomStart) : html.slice(gridStart, gridStart + 40_000);

  const alertMatch = html.match(/<div class="v2-alert\s+v2-alert--([a-z0-9_-]+)[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
  const alertType = alertMatch ? alertMatch[1].toLowerCase() : null;
  const alertText = alertMatch ? sanitizeText(rotationCleanText(alertMatch[2]), 180) : null;

  const cardParts = gridHtml.split(/<div class="v2-lb-card v2-status-card\s*/i);
  if (cardParts.length < 2) {
    throw new Error('ALS home HTML changed: no v2-status-card blocks');
  }

  const services = [];
  const asiaServices = [];
  const allGameLevels = [];

  for (let i = 1; i < cardParts.length; i++) {
    const rawCard = cardParts[i];
    const nameMatch = rawCard.match(/<span class="v2-status-card__name"[^>]*>([\s\S]*?)<\/span>/i);
    const pillMatch = rawCard.match(/<span class="v2-status-pill\s*([^"]*)"[^>]*>([\s\S]*?)<\/span>/i);
    const footMatch = rawCard.match(/<div class="v2-status-card__foot"[^>]*>([\s\S]*?)<\/div>/i);
    if (!nameMatch) continue;

    const serviceName = sanitizeText(rotationCleanText(nameMatch[1]), 80);
    const isGameService = !/als website/i.test(serviceName);
    const updated = footMatch ? sanitizeText(rotationCleanText(footMatch[1]), 48) : null;
    const pillText = pillMatch ? sanitizeText(rotationCleanText(pillMatch[2]), 48) : null;

    const rows = [];
    const rowRe = /<div class="v2-status-row"[^>]*>([\s\S]*?)<\/div>/gi;
    let rm;
    while ((rm = rowRe.exec(rawCard)) !== null) {
      const rHtml = rm[1];
      const rNameMatch = rHtml.match(/<span class="v2-status-row__name"[^>]*>([\s\S]*?)<\/span>/i);
      const rStateMatch = rHtml.match(/<span class="v2-status-row__state(?:\s+v2-status-row__state--([a-z0-9_-]+))?"[^>]*>([\s\S]*?)<\/span>/i);
      const rRtMatch = rHtml.match(/<span class="v2-status-row__rt"[^>]*>([\s\S]*?)<\/span>/i);
      if (!rNameMatch || !rStateMatch) continue;

      const region = sanitizeText(rotationCleanText(rNameMatch[1]), 48);
      const stateCls = rStateMatch[1] ? rStateMatch[1].toLowerCase() : '';
      const stateRaw = sanitizeText(rotationCleanText(rStateMatch[2]), 32);
      const responseTime = rRtMatch ? (sanitizeText(rotationCleanText(rRtMatch[1]), 32) || null) : null;
      const level = classifyServerLevel(stateCls, stateRaw);

      rows.push({ region, stateRaw, level, responseTime });
      if (isGameService) {
        allGameLevels.push(level);
        if (/^asia$/i.test(region)) {
          asiaServices.push({
            service: serviceName,
            serviceZh: mapServerServiceZh(serviceName),
            level,
            labelZh: SERVER_LEVEL_LABELS_ZH[level],
            stateRaw,
            responseTime,
            updated,
          });
        }
      }
    }

    if (rows.length > 0) {
      services.push({
        name: serviceName,
        nameZh: mapServerServiceZh(serviceName),
        isGameService,
        level: worstServerLevel(rows.map((r) => r.level)),
        pillText,
        updated,
        rowCount: rows.length,
      });
    }
  }

  if (services.length === 0 || allGameLevels.length === 0) {
    throw new Error('ALS home HTML parsed zero game server rows');
  }

  const asiaLevel = asiaServices.length > 0
    ? worstServerLevel(asiaServices.map((s) => s.level))
    : 'unknown';
  const overallLevel = worstServerLevel(allGameLevels);
  const nowSec = Math.floor(nowMs / 1000);

  return {
    ok: true,
    schemaVersion: 1,
    fetchedAt: new Date(nowMs).toISOString(),
    fetchedAtBangkok: `${rotationFormatBangkok(nowSec)} +07:00`,
    sourceUrl: BATCH1_ENDPOINTS.servers,
    attribution: {
      text: 'Data from apexlegendsstatus.com',
      url: BATCH1_ENDPOINTS.servers,
    },
    alert: alertText ? { type: alertType, text: alertText } : null,
    overall: {
      level: overallLevel,
      labelZh: SERVER_LEVEL_LABELS_ZH[overallLevel],
    },
    asia: {
      level: asiaLevel,
      labelZh: SERVER_LEVEL_LABELS_ZH[asiaLevel],
      services: asiaServices,
    },
    services,
  };
}

const NEWS_CATEGORY_META = {
  update: { label: '版本更新', weight: 18 },
  esports: { label: '赛事电竞', weight: 16 },
  event: { label: '活动', weight: 12 },
  community: { label: '社区热议', weight: 10 },
};

function newsCleanText(raw) {
  let s = String(raw || '');
  s = s.replace(/\{STEAM_CLAN_IMAGE\}\S*/gi, ' ');
  s = s.replace(/\[img[^\]]*\][\s\S]*?\[\/img\]/gi, ' ');
  s = s.replace(/\[previewyoutube[^\]]*\][\s\S]*?\[\/previewyoutube\]/gi, ' ');
  s = s.replace(/\[url=([^\]]+)\]([\s\S]*?)\[\/url\]/gi, '$2');
  s = s.replace(/\[\*\]/g, ' · ');
  s = s.replace(/\[\/?[a-z0-9]+(?:=[^\]]*)?\]/gi, ' ');
  s = s.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<br\s*\/?>/gi, ' ');
  s = s.replace(/<[^>]+>/g, ' ');
  s = rotationDecodeEntities(s);
  s = s.replace(/[\r\n\t]+/g, ' ');
  s = s.replace(/\s{2,}/g, ' ').trim();
  return s;
}

function newsTruncateSummary(text, maxLen = 120) {
  const cleaned = newsCleanText(text);
  if (!cleaned) return '点击原文查看详情。';
  if (cleaned.length <= maxLen) return cleaned;
  const slice = cleaned.slice(0, maxLen);
  const lastBreak = Math.max(
    slice.lastIndexOf('。'),
    slice.lastIndexOf('！'),
    slice.lastIndexOf('？'),
    slice.lastIndexOf('.'),
    slice.lastIndexOf(' '),
    slice.lastIndexOf('，'),
    slice.lastIndexOf(',')
  );
  const cut = lastBreak >= Math.floor(maxLen * 0.65) ? lastBreak : maxLen;
  return `${slice.slice(0, cut).replace(/[，,、；;:\s]+$/u, '')}…`;
}

function newsClassifyItem(title, contents) {
  const t = String(title || '').toLowerCase();
  const hay = `${title} ${contents}`.toLowerCase();
  if (/\b(algs|tournament|championship|esports?|playoffs?|pro\s+league)\b/.test(hay)) {
    return 'esports';
  }
  if (/\b(anti-?cheat|enforcement|competitive\s+integrity|matchmaking\s+test|post\s+mortem)\b|\[ama\]/.test(t) && !/\bpatch\s*notes\b/.test(t)) {
    return 'community';
  }
  if (/\b(patch|update|hotfix|balance|nerf|buff|bug\s*fix|maintenance|notes)\b/.test(hay)) {
    return 'update';
  }
  if (/\b(event|sale|discount|bundle|collection|festival|winter\s+express|ltm)\b/.test(hay)) {
    return 'event';
  }
  return 'community';
}

function newsCalcHeat(unixSec, category, feedname, nowMs) {
  const base = 42;
  const weight = (NEWS_CATEGORY_META[category] && NEWS_CATEGORY_META[category].weight) || 10;
  const ageDays = Math.max(0, (nowMs - unixSec * 1000) / 86_400_000);
  const recency = Math.round(32 * Math.exp(-ageDays / 21));
  const officialBonus = feedname === 'steam_community_announcements' ? 5 : 0;
  return Math.max(20, Math.min(99, base + weight + recency + officialBonus));
}

function newsNormalizeSource(item) {
  const feedname = String(item.feedname || '').toLowerCase();
  const feedlabel = newsCleanText(item.feedlabel || '');
  if (feedname === 'steam_community_announcements' || feedlabel.toLowerCase().includes('steam')) {
    return { source: 'Steam 官方', sourceType: 'official-steam' };
  }
  if (feedlabel.toLowerCase().includes('ea')) {
    return { source: 'EA 官方', sourceType: 'official-ea' };
  }
  return {
    source: feedlabel ? `社区站 · ${feedlabel}` : '社区站',
    sourceType: 'community',
  };
}

function isSafeHttpUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function newsNormalizeUrlKey(rawUrl) {
  try {
    const u = new URL(rawUrl);
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|snr)$/i.test(key)) u.searchParams.delete(key);
    }
    u.hash = '';
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}${u.search}`.toLowerCase();
  } catch {
    return String(rawUrl || '').trim().toLowerCase();
  }
}

function newsNormalizeTitleKey(title) {
  return String(title || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
}

function parseSteamNewsPayload(json, nowMs) {
  const rawItems = json && json.appnews && Array.isArray(json.appnews.newsitems) ? json.appnews.newsitems : null;
  if (!rawItems || rawItems.length === 0) {
    throw new Error('Steam news payload missing non-empty appnews.newsitems');
  }

  const mapped = [];
  for (const raw of rawItems) {
    if (!isPlainObject(raw)) continue;
    const originalTitle = newsCleanText(raw.title || '');
    const rawUrl = String(raw.url || '').trim();
    const unixSec = Number(raw.date);
    if (!originalTitle || !isSafeHttpUrl(rawUrl) || !Number.isFinite(unixSec) || unixSec <= 0) continue;

    const url = new URL(rawUrl).href;
    const contentsClean = newsCleanText(raw.contents || '');
    const category = newsClassifyItem(originalTitle, contentsClean);
    const { source, sourceType } = newsNormalizeSource(raw);
    const feedname = String(raw.feedname || '').toLowerCase();
    const heat = newsCalcHeat(unixSec, category, feedname, nowMs);
    const date = new Date(unixSec * 1000).toISOString().slice(0, 10);
    const gid = String(raw.gid || '').replace(/[^a-z0-9_-]/gi, '') || date;
    const id = `steam-${gid}-${newsNormalizeTitleKey(originalTitle).slice(0, 24)}`;

    mapped.push({
      id,
      date,
      category,
      categoryLabel: NEWS_CATEGORY_META[category].label,
      title: originalTitle,
      originalTitle,
      source,
      sourceType,
      summary: newsTruncateSummary(contentsClean, 120),
      heat,
      url,
      _ts: unixSec,
    });
  }

  mapped.sort((a, b) => b.heat - a.heat || b._ts - a._ts);
  const seenUrls = new Set();
  const seenTitles = new Set();
  const items = [];

  for (const item of mapped) {
    const urlKey = newsNormalizeUrlKey(item.url);
    const titleKey = newsNormalizeTitleKey(item.originalTitle);
    const isHubUrl = /store\.steampowered\.com\/news\/app\/1172470$/i.test(urlKey);
    if ((!isHubUrl && seenUrls.has(urlKey)) || (titleKey && seenTitles.has(titleKey))) continue;
    if (!isHubUrl) seenUrls.add(urlKey);
    if (titleKey) seenTitles.add(titleKey);
    const { _ts, ...pubItem } = item;
    items.push(pubItem);
  }

  if (items.length === 0) {
    throw new Error('Steam news produced zero valid items after sanitization');
  }

  const capturedAt = new Date(nowMs).toISOString().slice(0, 10);
  return {
    ok: true,
    schemaVersion: 1,
    isSample: false,
    capturedAt,
    updatedAt: new Date(nowMs).toISOString(),
    sourceNote: `Steam 官方公告 · 更新于 ${capturedAt}`,
    attribution: {
      text: 'Steam ISteamNews API',
      url: 'https://store.steampowered.com/news/app/1172470',
    },
    items,
  };
}

const getShopCached = createUpstreamCache({
  name: 'SHOP',
  ttlMs: HOUR_MS,
  fetcher: async (nowMs) => {
    const json = await rotationFetchJson(BATCH1_ENDPOINTS.shop);
    return parseShopPayload(json, nowMs);
  },
});

const getPredatorCached = createUpstreamCache({
  name: 'PREDATOR',
  ttlMs: HOUR_MS,
  fetcher: async (nowMs) => {
    const html = await rotationFetchText(BATCH1_ENDPOINTS.predator);
    return parsePredatorHtml(html, nowMs);
  },
});

const getServersCached = createUpstreamCache({
  name: 'SERVERS',
  ttlMs: FIVE_MIN_MS,
  fetcher: async (nowMs) => {
    const html = await rotationFetchText(BATCH1_ENDPOINTS.servers);
    return parseServersHtml(html, nowMs);
  },
});

const getNewsCached = createUpstreamCache({
  name: 'NEWS',
  ttlMs: SIX_HOURS_MS,
  fetcher: async (nowMs) => {
    const json = await rotationFetchJson(BATCH1_ENDPOINTS.steamNews);
    return parseSteamNewsPayload(json, nowMs);
  },
});

// ---------- 路由处理 ----------

async function handleAalcApi(req, res, sub, method, isHead, ip, searchParams = new URLSearchParams()) {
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

  const isStreamRoute = (
    sub === '/api/stream/control' ||
    sub === '/api/stream/frame' ||
    sub === '/api/stream/desired'
  );

  // 全局 API 限流（流通道走独立限流，跳过 globalApi 以避免 3fps 触发 120/分）
  if (!isStreamRoute) {
    const gLim = limiters.globalApi.consume(ip);
    if (!gLim.allowed) {
      sendRateLimited(res, gLim.retryAfterSec);
      return;
    }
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

  // ---- 实时画面流通道（JPEG 帧流，纯内存最新一帧，no-store） ----
  if (method === 'POST' && sub === '/api/stream/control') {
    const scLim = limiters.streamControl.consume(ip);
    if (!scLim.allowed) {
      sendRateLimited(res, scLim.retryAfterSec);
      return;
    }
    let data;
    try {
      data = await readJsonBody(req, MAX_STREAM_CONTROL_BYTES);
    } catch (err) {
      handleBodyError(res, err);
      return;
    }
    const action = typeof data.action === 'string' ? data.action.trim() : '';
    if (action !== 'start' && action !== 'stop' && action !== 'keepalive') {
      sendJson(res, 400, { ok: false, error: 'INVALID_STREAM_ACTION' });
      return;
    }
    if (data.fullscreen !== undefined && typeof data.fullscreen !== 'boolean') {
      sendJson(res, 400, { ok: false, error: 'INVALID_FULLSCREEN_VALUE' });
      return;
    }

    const nowMs = Date.now();
    const s = state.stream;
    if (action === 'start') {
      const wasActive = refreshStreamState(nowMs);
      s.active = true;
      s.fullscreen = false;
      s.expiresAt = nowMs + STREAM_TTL_MS;
      s.lastViewerAt = nowMs;
      if (!wasActive) {
        logEvent('INFO', 'STREAM_STARTED');
      }
      sendJson(res, 200, {
        ok: true,
        server_time: nowMs / 1000,
        ...getStreamSummary(nowMs),
      });
      return;
    }

    if (action === 'stop') {
      const wasActive = s.active;
      clearStreamSession();
      if (wasActive) {
        logEvent('INFO', 'STREAM_STOPPED');
      }
      sendJson(res, 200, {
        ok: true,
        server_time: nowMs / 1000,
        ...getStreamSummary(nowMs),
      });
      return;
    }

    // keepalive
    if (!refreshStreamState(nowMs)) {
      sendJson(res, 404, {
        ok: false,
        error: 'STREAM_INACTIVE',
        server_time: nowMs / 1000,
        ...getStreamSummary(nowMs),
      });
      return;
    }
    if (typeof data.fullscreen === 'boolean') {
      s.fullscreen = data.fullscreen;
    }
    s.expiresAt = nowMs + (s.fullscreen ? STREAM_KEEPALIVE_MS : STREAM_TTL_MS);
    sendJson(res, 200, {
      ok: true,
      server_time: nowMs / 1000,
      ...getStreamSummary(nowMs),
    });
    return;
  }

  if (method === 'GET' && sub === '/api/stream/desired') {
    const sdLim = limiters.streamDesired.consume(ip);
    if (!sdLim.allowed) {
      sendRateLimited(res, sdLim.retryAfterSec);
      return;
    }
    const nowMs = Date.now();
    refreshStreamState(nowMs);
    // desired 轮询不更新 lastViewerAt（那是观看者心跳）
    sendJson(res, 200, {
      ok: true,
      ...getStreamDesired(nowMs),
    });
    return;
  }

  if (method === 'GET' && sub === '/api/stream/frame') {
    const sfLim = limiters.streamFrameGet.consume(ip);
    if (!sfLim.allowed) {
      sendRateLimited(res, sfLim.retryAfterSec);
      return;
    }
    let since = 0;
    const rawSince = searchParams.get('since');
    if (rawSince !== null && rawSince !== '') {
      if (!/^\d{1,12}$/.test(rawSince)) {
        sendJson(res, 400, { ok: false, error: 'INVALID_SINCE' });
        return;
      }
      since = Number(rawSince);
    }
    const nowMs = Date.now();
    if (!refreshStreamState(nowMs)) {
      sendJson(res, 404, { ok: false, error: 'STREAM_INACTIVE' });
      return;
    }
    const s = state.stream;
    s.lastViewerAt = nowMs;
    const streamHeaders = {
      'Cache-Control': 'no-store',
      'X-Stream-Seq': String(s.frameSeq),
      'X-Stream-Expires-At': String(s.expiresAt / 1000),
      'X-Stream-Frame-At': s.frameAt > 0 ? String(s.frameAt / 1000) : '0',
    };
    if (!s.frameBuf || s.frameSeq <= since) {
      res.writeHead(204, { ...SECURITY_HEADERS, ...streamHeaders });
      res.end();
      return;
    }
    sendBytes(res, 200, s.frameBuf, 'image/jpeg', streamHeaders);
    return;
  }

  if (method === 'POST' && sub === '/api/stream/frame') {
    const spLim = limiters.streamFramePost.consume(ip);
    if (!spLim.allowed) {
      sendRateLimited(res, spLim.retryAfterSec);
      return;
    }
    if (!hasContentType(req, 'image/jpeg')) {
      sendJson(res, 415, { ok: false, error: 'UNSUPPORTED_MEDIA_TYPE' });
      return;
    }
    let buf;
    try {
      buf = await readBody(req, MAX_STREAM_FRAME_BYTES);
    } catch (err) {
      handleBodyError(res, err);
      return;
    }
    if (!isValidJpeg(buf, MAX_STREAM_FRAME_BYTES)) {
      sendJson(res, 400, { ok: false, error: 'INVALID_JPEG' });
      return;
    }
    const nowMs = Date.now();
    const s = state.stream;
    if (!refreshStreamState(nowMs)) {
      sendJson(res, 200, {
        ok: true,
        stored: false,
        seq: s.frameSeq,
        desired: getStreamDesired(nowMs),
      });
      return;
    }
    s.frameSeq += 1;
    s.frameBuf = buf;
    s.frameAt = nowMs;
    s.frameBytes = buf.length;
    sendJson(res, 200, {
      ok: true,
      stored: true,
      seq: s.frameSeq,
      desired: getStreamDesired(nowMs),
    });
    return;
  }

  if (method === 'GET' && sub === '/api/status') {
    const nowMs = Date.now();
    refreshStreamState(nowMs);
    sendJson(res, 200, {
      ok: true,
      session_id: SESSION_ID,
      server_time: nowMs / 1000,
      status: state.status,
      last_report_at: state.lastReportAt,
      pending_command: state.pendingCommand,
      last_delivered_command: state.lastDeliveredCommand,
      last_command_result: state.lastCommandResult,
      last_config_result: state.lastConfigResult,
      auto_rescue_enabled: state.autoRescueEnabled,
      auto_rescue_updated_at: state.autoRescueUpdatedAt,
      screenshot_at: state.screenshotAt,
      screenshot_bytes: state.screenshotBytes,
      stream: getStreamSummary(nowMs),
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
      if (cmdRes.action === 'apply_config') {
        state.lastConfigResult = cmdRes;
      }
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

    const nowMs = Date.now();
    refreshStreamState(nowMs);
    sendJson(res, 200, {
      ok: true,
      session_id: SESSION_ID,
      server_time: nowMs / 1000,
      command: cmd,
      config: {
        auto_rescue_enabled: state.autoRescueEnabled,
        stream: getStreamDesired(nowMs),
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
    if (hasForbiddenProtoKeys(data)) {
      sendJson(res, 400, { ok: false, error: 'FORBIDDEN_KEY' });
      return;
    }
    const action = typeof data.action === 'string' ? data.action.trim() : '';
    if (!ALLOWED_ACTIONS.has(action)) {
      sendJson(res, 400, { ok: false, error: 'UNSUPPORTED_ACTION' });
      return;
    }

    const nowMs = Date.now();
    if (action === 'apply_config') {
      const check = validateApplyConfigPayload(data);
      if (!check.ok) {
        sendJson(res, 400, { ok: false, error: check.error });
        return;
      }
      const cfgApplyLim = limiters.configApply.consume(ip);
      if (!cfgApplyLim.allowed) {
        sendRateLimited(res, cfgApplyLim.retryAfterSec);
        return;
      }
      if (state.pendingCommand) {
        sendJson(res, 409, {
          ok: false,
          error: 'COMMAND_PENDING',
          pending_action: state.pendingCommand.action,
          pending_seq: state.pendingCommand.seq,
          message: '已有未执行指令等待代理拉取，请等待回执后再发送配置指令。',
        });
        return;
      }
      const p = check.params;
      if (!p.dry_run && nowMs - state.lastConfigApplyAt < CONFIG_APPLY_COOLDOWN_MS) {
        sendRateLimited(res, Math.ceil((CONFIG_APPLY_COOLDOWN_MS - (nowMs - state.lastConfigApplyAt)) / 1000));
        return;
      }
      if (p.dry_run && action === state.lastCommandIssuedAction && nowMs - state.lastCommandIssuedAt < SAME_ACTION_COOLDOWN_MS) {
        sendRateLimited(res, 2);
        return;
      }

      state.cmdSeq += 1;
      const createdAt = nowSec();
      state.pendingCommand = {
        id: crypto.randomBytes(12).toString('hex'),
        session_id: SESSION_ID,
        seq: state.cmdSeq,
        action,
        params: p,
        created_at: createdAt,
        expires_at: createdAt + CMD_TTL_SEC,
      };
      state.lastCommandIssuedAt = nowMs;
      state.lastCommandIssuedAction = action;
      if (!p.dry_run) {
        state.lastConfigApplyAt = nowMs;
      }
      logEvent(
        'INFO',
        'CONFIG_CMD_QUEUED',
        `seq=${state.cmdSeq} mode=${p.apply_mode} dry_run=${p.dry_run} preset=${p.preset_id || '-'} count=${p.set_mirror_count ?? '-'} hash=${p.expected_config_hash || '-'}`
      );
      sendJson(res, 200, {
        ok: true,
        command: state.pendingCommand,
        replaced_action: null,
      });
      return;
    }

    if (state.pendingCommand && state.pendingCommand.action === 'apply_config') {
      sendJson(res, 409, {
        ok: false,
        error: 'COMMAND_PENDING',
        pending_action: 'apply_config',
        pending_seq: state.pendingCommand.seq,
        message: '配置指令正在等待代理拉取，请等待回执后再执行其他指令。',
      });
      return;
    }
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

  // Apex 地图轮换代理缓存（公开只读；同源，符合 CSP connect-src 'self'）
  if (pathname === '/apex/api/rotation') {
    if (method !== 'GET' && !isHead) {
      sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, HEAD' });
      return;
    }
    const lim = limiters.rotationGet.consume(ip);
    if (!lim.allowed) {
      sendRateLimited(res, lim.retryAfterSec);
      return;
    }
    const payload = await getRotationCached();
    if (!payload) {
      sendJson(res, 503, { ok: false, error: 'ROTATION_UNAVAILABLE' }, {
        'Cache-Control': 'no-store',
        'Retry-After': '60',
      }, isHead);
      return;
    }
    sendJson(res, 200, payload, { 'Cache-Control': 'public, max-age=60' }, isHead);
    return;
  }

  // Apex 第一批免 Key 代理缓存（shop / predator / servers / news）
  const apexProxyRoutes = {
    '/apex/api/shop': { limiter: limiters.shopGet, get: getShopCached, errCode: 'SHOP_UNAVAILABLE', maxAge: 300 },
    '/apex/api/predator': { limiter: limiters.predatorGet, get: getPredatorCached, errCode: 'PREDATOR_UNAVAILABLE', maxAge: 300 },
    '/apex/api/servers': { limiter: limiters.serversGet, get: getServersCached, errCode: 'SERVERS_UNAVAILABLE', maxAge: 60 },
    '/apex/api/news': { limiter: limiters.newsGet, get: getNewsCached, errCode: 'NEWS_UNAVAILABLE', maxAge: 300 },
  };
  const proxyRoute = apexProxyRoutes[pathname];
  if (proxyRoute) {
    if (method !== 'GET' && !isHead) {
      sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, HEAD' });
      return;
    }
    const lim = proxyRoute.limiter.consume(ip);
    if (!lim.allowed) {
      sendRateLimited(res, lim.retryAfterSec);
      return;
    }
    const payload = await proxyRoute.get();
    if (!payload) {
      sendJson(res, 503, { ok: false, error: proxyRoute.errCode }, {
        'Cache-Control': 'no-store',
        'Retry-After': '60',
      }, isHead);
      return;
    }
    sendJson(res, 200, payload, { 'Cache-Control': `public, max-age=${proxyRoute.maxAge}` }, isHead);
    return;
  }

  // AALC API
  if (pathname.startsWith(`${BASE_PATH}/api/`)) {
    const sub = pathname.slice(BASE_PATH.length);
    const rawUrl = req.url || '/';
    const qIdx = rawUrl.indexOf('?');
    const searchParams = qIdx >= 0 ? new URLSearchParams(rawUrl.slice(qIdx + 1)) : new URLSearchParams();
    await handleAalcApi(req, res, sub, method, isHead, ip, searchParams);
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
