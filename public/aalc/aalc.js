'use strict';

(() => {
  const POLL_MS = 5000;
  const FETCH_TIMEOUT_MS = 8000;

  const ACTION_LABELS = {
    start: '开始运行',
    stop: '停止 AALC',
    restart_aalc: '轻救（重启 AALC）',
    rescue_all: '重救（重启游戏+AALC）',
    screenshot: '截取当前画面',
    auto_rescue: '自动重救',
  };

  const HIGH_RISK_ACTIONS = {
    stop: '确认执行「停止 AALC」？当前挂机流程将中断。',
    rescue_all: '确认执行「重救」？将强杀游戏与 AALC 并重新启动。',
  };

  const el = (id) => document.getElementById(id);

  const ui = {
    onlineBadge: el('onlineBadge'),
    onlineBadgeText: el('onlineBadgeText'),
    unconfiguredPanel: el('unconfiguredPanel'),
    retrySessionBtn: el('retrySessionBtn'),
    authPanel: el('authPanel'),
    loginForm: el('loginForm'),
    tokenInput: el('tokenInput'),
    loginBtn: el('loginBtn'),
    authMsg: el('authMsg'),
    mainApp: el('mainApp'),
    lastSeen: el('lastSeen'),
    vAalc: el('vAalc'),
    vGame: el('vGame'),
    vCount: el('vCount'),
    vAvg: el('vAvg'),
    vLogAge: el('vLogAge'),
    vLogTime: el('vLogTime'),
    vMem: el('vMem'),
    vMode: el('vMode'),
    vPending: el('vPending'),
    vCmdResult: el('vCmdResult'),
    confirmBar: el('confirmBar'),
    confirmText: el('confirmText'),
    confirmCancelBtn: el('confirmCancelBtn'),
    confirmOkBtn: el('confirmOkBtn'),
    cmdMsg: el('cmdMsg'),
    autoRescueSwitch: el('autoRescueSwitch'),
    autoRescueDesc: el('autoRescueDesc'),
    autoRescueConfirm: el('autoRescueConfirm'),
    arCancelBtn: el('arCancelBtn'),
    arConfirmBtn: el('arConfirmBtn'),
    autoRescueMsg: el('autoRescueMsg'),
    shotMeta: el('shotMeta'),
    loadShotBtn: el('loadShotBtn'),
    clearShotBtn: el('clearShotBtn'),
    shotWrap: el('shotWrap'),
    shotEmpty: el('shotEmpty'),
    shotMsg: el('shotMsg'),
    logPre: el('logPre'),
    refreshBtn: el('refreshBtn'),
    footerHint: el('footerHint'),
    logoutBtn: el('logoutBtn'),
  };

  const cmdButtons = Array.from(document.querySelectorAll('[data-action]'));

  let pollTimer = null;
  let statusInFlight = false;
  let commandInFlight = false;
  let configInFlight = false;
  let shotInFlight = false;
  let pendingConfirmAction = null;
  let currentAutoRescue = false;
  let prevBlobUrl = null;
  let latestShotAt = 0;
  let latestShotBytes = 0;
  let awaitingShotBaseline = null;
  let activeView = 'boot';

  function setBadge(text, level) {
    ui.onlineBadgeText.textContent = text;
    ui.onlineBadge.className = level ? `badge ${level}` : 'badge';
  }

  function setMsg(node, text, level = '') {
    node.textContent = text || '';
    node.className = level ? `msg ${level}` : 'msg';
  }

  function fmtDur(sec) {
    if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return '--';
    const whole = Math.round(sec);
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = whole % 60;
    if (h > 0) return `${h}h ${m}m ${s}s`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  }

  function fmtClock(unixSec) {
    if (typeof unixSec !== 'number' || !Number.isFinite(unixSec) || unixSec <= 0) return '--';
    const d = new Date(unixSec * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function fmtKB(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 KB';
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  function revokeBlobUrl() {
    if (prevBlobUrl) {
      URL.revokeObjectURL(prevBlobUrl);
      prevBlobUrl = null;
    }
  }

  function clearShotView(emptyText) {
    revokeBlobUrl();
    const empty = document.createElement('div');
    empty.className = 'shot-empty';
    empty.textContent = emptyText;
    ui.shotWrap.replaceChildren(empty);
    ui.clearShotBtn.classList.add('hidden');
  }

  function resetDashboardData() {
    latestShotAt = 0;
    latestShotBytes = 0;
    awaitingShotBaseline = null;
    currentAutoRescue = false;
    pendingConfirmAction = null;
    ui.confirmBar.classList.add('hidden');
    ui.autoRescueConfirm.classList.add('hidden');
    ui.autoRescueSwitch.setAttribute('aria-checked', 'false');
    ui.lastSeen.textContent = '尚未上报';
    ui.vAalc.textContent = '--';
    ui.vAalc.className = 'stat-v';
    ui.vGame.textContent = '--';
    ui.vGame.className = 'stat-v';
    ui.vCount.textContent = '--';
    ui.vAvg.textContent = '--';
    ui.vLogAge.textContent = '--';
    ui.vLogAge.className = 'stat-v';
    ui.vLogTime.textContent = '--';
    ui.vMem.textContent = '--';
    ui.vMode.textContent = '模式：--';
    ui.vPending.textContent = '待执行：无';
    ui.vCmdResult.textContent = '最近回执：--';
    ui.logPre.textContent = '暂无数据';
    ui.shotMeta.textContent = '暂无截图';
    ui.loadShotBtn.disabled = true;
    clearShotView('打开页面不会自动下载图片，点击上方按钮按需加载。');
    setMsg(ui.cmdMsg, '');
    setMsg(ui.autoRescueMsg, '');
    setMsg(ui.shotMsg, '');
  }

  function stopPolling() {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function schedulePoll(delay = POLL_MS) {
    stopPolling();
    if (activeView !== 'app' || document.hidden) return;
    pollTimer = setTimeout(() => {
      refreshStatus();
    }, delay);
  }

  function showView(view) {
    activeView = view;
    ui.unconfiguredPanel.classList.toggle('hidden', view !== 'unconfigured');
    ui.authPanel.classList.toggle('hidden', view !== 'auth');
    ui.mainApp.classList.toggle('hidden', view !== 'app');
    ui.logoutBtn.classList.toggle('hidden', view !== 'app');
    if (view === 'app') {
      ui.footerHint.textContent = '每 5s 刷新（后台暂停） · 容器重启后清空';
      refreshStatus();
    } else {
      stopPolling();
      ui.footerHint.textContent = '纯内存态 · 容器重启后自动清零';
    }
  }

  async function apiFetch(url, options = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const headers = Object.assign({ 'X-AALC-UI': '1' }, options.headers || {});
      return await fetch(url, {
        ...options,
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async function checkSession() {
    setBadge('检测中', '');
    try {
      const res = await apiFetch('./api/session', { method: 'GET' });
      if (!res.ok) {
        setBadge('服务异常', 'bad');
        showView('auth');
        setMsg(ui.authMsg, `会话检测失败（HTTP ${res.status}）`, 'bad');
        return;
      }
      const data = await res.json();
      if (!data.configured) {
        setBadge('未配置口令', 'bad');
        resetDashboardData();
        showView('unconfigured');
        return;
      }
      if (data.authenticated) {
        setBadge('已连接', 'ok');
        showView('app');
      } else {
        setBadge('未登录', '');
        resetDashboardData();
        showView('auth');
        setMsg(ui.authMsg, '');
      }
    } catch {
      setBadge('网络错误', 'bad');
      showView('auth');
      setMsg(ui.authMsg, '无法连接服务端，请稍后重试。', 'bad');
    }
  }

  function renderStatus(data) {
    const now = typeof data.server_time === 'number' && Number.isFinite(data.server_time)
      ? data.server_time
      : Date.now() / 1000;

    // 同步自动重救期望状态与实际状态
    currentAutoRescue = Boolean(data.auto_rescue_enabled);
    ui.autoRescueSwitch.setAttribute('aria-checked', currentAutoRescue ? 'true' : 'false');

    // 更新截图元数据（绝不在此自动下载图片，除非用户刚触发了截取指令）
    const shotAt = typeof data.screenshot_at === 'number' ? data.screenshot_at : 0;
    const shotBytes = typeof data.screenshot_bytes === 'number' ? data.screenshot_bytes : 0;
    latestShotAt = shotAt;
    latestShotBytes = shotBytes;
    if (shotAt > 0) {
      ui.shotMeta.textContent = `${fmtClock(shotAt)} · ${fmtKB(shotBytes)}`;
      ui.loadShotBtn.disabled = shotInFlight;
      if (awaitingShotBaseline !== null && shotAt > awaitingShotBaseline) {
        awaitingShotBaseline = null;
        setMsg(ui.shotMsg, '新截图已就绪，正在加载…', 'ok');
        loadScreenshot();
      }
    } else {
      ui.shotMeta.textContent = '暂无截图';
      ui.loadShotBtn.disabled = true;
    }

    // 待执行指令
    if (data.pending_command && typeof data.pending_command.action === 'string') {
      const a = ACTION_LABELS[data.pending_command.action] || data.pending_command.action;
      const seq = Number.isInteger(data.pending_command.seq) ? ` #${data.pending_command.seq}` : '';
      ui.vPending.textContent = `待执行：${a}${seq}`;
    } else {
      ui.vPending.textContent = '待执行：无';
    }

    // 最近执行回执
    const cr = data.last_command_result;
    if (cr && typeof cr === 'object' && typeof cr.action === 'string') {
      const label = ACTION_LABELS[cr.action] || cr.action;
      const flag = cr.ok === false ? '失败' : '完成';
      const atStr = cr.at ? `[${cr.at}] ` : '';
      const msgStr = cr.message ? ` — ${cr.message}` : '';
      ui.vCmdResult.textContent = `最近回执：${atStr}${label}（${flag}）${msgStr}`;
    } else {
      ui.vCmdResult.textContent = '最近回执：--';
    }

    const st = data.status;
    if (!st || !data.last_report_at) {
      setBadge('等待上报', 'warn');
      ui.lastSeen.textContent = '尚未收到上报';
      ui.autoRescueDesc.textContent = currentAutoRescue
        ? '已设开启，等待电脑端代理下一次上报时同步。'
        : '关闭中。仅当日志长时间无更新且 AALC 存活时由电脑端执行重救，带冷却时间与连续次数熔断；容器重启后自动重置为关。';
      return;
    }

    const reportAge = Math.max(0, now - data.last_report_at);
    ui.lastSeen.textContent = `${Math.round(reportAge)}s 前上报`;

    if (reportAge > 45) {
      setBadge('电脑离线', 'bad');
    } else if (st.stalled) {
      setBadge('疑似卡死', 'bad');
    } else if (st.aalc_running) {
      setBadge('运行中', 'ok');
    } else {
      setBadge('待机中', 'warn');
    }

    ui.vAalc.textContent = st.aalc_running ? '运行中' : '未运行';
    ui.vAalc.className = `stat-v ${st.aalc_running ? 'ok' : 'warn'}`;

    ui.vGame.textContent = st.game_running ? '运行中' : '未运行';
    ui.vGame.className = `stat-v ${st.game_running ? 'ok' : 'warn'}`;

    const done = st.hard_mirror ? st.hard_count : st.normal_count;
    ui.vCount.textContent = `${typeof done === 'number' ? done : '--'} / ${typeof st.target_count === 'number' ? st.target_count : '--'}`;

    ui.vAvg.textContent = typeof st.avg_sec === 'number' && st.avg_sec > 0 ? fmtDur(st.avg_sec) : '--';

    ui.vLogAge.textContent = typeof st.log_age_sec === 'number' && st.log_age_sec >= 0 ? fmtDur(st.log_age_sec) : '--';
    ui.vLogAge.className = `stat-v ${st.stalled ? 'bad' : ''}`;
    ui.vLogTime.textContent = st.log_updated_at ? `更新于 ${st.log_updated_at}` : '无时间戳';

    const aalcMb = typeof st.aalc_mem_mb === 'number' ? st.aalc_mem_mb : 0;
    const gameMb = typeof st.game_mem_mb === 'number' ? st.game_mem_mb : 0;
    ui.vMem.textContent = `${aalcMb} / ${gameMb} MB`;

    const modeName = st.hard_mirror ? '困难镜牢' : '普通镜牢';
    const verText = st.agent_version ? ` · 代理 ${st.agent_version}` : '';
    ui.vMode.textContent = `模式：${modeName}${verText}`;

    // 自动重救同步状态提示
    if (st.allow_remote_auto_rescue_toggle === false) {
      ui.autoRescueDesc.textContent = '电脑端已锁定禁用远程切换（allow_remote_auto_rescue_toggle: false），当前代理实际状态：' + (st.auto_rescue_enabled ? '开启' : '关闭') + '。';
    } else if (st.auto_rescue_tripped) {
      ui.autoRescueDesc.textContent = '代理已触发连续自动重救熔断并暂停，请人工排查后再重新开关。';
    } else if (st.auto_rescue_enabled !== currentAutoRescue) {
      ui.autoRescueDesc.textContent = `期望：${currentAutoRescue ? '开启' : '关闭'}，等待电脑端下次轮询同步（当前代理：${st.auto_rescue_enabled ? '开启' : '关闭'}）。`;
    } else if (currentAutoRescue) {
      ui.autoRescueDesc.textContent = '已开启（已与电脑端同步）。检测到疑似卡死将带冷却执行自动重救，达到熔断上限后自动暂停。';
    } else {
      ui.autoRescueDesc.textContent = '关闭中（已与电脑端同步）。容器重启后默认重置为关闭。';
    }

    // 严格使用 textContent 渲染日志尾行，杜绝 XSS
    if (Array.isArray(st.log_tail) && st.log_tail.length > 0) {
      ui.logPre.textContent = st.log_tail.join('\n');
    } else {
      ui.logPre.textContent = '暂无日志';
    }
  }

  async function refreshStatus() {
    if (statusInFlight || activeView !== 'app') return;
    statusInFlight = true;
    try {
      const res = await apiFetch('./api/status', { method: 'GET' });
      if (res.status === 503) {
        setBadge('未配置口令', 'bad');
        resetDashboardData();
        showView('unconfigured');
        return;
      }
      if (res.status === 401) {
        setBadge('会话已失效', 'warn');
        resetDashboardData();
        showView('auth');
        setMsg(ui.authMsg, '登录已过期，请重新输入口令。', 'warn');
        return;
      }
      if (res.status === 429) {
        setBadge('请求过频', 'warn');
        return;
      }
      if (!res.ok) {
        setBadge(`异常 ${res.status}`, 'bad');
        return;
      }
      const data = await res.json();
      if (data && data.ok) {
        renderStatus(data);
      }
    } catch {
      setBadge('网络错误', 'bad');
    } finally {
      statusInFlight = false;
      schedulePoll(POLL_MS);
    }
  }

  function setCmdButtonsDisabled(disabled) {
    for (const btn of cmdButtons) {
      btn.disabled = disabled;
    }
  }

  async function executeCommand(action) {
    if (commandInFlight) return;
    commandInFlight = true;
    setCmdButtonsDisabled(true);
    ui.confirmBar.classList.add('hidden');
    pendingConfirmAction = null;
    const label = ACTION_LABELS[action] || action;
    setMsg(ui.cmdMsg, `正在下发「${label}」…`);

    try {
      const res = await apiFetch('./api/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (res.status === 503) {
        showView('unconfigured');
        return;
      }
      if (res.status === 401) {
        resetDashboardData();
        showView('auth');
        setMsg(ui.authMsg, '登录已失效，请重新验证。', 'warn');
        return;
      }
      if (res.status === 429) {
        setMsg(ui.cmdMsg, '操作过于频繁，请稍候再试。', 'warn');
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setMsg(ui.cmdMsg, `下发失败：${data.error || '未知错误'}`, 'bad');
        return;
      }
      const seq = data.command && Number.isInteger(data.command.seq) ? ` #${data.command.seq}` : '';
      const replaced = data.replaced_action
        ? `（已覆盖上一条待执行：${ACTION_LABELS[data.replaced_action] || data.replaced_action}）`
        : '';
      setMsg(ui.cmdMsg, `已排队「${label}」${seq}${replaced}，等待电脑代理下轮拉取。`, 'ok');
      if (action === 'screenshot') {
        awaitingShotBaseline = latestShotAt;
        setMsg(ui.shotMsg, '已请求新截图，电脑上传完成后将自动显示。', '');
      }
      schedulePoll(1200);
    } catch {
      setMsg(ui.cmdMsg, '请求失败，请检查网络连接。', 'bad');
    } finally {
      commandInFlight = false;
      setCmdButtonsDisabled(false);
    }
  }

  async function setAutoRescue(enabled) {
    if (configInFlight) return;
    configInFlight = true;
    ui.autoRescueSwitch.disabled = true;
    ui.autoRescueConfirm.classList.add('hidden');
    setMsg(ui.autoRescueMsg, enabled ? '正在开启自动重救…' : '正在关闭自动重救…');

    try {
      const res = await apiFetch('./api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto_rescue_enabled: enabled }),
      });
      if (res.status === 401) {
        resetDashboardData();
        showView('auth');
        return;
      }
      if (res.status === 429) {
        setMsg(ui.autoRescueMsg, '切换过于频繁，请稍后再试。', 'warn');
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setMsg(ui.autoRescueMsg, `设置失败：${data.error || '未知错误'}`, 'bad');
        return;
      }
      currentAutoRescue = Boolean(data.auto_rescue_enabled);
      ui.autoRescueSwitch.setAttribute('aria-checked', currentAutoRescue ? 'true' : 'false');
      setMsg(ui.autoRescueMsg, `已设为${currentAutoRescue ? '开启' : '关闭'}，等待电脑代理同步。`, 'ok');
      schedulePoll(1200);
    } catch {
      setMsg(ui.autoRescueMsg, '请求失败，请检查网络。', 'bad');
    } finally {
      configInFlight = false;
      ui.autoRescueSwitch.disabled = false;
    }
  }

  async function loadScreenshot() {
    if (shotInFlight) return;
    shotInFlight = true;
    ui.loadShotBtn.disabled = true;
    setMsg(ui.shotMsg, '正在下载截图…');
    try {
      const ts = latestShotAt || Math.floor(Date.now() / 1000);
      const res = await apiFetch(`./api/screenshot?t=${encodeURIComponent(String(ts))}`, {
        method: 'GET',
      });
      if (res.status === 404) {
        setMsg(ui.shotMsg, '服务端暂无可用截图。', 'warn');
        return;
      }
      if (res.status === 401) {
        resetDashboardData();
        showView('auth');
        return;
      }
      if (!res.ok) {
        setMsg(ui.shotMsg, `加载失败（HTTP ${res.status}）`, 'bad');
        return;
      }
      const ctype = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (ctype !== 'image/jpeg') {
        setMsg(ui.shotMsg, '响应格式异常，已拒绝渲染。', 'bad');
        return;
      }
      const blob = await res.blob();
      revokeBlobUrl();
      const url = URL.createObjectURL(blob);
      prevBlobUrl = url;
      const img = document.createElement('img');
      img.alt = '远程桌面最新截图';
      img.src = url;
      ui.shotWrap.replaceChildren(img);
      ui.clearShotBtn.classList.remove('hidden');
      setMsg(ui.shotMsg, `已加载（${fmtClock(latestShotAt)} · ${fmtKB(blob.size)}）`, 'ok');
    } catch {
      setMsg(ui.shotMsg, '截图加载失败，请重试。', 'bad');
    } finally {
      shotInFlight = false;
      ui.loadShotBtn.disabled = latestShotAt <= 0;
    }
  }

  async function handleLogin(ev) {
    ev.preventDefault();
    const token = ui.tokenInput.value.trim();
    if (!token) {
      setMsg(ui.authMsg, '请输入访问口令。', 'warn');
      return;
    }
    ui.loginBtn.disabled = true;
    setMsg(ui.authMsg, '正在验证…');
    try {
      const res = await apiFetch('./api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (res.status === 503) {
        resetDashboardData();
        showView('unconfigured');
        return;
      }
      if (res.status === 429) {
        setMsg(ui.authMsg, '失败次数过多或请求过频，请稍后再试。', 'bad');
        return;
      }
      if (res.status === 401) {
        setMsg(ui.authMsg, '口令不正确。', 'bad');
        return;
      }
      if (!res.ok) {
        setMsg(ui.authMsg, `验证失败（HTTP ${res.status}）`, 'bad');
        return;
      }
      ui.tokenInput.value = '';
      setMsg(ui.authMsg, '');
      setBadge('已连接', 'ok');
      showView('app');
    } catch {
      setMsg(ui.authMsg, '无法连接服务端，请检查网络。', 'bad');
    } finally {
      ui.loginBtn.disabled = false;
    }
  }

  async function handleLogout() {
    try {
      await apiFetch('./api/logout', { method: 'POST' });
    } catch {
      // 忽略网络错误，仍清理本地视图
    }
    resetDashboardData();
    setBadge('未登录', '');
    showView('auth');
    setMsg(ui.authMsg, '已退出登录。');
  }

  // 事件绑定（零内联处理器）
  ui.retrySessionBtn.addEventListener('click', checkSession);
  ui.loginForm.addEventListener('submit', handleLogin);
  ui.logoutBtn.addEventListener('click', handleLogout);
  ui.refreshBtn.addEventListener('click', () => {
    stopPolling();
    refreshStatus();
  });

  for (const btn of cmdButtons) {
    btn.addEventListener('click', () => {
      const action = btn.getAttribute('data-action');
      if (!action) return;
      if (HIGH_RISK_ACTIONS[action]) {
        pendingConfirmAction = action;
        ui.confirmText.textContent = HIGH_RISK_ACTIONS[action];
        ui.confirmBar.classList.remove('hidden');
        return;
      }
      executeCommand(action);
    });
  }

  ui.confirmCancelBtn.addEventListener('click', () => {
    pendingConfirmAction = null;
    ui.confirmBar.classList.add('hidden');
  });

  ui.confirmOkBtn.addEventListener('click', () => {
    if (pendingConfirmAction) {
      executeCommand(pendingConfirmAction);
    }
  });

  ui.autoRescueSwitch.addEventListener('click', () => {
    if (currentAutoRescue) {
      setAutoRescue(false);
    } else {
      ui.autoRescueConfirm.classList.remove('hidden');
    }
  });

  ui.arCancelBtn.addEventListener('click', () => {
    ui.autoRescueConfirm.classList.add('hidden');
  });

  ui.arConfirmBtn.addEventListener('click', () => {
    setAutoRescue(true);
  });

  ui.loadShotBtn.addEventListener('click', loadScreenshot);
  ui.clearShotBtn.addEventListener('click', () => {
    clearShotView('画面已收起。点击「加载最新截图」可随时重新获取。');
    setMsg(ui.shotMsg, '');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopPolling();
    } else if (activeView === 'app') {
      refreshStatus();
    }
  });

  window.addEventListener('beforeunload', revokeBlobUrl);

  checkSession();
})();
