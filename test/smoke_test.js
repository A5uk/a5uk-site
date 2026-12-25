'use strict';

/**
 * 零依赖本地自测脚本（仅访问 127.0.0.1 临时端口，不联网、不写业务磁盘）
 * 用法：npm run test:smoke
 */

const assert = require('assert');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const SERVER_PATH = path.resolve(__dirname, '..', 'server.js');
const TEST_TOKEN = 'SmokeTest_LocalOnly_9x2K7mQ4pL8r'; // 仅本地临时测试用假口令

function waitForReady(port, timeoutMs = 5000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 500 }, (res) => {
        res.resume();
        if (res.statusCode === 200) resolve();
        else if (Date.now() - start > timeoutMs) reject(new Error('Server health check failed'));
        else setTimeout(tick, 100);
      });
      req.on('error', () => {
        if (Date.now() - start > timeoutMs) reject(new Error('Server start timeout'));
        else setTimeout(tick, 100);
      });
      req.on('timeout', () => req.destroy());
    };
    tick();
  });
}

function request(port, { method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const opts = {
      host: '127.0.0.1',
      port,
      method,
      path: reqPath,
      headers: { ...headers },
    };
    if (body !== null) {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
      if (opts.headers['Content-Length'] === undefined) {
        opts.headers['Content-Length'] = String(buf.length);
      }
      body = buf;
    }
    const req = http.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          buf: Buffer.concat(chunks),
          text() { return this.buf.toString('utf8'); },
          json() { return JSON.parse(this.text()); },
        });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function withServer(envExtra, port, fn) {
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', ...envExtra };
  if (envExtra.AALC_REMOTE_TOKEN === undefined) delete env.AALC_REMOTE_TOKEN;
  const child = spawn(process.execPath, [SERVER_PATH], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await waitForReady(port);
    await fn(port);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
}

function makeFakeJpeg(size = 256) {
  assert(size >= 128);
  const buf = Buffer.alloc(size, 0x20);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  buf[size - 2] = 0xff;
  buf[size - 1] = 0xd9;
  return buf;
}

async function main() {
  // 1) 未设置 / 占位符 / 过短口令 -> 首页与 health 存活，受保护 API 返 503
  for (const [label, tok] of [
    ['未设置', undefined],
    ['占位符', '<REPLACE_WITH_RANDOM_TOKEN>'],
    ['过短', 'short-12345'],
    ['低熵', 'aaaaaaaaaaaaaaaaaaaa'],
  ]) {
    await withServer({ AALC_REMOTE_TOKEN: tok }, 18911, async (port) => {
      const home = await request(port, { reqPath: '/' });
      assert.strictEqual(home.status, 200, `${label}: home should be 200`);
      const health = await request(port, { reqPath: '/aalc/api/health' });
      assert.strictEqual(health.status, 200);
      assert.strictEqual(health.json().aalc_configured, false, `${label}: aalc_configured must be false`);
      const sess = await request(port, { reqPath: '/aalc/api/session' });
      assert.strictEqual(sess.json().configured, false);
      const st = await request(port, { reqPath: '/aalc/api/status' });
      assert.strictEqual(st.status, 503, `${label}: /api/status must return 503`);
      assert.strictEqual(st.json().error, 'AALC_NOT_CONFIGURED');
    });
  }
  console.log('[PASS] 1. Fail-closed token validation (unset / placeholder / short / low-entropy -> 503)');

  // 2) 完整功能与安全边界测试
  await withServer({ AALC_REMOTE_TOKEN: TEST_TOKEN }, 18912, async (port) => {
    // 静态页面与安全头
    const home = await request(port, { reqPath: '/' });
    assert.strictEqual(home.status, 200);
    assert(home.headers['content-security-policy'].includes("script-src 'self'"));
    assert(!home.headers['content-security-policy'].includes('unsafe-inline'));
    assert.strictEqual(home.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(home.headers['x-frame-options'], 'DENY');
    assert.strictEqual(home.headers['access-control-allow-origin'], undefined);

    const redir = await request(port, { reqPath: '/aalc?x=https://evil.example' });
    assert.strictEqual(redir.status, 302);
    assert.strictEqual(redir.headers['location'], '/aalc/');

    const headHealth = await request(port, { method: 'HEAD', reqPath: '/health' });
    assert.strictEqual(headHealth.status, 200);

    // 路径穿越与非法方法
    for (const badPath of ['/..', '/%2e%2e/server.js', '/aalc//api/health', '/public/server.js']) {
      const r = await request(port, { reqPath: badPath });
      assert(r.status === 400 || r.status === 404, `Expected 400/404 for ${badPath}, got ${r.status}`);
    }
    const opt = await request(port, { method: 'OPTIONS', reqPath: '/aalc/api/status' });
    assert.strictEqual(opt.status, 405);

    // 跨域 Origin 拦截
    const cors = await request(port, {
      reqPath: '/aalc/api/status',
      headers: { Origin: 'https://evil.example', Authorization: `Bearer ${TEST_TOKEN}` },
    });
    assert.strictEqual(cors.status, 403);

    // 未授权拒绝
    const unauth = await request(port, { reqPath: '/aalc/api/status' });
    assert.strictEqual(unauth.status, 401);
    const badTok = await request(port, {
      reqPath: '/aalc/api/status',
      headers: { Authorization: 'Bearer wrong-token-value-123456' },
    });
    assert.strictEqual(badTok.status, 401);

    // 带 Unicode 口令不得 500（通过 JSON 登录体模拟浏览器输入中文）
    const uniTok = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/login',
      headers: { 'Content-Type': 'application/json', 'X-AALC-UI': '1' },
      body: JSON.stringify({ token: '中文错误口令测试值123456' }),
    });
    assert.strictEqual(uniTok.status, 401);

    const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}`, 'Content-Type': 'application/json' };

    // 指令白名单 & Content-Type & 大小限制
    const badCmdType = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: { Authorization: `Bearer ${TEST_TOKEN}`, 'Content-Type': 'text/plain' },
      body: '{"action":"start"}',
    });
    assert.strictEqual(badCmdType.status, 415);

    const badAction = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: authHeaders,
      body: JSON.stringify({ action: 'exec_shell' }),
    });
    assert.strictEqual(badAction.status, 400);

    const hugeCmd = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: authHeaders,
      body: JSON.stringify({ action: 'start', pad: 'x'.repeat(2048) }),
    });
    assert.strictEqual(hugeCmd.status, 413);

    // 状态上报 + 日志清洗 + 自动重救默认关
    const report1 = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/report',
      headers: authHeaders,
      body: JSON.stringify({
        aalc_running: true,
        game_running: true,
        aalc_mem_mb: 120,
        game_mem_mb: 3400,
        hard_mirror: false,
        target_count: 15,
        normal_count: 3,
        avg_sec: 1320.5,
        log_age_sec: 12,
        log_updated_at: '11:20:00',
        stalled: false,
        log_tail: ['ok line', '\x1b[31mRED\x1b[0m\u202ebidi\x00null', 'x'.repeat(400)],
        auto_rescue_enabled: false,
        __proto__: { polluted: true },
        extra_field: 'should-be-dropped',
      }),
    });
    assert.strictEqual(report1.status, 200);
    const r1 = report1.json();
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r1.command, null);
    assert.strictEqual(r1.config.auto_rescue_enabled, false);
    assert(/^[a-f0-9]{24}$/.test(r1.session_id));

    // 读取状态确认清洗效果
    const st1 = await request(port, {
      reqPath: '/aalc/api/status',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    assert.strictEqual(st1.status, 200);
    const s1 = st1.json();
    assert.strictEqual(s1.status.extra_field, undefined);
    assert.strictEqual(s1.status.log_tail[1], 'REDbidinull');
    assert(s1.status.log_tail[2].length === 301); // 300 chars + ellipsis
    assert.strictEqual(({}).polluted, undefined);

    // 下发指令 -> 上报拉取 -> 再次上报不再重复下发
    const cmdRes = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: authHeaders,
      body: JSON.stringify({ action: 'restart_aalc' }),
    });
    assert.strictEqual(cmdRes.status, 200);
    const queued = cmdRes.json().command;
    assert.strictEqual(queued.action, 'restart_aalc');
    assert.strictEqual(queued.seq, 1);
    assert.strictEqual(queued.session_id, r1.session_id);
    assert(queued.expires_at > queued.created_at);

    const report2 = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/report',
      headers: authHeaders,
      body: JSON.stringify({ aalc_running: true, log_tail: [] }),
    });
    assert.strictEqual(report2.json().command.seq, 1);

    const report3 = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/report',
      headers: authHeaders,
      body: JSON.stringify({
        aalc_running: true,
        log_tail: [],
        last_command_result: {
          session_id: r1.session_id,
          seq: 1,
          action: 'restart_aalc',
          ok: true,
          message: 'restarted',
          at: '11:20:10',
        },
      }),
    });
    assert.strictEqual(report3.json().command, null);

    // 自动重救开关切换
    const arOn = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/config',
      headers: authHeaders,
      body: JSON.stringify({ auto_rescue_enabled: true }),
    });
    assert.strictEqual(arOn.status, 200);
    assert.strictEqual(arOn.json().auto_rescue_enabled, true);

    const report4 = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/report',
      headers: authHeaders,
      body: JSON.stringify({ aalc_running: true, log_tail: [] }),
    });
    assert.strictEqual(report4.json().config.auto_rescue_enabled, true);

    // 截图校验：拒非 JPEG / 拒超 350KB / 接受合法 JPEG
    const badShot = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/screenshot',
      headers: { Authorization: `Bearer ${TEST_TOKEN}`, 'Content-Type': 'image/jpeg' },
      body: Buffer.from('<svg onload=alert(1)></svg>' + 'a'.repeat(200)),
    });
    assert.strictEqual(badShot.status, 400);

    const bigShot = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/screenshot',
      headers: { Authorization: `Bearer ${TEST_TOKEN}`, 'Content-Type': 'image/jpeg' },
      body: makeFakeJpeg(350 * 1024 + 10),
    });
    assert.strictEqual(bigShot.status, 413);

    const validJpg = makeFakeJpeg(512);
    const okShot = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/screenshot',
      headers: { Authorization: `Bearer ${TEST_TOKEN}`, 'Content-Type': 'image/jpeg' },
      body: validJpg,
    });
    assert.strictEqual(okShot.status, 200);

    const getShot = await request(port, {
      reqPath: '/aalc/api/screenshot',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    assert.strictEqual(getShot.status, 200);
    assert.strictEqual(getShot.headers['content-type'], 'image/jpeg');
    assert(getShot.buf.equals(validJpg));

    // HttpOnly 会话 Cookie 登录 + CSRF 头校验 + 登出失效
    const login = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/login',
      headers: { 'Content-Type': 'application/json', 'X-AALC-UI': '1' },
      body: JSON.stringify({ token: TEST_TOKEN }),
    });
    assert.strictEqual(login.status, 200);
    const cookieHeader = (login.headers['set-cookie'] || [])[0] || '';
    assert(cookieHeader.includes('HttpOnly'));
    assert(cookieHeader.includes('SameSite=Strict'));
    const cookiePair = cookieHeader.split(';')[0];

    const cookieNoCsrf = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/config',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ auto_rescue_enabled: false }),
    });
    assert.strictEqual(cookieNoCsrf.status, 403);

    const cookieRead = await request(port, {
      reqPath: '/aalc/api/status',
      headers: { Cookie: cookiePair },
    });
    assert.strictEqual(cookieRead.status, 200);

    const logout = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/logout',
      headers: { Cookie: cookiePair, 'X-AALC-UI': '1' },
    });
    assert.strictEqual(logout.status, 200);

    const afterLogout = await request(port, {
      reqPath: '/aalc/api/status',
      headers: { Cookie: cookiePair },
    });
    assert.strictEqual(afterLogout.status, 401);

    console.log('[PASS] 2. Full API flow, headers, CORS, traversal, schema sanitization, JPEG check, replay metadata, auto-rescue & HttpOnly cookie auth');
  });

  // 3) 暴力破解限流 429
  await withServer({ AALC_REMOTE_TOKEN: TEST_TOKEN }, 18913, async (port) => {
    let lastStatus = 0;
    for (let i = 0; i < 9; i++) {
      const r = await request(port, {
        method: 'POST',
        reqPath: '/aalc/api/login',
        headers: { 'Content-Type': 'application/json', 'X-AALC-UI': '1' },
        body: JSON.stringify({ token: `wrong-attempt-${i}-abcdefgh` }),
      });
      lastStatus = r.status;
    }
    assert.strictEqual(lastStatus, 429, 'Expected 429 lockout after repeated auth failures');
    console.log('[PASS] 3. Brute-force auth failure lockout returns 429');
  });

  console.log('\nALL SMOKE TESTS PASSED');
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
