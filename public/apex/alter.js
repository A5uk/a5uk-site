/* =====================================================================
   APEX HUB — 變幻 (Alter) 虚空裂隙转场
   Hero 立绘漩涡舞台已按用户要求移除（2026-12-25），本文件只保留：
   - [data-portal-jump] 点击：按钮内裂隙缝撕开 + 双幕合拢遮住跳转再撕开
   - 尊重系统 prefers-reduced-motion（动效开关已随舞台一并移除）
   零外部依赖、零 emoji、零 innerHTML
   ===================================================================== */

(function () {
  "use strict";

  const ENTER_MS = 200; // 设计规范 --dur-enter：双幕合拢 / 撕开各一段
  const WARP_DURATION_MS = ENTER_MS * 2;
  const ARRIVAL_HOLD_MS = 1100; // 设计规范 --dur-confirm：到达确认停留

  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

  let warpTimer = 0;
  let arrivalTimer = 0;
  let isWarping = false;

  function isReducedMode() {
    return motionQuery.matches;
  }

  function applyBodyFxState() {
    document.body.dataset.fx = isReducedMode() ? "reduced" : "full";
  }

  /* ---------- 虚空裂隙转场（Rift Tear） ---------- */
  function revealAlterTarget(targetId) {
    if (targetId === "alter-card") {
      // 通知 app.js 切回传奇 Tab 并确保變幻专卡可见
      document.dispatchEvent(new CustomEvent("apex:reveal-alter"));
      window.setTimeout(() => {
        const card = document.getElementById("alter-card") || document.getElementById("catalog");
        if (!card) return;
        card.scrollIntoView({ behavior: "auto", block: "center" });
        if (!isReducedMode()) {
          card.classList.remove("is-phase-arrival");
          // 触发顶边裂隙线到达确认
          void card.offsetWidth;
          card.classList.add("is-phase-arrival");
          if (arrivalTimer) window.clearTimeout(arrivalTimer);
          arrivalTimer = window.setTimeout(() => {
            card.classList.remove("is-phase-arrival");
            arrivalTimer = 0;
          }, ARRIVAL_HOLD_MS);
        }
      }, 60);
      return;
    }

    const target = document.getElementById(targetId);
    if (target) {
      target.scrollIntoView({ behavior: "auto", block: "start" });
    }
  }

  function triggerWarp(targetId, triggerEl) {
    // 按钮内裂隙缝先撕开，反馈落在点击处，不等全屏转场
    if (triggerEl && !isReducedMode()) {
      triggerEl.classList.remove("is-rifting");
      void triggerEl.offsetWidth;
      triggerEl.classList.add("is-rifting");
      window.setTimeout(() => triggerEl.classList.remove("is-rifting"), ENTER_MS);
    }

    const warpEl = document.getElementById("portal-warp");
    if (!warpEl || isReducedMode() || isWarping) {
      if (!isWarping) revealAlterTarget(targetId);
      return;
    }

    isWarping = true;
    warpEl.classList.remove("is-warping");
    void warpEl.offsetWidth;
    warpEl.classList.add("is-warping");

    if (warpTimer) window.clearTimeout(warpTimer);
    // 双幕合拢遮满的瞬间瞬切到目标，撕开时已在新位置
    window.setTimeout(() => revealAlterTarget(targetId), ENTER_MS);
    warpTimer = window.setTimeout(() => {
      warpEl.classList.remove("is-warping");
      warpTimer = 0;
      isWarping = false;
    }, WARP_DURATION_MS);
  }

  /* ---------- 启动与事件绑定 ---------- */
  // 委托点击：所有 [data-portal-jump] 按钮/链接触发相位跃迁
  document.addEventListener("click", (ev) => {
    const trigger = ev.target.closest("[data-portal-jump]");
    if (!trigger) return;
    ev.preventDefault();
    const targetId = trigger.dataset.portalJump;
    if (targetId) triggerWarp(targetId, trigger);
  });

  // 监听系统减少动态效果切换
  if (typeof motionQuery.addEventListener === "function") {
    motionQuery.addEventListener("change", applyBodyFxState);
  }

  // 对外暴露简洁接口（供 app.js 详情弹窗内跃迁按钮调用）
  window.ApexAlterFX = {
    triggerWarp,
    isReduced: isReducedMode
  };

  applyBodyFxState();
})();
