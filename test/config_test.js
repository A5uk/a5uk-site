'use strict';

/**
 * 「网页配置 AALC 一期」零依赖测试套件
 * - 服务端：apply_config 参数校验、硬锁定拒绝、快照清洗、回执透传、409 单槽位保护、6/min 限流、未登录/CSRF、非回归
 * - 静态检查：server.js 零第三方依赖、aalc.js/index.html XSS/CSP、remote_settings.json 模板、PowerShell 5.1 静态安全断言
 * 用法：npm run test:config
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const SERVER_PATH = path.join(ROOT_DIR, 'server.js');
const TEST_TOKEN = 'ConfigTest_LocalOnly_7v4N9kR2pW6x'; // 仅本地临时测试假口令
const SAMPLE_HASH = 'a1b2c3d4e5f60718';
const SAMPLE_HASH_2 = '0123456789abcdef';

function waitForReady(port, timeoutMs = 5000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 500 }, (res) => {
        res.resume();
        if (res.statusCode === 200) resolve();
        else if (Date.now() - start > timeoutMs) reject(new Error('Server health check failed'));
        else setTimeout(tick, 80);
      });
      req.on('error', () => {
        if (Date.now() - start > timeoutMs) reject(new Error('Server start timeout'));
        else setTimeout(tick, 80);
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

async function withServer(port, fn) {
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', AALC_REMOTE_TOKEN: TEST_TOKEN };
  const child = spawn(process.execPath, [SERVER_PATH], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await waitForReady(port);
    await fn(port);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function bearerJsonHeaders() {
  return { Authorization: `Bearer ${TEST_TOKEN}`, 'Content-Type': 'application/json' };
}

function checkPsBraceBalance(text, label) {
  let brace = 0;
  let paren = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'" && next === "'") { i++; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '`' && next !== undefined) { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === '#') { inLineComment = true; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '{') brace++;
    else if (ch === '}') {
      brace--;
      assert(brace >= 0, `${label}: unexpected '}' near char ${i}`);
    } else if (ch === '(') paren++;
    else if (ch === ')') {
      paren--;
      assert(paren >= 0, `${label}: unexpected ')' near char ${i}`);
    }
  }
  assert.strictEqual(inSingle, false, `${label}: unclosed single quote`);
  assert.strictEqual(inDouble, false, `${label}: unclosed double quote`);
  assert.strictEqual(brace, 0, `${label}: unbalanced braces (${brace})`);
  assert.strictEqual(paren, 0, `${label}: unbalanced parens (${paren})`);
}

async function runTests() {
  // 1) 参数校验矩阵（每组用独立端口避开 command 12/min 限流）
  const invalidCases = [
    ['未知顶层键', JSON.stringify({ action: 'apply_config', params: { preset_id: '1_fast_normal_burn', apply_mode: 'save_only', dry_run: true }, extra: 1 })],
    ['顶层 __proto__', '{"action":"apply_config","__proto__":{"x":1},"params":{"preset_id":"1_fast_normal_burn","apply_mode":"save_only","dry_run":true}}'],
    ['顶层 constructor', '{"action":"apply_config","constructor":{},"params":{"preset_id":"1_fast_normal_burn","apply_mode":"save_only","dry_run":true}}'],
    ['params 缺失', JSON.stringify({ action: 'apply_config' })],
    ['params 为数组', JSON.stringify({ action: 'apply_config', params: [] })],
    ['params 为 null', JSON.stringify({ action: 'apply_config', params: null })],
    ['params 未知键', JSON.stringify({ action: 'apply_config', params: { preset_id: '1_fast_normal_burn', apply_mode: 'save_only', dry_run: true, foo: 1 } })],
    ['params __proto__', '{"action":"apply_config","params":{"__proto__":{"p":1},"preset_id":"1_fast_normal_burn","apply_mode":"save_only","dry_run":true}}'],
    ['params constructor', '{"action":"apply_config","params":{"constructor":{"p":1},"preset_id":"1_fast_normal_burn","apply_mode":"save_only","dry_run":true}}'],
    ['params prototype', '{"action":"apply_config","params":{"prototype":{"p":1},"preset_id":"1_fast_normal_burn","apply_mode":"save_only","dry_run":true}}'],
    ['硬锁定 background_click', JSON.stringify({ action: 'apply_config', params: { background_click: true, apply_mode: 'save_only', dry_run: true } })],
    ['硬锁定 win_input_type', JSON.stringify({ action: 'apply_config', params: { win_input_type: 'background', apply_mode: 'save_only', dry_run: true } })],
    ['硬锁定 use_post_message', JSON.stringify({ action: 'apply_config', params: { use_post_message: false, apply_mode: 'save_only', dry_run: true } })],
    ['硬锁定 system_burn', JSON.stringify({ action: 'apply_config', params: { system_burn: true, apply_mode: 'save_only', dry_run: true } })],
    ['硬锁定 token', JSON.stringify({ action: 'apply_config', params: { token: 'abc', apply_mode: 'save_only', dry_run: true } })],
    ['硬锁定 server_base_url', JSON.stringify({ action: 'apply_config', params: { server_base_url: 'https://evil', apply_mode: 'save_only', dry_run: true } })],
    ['硬锁定 aalc_dir', JSON.stringify({ action: 'apply_config', params: { aalc_dir: 'C:\\evil', apply_mode: 'save_only', dry_run: true } })],
    ['硬锁定 allow_remote_config_write', JSON.stringify({ action: 'apply_config', params: { allow_remote_config_write: true, apply_mode: 'save_only', dry_run: true } })],
    ['硬锁定 enable_screenshot', JSON.stringify({ action: 'apply_config', params: { enable_screenshot: true, apply_mode: 'save_only', dry_run: true } })],
    ['硬锁定 exit_mode', JSON.stringify({ action: 'apply_config', params: { exit_mode: 6, apply_mode: 'save_only', dry_run: true } })],
    ['硬锁定 team_id', JSON.stringify({ action: 'apply_config', params: { team_id: '2', apply_mode: 'save_only', dry_run: true } })],
    ['preset_id 非白名单', JSON.stringify({ action: 'apply_config', params: { preset_id: '5_custom', apply_mode: 'save_only', dry_run: true } })],
    ['preset_id 路径穿越', JSON.stringify({ action: 'apply_config', params: { preset_id: '../1_fast_normal_burn', apply_mode: 'save_only', dry_run: true } })],
    ['preset_id 含扩展名', JSON.stringify({ action: 'apply_config', params: { preset_id: '1_fast_normal_burn.json', apply_mode: 'save_only', dry_run: true } })],
    ['preset_id 非字符串', JSON.stringify({ action: 'apply_config', params: { preset_id: 1, apply_mode: 'save_only', dry_run: true } })],
    ['set_mirror_count=0', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: 0, apply_mode: 'save_only', dry_run: true } })],
    ['set_mirror_count=-1', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: -1, apply_mode: 'save_only', dry_run: true } })],
    ['set_mirror_count=51', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: 51, apply_mode: 'save_only', dry_run: true } })],
    ['set_mirror_count 浮点', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: 10.5, apply_mode: 'save_only', dry_run: true } })],
    ['set_mirror_count 字符串', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: '15', apply_mode: 'save_only', dry_run: true } })],
    ['set_mirror_count 布尔', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: true, apply_mode: 'save_only', dry_run: true } })],
    ['preset_id 和把数全缺', JSON.stringify({ action: 'apply_config', params: { apply_mode: 'save_only', dry_run: true } })],
    ['apply_mode 缺失', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: 15, dry_run: true } })],
    ['apply_mode 非法', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: 15, apply_mode: 'force_kill', dry_run: true } })],
    ['dry_run 字符串', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: 15, apply_mode: 'save_only', dry_run: 'true' } })],
    ['真写缺 hash', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: 15, apply_mode: 'save_only', dry_run: false } })],
    ['默认真写缺 hash', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: 15, apply_mode: 'save_only' } })],
    ['真写 hash 大写', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: 15, apply_mode: 'save_only', dry_run: false, expected_config_hash: 'A1B2C3D4E5F60718' } })],
    ['真写 hash 过短', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: 15, apply_mode: 'save_only', dry_run: false, expected_config_hash: 'a1b2c3d4' } })],
    ['dry_run 带非法 hash', JSON.stringify({ action: 'apply_config', params: { set_mirror_count: 15, apply_mode: 'save_only', dry_run: true, expected_config_hash: 'not-a-hash-12345' } })],
  ];

  // 分批启动独立服务，每批 8 条，避开 globalApi/command 限流
  for (let i = 0; i < invalidCases.length; i += 8) {
    const batch = invalidCases.slice(i, i + 8);
    await withServer(18931 + Math.floor(i / 8), async (port) => {
      for (const [label, body] of batch) {
        const res = await request(port, {
          method: 'POST',
          reqPath: '/aalc/api/command',
          headers: bearerJsonHeaders(),
          body,
        });
        assert.strictEqual(res.status, 400, `[${label}] expected 400, got ${res.status} (${res.text()})`);
        assert.strictEqual(res.json().ok, false);
      }
    });
  }
  console.log(`[PASS] 1. apply_config parameter validation matrix (${invalidCases.length} invalid cases -> 400)`);

  // 2) 合法入队、快照清洗、回执透传、last_config_result 持久保留、非回归
  await withServer(18940, async (port) => {
    const auth = bearerJsonHeaders();

    // 2a) 上报快照（混合合法与非法/敏感字段）
    const oversizedPresets = [];
    for (let i = 0; i < 20; i++) {
      oversizedPresets.push({
        id: i === 0 ? '1_fast_normal_burn' : i === 1 ? '4_weekly_hard' : `evil_${i}`,
        name: `预设\x1b[31m${i}\n第二行`,
        description: 'd'.repeat(200),
        has_weekly_warning: i === 1,
        has_hard_mirror_warning: i === 1,
        has_starlight_warning: i === 1,
        schema_version: i === 0 ? 1 : 999,
        secret: 'DROP_ME',
      });
    }
    oversizedPresets.push({ id: '1_fast_normal_burn', name: 'duplicate-drop' });

    const oversizedBackups = [];
    for (let i = 0; i < 15; i++) {
      const sec = String(i).padStart(2, '0');
      oversizedBackups.push({
        id: `20261225_1200${sec}_remote_${i}`,
        created_at: `2026-12-25 12:00:${sec}`,
        source: i % 2 === 0 ? 'remote' : 'local',
        seq: i,
        preset_id: '1_fast_normal_burn',
        summary: 's'.repeat(160),
        raw_yaml: 'MUST_DROP',
      });
    }
    oversizedBackups.push({ id: '../evil_backup', created_at: 'now', source: 'remote' });

    const rep1 = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/report',
      headers: auth,
      body: JSON.stringify({
        aalc_running: false,
        game_running: false,
        allow_remote_config_write: true,
        config_hash: SAMPLE_HASH,
        config_mtime: '2026-12-25 11:00:00\nBAD',
        exit_mode: 6,
        raw_yaml: 'token: SUPER_SECRET',
        token: 'SHOULD_NOT_LEAK',
        config_snapshot: {
          set_mirror_count: 15,
          hard_mirror: false,
          no_weekly_bonuses: true,
          floor_3_exit: false,
          mirror_keyboard_navigation: true,
          background_click: false,
          win_input_type: 'foreground',
          use_post_message: true,
          team_id: '1',
          raw_yaml: 'DROP',
          token: 'DROP',
          system_burn: false,
          aalc_dir: 'D:\\files\\AALC',
          team: {
            avoid_skill_3: false,
            use_starlight: false,
            do_not_buy: true,
            do_not_fuse: false,
            do_not_sell: false,
            do_not_heal: true,
            ignore_shop: [1, 1, 1, 1, 1],
            opening_bonus: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            burn_3_2_3: 'DROP',
            system_tremor: false,
          },
        },
        available_presets: oversizedPresets,
        available_backups: oversizedBackups,
      }),
    });
    assert.strictEqual(rep1.status, 200);
    const sid = rep1.json().session_id;

    const st1 = await request(port, {
      reqPath: '/aalc/api/status',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    const s = st1.json().status;
    assert.strictEqual(s.allow_remote_config_write, true);
    assert.strictEqual(s.config_hash, SAMPLE_HASH);
    assert(!s.config_mtime.includes('\n'));
    assert.strictEqual(s.exit_mode, 6);
    assert.strictEqual(s.raw_yaml, undefined);
    assert.strictEqual(s.token, undefined);
    assert.strictEqual(s.config_snapshot.set_mirror_count, 15);
    assert.strictEqual(s.config_snapshot.hard_mirror, false);
    assert.strictEqual(s.config_snapshot.no_weekly_bonuses, true);
    assert.strictEqual(s.config_snapshot.background_click, false);
    assert.strictEqual(s.config_snapshot.win_input_type, 'foreground');
    assert.strictEqual(s.config_snapshot.use_post_message, true);
    assert.strictEqual(s.config_snapshot.team_id, '1');
    assert.strictEqual(s.config_snapshot.raw_yaml, undefined);
    assert.strictEqual(s.config_snapshot.token, undefined);
    assert.strictEqual(s.config_snapshot.system_burn, undefined);
    assert.strictEqual(s.config_snapshot.aalc_dir, undefined);
    assert.deepStrictEqual(s.config_snapshot.team.ignore_shop, [1, 1, 1, 1, 1]);
    assert.deepStrictEqual(s.config_snapshot.team.opening_bonus, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.strictEqual(s.config_snapshot.team.burn_3_2_3, undefined);
    assert.strictEqual(s.config_snapshot.team.system_tremor, undefined);
    assert.strictEqual(s.available_presets.length, 2, 'only whitelisted deduped presets kept');
    assert.strictEqual(s.available_presets[0].id, '1_fast_normal_burn');
    assert(!s.available_presets[0].name.includes('\x1b'));
    assert(!s.available_presets[0].name.includes('\n'));
    assert.strictEqual(s.available_presets[0].secret, undefined);
    assert.strictEqual(s.available_backups.length, 10, 'capped to 10 backups');
    assert.strictEqual(s.available_backups[0].raw_yaml, undefined);

    // 2b) 非法快照字段清洗丢弃不崩溃
    const repBadSnap = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/report',
      headers: auth,
      body: JSON.stringify({
        allow_remote_config_write: 'true',
        config_hash: 'INVALID_HASH!!!!',
        exit_mode: 99,
        config_snapshot: {
          win_input_type: 'C:\\bad path',
          team_id: 'bad/id',
          team: {
            ignore_shop: [1, 0],
            opening_bonus: [2, 0, 0, 0, 0, 0, 0, 0, 0, 0],
          },
        },
      }),
    });
    assert.strictEqual(repBadSnap.status, 200);
    const stBad = (await request(port, {
      reqPath: '/aalc/api/status',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    })).json().status;
    assert.strictEqual(stBad.allow_remote_config_write, false, 'string "true" must NOT enable write');
    assert.strictEqual(stBad.config_hash, '');
    assert.strictEqual(stBad.exit_mode, undefined);
    assert.strictEqual(stBad.config_snapshot, null);

    // 2c) 合法 dry_run 入队 -> 拉取 -> 回传含超长/脏字段的 apply_config 回执 -> 后续 screenshot 不覆盖 last_config_result
    const dryCmd = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: auth,
      body: JSON.stringify({
        action: 'apply_config',
        params: {
          preset_id: '1_fast_normal_burn',
          set_mirror_count: 20,
          apply_mode: 'save_only',
          dry_run: true,
        },
      }),
    });
    assert.strictEqual(dryCmd.status, 200);
    const dryQueued = dryCmd.json().command;
    assert.strictEqual(dryQueued.action, 'apply_config');
    assert.strictEqual(dryQueued.params.preset_id, '1_fast_normal_burn');
    assert.strictEqual(dryQueued.params.set_mirror_count, 20);
    assert.strictEqual(dryQueued.params.dry_run, true);

    const pullDry = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/report',
      headers: auth,
      body: JSON.stringify({ aalc_running: false }),
    });
    assert.strictEqual(pullDry.json().command.seq, dryQueued.seq);

    const bigDiff = [];
    for (let i = 0; i < 50; i++) {
      bigDiff.push({ key: `teams.1.k${i}\nX`, from: 'false', to: 'x'.repeat(120) });
    }
    const bigSkipped = [];
    for (let i = 0; i < 50; i++) {
      bigSkipped.push(`top.use_post_message_${i}\x1b[31m`);
    }

    const repResult = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/report',
      headers: auth,
      body: JSON.stringify({
        aalc_running: false,
        last_command_result: {
          session_id: sid,
          seq: dryQueued.seq,
          action: 'apply_config',
          ok: true,
          code: 'DRY_RUN',
          dry_run: true,
          apply_mode: 'save_only',
          preset_id: '1_fast_normal_burn',
          old_config_hash: SAMPLE_HASH,
          new_config_hash: SAMPLE_HASH_2,
          backup_id: '20261225_121500_remote_1',
          message: 'ok preview',
          at: '12:15:00',
          diff: bigDiff,
          skipped_keys: bigSkipped,
        },
      }),
    });
    assert.strictEqual(repResult.status, 200);

    // 另一条普通回执覆盖 last_command_result，但 last_config_result 仍保留
    await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/report',
      headers: auth,
      body: JSON.stringify({
        aalc_running: false,
        last_command_result: {
          session_id: sid,
          seq: 99,
          action: 'screenshot',
          ok: true,
          message: 'shot ok',
          at: '12:15:05',
        },
      }),
    });

    const stRes = (await request(port, {
      reqPath: '/aalc/api/status',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    })).json();
    assert.strictEqual(stRes.last_command_result.action, 'screenshot');
    const cr = stRes.last_config_result;
    assert.strictEqual(cr.code, 'DRY_RUN');
    assert.strictEqual(cr.old_config_hash, SAMPLE_HASH);
    assert.strictEqual(cr.new_config_hash, SAMPLE_HASH_2);
    assert.strictEqual(cr.backup_id, '20261225_121500_remote_1');
    assert.strictEqual(cr.diff.length, 40, 'diff capped to 40');
    assert(!cr.diff[0].key.includes('\n'));
    assert(cr.diff[0].to.length <= 81);
    assert.strictEqual(cr.skipped_keys.length, 40, 'skipped_keys capped to 40');
    assert(!cr.skipped_keys[0].includes('\x1b'));

    // 非白名单 code 与非法 backup_id 清洗
    await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/report',
      headers: auth,
      body: JSON.stringify({
        aalc_running: false,
        last_command_result: {
          action: 'apply_config',
          ok: false,
          code: 'EVIL_CODE',
          backup_id: '../etc/passwd',
          old_config_hash: 'bad',
          new_config_hash: 'bad',
          message: 'x',
          at: '12:15:10',
        },
      }),
    });
    const cr2 = (await request(port, {
      reqPath: '/aalc/api/status',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    })).json().last_config_result;
    assert.strictEqual(cr2.code, undefined);
    assert.strictEqual(cr2.backup_id, undefined);
    assert.strictEqual(cr2.old_config_hash, undefined);
    assert.strictEqual(cr2.new_config_hash, undefined);

    // 2d) 合法真写入队（带 expected_config_hash）
    const writeCmd = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: auth,
      body: JSON.stringify({
        action: 'apply_config',
        params: {
          preset_id: '4_weekly_hard',
          set_mirror_count: 1,
          apply_mode: 'stop_apply_start',
          dry_run: false,
          expected_config_hash: SAMPLE_HASH,
        },
      }),
    });
    assert.strictEqual(writeCmd.status, 200);
    assert.strictEqual(writeCmd.json().command.params.expected_config_hash, SAMPLE_HASH);

    // 2e) 单槽位 409：pending 为 apply_config 时，新 apply_config 和新 start 均被拒 409
    const conflictCfg = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: auth,
      body: JSON.stringify({
        action: 'apply_config',
        params: { set_mirror_count: 10, apply_mode: 'save_only', dry_run: true },
      }),
    });
    assert.strictEqual(conflictCfg.status, 409);
    assert.strictEqual(conflictCfg.json().error, 'COMMAND_PENDING');

    const conflictStart = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: auth,
      body: JSON.stringify({ action: 'start' }),
    });
    assert.strictEqual(conflictStart.status, 409);
    assert.strictEqual(conflictStart.json().error, 'COMMAND_PENDING');

    // 拉取后槽位清空；pending 为 start 时发 apply_config 同样返 409；但 stop 可覆盖 start（不破坏原行为）
    await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/report',
      headers: auth,
      body: JSON.stringify({ aalc_running: false }),
    });
    const qStart = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: auth,
      body: JSON.stringify({ action: 'start' }),
    });
    assert.strictEqual(qStart.status, 200);

    const conflictOverStart = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: auth,
      body: JSON.stringify({
        action: 'apply_config',
        params: { set_mirror_count: 10, apply_mode: 'save_only', dry_run: true },
      }),
    });
    assert.strictEqual(conflictOverStart.status, 409);

    const replaceWithStop = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: auth,
      body: JSON.stringify({ action: 'stop' }),
    });
    assert.strictEqual(replaceWithStop.status, 200);
    assert.strictEqual(replaceWithStop.json().replaced_action, 'start');

    console.log('[PASS] 2. Snapshot sanitization, apply_config result persistence, 409 single-slot protection & legacy action compatibility');
  });

  // 3) 未登录 & CSRF 拒绝
  await withServer(18941, async (port) => {
    const noAuth = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'apply_config',
        params: { set_mirror_count: 15, apply_mode: 'save_only', dry_run: true },
      }),
    });
    assert.strictEqual(noAuth.status, 401);

    const login = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/login',
      headers: { 'Content-Type': 'application/json', 'X-AALC-UI': '1' },
      body: JSON.stringify({ token: TEST_TOKEN }),
    });
    const cookiePair = ((login.headers['set-cookie'] || [])[0] || '').split(';')[0];

    const noCsrf = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({
        action: 'apply_config',
        params: { set_mirror_count: 15, apply_mode: 'save_only', dry_run: true },
      }),
    });
    assert.strictEqual(noCsrf.status, 403);

    const withCsrf = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair, 'X-AALC-UI': '1' },
      body: JSON.stringify({
        action: 'apply_config',
        params: { set_mirror_count: 15, apply_mode: 'save_only', dry_run: true },
      }),
    });
    assert.strictEqual(withCsrf.status, 200);
    console.log('[PASS] 3. Unauthenticated (401) and missing CSRF header (403) rejected for apply_config');
  });

  // 4) apply_config 独立限流 6 次/分钟
  await withServer(18942, async (port) => {
    const auth = bearerJsonHeaders();
    for (let i = 1; i <= 6; i++) {
      if (i > 1) await sleep(1550);
      const r = await request(port, {
        method: 'POST',
        reqPath: '/aalc/api/command',
        headers: auth,
        body: JSON.stringify({
          action: 'apply_config',
          params: { set_mirror_count: i, apply_mode: 'save_only', dry_run: true },
        }),
      });
      assert.strictEqual(r.status, 200, `attempt ${i} expected 200, got ${r.status}`);
      await request(port, {
        method: 'POST',
        reqPath: '/aalc/api/report',
        headers: auth,
        body: JSON.stringify({ aalc_running: false }),
      });
    }
    await sleep(1550);
    const seventh = await request(port, {
      method: 'POST',
      reqPath: '/aalc/api/command',
      headers: auth,
      body: JSON.stringify({
        action: 'apply_config',
        params: { set_mirror_count: 7, apply_mode: 'save_only', dry_run: true },
      }),
    });
    assert.strictEqual(seventh.status, 429, `7th apply_config expected 429, got ${seventh.status}`);
    console.log('[PASS] 4. apply_config dedicated rate limit (6/min -> 7th returns 429)');
  });

  // 5) 静态安全检查（零依赖、前端 CSP/XSS、remote_settings 模板、PowerShell 5.1 静态断言）
  // 5a) server.js 仅内置模块
  const serverSrc = fs.readFileSync(SERVER_PATH, 'utf8');
  const requires = [...serverSrc.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  assert.deepStrictEqual([...new Set(requires)].sort(), ['crypto', 'fs', 'http', 'path']);
  assert(serverSrc.includes('const MAX_COMMAND_BYTES = 2048;'));

  // 5b) aalc.js 语法与 XSS 禁用 API
  const aalcJsPath = path.join(ROOT_DIR, 'public', 'aalc', 'aalc.js');
  execFileSync(process.execPath, ['--check', aalcJsPath]);
  const aalcJs = fs.readFileSync(aalcJsPath, 'utf8');
  for (const banned of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function']) {
    assert(!aalcJs.includes(banned), `aalc.js must not contain ${banned}`);
  }
  assert(aalcJs.includes("apply_config: '应用配置'"));
  assert(!aalcJs.includes('window.confirm'));

  // 5c) aalc/index.html 零内联脚本与事件处理器
  const aalcHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'aalc', 'index.html'), 'utf8');
  assert(!/<script(?![^>]*src=)[^>]*>/i.test(aalcHtml), 'no inline script allowed');
  assert(!/\son[a-z]+\s*=/i.test(aalcHtml), 'no inline event handlers allowed');
  assert(!/style\s*=/i.test(aalcHtml), 'no inline styles allowed');

  // 5d) remote_settings.json 模板校验
  const settingsRaw = fs.readFileSync(path.join(ROOT_DIR, 'agent', 'remote_settings.json'), 'utf8');
  const settings = JSON.parse(settingsRaw);
  assert.strictEqual(settings.allow_remote_config_write, false);
  assert.strictEqual(settings.server_base_url, 'https://a5uk.go.altare.global/aalc');
  assert(!settingsRaw.includes('lxmusic'));
  assert(settings.token.includes('REPLACE'));

  // 5e) PowerShell 5.1 静态安全断言（本机无 pwsh，仅静态校验，需 Windows 实机验证）
  const agentPath = path.join(ROOT_DIR, 'agent', 'remote_agent.ps1');
  const opsPath = path.join(ROOT_DIR, 'agent', 'config_ops.ps1');
  for (const [name, fp] of [['remote_agent.ps1', agentPath], ['config_ops.ps1', opsPath]]) {
    const raw = fs.readFileSync(fp);
    assert(raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf, `${name} must have UTF-8 BOM`);
    const text = raw.slice(3).toString('utf8');
    assert(!text.replace(/\r\n/g, '').includes('\n'), `${name} must use CRLF line endings`);
    const codeNoComments = text.split('\r\n').filter((l) => !l.trimStart().startsWith('#')).join('\r\n');
    for (const banned of ['Invoke-Expression', 'Read-Host', 'cmd /c', 'cmd.exe', 'lxmusic', '-AsHashtable', 'Test-Json', 'ForEach-Object -Parallel']) {
      assert(!codeNoComments.toLowerCase().includes(banned.toLowerCase()), `${name} code must not contain ${banned}`);
    }
    assert(!/\biex\b/i.test(codeNoComments), `${name} must not call iex`);
    assert(!/\$(?:pid)\s*=|foreach\s*\(\s*\$pid\b/i.test(codeNoComments), `${name} must not assign read-only $pid`);
    checkPsBraceBalance(text, name);
  }

  const agentText = fs.readFileSync(agentPath, 'utf8').slice(1);
  const opsText = fs.readFileSync(opsPath, 'utf8').slice(1);
  const opsCodeOnly = opsText.split(/\r?\n/).filter((l) => !l.trimStart().startsWith('#')).join('\n');
  assert(!opsCodeOnly.includes('theme_pack_list.yaml'), 'config_ops.ps1 must never fall back to theme_pack_list.yaml in code');

  for (const mustHave of [
    'Stop-AalcGraceful',
    'allow_remote_config_write',
    'config_ops.ps1',
    'Get-AalcConfigHash',
    'Get-AalcConfigSnapshot',
    'Invoke-ApplyConfigCommand',
    'apply_config',
    'https://a5uk.go.altare.global/aalc',
  ]) {
    assert(agentText.includes(mustHave), `remote_agent.ps1 missing ${mustHave}`);
  }
  for (const mustHave of [
    '1_fast_normal_burn',
    '2_fast_no_shop',
    '3_save_starlight',
    '4_weekly_hard',
    'use_post_message',
    'background_click',
    'win_input_type',
    'system_',
    'allow_remote_',
    'ReparsePoint',
    '.aalc_config.lock',
    'remote_config_audit.log',
    'WRITE_FAILED_ROLLED_BACK',
    'CONFIG_WRITE_DISABLED',
    'AALC_RUNNING',
    'CONFLICT',
    'STOP_TIMEOUT',
    'DRY_RUN',
    'Read-NormalizedPreset',
    'Patch-ConfigYamlText',
    'Write-FileAtomic',
    'Write-ConfigAuditLog',
    'Remove-OldRemoteBackups',
    '[System.IO.File]::Replace',
  ]) {
    assert(opsText.includes(mustHave), `config_ops.ps1 missing ${mustHave}`);
  }
  console.log('[PASS] 5. Static security & PowerShell 5.1 checks (BOM/CRLF/balance/no banned cmdlets/whitelists/XSS/zero-deps)');

  console.log('\nALL CONFIG TESTS PASSED');
}

runTests().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
