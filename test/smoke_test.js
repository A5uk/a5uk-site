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
      const sDesired = await request(port, { reqPath: '/aalc/api/stream/desired' });
      assert.strictEqual(sDesired.status, 503, `${label}: /api/stream/desired must return 503`);
      const sCtrl = await request(port, {
        method: 'POST',
        reqPath: '/aalc/api/stream/control',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start' }),
      });
      assert.strictEqual(sCtrl.status, 503, `${label}: /api/stream/control must return 503`);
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

  // 4) 实时画面流（JPEG 帧流）接口、鉴权、CSRF、校验、停播、report/status 同步与跳过 globalApi
  await withServer({
    AALC_REMOTE_TOKEN: TEST_TOKEN,
    AALC_STREAM_TTL_MS: 'not-a-number', // 验证非法环境变量回落默认 120s
  }, 18914, async (port) => {
    const bearer = { Authorization: `Bearer ${TEST_TOKEN}` };
    const bearerJson = { ...bearer, 'Content-Type': 'application/json' };
    const bearerJpeg = { ...bearer, 'Content-Type': 'image/jpeg' };

    // 未鉴权：4 个流端点全 401
    assert.strictEqual((await request(port, { method: 'POST', reqPath: '/aalc/api/stream/control', headers: { 'Content-Type': 'application/json' }, body: '{"action":"start"}' })).status, 401);
    assert.strictEqual((await request(port, { reqPath: '/aalc/api/stream/desired' })).status, 401);
    assert.strictEqual((await request(port, { method: 'POST', reqPath: '/aalc/api/stream/frame', headers: { 'Content-Type': 'image/jpeg' }, body: makeFakeJpeg(256) })).status, 401);
    assert.strictEqual((await request(port, { reqPath: '/aalc/api/stream/frame?since=0' })).status, 401);

    // 跨源 Origin 403
    assert.strictEqual((await request(port, {
      reqPath: '/aalc/api/stream/desired',
      headers: { ...bearer, Origin: 'https://evil.example' },
    })).status, 403);
    assert.strictEqual((await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/control',
      headers: { ...bearerJson, Origin: 'https://evil.example' },
      body: JSON.stringify({ action: 'start' }),
    })).status, 403);

    // 登录获取 cookie，验证缺 CSRF 头 -> 403
    const login = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/login',
      headers: { 'Content-Type': 'application/json', 'X-AALC-UI': '1' },
      body: JSON.stringify({ token: TEST_TOKEN }),
    });
    assert.strictEqual(login.status, 200);
    const cookiePair = ((login.headers['set-cookie'] || [])[0] || '').split(';')[0];

    const noCsrf = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/control',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ action: 'start' }),
    });
    assert.strictEqual(noCsrf.status, 403);

    // 非法 action / 非法 fullscreen / 未启动时 keepalive
    assert.strictEqual((await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/control',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair, 'X-AALC-UI': '1' },
      body: JSON.stringify({ action: 'record' }),
    })).status, 400);
    assert.strictEqual((await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/control',
      headers: bearerJson,
      body: JSON.stringify({ action: 'keepalive', fullscreen: 'yes' }),
    })).status, 400);
    assert.strictEqual((await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/control',
      headers: bearerJson,
      body: JSON.stringify({ action: 'keepalive', fullscreen: true }),
    })).status, 404);

    // Cookie + CSRF start -> desired active & remaining ~120s
    const startRes = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/control',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair, 'X-AALC-UI': '1' },
      body: JSON.stringify({ action: 'start' }),
    });
    assert.strictEqual(startRes.status, 200);
    assert.strictEqual(startRes.headers['cache-control'], 'no-store');
    const startBody = startRes.json();
    assert.strictEqual(startBody.ok, true);
    assert.strictEqual(startBody.active, true);
    assert.strictEqual(startBody.fullscreen, false);
    assert(startBody.remaining_sec >= 115 && startBody.remaining_sec <= 120, `expected ~120s, got ${startBody.remaining_sec}`);
    assert(typeof startBody.expires_at === 'number' && startBody.expires_at > 0);
    assert(Number.isInteger(startBody.frame_seq));

    const desired1 = await request(port, { reqPath: '/aalc/api/stream/desired', headers: bearer });
    assert.strictEqual(desired1.status, 200);
    assert.strictEqual(desired1.headers['cache-control'], 'no-store');
    assert.strictEqual(desired1.json().active, true);
    assert(desired1.json().remaining_sec >= 115 && desired1.json().remaining_sec <= 120);

    // 无帧时拉取 -> 204 + stream headers
    const emptyFrame = await request(port, { reqPath: '/aalc/api/stream/frame?since=0', headers: { Cookie: cookiePair } });
    assert.strictEqual(emptyFrame.status, 204);
    assert.strictEqual(emptyFrame.headers['cache-control'], 'no-store');
    assert.strictEqual(emptyFrame.headers['x-stream-seq'], '0');
    assert(Number(emptyFrame.headers['x-stream-expires-at']) > 0);
    assert.strictEqual(emptyFrame.headers['x-stream-frame-at'], '0');

    // 非法 since -> 400
    assert.strictEqual((await request(port, { reqPath: '/aalc/api/stream/frame?since=abc', headers: { Cookie: cookiePair } })).status, 400);

    // 帧校验：超 200KB -> 413；非 JPEG -> 400；错 Content-Type -> 415
    assert.strictEqual((await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/frame',
      headers: bearerJpeg,
      body: makeFakeJpeg(200 * 1024 + 1),
    })).status, 413);
    assert.strictEqual((await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/frame',
      headers: bearerJpeg,
      body: Buffer.from('<svg onload=alert(1)></svg>' + 'a'.repeat(200)),
    })).status, 400);
    assert.strictEqual((await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/frame',
      headers: { ...bearer, 'Content-Type': 'image/png' },
      body: makeFakeJpeg(256),
    })).status, 415);

    // 上传合法 JPEG -> since=0 得 200 + seq 头；since=seq 得 204
    const frameBuf = makeFakeJpeg(1024);
    const up1 = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/frame',
      headers: bearerJpeg,
      body: frameBuf,
    });
    assert.strictEqual(up1.status, 200);
    assert.strictEqual(up1.headers['cache-control'], 'no-store');
    const up1Json = up1.json();
    assert.strictEqual(up1Json.ok, true);
    assert.strictEqual(up1Json.stored, true);
    assert.strictEqual(up1Json.desired.active, true);
    const seq1 = up1Json.seq;
    assert(Number.isInteger(seq1) && seq1 >= 1);

    const pull1 = await request(port, { reqPath: '/aalc/api/stream/frame?since=0', headers: { Cookie: cookiePair } });
    assert.strictEqual(pull1.status, 200);
    assert.strictEqual(pull1.headers['content-type'], 'image/jpeg');
    assert.strictEqual(pull1.headers['cache-control'], 'no-store');
    assert.strictEqual(Number(pull1.headers['x-stream-seq']), seq1);
    assert(Number(pull1.headers['x-stream-frame-at']) > 0);
    assert(pull1.buf.equals(frameBuf));

    const pullDup = await request(port, { reqPath: `/aalc/api/stream/frame?since=${seq1}`, headers: { Cookie: cookiePair } });
    assert.strictEqual(pullDup.status, 204);
    assert.strictEqual(Number(pullDup.headers['x-stream-seq']), seq1);

    // keepalive fullscreen=true -> ~90s；fullscreen=false -> ~120s
    const kaOn = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/control',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair, 'X-AALC-UI': '1' },
      body: JSON.stringify({ action: 'keepalive', fullscreen: true }),
    });
    assert.strictEqual(kaOn.status, 200);
    assert.strictEqual(kaOn.json().fullscreen, true);
    assert(kaOn.json().remaining_sec >= 85 && kaOn.json().remaining_sec <= 90, `expected ~90s, got ${kaOn.json().remaining_sec}`);

    const kaOff = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/control',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair, 'X-AALC-UI': '1' },
      body: JSON.stringify({ action: 'keepalive', fullscreen: false }),
    });
    assert.strictEqual(kaOff.status, 200);
    assert.strictEqual(kaOff.json().fullscreen, false);
    assert(kaOff.json().remaining_sec >= 115 && kaOff.json().remaining_sec <= 120, `expected ~120s, got ${kaOff.json().remaining_sec}`);

    // status 含 stream 概要（不含帧数据）与 report config.stream 与 desired 一致
    const stRes = await request(port, { reqPath: '/aalc/api/status', headers: { Cookie: cookiePair } });
    assert.strictEqual(stRes.status, 200);
    const stStream = stRes.json().stream;
    assert.strictEqual(stStream.active, true);
    assert.strictEqual(stStream.fullscreen, false);
    assert.strictEqual(stStream.frame_seq, seq1);
    assert(stStream.frame_at > 0);
    assert.strictEqual(stStream.frameBuf, undefined);
    assert.strictEqual(stStream.frame_buf, undefined);

    const repRes = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/report',
      headers: bearerJson,
      body: JSON.stringify({ aalc_running: true, log_tail: [] }),
    });
    assert.strictEqual(repRes.status, 200);
    const desired2 = (await request(port, { reqPath: '/aalc/api/stream/desired', headers: bearer })).json();
    assert.deepStrictEqual(repRes.json().config.stream, {
      active: desired2.active,
      expires_at: desired2.expires_at,
      remaining_sec: desired2.remaining_sec,
      fullscreen: desired2.fullscreen,
    });

    // 跳过 globalApi (120/分) 验证：连续拉帧 130 次不触发 429
    for (let i = 0; i < 130; i++) {
      const r = await request(port, { reqPath: `/aalc/api/stream/frame?since=${seq1}`, headers: { Cookie: cookiePair } });
      assert.strictEqual(r.status, 204, `frame poll #${i} expected 204, got ${r.status}`);
    }

    // stop -> desired inactive, 拉帧 404, 再上传帧不存且拉帧仍 404
    const stopRes = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/control',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair, 'X-AALC-UI': '1' },
      body: JSON.stringify({ action: 'stop' }),
    });
    assert.strictEqual(stopRes.status, 200);
    assert.strictEqual(stopRes.json().active, false);

    const desiredOff = await request(port, { reqPath: '/aalc/api/stream/desired', headers: bearer });
    assert.strictEqual(desiredOff.json().active, false);

    const pullOff = await request(port, { reqPath: '/aalc/api/stream/frame?since=0', headers: { Cookie: cookiePair } });
    assert.strictEqual(pullOff.status, 404);
    assert.strictEqual(pullOff.json().error, 'STREAM_INACTIVE');

    const upAfterStop = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/frame',
      headers: bearerJpeg,
      body: makeFakeJpeg(512),
    });
    assert.strictEqual(upAfterStop.status, 200);
    assert.strictEqual(upAfterStop.json().stored, false);
    assert.strictEqual(upAfterStop.json().desired.active, false);

    const pullStillOff = await request(port, { reqPath: '/aalc/api/stream/frame?since=0', headers: { Cookie: cookiePair } });
    assert.strictEqual(pullStillOff.status, 404);

    console.log('[PASS] 4. Stream APIs: auth, CSRF, CORS, JPEG limits, seq dedup, keepalive, report/status sync, globalApi bypass & stop cleanup');
  });

  // 5) 流自动停止：TTL 到期 / keepalive 到期 / 观看者失联超时（desired 不续观看者心跳）
  await withServer({
    AALC_REMOTE_TOKEN: TEST_TOKEN,
    AALC_STREAM_TTL_MS: '280',
    AALC_STREAM_KEEPALIVE_MS: '180',
    AALC_STREAM_VIEWER_TIMEOUT_MS: '500',
  }, 18915, async (port) => {
    const bearer = { Authorization: `Bearer ${TEST_TOKEN}` };
    const bearerJson = { ...bearer, 'Content-Type': 'application/json' };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/control',
      headers: bearerJson,
      body: JSON.stringify({ action: 'start' }),
    });
    await sleep(360);
    assert.strictEqual((await request(port, { reqPath: '/aalc/api/stream/desired', headers: bearer })).json().active, false);
    assert.strictEqual((await request(port, { reqPath: '/aalc/api/stream/frame?since=0', headers: bearer })).status, 404);

    // keepalive 到期测试
    await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/control',
      headers: bearerJson,
      body: JSON.stringify({ action: 'start' }),
    });
    const ka = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/control',
      headers: bearerJson,
      body: JSON.stringify({ action: 'keepalive', fullscreen: true }),
    });
    assert.strictEqual(ka.status, 200);
    assert.strictEqual(ka.json().fullscreen, true);
    await sleep(260);
    assert.strictEqual((await request(port, { reqPath: '/aalc/api/stream/desired', headers: bearer })).json().active, false);
    assert.strictEqual((await request(port, { reqPath: '/aalc/api/stream/frame?since=0', headers: bearer })).status, 404);

    console.log('[PASS] 5. Stream TTL & fullscreen keepalive expiration auto-stop');
  });

  await withServer({
    AALC_REMOTE_TOKEN: TEST_TOKEN,
    AALC_STREAM_TTL_MS: '2000',
    AALC_STREAM_VIEWER_TIMEOUT_MS: '220',
  }, 18916, async (port) => {
    const bearer = { Authorization: `Bearer ${TEST_TOKEN}` };
    const bearerJson = { ...bearer, 'Content-Type': 'application/json' };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/stream/control',
      headers: bearerJson,
      body: JSON.stringify({ action: 'start' }),
    });
    // 中途调用 desired，确认 desired 不刷新 lastViewerAt
    await sleep(120);
    assert.strictEqual((await request(port, { reqPath: '/aalc/api/stream/desired', headers: bearer })).json().active, true);
    await sleep(160);
    assert.strictEqual((await request(port, { reqPath: '/aalc/api/stream/desired', headers: bearer })).json().active, false);
    assert.strictEqual((await request(port, { reqPath: '/aalc/api/stream/frame?since=0', headers: bearer })).status, 404);

    console.log('[PASS] 6. Stream viewer timeout auto-stop (desired poll does not refresh lastViewerAt)');
  });

  console.log('\nALL SMOKE TESTS PASSED');
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
