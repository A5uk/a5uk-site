/* =====================================================================
   APEX HUB — 变幻 (Alter) 虚空传送门漩涡 / 相位跃迁 / 性能降级控制
   约束遵循设计规范与炫技清单：
   - 零外部依赖、零 emoji、零 innerHTML、零 .style DOM 操作
   - 单一 Canvas 2D rAF 循环（无 shadowBlur），后台与离屏自动暂停
   - DPR 上限 1.5（移动端 1.25），移动端自动削减粒子与曲线复杂度
   - 完整尊重 prefers-reduced-motion 并支持手动降级开关
   ===================================================================== */

(function () {
  "use strict";

  const FX_STORAGE_KEY = "apex_hub_alter_fx_v1";
  const WARP_DURATION_MS = 440;
  const ARRIVAL_HOLD_MS = 1100; // 对齐设计规范 --dur-confirm

  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const finePointerQuery = window.matchMedia("(hover: hover) and (pointer: fine)");
  const mobileQuery = window.matchMedia("(max-width: 680px)");

  let userReduced = loadFxPref();
  let isTabVisible = document.visibilityState !== "hidden";
  let isVortexVisible = true;
  let rafId = 0;
  let lastFrameMs = 0;
  let simTime = 0;
  let warpTimer = 0;
  let arrivalTimer = 0;

  // 指针轻微牵引目标（仅桌面精确指针）
  const pointer = { active: false, tx: 0, ty: 0, x: 0, y: 0 };

  function loadFxPref() {
    try {
      return window.localStorage.getItem(FX_STORAGE_KEY) === "reduced";
    } catch {
      return false;
    }
  }

  function saveFxPref(reduced) {
    try {
      if (reduced) {
        window.localStorage.setItem(FX_STORAGE_KEY, "reduced");
      } else {
        window.localStorage.removeItem(FX_STORAGE_KEY);
      }
    } catch {
      // 隐私模式忽略
    }
  }

  function isReducedMode() {
    return motionQuery.matches || userReduced;
  }

  function applyBodyFxState() {
    const reduced = isReducedMode();
    document.body.dataset.fx = reduced ? "reduced" : "full";
    const toggleBtn = document.getElementById("fx-toggle-btn");
    const toggleLabel = document.getElementById("fx-toggle-label");
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-pressed", String(reduced));
      toggleBtn.disabled = motionQuery.matches;
      toggleBtn.title = motionQuery.matches
        ? "系统已开启「减少动态效果」，已自动降级"
        : "切换虚空传送门漩涡与转场动效";
    }
    if (toggleLabel) {
      if (motionQuery.matches) {
        toggleLabel.textContent = "系统降级";
      } else {
        toggleLabel.textContent = reduced ? "动效降级" : "完整动效";
      }
    }
  }

  /* ---------- 虚空传送门漩涡 Canvas 2D 引擎 ---------- */
  function createVortexEngine(canvas, stageEl) {
    if (!canvas || typeof canvas.getContext !== "function") return null;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    let cssW = 520;
    let cssH = 520;
    let dpr = 1;
    let isMobile = mobileQuery.matches;

    // 预分配粒子池与裂隙射线，避免每帧分配对象
    const MAX_PARTICLES = 42;
    const particles = [];
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      const seed = (i * 0.61803398875) % 1;
      const hueType = i % 5 === 0 ? "magenta" : i % 2 === 0 ? "cyan" : "violet";
      particles.push({
        angle: (Math.PI * 2 * i) / MAX_PARTICLES + seed * 0.5,
        radius: 0.2 + (seed * 0.72),
        speed: 0.34 + ((i * 7) % 11) * 0.042,
        drift: 0.018 + (seed * 0.025),
        size: 1.15 + ((i * 3) % 5) * 0.42,
        alpha: 0.4 + ((i * 13) % 7) * 0.08,
        hueType
      });
    }

    // 静态随机化晶体裂隙角度
    const cracks = [
      { a: -2.45, len: 0.96, bend: 0.12, type: "violet" },
      { a: -1.62, len: 0.88, bend: -0.09, type: "cyan" },
      { a: -0.58, len: 0.94, bend: 0.14, type: "cyan" },
      { a: 0.24, len: 0.92, bend: -0.11, type: "magenta" },
      { a: 1.05, len: 0.86, bend: 0.1, type: "violet" },
      { a: 2.12, len: 0.95, bend: -0.13, type: "violet" },
      { a: 2.86, len: 0.84, bend: 0.08, type: "cyan" }
    ];

    function colorFor(type, alpha) {
      if (type === "cyan") return `rgba(45, 226, 230, ${alpha})`;
      if (type === "magenta") return `rgba(228, 72, 160, ${alpha})`;
      return `rgba(155, 92, 255, ${alpha})`;
    }

    function resize() {
      isMobile = mobileQuery.matches;
      const rect = canvas.getBoundingClientRect();
      cssW = Math.max(200, Math.round(rect.width || 520));
      cssH = Math.max(200, Math.round(rect.height || 520));
      const cap = isMobile ? 1.25 : 1.5;
      dpr = Math.min(window.devicePixelRatio || 1, cap);
      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function drawFrame(t) {
      // 平滑指针牵引（最多偏移 ±16px）
      pointer.x += (pointer.tx - pointer.x) * 0.08;
      pointer.y += (pointer.ty - pointer.y) * 0.08;

      const cx = cssW * 0.5 + pointer.x;
      const cy = cssH * 0.52 + pointer.y;
      const baseR = Math.min(cssW, cssH) * 0.44;

      ctx.clearRect(0, 0, cssW, cssH);

      // 1. 外围虚空星云暗紫/青晕（双层同心渐变替代 shadowBlur）
      const outerGlow = ctx.createRadialGradient(cx, cy, baseR * 0.06, cx, cy, baseR * 1.12);
      outerGlow.addColorStop(0, "rgba(18, 8, 34, 0.96)");
      outerGlow.addColorStop(0.28, "rgba(104, 48, 214, 0.52)");
      outerGlow.addColorStop(0.55, "rgba(32, 178, 194, 0.24)");
      outerGlow.addColorStop(0.8, "rgba(139, 92, 246, 0.08)");
      outerGlow.addColorStop(1, "rgba(11, 12, 14, 0)");
      ctx.fillStyle = outerGlow;
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * 1.12, 0, Math.PI * 2);
      ctx.fill();

      // 2. 晶体裂隙放射光刃（移动端少画一半）
      const crackCount = isMobile ? 4 : cracks.length;
      ctx.lineCap = "butt";
      for (let i = 0; i < crackCount; i += 1) {
        const c = cracks[i];
        const pulse = 0.28 + 0.16 * Math.sin(t * 1.5 + i * 1.7);
        const angle = c.a + Math.sin(t * 0.35 + i) * 0.03;
        const rStart = baseR * 0.36;
        const rMid = baseR * (c.len * 0.72);
        const rEnd = baseR * (c.len * (0.98 + 0.04 * Math.sin(t * 2 + i)));

        ctx.strokeStyle = colorFor(c.type, pulse.toFixed(3));
        ctx.lineWidth = i % 2 === 0 ? 1.5 : 1.0;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(angle) * rStart, cy + Math.sin(angle) * rStart);
        ctx.lineTo(cx + Math.cos(angle + c.bend) * rMid, cy + Math.sin(angle + c.bend) * rMid);
        ctx.lineTo(cx + Math.cos(angle - c.bend * 0.45) * rEnd, cy + Math.sin(angle - c.bend * 0.45) * rEnd);
        ctx.stroke();
      }

      // 3. 对数螺旋漩涡能量臂
      const armCount = isMobile ? 3 : 5;
      const steps = isMobile ? 22 : 34;
      for (let a = 0; a < armCount; a += 1) {
        const armBase = (Math.PI * 2 * a) / armCount - t * 0.52;
        const type = a % 3 === 0 ? "cyan" : a % 3 === 1 ? "violet" : "magenta";
        ctx.strokeStyle = colorFor(type, a % 3 === 2 ? 0.36 : 0.62);
        ctx.lineWidth = a % 2 === 0 ? 2.2 : 1.45;
        ctx.beginPath();
        for (let s = 0; s <= steps; s += 1) {
          const p = s / steps;
          const r = baseR * (0.14 + p * 0.78);
          const theta = armBase + p * 2.45 + Math.sin(t * 1.1 + p * 4 + a) * 0.06;
          const px = cx + Math.cos(theta) * r;
          const py = cy + Math.sin(theta) * r;
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // 4. 断裂能量弧环（反向旋动）
      const rings = isMobile
        ? [
            { r: 0.76, w: 1.6, segs: 3, speed: 0.28, color: "rgba(45, 226, 230, 0.48)" },
            { r: 0.56, w: 2.0, segs: 4, speed: -0.46, color: "rgba(155, 92, 255, 0.55)" }
          ]
        : [
            { r: 0.88, w: 1.2, segs: 4, speed: 0.18, color: "rgba(155, 92, 255, 0.34)" },
            { r: 0.75, w: 1.9, segs: 3, speed: -0.32, color: "rgba(45, 226, 230, 0.52)" },
            { r: 0.58, w: 2.3, segs: 5, speed: 0.48, color: "rgba(182, 130, 255, 0.58)" },
            { r: 0.4, w: 1.5, segs: 3, speed: -0.72, color: "rgba(228, 72, 160, 0.42)" }
          ];

      for (let i = 0; i < rings.length; i += 1) {
        const ring = rings[i];
        const radius = baseR * ring.r;
        const arcSpan = (Math.PI * 2) / ring.segs;
        ctx.strokeStyle = ring.color;
        ctx.lineWidth = ring.w;
        for (let k = 0; k < ring.segs; k += 1) {
          const start = t * ring.speed + k * arcSpan + 0.14;
          const end = start + arcSpan * 0.62;
          ctx.beginPath();
          ctx.arc(cx, cy, radius, start, end);
          ctx.stroke();
        }
      }

      // 5. 内核事件视界（深暗虚空 + 青紫锐利边缘光）
      const coreR = baseR * (0.31 + 0.015 * Math.sin(t * 2.4));
      const coreGrad = ctx.createRadialGradient(cx, cy, coreR * 0.25, cx, cy, coreR * 1.18);
      coreGrad.addColorStop(0, "rgba(7, 5, 13, 0.96)");
      coreGrad.addColorStop(0.68, "rgba(14, 9, 28, 0.9)");
      coreGrad.addColorStop(0.88, "rgba(140, 74, 255, 0.65)");
      coreGrad.addColorStop(0.96, "rgba(45, 226, 230, 0.42)");
      coreGrad.addColorStop(1, "rgba(45, 226, 230, 0)");
      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, coreR * 1.18, 0, Math.PI * 2);
      ctx.fill();

      // 6. 旋入虚空的相位微粒 + 桌面指针相位细线
      const count = isMobile ? 14 : MAX_PARTICLES;
      const pullActive = pointer.active && finePointerQuery.matches && !isReducedMode();
      for (let i = 0; i < count; i += 1) {
        const pt = particles[i];
        const ang = pt.angle + t * pt.speed;
        const radCycle = ((pt.radius - t * pt.drift) % 0.85 + 0.85) % 0.85;
        const r = baseR * (0.18 + radCycle);
        const x = cx + Math.cos(ang) * r;
        const y = cy + Math.sin(ang) * r;
        const edgeFade = Math.sin((radCycle / 0.85) * Math.PI);
        const alpha = pt.alpha * edgeFade;

        if (alpha <= 0.04) continue;

        // 外晕圈（低 alpha 同心圆模拟辉光，零 shadowBlur）
        ctx.fillStyle = colorFor(pt.hueType, (alpha * 0.34).toFixed(3));
        ctx.beginPath();
        ctx.arc(x, y, pt.size * 2.4, 0, Math.PI * 2);
        ctx.fill();

        // 亮核（菱形碎片或圆点）
        ctx.fillStyle = colorFor(pt.hueType, Math.min(1, alpha + 0.25).toFixed(3));
        ctx.beginPath();
        ctx.arc(x, y, pt.size, 0, Math.PI * 2);
        ctx.fill();

        if (pullActive && i < 16) {
          const dx = x - (cssW * 0.5 + pointer.tx * 7.5);
          const dy = y - (cssH * 0.52 + pointer.ty * 7.5);
          if (dx * dx + dy * dy < 9200) {
            ctx.strokeStyle = colorFor(pt.hueType, (alpha * 0.32).toFixed(3));
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(cssW * 0.5 + pointer.tx * 7.5, cssH * 0.52 + pointer.ty * 7.5);
            ctx.stroke();
          }
        }
      }
    }

    function step(nowMs) {
      rafId = 0;
      if (isReducedMode() || !isTabVisible || !isVortexVisible) {
        return;
      }
      if (!lastFrameMs) lastFrameMs = nowMs;
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;
      simTime += dt;
      drawFrame(simTime);
      rafId = window.requestAnimationFrame(step);
    }

    function start() {
      resize();
      if (isReducedMode()) {
        stop();
        pointer.tx = 0;
        pointer.ty = 0;
        pointer.x = 0;
        pointer.y = 0;
        drawFrame(1.4); // 绘制单帧清晰静态漩涡
        return;
      }
      if (!rafId && isTabVisible && isVortexVisible) {
        lastFrameMs = 0;
        rafId = window.requestAnimationFrame(step);
      }
    }

    function stop() {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastFrameMs = 0;
    }

    // 绑定桌面指针交互（触控设备不绑定以省电量）
    if (stageEl) {
      stageEl.addEventListener(
        "pointermove",
        (ev) => {
          if (!finePointerQuery.matches || isReducedMode()) return;
          const rect = canvas.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const nx = (ev.clientX - rect.left) / rect.width - 0.5;
          const ny = (ev.clientY - rect.top) / rect.height - 0.5;
          pointer.active = true;
          pointer.tx = Math.max(-1, Math.min(1, nx * 2)) * 15;
          pointer.ty = Math.max(-1, Math.min(1, ny * 2)) * 15;
        },
        { passive: true }
      );
      stageEl.addEventListener("pointerleave", () => {
        pointer.active = false;
        pointer.tx = 0;
        pointer.ty = 0;
      });
    }

    // 监听尺寸变化
    if ("ResizeObserver" in window) {
      const ro = new ResizeObserver(() => {
        resize();
        if (isReducedMode()) drawFrame(1.4);
      });
      ro.observe(canvas);
    } else {
      window.addEventListener(
        "resize",
        () => {
          resize();
          if (isReducedMode()) drawFrame(1.4);
        },
        { passive: true }
      );
    }

    // 离屏暂停（节省电量与 GPU）
    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver(
        (entries) => {
          isVortexVisible = entries.some((entry) => entry.isIntersecting);
          if (isVortexVisible) start();
          else stop();
        },
        { threshold: 0.05 }
      );
      io.observe(canvas);
    }

    return {
      start,
      stop,
      drawStatic: () => {
        resize();
        drawFrame(1.4);
      }
    };
  }

  /* ---------- 传送门跃迁转场（Portal Warp） ---------- */
  function revealAlterTarget(targetId) {
    if (targetId === "alter-card") {
      // 通知 app.js 切回传奇 Tab 并确保变幻专卡可见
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
  const canvas = document.getElementById("void-vortex-canvas");
  const stageEl = document.getElementById("hero-vortex-shell");
  const vortex = createVortexEngine(canvas, stageEl);

  function syncState() {
    applyBodyFxState();
    if (vortex) {
      if (isReducedMode() || !isTabVisible || !isVortexVisible) {
        vortex.stop();
        if (isReducedMode()) vortex.drawStatic();
      } else {
        vortex.start();
      }
    }
  }

  // 委托点击：所有 [data-portal-jump] 按钮/链接触发相位跃迁
  document.addEventListener("click", (ev) => {
    const trigger = ev.target.closest("[data-portal-jump]");
    if (!trigger) return;
    ev.preventDefault();
    const targetId = trigger.dataset.portalJump;
    if (targetId) triggerWarp(targetId);
  });

  // 手动动效降级切换
  const fxToggle = document.getElementById("fx-toggle-btn");
  if (fxToggle) {
    fxToggle.addEventListener("click", () => {
      if (motionQuery.matches) return;
      userReduced = !userReduced;
      saveFxPref(userReduced);
      syncState();
    });
  }

  // 监听系统减少动态效果切换
  if (typeof motionQuery.addEventListener === "function") {
    motionQuery.addEventListener("change", syncState);
  }

  // 标签页后台自动暂停 rAF
  document.addEventListener("visibilitychange", () => {
    isTabVisible = document.visibilityState !== "hidden";
    syncState();
  });

  // 对外暴露简洁接口（供 app.js 详情弹窗内跃迁按钮调用）
  window.ApexAlterFX = {
    triggerWarp,
    isReduced: isReducedMode
  };

  syncState();
})();
