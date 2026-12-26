'use strict';

(() => {
  const POLL_MS = 5000;
  const FETCH_TIMEOUT_MS = 8000;
  const CONFIRM_HOLD_MS = 1100;
  const COLLAPSE_MS = 620;
  const STREAM_POLL_MS = 350;
  const STREAM_FETCH_TIMEOUT_MS = 6000;
  const STREAM_KEEPALIVE_INTERVAL_MS = 30_000;
  const STREAM_FRAME_STALE_SEC = 5;
  const STREAM_MAX_CONSEC_ERRORS = 8;
  const STREAM_TRAFFIC_WARN_SEC = 180;

  const ACTION_LABELS = {
    start: '开始运行',
    stop: '停止 AALC',
    restart_aalc: '轻救（重启 AALC）',
    rescue_all: '重救（重启游戏+AALC）',
    screenshot: '截取当前画面',
    apply_config: '应用配置',
    auto_rescue: '自动重救',
  };

  const DEFAULT_PRESETS = [
    {
      id: '1_fast_normal_burn',
      name: '普牢极速（烧伤）',
      description: '普通 5 层镜牢极速预设（需电脑端放置 presets/1_fast_normal_burn.json）',
      has_weekly_warning: false,
      has_hard_mirror_warning: false,
      has_starlight_warning: false,
    },
    {
      id: '2_fast_no_shop',
      name: '普牢全跳过商店',
      description: '普通 5 层全跳过商店预设（需电脑端放置 presets/2_fast_no_shop.json）',
      has_weekly_warning: false,
      has_hard_mirror_warning: false,
      has_starlight_warning: false,
    },
    {
      id: '3_save_starlight',
      name: '省星光模式',
      description: '0 星光裸开预设（需电脑端放置 presets/3_save_starlight.json）',
      has_weekly_warning: false,
      has_hard_mirror_warning: false,
      has_starlight_warning: false,
    },
    {
      id: '4_weekly_hard',
      name: '困难周常',
      description: '困难镜牢吃周常加成预设（需电脑端放置 presets/4_weekly_hard.json）',
      has_weekly_warning: true,
      has_hard_mirror_warning: true,
      has_starlight_warning: true,
    },
  ];

  const RESULT_CODE_LABELS = {
    OK: { text: '已应用', level: 'ok' },
    DRY_RUN: { text: '预演', level: 'warn' },
    CONFLICT: { text: '冲突', level: 'bad' },
    AALC_RUNNING: { text: '运行中拒写', level: 'warn' },
    CONFIG_WRITE_DISABLED: { text: '总开关关闭', level: 'warn' },
    VALIDATION_FAILED: { text: '校验失败', level: 'bad' },
    WRITE_FAILED_ROLLED_BACK: { text: '失败已回滚', level: 'bad' },
    LOCK_BUSY: { text: '锁忙', level: 'warn' },
    STOP_TIMEOUT: { text: '停机超时', level: 'bad' },
    RESTART_FAILED: { text: '重启失败', level: 'bad' },
    INTERNAL_ERROR: { text: '内部错误', level: 'bad' },
  };

  const HIGH_RISK_ACTIONS = {
    stop: '确认执行「停止 AALC」？当前挂机流程将中断。',
    rescue_all: '确认执行「重救」？将强杀游戏与 AALC 并重新启动。',
  };

  const LOG_TS_RE = /^(\[\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\]|\[\d{2}:\d{2}:\d{2}(?:\.\d+)?\]|\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?|\d{2}:\d{2}:\d{2}(?:\.\d+)?)\s*(?:[|\-–—]\s*)?/;
  const LOG_LVL_RE = /^(\[(?:ERROR|ERR|FATAL|CRIT|CRITICAL|FAIL|FAILED|WARN|WARNING|INFO|DEBUG|TRACE|OK|PASS|DONE|SUCCESS|错误|异常|失败|警告|超时|完成|成功)\]|(?:ERROR|ERR|FATAL|CRIT|CRITICAL|FAIL|FAILED|WARN|WARNING|INFO|DEBUG|TRACE|OK|PASS|DONE|SUCCESS)(?=$|[\s:：\-|\]）)]))(.*)$/i;

  const el = (id) => document.getElementById(id);
  const reducedMotion = () =>
    Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  const ui = {
    onlineBadge: el('onlineBadge'),
    onlineBadgeText: el('onlineBadgeText'),
    bootPanel: el('bootPanel'),
    unconfiguredPanel: el('unconfiguredPanel'),
    retrySessionBtn: el('retrySessionBtn'),
    authPanel: el('authPanel'),
    loginForm: el('loginForm'),
    tokenInput: el('tokenInput'),
    loginBtn: el('loginBtn'),
    authMsg: el('authMsg'),
    mainApp: el('mainApp'),
    lastSeen: el('lastSeen'),
    statAalc: el('statAalc'),
    statGame: el('statGame'),
    statLogAge: el('statLogAge'),
    routeNodeAgent: el('routeNodeAgent'),
    routeNodeGame: el('routeNodeGame'),
    routeNodeAalc: el('routeNodeAalc'),
    routeNodeMirror: el('routeNodeMirror'),
    routeSubAgent: el('routeSubAgent'),
    routeSubGame: el('routeSubGame'),
    routeSubAalc: el('routeSubAalc'),
    routeSubMirror: el('routeSubMirror'),
    routeLink1: el('routeLink1'),
    routeLink2: el('routeLink2'),
    routeLink3: el('routeLink3'),
    vAalc: el('vAalc'),
    vGame: el('vGame'),
    vCount: el('vCount'),
    vProgress: el('vProgress'),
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
    streamStateMeta: el('streamStateMeta'),
    streamContainer: el('streamContainer'),
    streamImg: el('streamImg'),
    streamPlaceholder: el('streamPlaceholder'),
    streamBigPlayBtn: el('streamBigPlayBtn'),
    streamOverlay: el('streamOverlay'),
    streamOverlayText: el('streamOverlayText'),
    streamPlayBtn: el('streamPlayBtn'),
    streamStopBtn: el('streamStopBtn'),
    streamFsBtn: el('streamFsBtn'),
    streamFsIconEnter: el('streamFsIconEnter'),
    streamFsIconExit: el('streamFsIconExit'),
    streamFsLabel: el('streamFsLabel'),
    streamCountdown: el('streamCountdown'),
    streamElapsed: el('streamElapsed'),
    streamFrameAge: el('streamFrameAge'),
    streamMsg: el('streamMsg'),
    shotMeta: el('shotMeta'),
    loadShotBtn: el('loadShotBtn'),
    clearShotBtn: el('clearShotBtn'),
    shotWrap: el('shotWrap'),
    shotEmpty: el('shotEmpty'),
    shotMsg: el('shotMsg'),
    logCount: el('logCount'),
    logPre: el('logPre'),
    refreshBtn: el('refreshBtn'),
    footerHint: el('footerHint'),
    logoutBtn: el('logoutBtn'),
    cfgWriteBadge: el('cfgWriteBadge'),
    cfgWriteNotice: el('cfgWriteNotice'),
    cfgWriteNoticeText: el('cfgWriteNoticeText'),
    cfgMetaText: el('cfgMetaText'),
    csMirrorCount: el('csMirrorCount'),
    csHardMirror: el('csHardMirror'),
    csWeekly: el('csWeekly'),
    csFloor3: el('csFloor3'),
    csAvoidS3: el('csAvoidS3'),
    csStarlight: el('csStarlight'),
    csTeamFlags: el('csTeamFlags'),
    csTeamArrays: el('csTeamArrays'),
    csLockedText: el('csLockedText'),
    cfgBackupRow: el('cfgBackupRow'),
    cfgBackupSummary: el('cfgBackupSummary'),
    cfgPresetSelect: el('cfgPresetSelect'),
    cfgPresetMeta: el('cfgPresetMeta'),
    cfgMirrorCountInput: el('cfgMirrorCountInput'),
    cfgApplyModeSelect: el('cfgApplyModeSelect'),
    cfgDryRunBtn: el('cfgDryRunBtn'),
    cfgApplyBtn: el('cfgApplyBtn'),
    cfgConfirmBar: el('cfgConfirmBar'),
    cfgConfirmText: el('cfgConfirmText'),
    cfgConfirmCancelBtn: el('cfgConfirmCancelBtn'),
    cfgConfirmOkBtn: el('cfgConfirmOkBtn'),
    cfgMsg: el('cfgMsg'),
    cfgResultBox: el('cfgResultBox'),
    cfgResultTitle: el('cfgResultTitle'),
    cfgResultCode: el('cfgResultCode'),
    cfgResultMeta: el('cfgResultMeta'),
    cfgConflictBanner: el('cfgConflictBanner'),
    cfgSkippedBanner: el('cfgSkippedBanner'),
    cfgSkippedText: el('cfgSkippedText'),
    cfgDiffWrap: el('cfgDiffWrap'),
    cfgDiffBody: el('cfgDiffBody'),
  };

  const cmdButtons = Array.from(document.querySelectorAll('[data-action]'));
  const cmdButtonByAction = new Map(
    cmdButtons.map((btn) => [btn.getAttribute('data-action'), btn])
  );

  const collapseTimers = new WeakMap();
  const btnConfirmTimers = new WeakMap();
  const btnOriginalLabels = new WeakMap();

  let pollTimer = null;
  let shotCollapseTimer = null;
  let statusInFlight = false;
  let commandInFlight = false;
  let configInFlight = false;
  let shotInFlight = false;
  let pendingConfirmAction = null;
  let pendingConfirmTrigger = null;
  let currentAutoRescue = false;
  let prevBlobUrl = null;
  let latestShotAt = 0;
  let latestShotBytes = 0;
  let awaitingShotBaseline = null;
  let activeView = 'boot';
  let cfgRequestInFlight = false;
  let currentAllowConfigWrite = false;
  let currentConfigHash = '';
  let reportedPresetsMap = new Map();
  let lastPresetsSig = '';
  let lastPreviewKey = '';
  let lastPreviewHash = '';
  let lastPreviewDiff = [];
  let awaitingConfigSeq = null;
  let awaitingConfigIsDryRun = false;
  let pendingConfigWritePayload = null;
  let currentHasPendingCmd = false;

  // Live stream player state (zero traffic until user clicks Play or Fullscreen)
  let streamPlaying = false;
  let streamStarting = false;
  let streamSeq = 0;
  let streamBlobUrl = null;
  let streamPendingRevokeUrl = null;
  let streamTimer = null;
  let streamTickTimer = null;
  let streamKeepaliveTimer = null;
  let streamFetchCtrl = null;
  let streamStartedAtMs = 0;
  let streamExpiresAtSec = 0;
  let streamFrameAtSec = 0;
  let streamServerOffsetSec = 0;
  let streamFullscreen = false;
  let streamConsecErrors = 0;
  let streamHasFirstFrame = false;
  let streamTrafficWarned = false;
  let streamGeneration = 0;

  function setBadge(text, level, loading = false) {
    ui.onlineBadgeText.textContent = text;
    const classes = ['badge'];
    if (level) classes.push(level);
    if (loading) classes.push('is-loading');
    ui.onlineBadge.className = classes.join(' ');
  }

  function setMsg(node, text, level = '') {
    node.textContent = text || '';
    node.className = level ? `msg ${level}` : 'msg';
  }

  function setStatState(node, state) {
    if (!node) return;
    if (state) node.dataset.state = state;
    else delete node.dataset.state;
  }

  function setRouteNode(node, subNode, state, text) {
    if (node) node.dataset.state = state || 'idle';
    if (subNode) subNode.textContent = text;
  }

  function setRouteLink(node, state) {
    if (node) node.dataset.state = state || 'idle';
  }

  function resetRouteStrip() {
    setRouteNode(ui.routeNodeAgent, ui.routeSubAgent, 'idle', '待报');
    setRouteNode(ui.routeNodeGame, ui.routeSubGame, 'idle', '--');
    setRouteNode(ui.routeNodeAalc, ui.routeSubAalc, 'idle', '--');
    setRouteNode(ui.routeNodeMirror, ui.routeSubMirror, 'idle', '--');
    setRouteLink(ui.routeLink1, 'idle');
    setRouteLink(ui.routeLink2, 'idle');
    setRouteLink(ui.routeLink3, 'idle');
  }

  function setBtnBusy(btn, busy) {
    if (!btn) return;
    btn.classList.toggle('is-busy', busy);
    if (busy) btn.setAttribute('aria-busy', 'true');
    else btn.removeAttribute('aria-busy');
  }

  function clearBtnConfirm(btn) {
    if (!btn) return;
    const timer = btnConfirmTimers.get(btn);
    if (timer) {
      clearTimeout(timer);
      btnConfirmTimers.delete(btn);
    }
    btn.classList.remove('is-confirmed');
    const labelNode = btn.querySelector('.btn-label');
    if (labelNode && btnOriginalLabels.has(btn)) {
      labelNode.textContent = btnOriginalLabels.get(btn);
    }
  }

  function flashBtnConfirm(btn, tempLabel, holdMs = CONFIRM_HOLD_MS) {
    if (!btn) return;
    const labelNode = btn.querySelector('.btn-label');
    if (labelNode && !btnOriginalLabels.has(btn)) {
      btnOriginalLabels.set(btn, labelNode.textContent);
    }
    const prevTimer = btnConfirmTimers.get(btn);
    if (prevTimer) clearTimeout(prevTimer);

    btn.classList.add('is-confirmed');
    if (labelNode && typeof tempLabel === 'string') {
      labelNode.textContent = tempLabel;
    }
    const timer = setTimeout(() => {
      clearBtnConfirm(btn);
    }, holdMs);
    btnConfirmTimers.set(btn, timer);
  }

  function cancelCollapse(node) {
    const prev = collapseTimers.get(node);
    if (prev) {
      clearTimeout(prev);
      collapseTimers.delete(node);
    }
  }

  function openCollapsible(node, focusTarget = null) {
    if (!node) return;
    cancelCollapse(node);
    node.classList.remove('is-closing', 'hidden');
    node.classList.remove('is-entering');
    void node.offsetWidth;
    node.classList.add('is-entering');
    if (focusTarget && typeof focusTarget.focus === 'function') {
      focusTarget.focus({ preventScroll: true });
    }
  }

  function closeCollapsible(node, { immediate = false, restoreFocus = null, onDone = null } = {}) {
    if (!node) return;
    cancelCollapse(node);
    node.classList.remove('is-entering');
    if (node.classList.contains('hidden')) {
      if (onDone) onDone();
      return;
    }
    const finish = () => {
      collapseTimers.delete(node);
      node.classList.add('hidden');
      node.classList.remove('is-closing');
      if (onDone) onDone();
    };
    if (restoreFocus && typeof restoreFocus.focus === 'function') {
      restoreFocus.focus({ preventScroll: true });
    }
    if (immediate || reducedMotion()) {
      finish();
      return;
    }
    node.classList.add('is-closing');
    collapseTimers.set(node, setTimeout(finish, COLLAPSE_MS));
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

  function classifyLogLevel(token) {
    const t = token.replace(/^\[|\]$/g, '').toUpperCase();
    if (/^(ERROR|ERR|FATAL|CRIT|CRITICAL|FAIL|FAILED|错误|异常|失败)$/.test(t)) {
      return { cls: 'is-bad', lineCls: 'is-err' };
    }
    if (/^(WARN|WARNING|警告|超时)$/.test(t)) {
      return { cls: 'is-warn', lineCls: 'is-warn' };
    }
    if (/^(OK|PASS|DONE|SUCCESS|完成|成功)$/.test(t)) {
      return { cls: 'is-ok', lineCls: '' };
    }
    return { cls: 'is-info', lineCls: '' };
  }

  // 严格使用 createElement + textContent 渲染日志尾行，杜绝 XSS
  function renderLogEmpty(text) {
    const empty = document.createElement('div');
    empty.className = 'log-empty';
    empty.textContent = text;
    ui.logPre.replaceChildren(empty);
    ui.logCount.textContent = '0 行';
  }

  function renderLogLines(lines) {
    if (!Array.isArray(lines) || lines.length === 0) {
      renderLogEmpty('暂无日志');
      return;
    }
    const frag = document.createDocumentFragment();
    for (const raw of lines) {
      const text = typeof raw === 'string' ? raw : '';
      const row = document.createElement('div');
      row.className = 'log-line';

      let rest = text;
      const tsMatch = LOG_TS_RE.exec(rest);
      if (tsMatch) {
        const tsSpan = document.createElement('span');
        tsSpan.className = 'log-ts';
        tsSpan.textContent = tsMatch[1];
        row.appendChild(tsSpan);
        rest = rest.slice(tsMatch[0].length);
      }

      const lvlMatch = LOG_LVL_RE.exec(rest);
      if (lvlMatch) {
        const info = classifyLogLevel(lvlMatch[1]);
        if (info.lineCls) row.classList.add(info.lineCls);
        const lvlSpan = document.createElement('span');
        lvlSpan.className = `log-lvl ${info.cls}`;
        lvlSpan.textContent = lvlMatch[1];
        row.appendChild(lvlSpan);
        rest = lvlMatch[2];
      }

      if (rest.length > 0 || row.childNodes.length === 0) {
        const bodySpan = document.createElement('span');
        bodySpan.className = 'log-body';
        bodySpan.textContent = rest;
        row.appendChild(bodySpan);
      }

      frag.appendChild(row);
    }
    ui.logPre.replaceChildren(frag);
    ui.logCount.textContent = `${lines.length} 行`;
  }

  function revokeBlobUrl() {
    if (prevBlobUrl) {
      URL.revokeObjectURL(prevBlobUrl);
      prevBlobUrl = null;
    }
  }

  function cancelShotCollapse() {
    if (shotCollapseTimer !== null) {
      clearTimeout(shotCollapseTimer);
      shotCollapseTimer = null;
    }
    ui.shotWrap.classList.remove('is-closing');
  }

  function clearShotView(emptyText, animate = false) {
    cancelShotCollapse();
    const commit = () => {
      revokeBlobUrl();
      const empty = document.createElement('div');
      empty.className = 'shot-empty';
      empty.textContent = emptyText;
      ui.shotWrap.replaceChildren(empty);
      ui.shotWrap.classList.remove('is-closing', 'is-loading');
      ui.clearShotBtn.classList.add('hidden');
    };
    if (!animate || reducedMotion() || !ui.shotWrap.querySelector('img')) {
      commit();
      return;
    }
    ui.shotWrap.classList.add('is-closing');
    shotCollapseTimer = setTimeout(() => {
      shotCollapseTimer = null;
      commit();
    }, COLLAPSE_MS);
  }

  function resetDashboardData() {
    latestShotAt = 0;
    latestShotBytes = 0;
    awaitingShotBaseline = null;
    currentAutoRescue = false;
    pendingConfirmAction = null;
    pendingConfirmTrigger = null;
    closeCollapsible(ui.confirmBar, { immediate: true });
    closeCollapsible(ui.autoRescueConfirm, { immediate: true });
    for (const btn of cmdButtons) {
      clearBtnConfirm(btn);
      setBtnBusy(btn, false);
    }
    clearBtnConfirm(ui.loadShotBtn);
    clearBtnConfirm(ui.refreshBtn);
    clearBtnConfirm(ui.autoRescueSwitch);
    ui.autoRescueSwitch.setAttribute('aria-checked', 'false');
    ui.lastSeen.textContent = '尚未上报';
    resetRouteStrip();
    ui.vAalc.textContent = '--';
    ui.vAalc.className = 'stat-v';
    setStatState(ui.statAalc, '');
    ui.vGame.textContent = '--';
    ui.vGame.className = 'stat-v';
    setStatState(ui.statGame, '');
    ui.vCount.textContent = '--';
    ui.vProgress.classList.add('hidden');
    ui.vProgress.value = 0;
    ui.vAvg.textContent = '--';
    ui.vLogAge.textContent = '--';
    ui.vLogAge.className = 'stat-v';
    setStatState(ui.statLogAge, '');
    ui.vLogTime.textContent = '--';
    ui.vLogTime.title = '';
    ui.vMem.textContent = '--';
    ui.vMode.textContent = '模式：--';
    ui.vPending.textContent = '待执行：无';
    ui.vPending.className = 'meta-item';
    ui.vCmdResult.textContent = '最近回执：--';
    ui.vCmdResult.className = 'meta-item meta-result';
    renderLogEmpty('暂无数据');
    ui.shotMeta.textContent = '暂无截图';
    ui.loadShotBtn.disabled = true;
    stopStreamLocal('', '', false);
    clearShotView('打开页面不会自动下载图片，点击上方按钮按需加载。', false);
    setMsg(ui.cmdMsg, '');
    setMsg(ui.autoRescueMsg, '');
    setMsg(ui.streamMsg, '');
    setMsg(ui.shotMsg, '');
    resetConfigPanel();
  }

  function fmtBoolZh(val, trueLabel = '开', falseLabel = '关') {
    if (typeof val !== 'boolean') return '--';
    return val ? trueLabel : falseLabel;
  }

  function getConfigSelectionKey() {
    const preset = ui.cfgPresetSelect.value;
    const countRaw = ui.cfgMirrorCountInput.value.trim();
    const mode = ui.cfgApplyModeSelect.value;
    return `${preset}|${countRaw}|${mode}`;
  }

  function clearConfigPreview(keepMsg = false) {
    lastPreviewKey = '';
    lastPreviewHash = '';
    lastPreviewDiff = [];
    pendingConfigWritePayload = null;
    ui.cfgConfirmBar.classList.add('hidden');
    if (!keepMsg) setMsg(ui.cfgMsg, '');
    updateConfigButtons();
  }

  function updateConfigButtons() {
    const busy = cfgRequestInFlight || awaitingConfigSeq !== null || currentHasPendingCmd;
    ui.cfgDryRunBtn.disabled = busy;
    const hasPreview = Boolean(
      lastPreviewKey
      && lastPreviewKey === getConfigSelectionKey()
      && /^[a-f0-9]{16}$/.test(lastPreviewHash)
      && (!currentConfigHash || currentConfigHash === lastPreviewHash)
    );
    const canWrite = currentAllowConfigWrite && hasPreview && !busy;
    ui.cfgApplyBtn.disabled = !canWrite;
    if (!currentAllowConfigWrite) {
      ui.cfgApplyBtn.title = '电脑端未开启 allow_remote_config_write';
    } else if (lastPreviewKey && currentConfigHash && currentConfigHash !== lastPreviewHash) {
      ui.cfgApplyBtn.title = '配置快照已变化，请重新预演';
    } else if (!hasPreview) {
      ui.cfgApplyBtn.title = '请先点击「预演变更」预览 diff';
    } else {
      ui.cfgApplyBtn.title = '';
    }
  }

  function resetConfigPanel() {
    cfgRequestInFlight = false;
    currentAllowConfigWrite = false;
    currentConfigHash = '';
    reportedPresetsMap = new Map();
    lastPresetsSig = '';
    awaitingConfigSeq = null;
    awaitingConfigIsDryRun = false;
    currentHasPendingCmd = false;
    ui.cfgWriteBadge.textContent = '写入状态未知';
    ui.cfgWriteBadge.className = 'badge';
    ui.cfgWriteNotice.classList.add('hidden');
    ui.cfgMetaText.textContent = 'hash --';
    ui.csMirrorCount.textContent = '--';
    ui.csHardMirror.textContent = '--';
    ui.csWeekly.textContent = '--';
    ui.csFloor3.textContent = '--';
    ui.csAvoidS3.textContent = '--';
    ui.csStarlight.textContent = '--';
    ui.csTeamFlags.textContent = '--';
    ui.csTeamArrays.textContent = '--';
    ui.csLockedText.textContent = 'team_id -- · background_click -- · win_input_type -- · use_post_message -- · exit_mode --';
    ui.cfgBackupRow.classList.add('hidden');
    ui.cfgPresetMeta.replaceChildren();
    ui.cfgResultBox.classList.add('hidden');
    ui.cfgConflictBanner.classList.add('hidden');
    ui.cfgSkippedBanner.classList.add('hidden');
    ui.cfgDiffWrap.classList.add('hidden');
    ui.cfgDiffBody.replaceChildren();
    syncPresetOptions([]);
    clearConfigPreview();
  }

  function syncPresetOptions(availablePresets) {
    const list = Array.isArray(availablePresets) ? availablePresets : [];
    const sig = list.map((p) => `${p.id}:${p.name}:${p.has_weekly_warning ? 1 : 0}:${p.has_hard_mirror_warning ? 1 : 0}:${p.has_starlight_warning ? 1 : 0}`).join('|');
    if (sig === lastPresetsSig && ui.cfgPresetSelect.options.length > 1) return;
    lastPresetsSig = sig;
    reportedPresetsMap = new Map();
    for (const p of list) {
      if (p && typeof p.id === 'string') reportedPresetsMap.set(p.id, p);
    }

    const prevVal = ui.cfgPresetSelect.value;
    const frag = document.createDocumentFragment();
    const emptyOpt = document.createElement('option');
    emptyOpt.value = '';
    emptyOpt.textContent = '不切换预设（仅调整把数）';
    frag.appendChild(emptyOpt);

    const hasReported = list.length > 0;
    for (const base of DEFAULT_PRESETS) {
      const rep = reportedPresetsMap.get(base.id);
      const opt = document.createElement('option');
      opt.value = base.id;
      if (rep) {
        opt.textContent = `${rep.name || base.name} (${base.id})`;
      } else if (hasReported) {
        opt.textContent = `${base.name} (${base.id} · 本地未放置)`;
      } else {
        opt.textContent = `${base.name} (${base.id})`;
      }
      frag.appendChild(opt);
    }
    ui.cfgPresetSelect.replaceChildren(frag);
    if (prevVal) ui.cfgPresetSelect.value = prevVal;
    renderSelectedPresetMeta();
  }

  function renderSelectedPresetMeta() {
    ui.cfgPresetMeta.replaceChildren();
    const pid = ui.cfgPresetSelect.value;
    if (!pid) {
      const span = document.createElement('span');
      span.className = 'cfg-hint';
      span.textContent = '仅调整 set_mirror_count，不改其他开关。';
      ui.cfgPresetMeta.appendChild(span);
      return;
    }
    const base = DEFAULT_PRESETS.find((p) => p.id === pid);
    const rep = reportedPresetsMap.get(pid);
    const info = rep || base;
    if (!info) return;

    const desc = document.createElement('div');
    desc.className = 'cfg-hint';
    desc.textContent = info.description || '';
    ui.cfgPresetMeta.appendChild(desc);

    const tags = document.createElement('div');
    tags.className = 'cfg-tag-row';
    if (reportedPresetsMap.size > 0 && !rep) {
      const t = document.createElement('span');
      t.className = 'cfg-tag warn';
      t.textContent = '本地未检测到该预设文件';
      tags.appendChild(t);
    }
    if (info.has_hard_mirror_warning) {
      const t = document.createElement('span');
      t.className = 'cfg-tag bad';
      t.textContent = '困牢';
      tags.appendChild(t);
    }
    if (info.has_weekly_warning) {
      const t = document.createElement('span');
      t.className = 'cfg-tag warn';
      t.textContent = '可能消耗周常';
      tags.appendChild(t);
    }
    if (info.has_starlight_warning) {
      const t = document.createElement('span');
      t.className = 'cfg-tag warn';
      t.textContent = '可能消耗星光';
      tags.appendChild(t);
    }
    if (tags.childNodes.length > 0) {
      ui.cfgPresetMeta.appendChild(tags);
    }
  }

  function renderConfigResult(cr) {
    if (!cr || typeof cr !== 'object' || cr.action !== 'apply_config') {
      ui.cfgResultBox.classList.add('hidden');
      return;
    }
    ui.cfgResultBox.classList.remove('hidden');
    ui.cfgResultTitle.textContent = cr.dry_run ? '预演结果（未写盘）' : '最近配置回执';
    const metaInfo = RESULT_CODE_LABELS[cr.code] || (cr.ok === false ? { text: '失败', level: 'bad' } : { text: '完成', level: 'ok' });
    ui.cfgResultCode.textContent = metaInfo.text;
    ui.cfgResultCode.className = `badge ${metaInfo.level}`;

    const parts = [];
    if (cr.at) parts.push(`[${cr.at}]`);
    if (Number.isInteger(cr.seq)) parts.push(`#${cr.seq}`);
    if (cr.old_config_hash && cr.new_config_hash && cr.old_config_hash !== cr.new_config_hash) {
      parts.push(`hash ${cr.old_config_hash} -> ${cr.new_config_hash}`);
    } else if (cr.new_config_hash) {
      parts.push(`hash ${cr.new_config_hash}`);
    }
    if (cr.backup_id) parts.push(`备份 ${cr.backup_id}`);
    if (cr.message) parts.push(cr.message);
    ui.cfgResultMeta.textContent = parts.join(' · ');

    ui.cfgConflictBanner.classList.toggle('hidden', cr.code !== 'CONFLICT');

    const skipped = Array.isArray(cr.skipped_keys) ? cr.skipped_keys : [];
    if (skipped.length > 0) {
      ui.cfgSkippedBanner.classList.remove('hidden');
      ui.cfgSkippedText.textContent = `已跳过/剥离 ${skipped.length} 项（可能因硬锁定、未命中或格式不符）：${skipped.join(', ')}`;
    } else {
      ui.cfgSkippedBanner.classList.add('hidden');
      ui.cfgSkippedText.textContent = '';
    }

    const diff = Array.isArray(cr.diff) ? cr.diff : [];
    if (diff.length > 0) {
      const frag = document.createDocumentFragment();
      for (const item of diff) {
        const tr = document.createElement('tr');
        const tdKey = document.createElement('td');
        tdKey.className = 'cfg-mono';
        tdKey.textContent = String(item.key || '');
        const tdFrom = document.createElement('td');
        tdFrom.className = 'cfg-mono cfg-val-old';
        tdFrom.textContent = String(item.from ?? '');
        const tdTo = document.createElement('td');
        tdTo.className = 'cfg-mono cfg-val-new';
        tdTo.textContent = String(item.to ?? '');
        tr.appendChild(tdKey);
        tr.appendChild(tdFrom);
        tr.appendChild(tdTo);
        frag.appendChild(tr);
      }
      ui.cfgDiffBody.replaceChildren(frag);
      ui.cfgDiffWrap.classList.remove('hidden');
    } else {
      ui.cfgDiffBody.replaceChildren();
      ui.cfgDiffWrap.classList.add('hidden');
    }
  }

  function renderConfigStatus(data, st) {
    currentHasPendingCmd = Boolean(data.pending_command && typeof data.pending_command.action === 'string');

    // 回执检测
    const cfgRes = data.last_config_result
      || (data.last_command_result && data.last_command_result.action === 'apply_config' ? data.last_command_result : null);
    if (cfgRes) {
      renderConfigResult(cfgRes);
      if (awaitingConfigSeq !== null && Number.isInteger(cfgRes.seq) && cfgRes.seq >= awaitingConfigSeq) {
        const wasDry = awaitingConfigIsDryRun;
        awaitingConfigSeq = null;
        awaitingConfigIsDryRun = false;
        if (wasDry && cfgRes.ok && cfgRes.code === 'DRY_RUN') {
          lastPreviewKey = getConfigSelectionKey();
          lastPreviewHash = typeof cfgRes.old_config_hash === 'string' ? cfgRes.old_config_hash : currentConfigHash;
          lastPreviewDiff = Array.isArray(cfgRes.diff) ? cfgRes.diff : [];
          setMsg(ui.cfgMsg, '预演完成，请核对上方差异后点击「应用配置」进行二次确认。', 'ok');
        } else if (wasDry) {
          lastPreviewKey = '';
          lastPreviewHash = '';
          setMsg(ui.cfgMsg, `预演未完成：${cfgRes.message || cfgRes.code || '请刷新重试'}`, cfgRes.code === 'CONFLICT' ? 'warn' : 'bad');
        } else if (cfgRes.ok) {
          clearConfigPreview(true);
          setMsg(ui.cfgMsg, cfgRes.message || '配置已应用并校验。', 'ok');
        } else {
          if (cfgRes.code === 'CONFLICT') clearConfigPreview(true);
          setMsg(ui.cfgMsg, `应用失败：${cfgRes.message || cfgRes.code || '未知错误'}`, 'bad');
        }
      }
    }

    if (!st) {
      updateConfigButtons();
      return;
    }

    currentAllowConfigWrite = st.allow_remote_config_write === true;
    currentConfigHash = typeof st.config_hash === 'string' ? st.config_hash : '';
    ui.cfgWriteBadge.textContent = currentAllowConfigWrite ? '允许远程写入' : '写入已锁定(关)';
    ui.cfgWriteBadge.className = `badge ${currentAllowConfigWrite ? 'ok' : 'warn'}`;
    ui.cfgWriteNotice.classList.toggle('hidden', currentAllowConfigWrite);
    if (!currentAllowConfigWrite) {
      ui.cfgWriteNoticeText.textContent = '电脑端 remote_settings.json 中 allow_remote_config_write 为 false，写入/应用按钮已禁用（需在电脑端手动改 true）。预演（dry_run）只读预览仍可用。';
    }

    const mtimeText = st.config_mtime ? ` · ${st.config_mtime}` : '';
    ui.cfgMetaText.textContent = currentConfigHash ? `hash ${currentConfigHash}${mtimeText}` : 'hash 不可用';

    const snap = st.config_snapshot && typeof st.config_snapshot === 'object' ? st.config_snapshot : null;
    const team = snap && snap.team && typeof snap.team === 'object' ? snap.team : null;

    ui.csMirrorCount.textContent = snap && typeof snap.set_mirror_count === 'number' ? String(snap.set_mirror_count) : '--';
    ui.csHardMirror.textContent = snap ? fmtBoolZh(snap.hard_mirror, '困牢 (true)', '普牢 (false)') : '--';
    ui.csWeekly.textContent = snap ? fmtBoolZh(snap.no_weekly_bonuses, '不耗周常 (true)', '会耗周常 (false)') : '--';
    ui.csFloor3.textContent = snap ? fmtBoolZh(snap.floor_3_exit, '启用 (true)', '关闭 (false)') : '--';
    ui.csAvoidS3.textContent = team ? fmtBoolZh(team.avoid_skill_3, '禁用 (true)', '启用 (false)') : '--';
    ui.csStarlight.textContent = team ? fmtBoolZh(team.use_starlight, '开启 (true)', '关闭 (false)') : '--';

    if (team) {
      const fParts = [
        `禁买:${fmtBoolZh(team.do_not_buy, 'Y', 'N')}`,
        `禁合:${fmtBoolZh(team.do_not_fuse, 'Y', 'N')}`,
        `禁卖:${fmtBoolZh(team.do_not_sell, 'Y', 'N')}`,
        `禁疗:${fmtBoolZh(team.do_not_heal, 'Y', 'N')}`,
      ];
      ui.csTeamFlags.textContent = fParts.join(' ');
      const shopStr = Array.isArray(team.ignore_shop) ? team.ignore_shop.join('') : '--';
      const bonusStr = Array.isArray(team.opening_bonus) ? team.opening_bonus.join('') : '--';
      ui.csTeamArrays.textContent = `${shopStr} / ${bonusStr}`;
    } else {
      ui.csTeamFlags.textContent = '--';
      ui.csTeamArrays.textContent = '--';
    }

    const teamIdStr = snap && snap.team_id ? snap.team_id : '--';
    const bgClickStr = snap && typeof snap.background_click === 'boolean' ? String(snap.background_click) : '--';
    const inputTypeStr = snap && snap.win_input_type ? snap.win_input_type : '--';
    const postMsgStr = snap && typeof snap.use_post_message === 'boolean' ? String(snap.use_post_message) : '--';
    const exitModeStr = typeof st.exit_mode === 'number' ? String(st.exit_mode) : '--';
    ui.csLockedText.textContent = `team_id ${teamIdStr} · background_click ${bgClickStr} · win_input_type ${inputTypeStr} · use_post_message ${postMsgStr} · exit_mode ${exitModeStr}`;

    const backups = Array.isArray(st.available_backups) ? st.available_backups : [];
    if (backups.length > 0) {
      const latest = backups[0];
      ui.cfgBackupRow.classList.remove('hidden');
      ui.cfgBackupSummary.textContent = `最近本地备份：共 ${backups.length} 份 · 最新 ${latest.id}${latest.created_at ? ` (${latest.created_at})` : ''}${latest.summary ? ` · ${latest.summary}` : ''}`;
    } else {
      ui.cfgBackupRow.classList.add('hidden');
    }

    syncPresetOptions(st.available_presets);
    updateConfigButtons();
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
      refreshStatus(false);
    }, delay);
  }

  function showView(view) {
    const prevView = activeView;
    activeView = view;
    const mapping = [
      [ui.bootPanel, view === 'boot'],
      [ui.unconfiguredPanel, view === 'unconfigured'],
      [ui.authPanel, view === 'auth'],
      [ui.mainApp, view === 'app'],
    ];
    for (const [panel, visible] of mapping) {
      if (!panel) continue;
      panel.classList.toggle('hidden', !visible);
      if (visible && view !== prevView && view !== 'boot') {
        panel.classList.remove('view-enter');
        void panel.offsetWidth;
        panel.classList.add('view-enter');
      }
    }
    ui.logoutBtn.classList.toggle('hidden', view !== 'app');
    if (view === 'app') {
      ui.footerHint.textContent = '每 5s 刷新（后台暂停） · 容器重启后清空';
      refreshStatus(false);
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

  function isTimeoutError(err) {
    return Boolean(err && err.name === 'AbortError');
  }

  async function checkSession() {
    setBadge('检测中', '', true);
    setBtnBusy(ui.retrySessionBtn, true);
    ui.retrySessionBtn.disabled = true;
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
    } catch (err) {
      setBadge('网络错误', 'bad');
      showView('auth');
      setMsg(
        ui.authMsg,
        isTimeoutError(err) ? '连接超时，请检查网络或稍后重试。' : '无法连接服务端，请稍后重试。',
        'bad'
      );
    } finally {
      setBtnBusy(ui.retrySessionBtn, false);
      ui.retrySessionBtn.disabled = false;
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
      ui.vPending.className = 'meta-item is-pending';
    } else {
      ui.vPending.textContent = '待执行：无';
      ui.vPending.className = 'meta-item';
    }

    // 最近执行回执
    const cr = data.last_command_result;
    if (cr && typeof cr === 'object' && typeof cr.action === 'string') {
      const label = ACTION_LABELS[cr.action] || cr.action;
      const failed = cr.ok === false;
      const flag = failed ? '失败' : '完成';
      const atStr = cr.at ? `[${cr.at}] ` : '';
      const msgStr = cr.message ? ` — ${cr.message}` : '';
      ui.vCmdResult.textContent = `最近回执：${atStr}${label}（${flag}）${msgStr}`;
      ui.vCmdResult.className = `meta-item meta-result ${failed ? 'is-bad' : 'is-ok'}`;
    } else {
      ui.vCmdResult.textContent = '最近回执：--';
      ui.vCmdResult.className = 'meta-item meta-result';
    }

    const st = data.status;
    renderConfigStatus(data, st);
    if (!st || !data.last_report_at) {
      setBadge('等待上报', 'warn');
      ui.lastSeen.textContent = '尚未收到上报';
      setRouteNode(ui.routeNodeAgent, ui.routeSubAgent, 'warn', '待报');
      setRouteNode(ui.routeNodeGame, ui.routeSubGame, 'idle', '--');
      setRouteNode(ui.routeNodeAalc, ui.routeSubAalc, 'idle', '--');
      setRouteNode(ui.routeNodeMirror, ui.routeSubMirror, 'idle', '--');
      setRouteLink(ui.routeLink1, 'idle');
      setRouteLink(ui.routeLink2, 'idle');
      setRouteLink(ui.routeLink3, 'idle');
      ui.autoRescueDesc.textContent = currentAutoRescue
        ? '已设开启，等待电脑端代理下一次上报时同步。'
        : '关闭中。仅当日志长时间无更新且 AALC 存活时由电脑端执行重救，带冷却时间与连续次数熔断；容器重启后自动重置为关。';
      return;
    }

    const reportAge = Math.max(0, now - data.last_report_at);
    const agentOffline = reportAge > 45;
    ui.lastSeen.textContent = `${Math.round(reportAge)}s 前上报`;

    if (agentOffline) {
      setBadge('电脑离线', 'bad');
    } else if (st.stalled) {
      setBadge('疑似卡死', 'bad');
    } else if (st.aalc_running) {
      setBadge('运行中', 'ok');
    } else {
      setBadge('待机中', 'warn');
    }

    const modeShort = st.hard_mirror ? '困难' : '普通';
    setRouteNode(ui.routeNodeAgent, ui.routeSubAgent, agentOffline ? 'bad' : 'ok', agentOffline ? '离线' : '在线');
    setRouteNode(
      ui.routeNodeGame,
      ui.routeSubGame,
      agentOffline ? 'idle' : (st.game_running ? 'ok' : 'warn'),
      agentOffline ? '--' : (st.game_running ? '在线' : '未开')
    );
    setRouteNode(
      ui.routeNodeAalc,
      ui.routeSubAalc,
      agentOffline ? 'idle' : (st.stalled ? 'bad' : (st.aalc_running ? 'ok' : 'warn')),
      agentOffline ? '--' : (st.stalled ? '卡死' : (st.aalc_running ? '运行' : '待机'))
    );
    setRouteNode(
      ui.routeNodeMirror,
      ui.routeSubMirror,
      agentOffline ? 'idle' : (st.stalled ? 'bad' : (st.aalc_running && st.game_running ? 'ok' : 'warn')),
      agentOffline ? modeShort : (st.stalled ? `${modeShort}·卡` : modeShort)
    );
    setRouteLink(ui.routeLink1, agentOffline ? 'bad' : (st.game_running ? 'ok' : 'warn'));
    setRouteLink(
      ui.routeLink2,
      agentOffline ? 'idle' : (st.stalled ? 'bad' : (st.game_running && st.aalc_running ? 'ok' : 'idle'))
    );
    setRouteLink(
      ui.routeLink3,
      agentOffline ? 'idle' : (st.stalled ? 'bad' : (st.game_running && st.aalc_running ? 'ok' : 'idle'))
    );

    const aalcState = st.aalc_running ? 'ok' : 'warn';
    ui.vAalc.textContent = st.aalc_running ? '运行中' : '未运行';
    ui.vAalc.className = `stat-v ${aalcState}`;
    setStatState(ui.statAalc, aalcState);

    const gameState = st.game_running ? 'ok' : 'warn';
    ui.vGame.textContent = st.game_running ? '运行中' : '未运行';
    ui.vGame.className = `stat-v ${gameState}`;
    setStatState(ui.statGame, gameState);

    const done = st.hard_mirror ? st.hard_count : st.normal_count;
    const target = st.target_count;
    ui.vCount.textContent = `${typeof done === 'number' ? done : '--'} / ${typeof target === 'number' ? target : '--'}`;
    if (typeof done === 'number' && typeof target === 'number' && target > 0) {
      ui.vProgress.max = target;
      ui.vProgress.value = Math.min(target, Math.max(0, done));
      ui.vProgress.classList.remove('hidden');
    } else {
      ui.vProgress.classList.add('hidden');
    }

    ui.vAvg.textContent = typeof st.avg_sec === 'number' && st.avg_sec > 0 ? fmtDur(st.avg_sec) : '--';

    ui.vLogAge.textContent = typeof st.log_age_sec === 'number' && st.log_age_sec >= 0 ? fmtDur(st.log_age_sec) : '--';
    ui.vLogAge.className = `stat-v ${st.stalled ? 'bad' : ''}`;
    setStatState(ui.statLogAge, st.stalled ? 'bad' : '');
    const logTimeText = st.log_updated_at ? `更新于 ${st.log_updated_at}` : '无时间戳';
    ui.vLogTime.textContent = logTimeText;
    ui.vLogTime.title = st.log_updated_at ? logTimeText : '';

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

    renderLogLines(st.log_tail);
  }

  async function refreshStatus(manual = false) {
    if (statusInFlight || activeView !== 'app') return;
    statusInFlight = true;
    if (manual) {
      setBtnBusy(ui.refreshBtn, true);
      ui.refreshBtn.disabled = true;
    }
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
        if (manual) {
          flashBtnConfirm(ui.refreshBtn, '已刷新');
        }
      }
    } catch {
      setBadge('网络错误', 'bad');
    } finally {
      statusInFlight = false;
      if (manual) {
        setBtnBusy(ui.refreshBtn, false);
        ui.refreshBtn.disabled = false;
      }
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
    const triggerBtn = cmdButtonByAction.get(action) || null;
    setCmdButtonsDisabled(true);
    setBtnBusy(triggerBtn, true);
    closeCollapsible(ui.confirmBar);
    pendingConfirmAction = null;
    pendingConfirmTrigger = null;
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
      const seqNum = data.command && Number.isInteger(data.command.seq) ? data.command.seq : null;
      const seq = seqNum !== null ? ` #${seqNum}` : '';
      const replaced = data.replaced_action
        ? `（已覆盖上一条待执行：${ACTION_LABELS[data.replaced_action] || data.replaced_action}）`
        : '';
      setMsg(ui.cmdMsg, `已排队「${label}」${seq}${replaced}，等待电脑代理下轮拉取。`, 'ok');
      flashBtnConfirm(triggerBtn, seqNum !== null ? `已排队 #${seqNum}` : '已排队');
      if (action === 'screenshot') {
        awaitingShotBaseline = latestShotAt;
        setMsg(ui.shotMsg, '已请求新截图，电脑上传完成后将自动显示。', '');
      }
      schedulePoll(1200);
    } catch (err) {
      setMsg(
        ui.cmdMsg,
        isTimeoutError(err) ? '请求超时，请检查网络或服务状态。' : '请求失败，请检查网络连接。',
        'bad'
      );
    } finally {
      commandInFlight = false;
      setBtnBusy(triggerBtn, false);
      setCmdButtonsDisabled(false);
    }
  }

  async function setAutoRescue(enabled) {
    if (configInFlight) return;
    configInFlight = true;
    ui.autoRescueSwitch.disabled = true;
    closeCollapsible(ui.autoRescueConfirm);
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
      flashBtnConfirm(ui.autoRescueSwitch);
      setMsg(ui.autoRescueMsg, `已设为${currentAutoRescue ? '开启' : '关闭'}，等待电脑代理同步。`, 'ok');
      schedulePoll(1200);
    } catch (err) {
      setMsg(
        ui.autoRescueMsg,
        isTimeoutError(err) ? '请求超时，请检查网络。' : '请求失败，请检查网络。',
        'bad'
      );
    } finally {
      configInFlight = false;
      ui.autoRescueSwitch.disabled = false;
    }
  }

  async function loadScreenshot() {
    if (shotInFlight) return;
    shotInFlight = true;
    cancelShotCollapse();
    ui.loadShotBtn.disabled = true;
    setBtnBusy(ui.loadShotBtn, true);
    ui.shotWrap.classList.add('is-loading');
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
      img.decoding = 'async';
      img.addEventListener('load', () => {
        img.classList.add('is-loaded');
      }, { once: true });
      img.src = url;
      ui.shotWrap.replaceChildren(img);
      ui.clearShotBtn.classList.remove('hidden');
      flashBtnConfirm(ui.loadShotBtn, '已加载');
      setMsg(ui.shotMsg, `已加载（${fmtClock(latestShotAt)} · ${fmtKB(blob.size)}）`, 'ok');
    } catch (err) {
      setMsg(
        ui.shotMsg,
        isTimeoutError(err) ? '截图下载超时，请重试。' : '截图加载失败，请重试。',
        'bad'
      );
    } finally {
      shotInFlight = false;
      setBtnBusy(ui.loadShotBtn, false);
      ui.shotWrap.classList.remove('is-loading');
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
    setBtnBusy(ui.loginBtn, true);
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
    } catch (err) {
      setMsg(
        ui.authMsg,
        isTimeoutError(err) ? '验证请求超时，请检查网络。' : '无法连接服务端，请检查网络。',
        'bad'
      );
    } finally {
      setBtnBusy(ui.loginBtn, false);
      ui.loginBtn.disabled = false;
    }
  }

  function fmtElapsed(sec) {
    const whole = Math.max(0, Math.floor(sec));
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = whole % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (h > 0) return `${pad(h)}:${pad(m)}:${pad(s)}`;
    return `${pad(m)}:${pad(s)}`;
  }

  function getServerNowSec() {
    return Date.now() / 1000 + streamServerOffsetSec;
  }

  function isStreamInFullscreen() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement || null;
    return fsEl === ui.streamContainer;
  }

  function updateFsButtonUi() {
    const inFs = isStreamInFullscreen();
    ui.streamFsIconEnter.classList.toggle('hidden', inFs);
    ui.streamFsIconExit.classList.toggle('hidden', !inFs);
    ui.streamFsLabel.textContent = inFs ? '退出全屏' : '全屏';
  }

  function revokeStreamBlobs() {
    if (streamPendingRevokeUrl) {
      URL.revokeObjectURL(streamPendingRevokeUrl);
      streamPendingRevokeUrl = null;
    }
    if (streamBlobUrl) {
      URL.revokeObjectURL(streamBlobUrl);
      streamBlobUrl = null;
    }
  }

  function clearStreamTimers() {
    if (streamTimer !== null) {
      clearTimeout(streamTimer);
      streamTimer = null;
    }
    if (streamTickTimer !== null) {
      clearInterval(streamTickTimer);
      streamTickTimer = null;
    }
    if (streamKeepaliveTimer !== null) {
      clearInterval(streamKeepaliveTimer);
      streamKeepaliveTimer = null;
    }
    if (streamFetchCtrl !== null) {
      streamFetchCtrl.abort();
      streamFetchCtrl = null;
    }
  }

  function sendStreamStopBeacon() {
    try {
      fetch('./api/stream/control', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-AALC-UI': '1',
        },
        credentials: 'same-origin',
        cache: 'no-store',
        keepalive: true,
        body: JSON.stringify({ action: 'stop' }),
      }).catch(() => {});
    } catch {
      // ignore network/unload errors
    }
  }

  function stopStreamLocal(msgText = '', msgLevel = '', exitFs = false) {
    streamGeneration += 1;
    streamPlaying = false;
    streamStarting = false;
    clearStreamTimers();

    ui.streamImg.removeAttribute('src');
    ui.streamImg.classList.add('hidden');
    revokeStreamBlobs();

    streamSeq = 0;
    streamExpiresAtSec = 0;
    streamFrameAtSec = 0;
    streamStartedAtMs = 0;
    streamFullscreen = false;
    streamConsecErrors = 0;
    streamHasFirstFrame = false;
    streamTrafficWarned = false;

    ui.streamPlaceholder.classList.remove('hidden');
    ui.streamOverlay.classList.add('hidden');
    ui.streamOverlayText.textContent = '等待画面推流…';
    ui.streamPlayBtn.classList.remove('hidden');
    ui.streamPlayBtn.disabled = false;
    setBtnBusy(ui.streamPlayBtn, false);
    ui.streamBigPlayBtn.disabled = false;
    ui.streamStopBtn.classList.add('hidden');
    ui.streamStateMeta.textContent = '待机 · 零流量';
    ui.streamCountdown.textContent = '待机';
    ui.streamCountdown.className = 'stream-pill';
    ui.streamElapsed.textContent = '已播 00:00';
    ui.streamFrameAge.textContent = '帧龄 --';
    ui.streamFrameAge.className = 'stream-pill';

    if (exitFs && isStreamInFullscreen()) {
      const exitFn = document.exitFullscreen || document.webkitExitFullscreen;
      if (typeof exitFn === 'function') {
        try {
          const p = exitFn.call(document);
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch {
          // ignore
        }
      }
    }
    updateFsButtonUi();
    if (msgText) {
      setMsg(ui.streamMsg, msgText, msgLevel);
    }
  }

  function stopStream(msgText = '已停止播放，画面缓存已清除。', msgLevel = '') {
    const shouldNotify = streamPlaying || streamStarting;
    stopStreamLocal(msgText, msgLevel, true);
    if (shouldNotify) {
      sendStreamStopBeacon();
    }
  }

  function syncServerClock(data) {
    if (data && typeof data.server_time === 'number' && Number.isFinite(data.server_time)) {
      streamServerOffsetSec = data.server_time - Date.now() / 1000;
    }
  }

  function updateStreamHud() {
    if (!streamPlaying) return;
    const elapsedSec = Math.max(0, Math.floor((Date.now() - streamStartedAtMs) / 1000));
    ui.streamElapsed.textContent = `已播 ${fmtElapsed(elapsedSec)}`;

    if (streamFullscreen) {
      ui.streamStateMeta.textContent = '全屏持续播放';
      ui.streamCountdown.textContent = '全屏持续播放';
      ui.streamCountdown.className = 'stream-pill is-ok';
      if (elapsedSec >= STREAM_TRAFFIC_WARN_SEC && !streamTrafficWarned) {
        streamTrafficWarned = true;
        setMsg(ui.streamMsg, `全屏已持续播放 ${fmtElapsed(elapsedSec)}，流量随时间线性增长，不用时请及时停止。`, 'warn');
      }
    } else {
      const rem = Math.max(0, Math.ceil(streamExpiresAtSec - getServerNowSec()));
      ui.streamStateMeta.textContent = streamHasFirstFrame ? `直播中 · ${rem}s` : `等待推流 · ${rem}s`;
      ui.streamCountdown.textContent = `剩余 ${rem}s`;
      ui.streamCountdown.className = rem <= 15 ? 'stream-pill is-warn' : 'stream-pill';
      if (rem <= 0) {
        stopStream('已达定时上限，画面流已自动停止。', 'warn');
        return;
      }
    }

    if (!streamHasFirstFrame || streamFrameAtSec <= 0) {
      ui.streamFrameAge.textContent = '等待代理推流…';
      ui.streamFrameAge.className = 'stream-pill';
      if (elapsedSec >= 8) {
        ui.streamOverlayText.textContent = '等待代理推流…（请确认电脑端代理运行中且已开启 enable_stream）';
      } else {
        ui.streamOverlayText.textContent = '等待画面推流…';
      }
    } else {
      const age = Math.max(0, getServerNowSec() - streamFrameAtSec);
      if (age >= STREAM_FRAME_STALE_SEC) {
        ui.streamFrameAge.textContent = `帧龄 ${age.toFixed(1)}s · 代理可能离线`;
        ui.streamFrameAge.className = 'stream-pill is-warn';
      } else {
        ui.streamFrameAge.textContent = `帧龄 ${age.toFixed(1)}s`;
        ui.streamFrameAge.className = 'stream-pill is-ok';
      }
    }
  }

  async function sendStreamKeepalive(fullscreen) {
    if (!streamPlaying) return;
    const gen = streamGeneration;
    try {
      const res = await apiFetch('./api/stream/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'keepalive', fullscreen: Boolean(fullscreen) }),
      });
      if (!streamPlaying || gen !== streamGeneration) return;
      if (res.status === 401) {
        stopStreamLocal('', '', true);
        resetDashboardData();
        showView('auth');
        setMsg(ui.authMsg, '登录已过期，请重新输入口令。', 'warn');
        return;
      }
      if (res.status === 404) {
        stopStreamLocal('画面流已自动停止（到期或连接中断）。', 'warn', true);
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      if (!streamPlaying || gen !== streamGeneration) return;
      syncServerClock(data);
      if (data && data.active === false) {
        stopStreamLocal('画面流已自动停止。', 'warn', true);
        return;
      }
      if (data && typeof data.expires_at === 'number' && data.expires_at > 0) {
        streamExpiresAtSec = data.expires_at;
      }
      updateStreamHud();
    } catch {
      // 网络短暂抖动时忽略，下个 30s 周期继续续命
    }
  }

  function enterStreamFullscreenMode() {
    if (!streamPlaying) return;
    const alreadyActive = streamFullscreen && streamKeepaliveTimer !== null;
    streamFullscreen = true;
    streamTrafficWarned = false;
    updateFsButtonUi();
    updateStreamHud();
    if (alreadyActive) return;
    if (streamKeepaliveTimer !== null) {
      clearInterval(streamKeepaliveTimer);
    }
    sendStreamKeepalive(true);
    streamKeepaliveTimer = setInterval(() => {
      if (streamPlaying && streamFullscreen && !document.hidden) {
        sendStreamKeepalive(true);
      }
    }, STREAM_KEEPALIVE_INTERVAL_MS);
    setMsg(ui.streamMsg, '已进入全屏持续播放（退出全屏恢复 120s 倒计时）。', 'ok');
  }

  function handleStreamFullscreenChange() {
    const inFs = isStreamInFullscreen();
    updateFsButtonUi();
    if (inFs) {
      if (streamPlaying) {
        enterStreamFullscreenMode();
      }
      return;
    }
    if (streamKeepaliveTimer !== null) {
      clearInterval(streamKeepaliveTimer);
      streamKeepaliveTimer = null;
    }
    if (streamFullscreen && streamPlaying) {
      streamFullscreen = false;
      sendStreamKeepalive(false);
      updateStreamHud();
      setMsg(ui.streamMsg, '已退出全屏，已恢复 120s 自动停止倒计时。', '');
    } else {
      streamFullscreen = false;
    }
  }

  function requestStreamFullscreen() {
    const reqFn = ui.streamContainer.requestFullscreen || ui.streamContainer.webkitRequestFullscreen;
    if (typeof reqFn !== 'function') {
      setMsg(ui.streamMsg, '当前浏览器不支持播放器全屏，已保持普通定时播放。', 'warn');
      return;
    }
    try {
      const result = reqFn.call(ui.streamContainer);
      if (result && typeof result.catch === 'function') {
        result.catch(() => {
          setMsg(ui.streamMsg, '无法进入全屏（可能受浏览器限制），已保持普通定时播放。', 'warn');
        });
      }
    } catch {
      setMsg(ui.streamMsg, '无法进入全屏（可能受浏览器限制），已保持普通定时播放。', 'warn');
    }
  }

  function exitStreamFullscreen() {
    const exitFn = document.exitFullscreen || document.webkitExitFullscreen;
    if (typeof exitFn !== 'function') return;
    try {
      const result = exitFn.call(document);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {
      // ignore
    }
  }

  function scheduleNextFrame(delayMs, gen) {
    if (streamTimer !== null) {
      clearTimeout(streamTimer);
      streamTimer = null;
    }
    if (!streamPlaying || gen !== streamGeneration || document.hidden) return;
    streamTimer = setTimeout(() => {
      streamTimer = null;
      pollNextFrame(gen);
    }, delayMs);
  }

  function applyStreamHeaders(headers) {
    const seqRaw = headers.get('X-Stream-Seq');
    if (seqRaw !== null && /^\d+$/.test(seqRaw.trim())) {
      const parsedSeq = Number(seqRaw.trim());
      if (Number.isSafeInteger(parsedSeq) && parsedSeq >= 0) {
        streamSeq = parsedSeq;
      }
    }
    const expRaw = headers.get('X-Stream-Expires-At');
    if (expRaw !== null) {
      const parsedExp = Number(expRaw.trim());
      if (Number.isFinite(parsedExp) && parsedExp > 0) {
        streamExpiresAtSec = parsedExp;
      }
    }
    const frameAtRaw = headers.get('X-Stream-Frame-At');
    if (frameAtRaw !== null) {
      const parsedAt = Number(frameAtRaw.trim());
      if (Number.isFinite(parsedAt) && parsedAt > 0) {
        streamFrameAtSec = parsedAt;
      }
    }
  }

  async function pollNextFrame(gen) {
    if (!streamPlaying || gen !== streamGeneration || document.hidden) return;
    const ctrl = new AbortController();
    streamFetchCtrl = ctrl;
    const timeoutId = setTimeout(() => ctrl.abort(), STREAM_FETCH_TIMEOUT_MS);

    try {
      const res = await fetch(`./api/stream/frame?since=${encodeURIComponent(String(streamSeq))}`, {
        method: 'GET',
        headers: { 'X-AALC-UI': '1' },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: ctrl.signal,
      });
      if (!streamPlaying || gen !== streamGeneration) return;

      if (res.status === 401) {
        stopStreamLocal('', '', true);
        resetDashboardData();
        showView('auth');
        setMsg(ui.authMsg, '登录已过期，请重新输入口令。', 'warn');
        return;
      }
      if (res.status === 404) {
        stopStreamLocal('画面流已自动停止（到期或连接中断）。', 'warn', true);
        return;
      }
      if (res.status === 429) {
        streamConsecErrors += 1;
        if (streamConsecErrors >= STREAM_MAX_CONSEC_ERRORS) {
          stopStream('拉帧被限流且连续重试失败，已自动停止。', 'bad');
          return;
        }
        const retrySec = Number(res.headers.get('Retry-After') || '2');
        const waitMs = Math.max(1500, Math.min(5000, Number.isFinite(retrySec) ? retrySec * 1000 : 2000));
        setMsg(ui.streamMsg, '拉帧频率受限，稍后自动重试…', 'warn');
        scheduleNextFrame(waitMs, gen);
        return;
      }
      if (res.status === 204) {
        applyStreamHeaders(res.headers);
        streamConsecErrors = 0;
        if (!streamHasFirstFrame) {
          ui.streamOverlay.classList.remove('hidden');
        }
        updateStreamHud();
        scheduleNextFrame(STREAM_POLL_MS, gen);
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP_${res.status}`);
      }
      const ctype = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (ctype !== 'image/jpeg') {
        throw new Error('INVALID_CONTENT_TYPE');
      }

      const blob = await res.blob();
      if (!streamPlaying || gen !== streamGeneration) return;

      applyStreamHeaders(res.headers);
      streamConsecErrors = 0;
      const hadErrorMsg = ui.streamMsg.classList.contains('warn') && ui.streamMsg.textContent.startsWith('拉帧重试');
      if (hadErrorMsg) setMsg(ui.streamMsg, '');

      const nextUrl = URL.createObjectURL(blob);
      const oldUrl = streamBlobUrl;
      if (streamPendingRevokeUrl) {
        URL.revokeObjectURL(streamPendingRevokeUrl);
        streamPendingRevokeUrl = null;
      }
      streamPendingRevokeUrl = oldUrl;
      streamBlobUrl = nextUrl;

      const onDone = () => {
        if (oldUrl && streamPendingRevokeUrl === oldUrl) {
          URL.revokeObjectURL(oldUrl);
          streamPendingRevokeUrl = null;
        }
      };
      // 用 onload/onerror 赋值而非 addEventListener，避免全屏长播时监听器逐帧累积
      ui.streamImg.onload = onDone;
      ui.streamImg.onerror = onDone;
      ui.streamImg.src = nextUrl;
      ui.streamImg.classList.remove('hidden');
      ui.streamPlaceholder.classList.add('hidden');
      ui.streamOverlay.classList.add('hidden');
      streamHasFirstFrame = true;

      updateStreamHud();
      scheduleNextFrame(STREAM_POLL_MS, gen);
    } catch (err) {
      if (!streamPlaying || gen !== streamGeneration) return;
      streamConsecErrors += 1;
      if (streamConsecErrors >= STREAM_MAX_CONSEC_ERRORS) {
        stopStream('连续拉帧失败，已自动停止播放。', 'bad');
        return;
      }
      const backoff = Math.min(4000, STREAM_POLL_MS * (2 ** (streamConsecErrors - 1)));
      setMsg(ui.streamMsg, `拉帧重试中（${streamConsecErrors}/${STREAM_MAX_CONSEC_ERRORS}）…`, 'warn');
      scheduleNextFrame(backoff, gen);
    } finally {
      clearTimeout(timeoutId);
      if (streamFetchCtrl === ctrl) {
        streamFetchCtrl = null;
      }
    }
  }

  async function startStream() {
    if (streamPlaying || streamStarting) return;
    const gen = ++streamGeneration;
    streamStarting = true;
    ui.streamPlayBtn.disabled = true;
    ui.streamBigPlayBtn.disabled = true;
    setBtnBusy(ui.streamPlayBtn, true);
    ui.streamStateMeta.textContent = '正在启动…';
    setMsg(ui.streamMsg, '正在开启实时画面…');

    try {
      const res = await apiFetch('./api/stream/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start' }),
      });
      if (gen !== streamGeneration) return;
      if (res.status === 503) {
        stopStreamLocal('', '', true);
        showView('unconfigured');
        return;
      }
      if (res.status === 401) {
        stopStreamLocal('', '', true);
        resetDashboardData();
        showView('auth');
        setMsg(ui.authMsg, '登录已过期，请重新输入口令。', 'warn');
        return;
      }
      if (res.status === 429) {
        stopStreamLocal('操作过于频繁，请稍后再试。', 'warn', true);
        return;
      }
      const data = await res.json();
      if (gen !== streamGeneration) return;
      if (!res.ok || !data.ok) {
        stopStreamLocal(`启动失败：${data.error || '未知错误'}`, 'bad', true);
        return;
      }

      syncServerClock(data);
      streamStarting = false;
      streamPlaying = true;
      streamStartedAtMs = Date.now();
      streamExpiresAtSec = typeof data.expires_at === 'number' && data.expires_at > 0
        ? data.expires_at
        : getServerNowSec() + 120;
      streamSeq = 0;
      streamFrameAtSec = 0;
      streamHasFirstFrame = false;
      streamConsecErrors = 0;
      streamTrafficWarned = false;

      ui.streamPlaceholder.classList.add('hidden');
      ui.streamOverlayText.textContent = '等待画面推流…';
      ui.streamOverlay.classList.remove('hidden');
      ui.streamPlayBtn.classList.add('hidden');
      ui.streamPlayBtn.disabled = false;
      setBtnBusy(ui.streamPlayBtn, false);
      ui.streamBigPlayBtn.disabled = false;
      ui.streamStopBtn.classList.remove('hidden');

      setMsg(ui.streamMsg, '已开启实时流，等待电脑端代理推送画面（≤ 2s 启动）。');

      if (isStreamInFullscreen()) {
        enterStreamFullscreenMode();
      } else {
        updateStreamHud();
      }

      if (streamTickTimer !== null) clearInterval(streamTickTimer);
      streamTickTimer = setInterval(updateStreamHud, 500);
      scheduleNextFrame(0, gen);
    } catch (err) {
      if (gen !== streamGeneration) return;
      stopStreamLocal(
        isTimeoutError(err) ? '启动超时，请检查网络后重试。' : '启动失败，请检查网络连接。',
        'bad',
        true
      );
    }
  }

  async function handleLogout() {
    if (streamPlaying || streamStarting) {
      sendStreamStopBeacon();
      stopStreamLocal('', '', true);
    }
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
    refreshStatus(true);
  });

  for (const btn of cmdButtons) {
    btn.addEventListener('click', () => {
      const action = btn.getAttribute('data-action');
      if (!action) return;
      if (HIGH_RISK_ACTIONS[action]) {
        pendingConfirmAction = action;
        pendingConfirmTrigger = btn;
        ui.confirmText.textContent = HIGH_RISK_ACTIONS[action];
        openCollapsible(ui.confirmBar, ui.confirmCancelBtn);
        return;
      }
      executeCommand(action);
    });
  }

  ui.confirmCancelBtn.addEventListener('click', () => {
    const focusBack = pendingConfirmTrigger;
    pendingConfirmAction = null;
    pendingConfirmTrigger = null;
    closeCollapsible(ui.confirmBar, { restoreFocus: focusBack });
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
      openCollapsible(ui.autoRescueConfirm, ui.arCancelBtn);
    }
  });

  ui.arCancelBtn.addEventListener('click', () => {
    closeCollapsible(ui.autoRescueConfirm, { restoreFocus: ui.autoRescueSwitch });
  });

  ui.arConfirmBtn.addEventListener('click', () => {
    setAutoRescue(true);
  });


  // Escape 取消二次确认条并还原焦点（键盘可达性）
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (!ui.confirmBar.classList.contains('hidden')) {
      const focusBack = pendingConfirmTrigger;
      pendingConfirmAction = null;
      pendingConfirmTrigger = null;
      closeCollapsible(ui.confirmBar, { restoreFocus: focusBack });
    } else if (!ui.cfgConfirmBar.classList.contains('hidden')) {
      pendingConfigWritePayload = null;
      ui.cfgConfirmBar.classList.add('hidden');
    } else if (!ui.autoRescueConfirm.classList.contains('hidden')) {
      closeCollapsible(ui.autoRescueConfirm, { restoreFocus: ui.autoRescueSwitch });
    }
  });

  ui.streamBigPlayBtn.addEventListener('click', startStream);
  ui.streamPlayBtn.addEventListener('click', startStream);
  ui.streamStopBtn.addEventListener('click', () => stopStream());
  ui.streamFsBtn.addEventListener('click', () => {
    if (isStreamInFullscreen()) {
      exitStreamFullscreen();
      return;
    }
    // 同步调用 requestFullscreen 以保留浏览器用户手势授权
    requestStreamFullscreen();
    if (!streamPlaying && !streamStarting) {
      startStream();
    }
  });
  document.addEventListener('fullscreenchange', handleStreamFullscreenChange);
  document.addEventListener('webkitfullscreenchange', handleStreamFullscreenChange);
  async function sendApplyConfig(payload, isDryRun) {
    if (cfgRequestInFlight) return;
    cfgRequestInFlight = true;
    ui.cfgConfirmBar.classList.add('hidden');
    pendingConfigWritePayload = null;
    updateConfigButtons();
    setMsg(ui.cfgMsg, isDryRun ? '正在排队预演指令（不写盘不停机）…' : '正在下发配置写入指令…');
    try {
      const res = await apiFetch('./api/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply_config', params: payload }),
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
      const data = await res.json();
      if (res.status === 409) {
        setMsg(ui.cfgMsg, data.message || '上一条指令尚未拉取，请等待回执后再试。', 'warn');
        return;
      }
      if (res.status === 429) {
        setMsg(ui.cfgMsg, '配置指令过于频繁，请稍候再试。', 'warn');
        return;
      }
      if (!res.ok || !data.ok) {
        setMsg(ui.cfgMsg, `下发失败：${data.error || '未知错误'}`, 'bad');
        return;
      }
      const seq = data.command && Number.isInteger(data.command.seq) ? data.command.seq : null;
      awaitingConfigSeq = seq;
      awaitingConfigIsDryRun = isDryRun;
      setMsg(ui.cfgMsg, `已排队${isDryRun ? '预演' : '写入'}指令${seq !== null ? ` #${seq}` : ''}，等待电脑代理执行并回传…`, 'ok');
      schedulePoll(1200);
    } catch {
      setMsg(ui.cfgMsg, '请求失败，请检查网络连接。', 'bad');
    } finally {
      cfgRequestInFlight = false;
      updateConfigButtons();
    }
  }

  function buildConfigFormParams() {
    const presetId = ui.cfgPresetSelect.value;
    const countRaw = ui.cfgMirrorCountInput.value.trim();
    const applyMode = ui.cfgApplyModeSelect.value;
    const params = { apply_mode: applyMode };

    if (presetId) {
      params.preset_id = presetId;
    }
    if (countRaw !== '') {
      if (!/^\d+$/.test(countRaw)) {
        return { ok: false, error: '目标把数必须为 1–50 的整数。' };
      }
      const parsed = Number(countRaw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
        return { ok: false, error: '目标把数超出范围（允许 1–50）。' };
      }
      params.set_mirror_count = parsed;
    }
    if (!params.preset_id && params.set_mirror_count === undefined) {
      return { ok: false, error: '请至少选择一个预设或填写目标把数。' };
    }
    if (applyMode !== 'save_only' && applyMode !== 'stop_apply_start') {
      return { ok: false, error: '写入模式无效。' };
    }
    return { ok: true, params };
  }

  function buildConfirmMessage(params) {
    const warnings = [];
    const presetInfo = params.preset_id
      ? (reportedPresetsMap.get(params.preset_id) || DEFAULT_PRESETS.find((p) => p.id === params.preset_id))
      : null;

    let hitsHard = Boolean(presetInfo && presetInfo.has_hard_mirror_warning);
    let hitsWeekly = Boolean(presetInfo && presetInfo.has_weekly_warning);
    let hitsStarlight = Boolean(presetInfo && presetInfo.has_starlight_warning);

    for (const d of lastPreviewDiff) {
      if (d.key === 'hard_mirror' && String(d.to) === 'true') hitsHard = true;
      if (d.key === 'no_weekly_bonuses' && String(d.to) === 'false') hitsWeekly = true;
      if (String(d.key).endsWith('.use_starlight') && String(d.to) === 'true') hitsStarlight = true;
      if (String(d.key).endsWith('.opening_bonus') && String(d.to).includes('1')) hitsStarlight = true;
    }

    if (hitsHard) warnings.push('将切入困牢模式');
    if (hitsWeekly) warnings.push('可能消耗周常加成');
    if (hitsStarlight) warnings.push('可能消耗星光');
    if (params.apply_mode === 'stop_apply_start') warnings.push('将优雅停机并重启 AALC（可能中断当前这一把）');

    const base = `确认应用到电脑端（hash ${lastPreviewHash}）？`;
    if (warnings.length > 0) {
      return { strong: true, text: `强警告：${warnings.join('、')}。${base}` };
    }
    return { strong: false, text: `${base}将先自动备份原文件。` };
  }

  ui.cfgPresetSelect.addEventListener('change', () => {
    renderSelectedPresetMeta();
    clearConfigPreview();
  });
  ui.cfgMirrorCountInput.addEventListener('input', () => clearConfigPreview());
  ui.cfgApplyModeSelect.addEventListener('change', () => clearConfigPreview());

  ui.cfgDryRunBtn.addEventListener('click', () => {
    const built = buildConfigFormParams();
    if (!built.ok) {
      setMsg(ui.cfgMsg, built.error, 'warn');
      return;
    }
    sendApplyConfig({ ...built.params, dry_run: true }, true);
  });

  ui.cfgApplyBtn.addEventListener('click', () => {
    if (!currentAllowConfigWrite) {
      setMsg(ui.cfgMsg, '电脑端未开启 allow_remote_config_write，禁止写入。', 'warn');
      return;
    }
    const built = buildConfigFormParams();
    if (!built.ok) {
      setMsg(ui.cfgMsg, built.error, 'warn');
      return;
    }
    if (!lastPreviewKey || lastPreviewKey !== getConfigSelectionKey() || !/^[a-f0-9]{16}$/.test(lastPreviewHash)) {
      setMsg(ui.cfgMsg, '请先点击「预演变更」确认差异后再应用。', 'warn');
      return;
    }
    if (currentConfigHash && currentConfigHash !== lastPreviewHash) {
      clearConfigPreview(true);
      setMsg(ui.cfgMsg, '配置快照已更新（hash 变化），请重新预演核对后再应用。', 'warn');
      return;
    }
    const confirmInfo = buildConfirmMessage(built.params);
    pendingConfigWritePayload = {
      ...built.params,
      dry_run: false,
      expected_config_hash: lastPreviewHash,
    };
    ui.cfgConfirmText.textContent = confirmInfo.text;
    ui.cfgConfirmBar.className = confirmInfo.strong ? 'confirm-bar' : 'confirm-bar confirm-soft';
    ui.cfgConfirmBar.classList.remove('hidden');
  });

  ui.cfgConfirmCancelBtn.addEventListener('click', () => {
    pendingConfigWritePayload = null;
    ui.cfgConfirmBar.classList.add('hidden');
  });

  ui.cfgConfirmOkBtn.addEventListener('click', () => {
    if (!pendingConfigWritePayload) return;
    sendApplyConfig(pendingConfigWritePayload, false);
  });

  ui.loadShotBtn.addEventListener('click', loadScreenshot);
  ui.clearShotBtn.addEventListener('click', () => {
    clearShotView('画面已收起。点击「加载最新截图」可随时重新获取。', true);
    setMsg(ui.shotMsg, '');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopPolling();
      if (streamPlaying || streamStarting) {
        sendStreamStopBeacon();
        stopStreamLocal('页面已隐藏，实时画面已自动停止。', '', false);
      }
    } else if (activeView === 'app') {
      refreshStatus(false);
    }
  });

  const handlePageUnload = () => {
    if (streamPlaying || streamStarting) {
      sendStreamStopBeacon();
      stopStreamLocal('', '', false);
    }
    cancelShotCollapse();
    revokeBlobUrl();
  };
  window.addEventListener('pagehide', handlePageUnload);
  window.addEventListener('beforeunload', handlePageUnload);

  checkSession();
})();
