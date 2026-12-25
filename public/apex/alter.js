/* =====================================================================
   APEX HUB — 變幻 (Alter) 传送门跃迁转场
   Hero 立绘漩涡舞台已按用户要求移除（2026-12-25），本文件只保留：
   - [data-portal-jump] 点击触发全屏传送门跃迁，跳到资料区變幻专卡
   - 尊重系统 prefers-reduced-motion（动效开关已随舞台一并移除）
   零外部依赖、零 emoji、零 innerHTML
   ===================================================================== */

(function () {
  "use strict";

  const WARP_DURATION_MS = 440;
  const ARRIVAL_HOLD_MS = 1100; // 对齐设计规范 --dur-confirm

  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

  let warpTimer = 0;
  let arrivalTimer = 0;

  function isReducedMode() {
    return motionQuery.matches;
  }

  function applyBodyFxState() {
    document.body.dataset.fx = isReducedMode() ? "reduced" : "full";
  }

  /* ---------- 传送门跃迁转场（Portal Warp） ---------- */
  function revealAlterTarget(targetId) {
    if (targetId === "alter-card") {
      // 通知 app.js 切回传奇 Tab 并确保變幻专卡可见
      document.dispatchEvent(new CustomEvent("apex:reveal-alter"));
      window.setTimeout(() => {
        const card = document.getElementById("alter-card") || document.getElementById("catalog");
        if (!card) return;
        card.scrollIntoView({ behavior: isReducedMode() ? "auto" : "smooth", block: "center" });
        if (!isReducedMode()) {
          card.classList.remove("is-phase-arrival");
          // 触发一次相位抵达光环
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
      target.scrollIntoView({ behavior: isReducedMode() ? "auto" : "smooth", block: "start" });
    }
  }

  function triggerWarp(targetId) {
    const warpEl = document.getElementById("portal-warp");
    if (!warpEl || isReducedMode()) {
      revealAlterTarget(targetId);
      return;
    }

    warpEl.classList.remove("is-warping");
    void warpEl.offsetWidth;
    warpEl.classList.add("is-warping");

    if (warpTimer) window.clearTimeout(warpTimer);
    // 在漩涡峰值处切到目标区块，体感更顺滑
    window.setTimeout(() => revealAlterTarget(targetId), 150);
    warpTimer = window.setTimeout(() => {
      warpEl.classList.remove("is-warping");
      warpTimer = 0;
    }, WARP_DURATION_MS);
  }

  /* ---------- 启动与事件绑定 ---------- */
  // 委托点击：所有 [data-portal-jump] 按钮/链接触发相位跃迁
  document.addEventListener("click", (ev) => {
    const trigger = ev.target.closest("[data-portal-jump]");
    if (!trigger) return;
    ev.preventDefault();
    const targetId = trigger.dataset.portalJump;
    if (targetId) triggerWarp(targetId);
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
