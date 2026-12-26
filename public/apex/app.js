/* =====================================================================
   APEX HUB — 页面雏形交互脚本（零外部依赖）
   注：轮换 / 商店 / 猎杀门槛 / 服务器状态 / 新闻均优先读本站 /apex/api/* 同源代理缓存；
       新闻失败依次回退 ./news.json 与内置示例；战绩、武器数值、POI 均为示例数据。
   ===================================================================== */

(function () {
  "use strict";

  const STORAGE_KEY = "apex_hub_demo_stats_v1";
  const CONFIRM_HOLD_MS = 1100;
  const isReducedMotion = () =>
    Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const confirmTimers = new WeakMap();

  function flashConfirm(btn) {
    if (!btn) return;
    const prev = confirmTimers.get(btn);
    if (prev) window.clearTimeout(prev);
    btn.classList.add("is-confirmed");
    confirmTimers.set(
      btn,
      window.setTimeout(() => {
        btn.classList.remove("is-confirmed");
        confirmTimers.delete(btn);
      }, CONFIRM_HOLD_MS)
    );
  }

  /* ---------- 新闻分类元数据与示例回退数据（与 ./news.json 保持一致） ---------- */
  const NEWS_CATEGORIES = {
    update: { label: "版本更新", color: "var(--news-update)" },
    event: { label: "活动", color: "var(--news-event)" },
    esports: { label: "赛事电竞", color: "var(--news-esports)" },
    community: { label: "社区热议", color: "var(--news-community)" }
  };

  const NEWS_SOURCE_ICONS = {
    "official-steam": '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5l3-3a2.5 2.5 0 113.5 0 2.5 2.5 0 01-3 0"/>',
    "official-ea": '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M9 12h6"/>',
    "community": '<path d="M4 6h16v10H8l-4 4z"/>',
    "cn-community": '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a13 13 0 010 18M12 3a13 13 0 000 18"/>'
  };

  const FLAME_ICON =
    '<path d="M12 3c.5 3.5-1.5 5-1.5 7.5A3.5 3.5 0 0014 14c1.2 0 2.2-.6 2.8-1.5.8 1.2 1.2 2.4 1.2 3.5A6 6 0 116 16c0-3.2 2.2-5.7 3.8-7.6.8-.9 1.7-2.6 2.2-5.4z"/>';

  const SAMPLE_NEWS_DATA = {
    schemaVersion: 1,
    isSample: true,
    capturedAt: "2026-12-25",
    sourceNote: "示例数据 · 真实条目抓取于 2026-12-25",
    items: [
      {
        id: "steam-end-of-year-sale-2026-12-22",
        date: "2026-12-22",
        category: "event",
        categoryLabel: "活动",
        title: "Apex Legends 年终特卖开启（至 2027-01-05）",
        originalTitle: "Apex Legends™ End of Year Sale",
        source: "Steam 官方",
        sourceType: "official-steam",
        summary: "官方开启年终特卖活动，持续至 2027 年 1 月 5 日，期间游戏内多款捆绑包与外观内容提供限时折扣。",
        heat: 79,
        url: "https://store.steampowered.com/news/app/1172470?snr=1_5_9_"
      },
      {
        id: "algs-y6-championship-sapporo-2026-12-22",
        date: "2026-12-22",
        category: "esports",
        categoryLabel: "赛事电竞",
        title: "ALGS 第六年度总决赛拟于 2027 年 1 月底在札幌举办",
        originalTitle: "",
        source: "社区站 Innovative Production",
        sourceType: "community",
        summary: "社区汇总信息称 ALGS Year 6 Championship 定于 2027-01-28 至 01-31 落地札幌，40 支队伍角逐 200 万美元奖金池；具体细则仍待 ALGS 官方确认。",
        heat: 90,
        url: "https://innovative-production.jp/en/news/apex-legends-season-31-split-2-legend-ban-akimbo-wingman-algs-sapporo-deep-dive"
      },
      {
        id: "anti-cheat-enforcement-2026-12-16",
        date: "2026-12-16",
        category: "community",
        categoryLabel: "社区热议",
        title: "反作弊执法更新：504 名高段位主机玩家遭硬件封禁",
        originalTitle: "Anti-Cheat Enforcement Update - 12/16/2026",
        source: "Steam 官方（社区站 GameBrief 跟进报道）",
        sourceType: "official-steam",
        summary: "官方针对未授权手柄硬件与辅助软件展开专项打击，对 504 名高段位主机玩家执行硬件封禁，并累计扣除 6,065,437 排位分。",
        heat: 95,
        url: "https://www.gamebrief.net/blog/apex-legends-504-hardware-bans-unauthorized-controller-cheats"
      },
      {
        id: "steam-latest-update-2026-12-15",
        date: "2026-12-15",
        category: "update",
        categoryLabel: "版本更新",
        title: "12 月 15 日更新：S31 Split 2 与新战斗通行证开启",
        originalTitle: "Apex Legends: Latest Update 12/15/2026",
        source: "Steam 官方",
        sourceType: "official-steam",
        summary: "第 31 赛季下半赛段与新通行证上线，并修复排位匹配、新手流程、冬季快车误罚及商店空标签等问题；季中更新定于 2027-01-05，补丁说明提前至 01-04 发布。",
        heat: 92,
        url: "https://store.steampowered.com/news/app/1172470?snr=1_5_9_"
      },
      {
        id: "steam-nemesis-car-rationale-2026-12-14",
        date: "2026-12-14",
        category: "community",
        categoryLabel: "社区热议",
        title: "官方解释 Nemesis 与 C.A.R. 削弱背景：合计使用率约 14%",
        originalTitle: "",
        source: "Steam 官方",
        sourceType: "official-steam",
        summary: "开发团队回应近期枪械调整争议，指出 Nemesis 与 C.A.R. 合计使用率达约 14%，在近战交锋环境中长期占据主导地位，因此下调以改善环境多样性。",
        heat: 84,
        url: "https://store.steampowered.com/news/app/1172470?snr=1_5_9_"
      },
      {
        id: "steam-balance-hotfix-2026-12-09",
        date: "2026-12-09",
        category: "update",
        categoryLabel: "版本更新",
        title: "平衡调整与热修：C.A.R. / Nemesis 削弱，EMP 伤害锁定 50",
        originalTitle: "",
        source: "Steam 官方",
        sourceType: "official-steam",
        summary: "C.A.R. 冲锋枪单发伤害从 14 下调至 13，Nemesis 各等级弹匣容量减少 4 发并增大后坐力；12 月 10 日热修将 Crypto EMP 对满盾伤害确定为 50。",
        heat: 81,
        url: "https://store.steampowered.com/news/app/1172470?snr=1_5_9_"
      },
      {
        id: "ea-winter-express-2026-12-08",
        date: "2026-12-08",
        category: "event",
        categoryLabel: "活动",
        title: "冬季快车限时活动回归（至 2027-01-05）",
        originalTitle: "",
        source: "EA 官方",
        sourceType: "official-ea",
        summary: "经典限时模式在节日版世界邊緣返场，三支小队围绕行驶列车展开争夺战，并提供 5 套预设武器配装供玩家轮换上手。",
        heat: 76,
        url: "https://www.ea.com/games/apex-legends/apex-legends/news/winter-express-event"
      },
      {
        id: "zol-winter-express-2026-12-04",
        date: "2026-12-04",
        category: "event",
        categoryLabel: "活动",
        title: "中文资讯速递：冬季快车混战与幻影节派对商店外观",
        originalTitle: "",
        source: "中文社区·中关村在线",
        sourceType: "cn-community",
        summary: "国内资讯报道冬季快车回归亮点，聚焦列车车厢内的三队快节奏混战玩法，以及同期开放的幻影节派对商店节日主题外观。",
        heat: 62,
        url: "https://game.zol.com.cn/1279/12797827.html"
      },
      {
        id: "ea-cipher-patch-notes-2026-11-02",
        date: "2026-11-02",
        category: "update",
        categoryLabel: "版本更新",
        title: "S31「Cipher」补丁说明：Crypto 重做与双持 Wingman 上线",
        originalTitle: "Apex Legends™: Cipher Patch Notes",
        source: "EA 官方",
        sourceType: "official-ea",
        summary: "第 31 赛季于 11 月 3 日正式开启，重点涵盖 Crypto 重做、双持 Wingman、Strongholds 机制，以及钻石及以上段位排位传奇禁用规则。",
        heat: 72,
        url: "https://www.ea.com/games/apex-legends/apex-legends/news/cipher-patch-notes"
      }
    ]
  };

  /* ---------- 地图主数据（官方全景已下载至 ./assets/） ---------- */
  const MAPS = {
    "worlds-edge": {
      id: "worlds-edge",
      code: "WE-01",
      name: "世界邊緣",
      en: "World's Edge",
      img: "./assets/map-worlds-edge.jpg",
      note: "高落差山地与冰火裂谷交界，核心交战区节奏快。",
      pois: ["碎片中心", "热熔虹吸", "天空钩爪", "倒计时", "气候器", "熔岩裂隙", "分拣场周边", "火力发电站"]
    },
    "storm-point": {
      id: "storm-point",
      code: "SP-04",
      name: "暴風點",
      en: "Storm Point",
      img: "./assets/map-storm-point.jpg",
      note: "地形开阔、海拔落差显著，重力炮负责大范围转点。",
      pois: ["气压计", "瀑布", "命令中心", "风暴捕手", "检查站", "避雷针", "宙斯站", "瓦茨塔"]
    },
    "kings-canyon": {
      id: "kings-canyon",
      code: "KC-02",
      name: "王者峽谷",
      en: "Kings Canyon",
      img: "./assets/map-kings-canyon.jpg",
      note: "经典紧凑峡谷地形，第三队劝架节奏极快。",
      pois: ["炮兵阵地", "坠机点", "电容器", "市场", "实验室", "封锁区", "空气基地", "地图室"]
    },
    "olympus": {
      id: "olympus",
      code: "OL-03",
      name: "奧林匹斯",
      en: "Olympus",
      img: "./assets/map-olympus.jpg",
      note: "浮空都市结构通透，长枪架点与载具转移并重。",
      pois: ["花园", "庄园", "涡轮机", "能源库", "裂隙", "拳击台", "滨水区", "临床中心"]
    },
    "broken-moon": {
      id: "broken-moon",
      code: "BM-05",
      name: "殘月",
      en: "Broken Moon",
      img: "./assets/map-broken-moon.jpg",
      note: "滑索轨道串联大型枢纽，中期团战高发。",
      pois: ["永恒核心", "隔离区", "地形重塑器", "大气层", "旱坞", "生产庭院", "分界线", "太阳能阵"]
    },
    "e-district": {
      id: "e-district",
      code: "ED-06",
      name: "電流區",
      en: "E-District",
      img: "./assets/map-e-district.jpg",
      note: "高密度霓虹街区，多层建筑与巷战转角丰富。",
      pois: ["苏奥塔莫市政厅", "莲花区", "电力银行", "花绽大道", "老城区", "拱廊", "航站楼", "街机广场"]
    }
  };

  /* 示例轮换状态（仅作演示，不代表实时游戏轮换） */
  const SAMPLE_ROTATIONS = {
    br: {
      current: "worlds-edge",
      next: "storm-point",
      totalSec: 5400,
      remainingSec: 2538,
      durationLabel: "持续时长：90 分钟"
    },
    ranked: {
      current: "e-district",
      next: "olympus",
      totalSec: 86400,
      remainingSec: 31820,
      durationLabel: "周期：24 小时"
    },
    mixtape: {
      current: "kings-canyon",
      next: "broken-moon",
      totalSec: 900,
      remainingSec: 514,
      durationLabel: "周期：15 分钟"
    }
  };

  /* ---------- 职能元数据与线性 SVG 图标 ---------- */
  const ROLES = {
    assault: {
      label: "突击",
      en: "Assault",
      color: "var(--role-assault)",
      perk: "开启红色突击补给箱 / 额外弹药槽位",
      svg: '<path d="M12 3l6 6-4 4 3 8-5-3-5 3 3-8-4-4z"/>'
    },
    skirmisher: {
      label: "游击",
      en: "Skirmisher",
      color: "var(--role-skirmisher)",
      perk: "高机动切入 / 远距离查看空投内容",
      svg: '<path d="M4 17l7-7-3-3 12-3-3 12-3-3-7 7z"/>'
    },
    recon: {
      label: "侦察",
      en: "Recon",
      color: "var(--role-recon)",
      perk: "操作侦察信标 / 敌方位置情报追踪",
      svg: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>'
    },
    controller: {
      label: "控制",
      en: "Controller",
      color: "var(--role-controller)",
      perk: "操作安全区控制台 / 提前获取下一圈",
      svg: '<polygon points="12 3 20 7 20 17 12 21 4 17 4 7"/><path d="M9 12h6M12 9v6"/>'
    },
    support: {
      label: "支援",
      en: "Support",
      color: "var(--role-support)",
      perk: "复制器制造队友旗帜 / 蓝色支援补给箱",
      svg: '<path d="M12 3l8 3v6c0 5-3.4 8-8 9-4.6-1-8-4-8-9V6z"/><path d="M12 8v8M8 12h8"/>'
    }
  };

  /* 弹药类型色标 */
  const AMMO = {
    light: { label: "轻型", color: "var(--ammo-light)" },
    heavy: { label: "重型", color: "var(--ammo-heavy)" },
    energy: { label: "能量", color: "var(--ammo-energy)" },
    shotgun: { label: "霰弹", color: "var(--ammo-shotgun)" },
    sniper: { label: "狙击", color: "var(--ammo-sniper)" }
  };

  /* ---------- 传奇数据（變幻专卡已查证 + 8 位示例） ---------- */
  const ALTER_ABILITY_ICONS = {
    passive:
      '<path d="M4 12s3.2-5.5 8-5.5 8 5.5 8 5.5-3.2 5.5-8 5.5S4 12 4 12z"/><rect x="9.5" y="9.5" width="5" height="5" transform="rotate(45 12 12)"/>',
    tactical:
      '<ellipse cx="12" cy="12" rx="6.5" ry="9.5"/><path d="M12 5.5c2.2 2.2 2.2 10.8 0 13M4.5 12h15"/>',
    ultimate:
      '<polygon points="12 2.5 20.5 7.5 20.5 16.5 12 21.5 3.5 16.5 3.5 7.5"/><circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v6.3M12 15.2v6.3M3.5 12h5.3M15.2 12h5.3"/>'
  };

  const LEGENDS = [
    {
      id: "alter",
      featured: true,
      verified: true,
      no: "S21",
      name: "變幻",
      en: "Alter",
      title: "虛空突破者",
      titleEn: "Void Breacher",
      realName: "雷盈靈（YingLing Lui）",
      season: "第 21 赛季「劇變」(Upheaval)",
      role: "skirmisher",
      summary: "穿梭于维度裂隙的混沌游击位：远程跨墙取物、穿墙撕开虚空传送门，并部署可让队友（含倒地态）相位返航的虛空樞紐。",
      passiveName: "裂縫之禮",
      passiveEn: "Gift from the Rift",
      passive: "可透过墙体看到死亡之箱并远程互动取出一件物品（不含护盾核心）；后续补丁拓展了远程拾取队友旗帜等实用能力。",
      tacticalName: "虛空通道",
      tacticalEn: "Void Passage",
      tactical: "在厚度有限的墙体、地面或天花板等表面撕开跨维度传送门通道，供自己、队友或敌方穿梭（后续更新优化了充能次数与可用范围）。",
      ultimateName: "虛空樞紐",
      ultimateEn: "Void Nexus",
      ultimate: "部署一处集结枢纽装置；自己与队友（含倒地状态下）可远程互动开启相位地道传送返回枢纽，使用后留下短暂可追击裂隙。",
      tip: "进攻时用虛空通道从意想不到的墙面/天花板切入破点；转点或高风险交战前先在安全掩体后落下虛空樞紐，为全队保留相位撤离与倒地召回通道。",
      patchNote: "核心机制依据 EA 官方第 21 赛季「Upheaval」补丁说明查证，并综合 2025–2026 后续版本演进趋势概括；具体冷却秒数、穿越距离、充能层数与升级天赋树（EVO Perks）请以游戏当前最新补丁为准。",
      sourceUrl: "https://www.ea.com/games/apex-legends/apex-legends/news/upheaval-patch-notes",
      keywords: "變幻 变幻 alter void breacher 虛空突破者 虚空突破者 虚空行者 雷盈靈 雷盈灵 yingling lui 裂縫之禮 裂隙之礼 虛空通道 虚空通道 虛空樞紐 虚空枢纽 portal nexus"
    },
    {
      id: "bangalore",
      no: "L-01",
      name: "邦加羅爾",
      en: "Bangalore",
      keywords: "班加罗尔",
      role: "assault",
      summary: "烟雾封线与疾行规避，万金油突击位。",
      passive: "疾步（示例描述）：受击时短时间提升移动速度。",
      tactical: "烟雾发射器：发射可阻挡视野的烟幕弹。",
      ultimate: "雷声滚滚：呼叫延迟引爆的炮火覆盖区域。",
      tip: "烟雾用于安全拉人或切断敌方枪线，避免盲目封住队友视野。"
    },
    {
      id: "revenant",
      no: "L-02",
      name: "亡靈",
      en: "Revenant",
      keywords: "亡灵",
      role: "assault",
      summary: "突进收割型角色，近距爆发与位移兼具。",
      passive: "刺客本能：探测残血敌人并提升蹲行/攀爬。",
      tactical: "暗影扑击：蓄力跃向目标点快速近身。",
      ultimate: "伪影护盾：形成临时护盾并在击倒时刷新。",
      tip: "先确认退路再起跳，避免孤身落地被集火。"
    },
    {
      id: "wraith",
      no: "L-03",
      name: "惡靈",
      en: "Wraith",
      keywords: "恶灵",
      role: "skirmisher",
      summary: "虚空无敌规避与传送门转移，经典先锋位。",
      passive: "魔音低语：被瞄准或接近危险时触发提示。",
      tactical: "踏入虚空：短时间无敌并快速转移身位。",
      ultimate: "维度裂缝：建立双向传送门协助全队转点。",
      tip: "传送门适合跨开阔地或救援倒地队友。"
    },
    {
      id: "pathfinder",
      no: "L-04",
      name: "探路者",
      en: "Pathfinder",
      role: "skirmisher",
      summary: "抓钩高机动切入，绳索拓展全队高低差。",
      passive: "内线情报：扫描空投仓获得大招充能加成。",
      tactical: "抓钩：快速摆荡或拉高进入掩体上方。",
      ultimate: "滑索枪：铺设可供队伍往返的高速滑索。",
      tip: "进圈提前抢高点，利用滑索随时调整角度。"
    },
    {
      id: "bloodhound",
      no: "L-05",
      name: "尋血犬",
      en: "Bloodhound",
      keywords: "寻血猎犬",
      role: "recon",
      summary: "广域扫描与足迹追踪，开团信息核心。",
      passive: "追踪器：看到近期敌人留下的行为线索。",
      tactical: "上帝之眼：扇形扫描掩体后的敌人与陷阱。",
      ultimate: "狩猎野兽：提升移速并高亮敌方热源。",
      tip: "进房前扫描确认人数，为队伍提供精确报点。"
    },
    {
      id: "valkyrie",
      no: "L-06",
      name: "瓦爾基里",
      en: "Valkyrie",
      keywords: "瓦尔基里",
      role: "recon",
      summary: "背包悬停抢位，终极技能实现远距转点。",
      passive: "VTOL 喷射器：利用燃料自由垂直升降。",
      tactical: "飞弹集群：覆盖式小型火箭逼出掩体。",
      ultimate: "天际俯冲：携队友升空并重新跳伞转移。",
      tip: "高风险圈边转点神器，起飞前确保有掩体遮蔽。"
    },
    {
      id: "wattson",
      no: "L-07",
      name: "華森",
      en: "Wattson",
      keywords: "沃特森 华森",
      role: "controller",
      summary: "电网封锁与大招拦雷，防守阵地利器。",
      passive: "天才火花：加速充能并随时间缓慢回复护甲。",
      tactical: "边界安全：架设拦截通行的电极围栏。",
      ultimate: "拦截塔：摧毁投掷物与空袭并持续充甲。",
      tip: "提前看圈抢下房区后，用交叉门网降低突入效率。"
    },
    {
      id: "lifeline",
      no: "L-08",
      name: "生命線",
      en: "Lifeline",
      keywords: "命脉",
      role: "support",
      summary: "队伍续航与救援支柱，持续作战能力强。",
      passive: "战地救援：可免持手拉起倒地队友并回复。",
      tactical: "D.O.C. 治疗无人机：为周围友军恢复生命值。",
      ultimate: "支援空投 / 防护舱：为小队提供关键补给与掩护。",
      tip: "保持在队伍二号位，避免最先倒地导致断奶。"
    }
  ];

  /* ---------- 示例武器数据（8 把，SVG 线稿占位 + 示例值） ---------- */
  const WEAPONS = [
    {
      id: "r301",
      no: "W-01",
      name: "R-301 卡賓槍",
      en: "R-301 Carbine",
      keywords: "R-301 卡宾枪",
      category: "突击步枪",
      ammo: "light",
      summary: "后坐力可控、泛用性极高的轻型步枪。",
      dmg: "13*",
      mag: "18/28*",
      rpm: "810*",
      sketch: "rifle",
      tip: "示例数据：适合中近距离稳定跟枪，搭配 2x/3x 倍镜顺手。"
    },
    {
      id: "flatline",
      no: "W-02",
      name: "VK-47 平行步槍",
      en: "Flatline",
      keywords: "VK-47 平行步枪 平行步枪",
      category: "突击步枪",
      ammo: "heavy",
      summary: "单发威力扎实，腰射近战表现突出。",
      dmg: "18*",
      mag: "20/30*",
      rpm: "600*",
      sketch: "heavy-rifle",
      tip: "示例数据：压枪难度略高于 R-301，但爆发容错更高。"
    },
    {
      id: "r99",
      no: "W-03",
      name: "R-99 衝鋒槍",
      en: "R-99 SMG",
      keywords: "R-99 冲锋枪",
      category: "冲锋枪",
      ammo: "light",
      summary: "极致射速，贴脸瞬间融化护甲。",
      dmg: "11*",
      mag: "20/27*",
      rpm: "1080*",
      sketch: "smg",
      tip: "示例数据：扩容弹匣优先级高，适合一梭子秒掉半甲目标。"
    },
    {
      id: "volt",
      no: "W-04",
      name: "電能衝鋒槍",
      en: "Volt SMG",
      keywords: "电能冲锋枪",
      category: "冲锋枪",
      ammo: "energy",
      summary: "弹道平直稳定，兼顾中近距压制。",
      dmg: "15*",
      mag: "19/26*",
      rpm: "720*",
      sketch: "energy-smg",
      tip: "示例数据：能量子弹初速快，开镜手感平滑。"
    },
    {
      id: "wingman",
      no: "W-05",
      name: "小幫手",
      en: "Wingman",
      keywords: "辅助手枪 小帮手 wingman",
      category: "手枪",
      ammo: "heavy",
      summary: "高机动单发点射，爆头收益极高。",
      dmg: "45*",
      mag: "6/9*",
      rpm: "156*",
      sketch: "pistol",
      tip: "示例数据：掩体探头对枪极强，省背包弹药空间。"
    },
    {
      id: "peacekeeper",
      no: "W-06",
      name: "和平使者",
      en: "Peacekeeper",
      keywords: "和平捍卫者 和平卫士",
      category: "霰弹枪",
      ammo: "shotgun",
      summary: "杠杆式霰弹枪，探头爆发伤害高。",
      dmg: "99*",
      mag: "5*",
      rpm: "58*",
      sketch: "shotgun",
      tip: "示例数据：开镜收束弹丸，适合门框与掩体边缘节奏枪。"
    },
    {
      id: "nemesis",
      no: "W-07",
      name: "復仇女神",
      en: "Nemesis",
      keywords: "复仇女神",
      category: "突击步枪",
      ammo: "energy",
      summary: "四连发能量步枪，持续开火提升射速。",
      dmg: "16*",
      mag: "20/32*",
      rpm: "667*",
      sketch: "burst",
      tip: "示例数据：中远距压制力强，需要注意能量弹备弹量。"
    },
    {
      id: "sentinel",
      no: "W-08",
      name: "哨兵",
      en: "Sentinel",
      keywords: "哨兵狙击枪",
      category: "狙击枪",
      ammo: "sniper",
      summary: "栓动狙击枪，可消耗电池进入充能模式。",
      dmg: "70*",
      mag: "4/7*",
      rpm: "31*",
      sketch: "sniper",
      tip: "示例数据：开团前打掉敌方大甲即可创造前压窗口。"
    }
  ];

  /* 武器极简 SVG 线稿轮廓 */
  const WEAPON_SKETCHES = {
    "rifle":
      '<path d="M12 36h26l8-8h72l14 6h54v8h-30l-4 10h-16l2-10H78l-6 18H56l4-18H40L24 56H12z"/>' +
      '<path d="M68 28l4-8h26l4 8M112 28h18M42 36v12M138 34h12" stroke-opacity="0.7"/>',
    "heavy-rifle":
      '<path d="M14 34h30l6-6h80l18 4h48v9h-34l-6 9h-18l3-9H86l-8 19H62l5-19H44L26 56H14z"/>' +
      '<path d="M74 28l6-7h22l6 7M150 32v9M52 34v14" stroke-opacity="0.7"/>',
    "smg":
      '<path d="M22 36h24l6-8h62l12 6h36v8h-36l-6 10h-12l2-10H82l-4 18H66l3-18H46l-10 14H24z"/>' +
      '<path d="M60 28l3-6h20l3 6M126 36h22" stroke-opacity="0.7"/>',
    "energy-smg":
      '<path d="M24 34h32l8-6h60l14 8h28v10h-34l-8 8H96l4-8H76l-5 16H58l4-16H40l-8 12H22z"/>' +
      '<path d="M64 38h48M136 38h18M76 28h24" stroke="var(--ammo-energy)"/>',
    "pistol":
      '<path d="M58 26h84l14 6v10h-34l-4 18H98l6-18H74L58 58H46l8-20z"/>' +
      '<path d="M78 34h40M96 42h14" stroke-opacity="0.7"/>',
    "shotgun":
      '<path d="M12 40h34l10-8h108l24 2v8H96l-8 12H72l4-12H48L24 56H12z"/>' +
      '<path d="M92 36h48M64 40h22M138 32v10" stroke="var(--ammo-shotgun)"/>',
    "burst":
      '<path d="M12 38h28l10-10h74l14 6h50v8h-36l-6 10h-18l4-10H82l-4 18H64l4-18H42L24 58H12z"/>' +
      '<path d="M70 34h46M140 36h32" stroke="var(--ammo-energy)"/>',
    "sniper":
      '<path d="M8 38h36l10-8h68l8 4h66v4h-62l-8 6H88l-4 14H72l3-14H46L20 56H8z"/>' +
      '<path d="M68 30l4-10h34l4 10M82 20v-4h10v4" stroke="var(--ammo-sniper)"/>'
  };

  /* 默认示例战绩 */
  const DEFAULT_STATS = {
    name: "DEMO_SQUAD_01",
    platform: "PC",
    rank: "白金 IV",
    kd: "1.42",
    wins: 38,
    avgDmg: 542,
    winRate: "8.6",
    isCustom: false
  };

  const DEFAULT_MAINS = [
    { legendId: "wraith", kills: "1,284", wins: "46" },
    { legendId: "bangalore", kills: "912", wins: "31" },
    { legendId: "bloodhound", kills: "645", wins: "24" }
  ];

  const DROP_RULES = [
    "常规开局：正常搜索，稳健进圈。",
    "轻限制：落地首战优先拿冲锋枪或霰弹枪。",
    "轻限制：优先去最近信标或控制台扫信息。",
    "轻限制：三名队友尽量选不同职能组合。",
    "轻限制：前 2 分钟尽量不分散超过 80 米。"
  ];

  /* ---------- 状态 ---------- */
  let newsData = SAMPLE_NEWS_DATA;
  let newsCategory = "all";
  let newsSort = "heat";
  let newsSourceState = "示例数据加载中…";
  let currentMode = "br";
  let remainingSec = SAMPLE_ROTATIONS.br.remainingSec;
  let totalSec = SAMPLE_ROTATIONS.br.totalSec;
  let rotationData = null; // /apex/api/rotation 真数据；null = 未加载/回退
  let rotationStale = false;
  let rotationLoadInflight = null;
  let rotationRefreshTimer = null;
  let rotationExpiryHandledEnd = 0;
  let rotationLoadFailed = false; // 首次拉取失败才回退内置数据；加载中只显示加载态
  let catalogType = "legends";
  let catalogFilter = "all";
  let catalogQuery = "";
  let statsState = loadStats();

  /* ---------- DOM 工具 ---------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(h)}:${pad(m)}:${pad(r)}`;
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case "&": return "&amp;";
        case "<": return "&lt;";
        case ">": return "&gt;";
        case '"': return "&quot;";
        case "'": return "&#39;";
        default: return ch;
      }
    });
  }

  function safeExternalUrl(rawUrl) {
    try {
      const u = new URL(String(rawUrl || ""));
      return u.protocol === "https:" || u.protocol === "http:" ? u.href : "#";
    } catch {
      return "#";
    }
  }

  /* =====================================================================
     01 新闻热点事件聚合模块
     ===================================================================== */
  function getHeatMeta(score) {
    const heat = Math.max(0, Math.min(100, Math.round(Number(score) || 0)));
    if (heat >= 90) return { heat, level: 5, tier: "heat-tier-high" };
    if (heat >= 82) return { heat, level: 4, tier: "heat-tier-high" };
    if (heat >= 74) return { heat, level: 3, tier: "heat-tier-mid" };
    if (heat >= 65) return { heat, level: 2, tier: "heat-tier-mid" };
    return { heat, level: 1, tier: "heat-tier-low" };
  }

  function renderNewsHeaderState() {
    const badge = $("#news-source-badge");
    const stateEl = $("#news-data-state");
    if (badge) {
      if (newsData.isSample === false && newsData.capturedAt) {
        badge.textContent = newsData.sourceNote || `自动抓取 · 更新于 ${newsData.capturedAt}`;
      } else {
        badge.textContent = newsData.sourceNote || "示例数据 · 真实条目抓取于 2026-12-25";
      }
    }
    if (stateEl) {
      stateEl.textContent = newsSourceState;
    }
  }

  function renderNewsChips() {
    const wrap = $("#news-filter-chips");
    if (!wrap) return;
    const allItems = Array.isArray(newsData.items) ? newsData.items : [];
    const counts = allItems.reduce((acc, item) => {
      const k = item.category;
      acc[k] = (acc[k] || 0) + 1;
      return acc;
    }, {});

    const chips = [
      { key: "all", label: "全部", count: allItems.length },
      ...Object.entries(NEWS_CATEGORIES).map(([key, meta]) => ({
        key,
        label: meta.label,
        count: counts[key] || 0
      }))
    ];

    wrap.innerHTML = chips
      .map(
        (c) => `
          <button
            type="button"
            class="chip${newsCategory === c.key ? " is-active" : ""}"
            data-news-cat="${c.key}"
            data-accent="${c.key}"
            aria-pressed="${newsCategory === c.key}"
          ><span>${escapeHtml(c.label)}</span><span class="mono-label muted">(${c.count})</span></button>`
      )
      .join("");

    $$(".chip", wrap).forEach((btn) => {
      btn.addEventListener("click", () => {
        newsCategory = btn.dataset.newsCat;
        renderNewsChips();
        renderNewsCards();
      });
    });
  }

  function renderNewsCards() {
    const grid = $("#news-grid");
    const empty = $("#news-empty");
    const countEl = $("#news-count");
    if (!grid || !empty || !countEl) return;

    const allItems = Array.isArray(newsData.items) ? newsData.items : [];
    const filtered = allItems.filter((item) => newsCategory === "all" || item.category === newsCategory);
    const sorted = [...filtered].sort((a, b) => {
      if (newsSort === "date") {
        return String(b.date || "").localeCompare(String(a.date || "")) || (Number(b.heat) || 0) - (Number(a.heat) || 0);
      }
      return (Number(b.heat) || 0) - (Number(a.heat) || 0) || String(b.date || "").localeCompare(String(a.date || ""));
    });

    const sortLabel = newsSort === "date" ? "按时间降序" : "按热度降序";
    const catLabel = newsCategory === "all" ? "全部分类" : (NEWS_CATEGORIES[newsCategory]?.label || newsCategory);
    countEl.textContent = `显示 ${sorted.length} / ${allItems.length} 条 · ${catLabel} · ${sortLabel}`;

    grid.innerHTML = sorted
      .map((item) => {
        const catMeta = NEWS_CATEGORIES[item.category] || { label: item.categoryLabel || "社区热议", color: "var(--red-bright)" };
        const sourceType = NEWS_SOURCE_ICONS[item.sourceType] ? item.sourceType : "community";
        const sourceIcon = NEWS_SOURCE_ICONS[sourceType];
        const heatMeta = getHeatMeta(item.heat);
        const origTitle = String(item.originalTitle || "").trim();
        const showOrig = origTitle && origTitle !== item.title;
        const safeUrl = safeExternalUrl(item.url);

        const bars = Array.from({ length: 5 }, (_, idx) =>
          `<span class="heat-bar${idx < heatMeta.level ? " is-on" : ""}"></span>`
        ).join("");

        return `
          <article class="news-card" data-accent="${escapeHtml(item.category)}">
            <div class="news-card-head">
              <span class="news-cat"><span class="news-cat-dot" aria-hidden="true"></span>${escapeHtml(item.categoryLabel || catMeta.label)}</span>
              <time class="news-date mono-label" datetime="${escapeHtml(item.date)}">${escapeHtml(item.date)}</time>
            </div>

            <div class="news-title-group">
              <h3 class="news-title">${escapeHtml(item.title)}</h3>
              ${showOrig ? `<p class="news-orig-title mono-label">${escapeHtml(origTitle)}</p>` : ""}
            </div>

            <p class="news-summary">${escapeHtml(item.summary)}</p>

            <div class="news-source-row">
              <span class="source-badge is-${escapeHtml(sourceType)}">
                <svg viewBox="0 0 24 24" aria-hidden="true">${sourceIcon}</svg>
                <span>${escapeHtml(item.source)}</span>
              </span>
            </div>

            <div class="news-card-foot">
              <div class="heat-meter ${heatMeta.tier}" aria-label="热度分 ${heatMeta.heat} / 100" title="热度评分：${heatMeta.heat} / 100">
                <svg class="heat-icon" viewBox="0 0 24 24" aria-hidden="true">${FLAME_ICON}</svg>
                <span class="heat-bars" aria-hidden="true">${bars}</span>
                <span class="heat-score mono-label">${heatMeta.heat}</span>
              </div>
              <a class="news-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener">
                <span>原文</span>
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M5 12h14M13 6l6 6-6 6" />
                </svg>
              </a>
            </div>
          </article>`;
      })
      .join("");

    empty.hidden = sorted.length > 0;
  }

  async function fetchJsonWithTimeout(url, timeoutMs = 8000, cacheMode = "no-store") {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timeoutId = ctrl ? window.setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, {
        cache: cacheMode,
        signal: ctrl ? ctrl.signal : undefined
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      if (timeoutId) window.clearTimeout(timeoutId);
    }
  }

  async function loadNewsData() {
    if (window.location.protocol === "file:") {
      newsData = SAMPLE_NEWS_DATA;
      newsSourceState = "数据源：内嵌示例回退（file:// 模式）";
      renderNewsHeaderState();
      return;
    }

    try {
      const json = await fetchJsonWithTimeout("./api/news", 8000, "no-cache");
      if (!json || !Array.isArray(json.items) || json.items.length === 0) {
        throw new Error("Invalid /api/news payload");
      }
      newsData = json;
      newsSourceState = json.stale
        ? "数据源：./api/news（旧缓存回退）"
        : "数据源：./api/news（Steam 实时 · 缓存 6h）";
    } catch {
      try {
        const json = await fetchJsonWithTimeout("./news.json", 6000, "no-cache");
        if (!json || !Array.isArray(json.items) || json.items.length === 0) {
          throw new Error("Invalid news.json payload");
        }
        newsData = json;
        newsSourceState = "数据源：./news.json（静态回退）";
      } catch {
        newsData = SAMPLE_NEWS_DATA;
        newsSourceState = "数据源：内嵌示例回退（接口与静态文件均不可用）";
      }
    }

    renderNewsHeaderState();
    renderNewsChips();
    renderNewsCards();
  }

  /* =====================================================================
     第一批免 Key 接入：服务器状态灯 / 猎杀门槛卡 / 轮换商店
     全部通过 createElement + textContent 渲染，严禁拼接远端 HTML 与外部图片 URL。
     ===================================================================== */
  const SHOP_RARITY_KEYS = new Set(["heirloom", "mythic", "legendary", "epic", "rare", "common", "unknown"]);
  const PRED_PLAT_KEYS = new Set(["PC", "PS4", "X1", "SWITCH"]);
  const SERVER_LEVEL_KEYS = new Set(["up", "warn", "down", "unknown"]);
  const SERVER_LEVEL_TEXT = {
    up: "正常",
    warn: "波动",
    down: "故障",
    unknown: "未知"
  };

  let shopData = null;
  let shopSelectedSection = "all";
  let shopTimerInterval = 0;
  let serverRefreshInterval = 0;

  function formatInt(val) {
    return typeof val === "number" && Number.isFinite(val)
      ? Math.trunc(val).toLocaleString("en-US")
      : "—";
  }

  function formatShopRemaining(isoStr, untilLabel) {
    if (!isoStr) return untilLabel || "常驻 / 未注明";
    const endMs = Date.parse(isoStr);
    if (!Number.isFinite(endMs)) return untilLabel || "常驻 / 未注明";
    const diffSec = Math.floor((endMs - Date.now()) / 1000);
    if (diffSec <= 0) return "即将轮换";
    const days = Math.floor(diffSec / 86400);
    const hours = Math.floor((diffSec % 86400) / 3600);
    const mins = Math.floor((diffSec % 3600) / 60);
    if (days >= 1) return `剩余 ${days} 天 ${hours} 小时`;
    if (hours >= 1) return `剩余 ${hours} 小时 ${mins} 分钟`;
    return `剩余 ${Math.max(1, mins)} 分钟`;
  }

  function setServerUnknownState(message) {
    const lamp = $("#server-status-lamp");
    const label = $("#server-status-label");
    const meta = $("#server-status-meta");
    const list = $("#server-status-list");
    if (lamp) lamp.dataset.level = "unknown";
    if (label) label.textContent = "Asia 服务器：未知";
    if (meta) meta.textContent = message || "暂时无法获取服务器状态。";
    if (list) list.replaceChildren();
  }

  function renderServersData(json) {
    const lamp = $("#server-status-lamp");
    const label = $("#server-status-label");
    const meta = $("#server-status-meta");
    const list = $("#server-status-list");
    const popAttr = $("#server-status-pop-attr");
    if (!lamp || !label || !meta || !list) return;

    const asia = json && json.asia && typeof json.asia === "object" ? json.asia : null;
    const overall = json && json.overall && typeof json.overall === "object" ? json.overall : null;
    const asiaServices = asia && Array.isArray(asia.services) ? asia.services : [];
    const useAsia = asiaServices.length > 0;
    const rawLevel = useAsia ? asia.level : (overall ? overall.level : "unknown");
    const level = SERVER_LEVEL_KEYS.has(rawLevel) ? rawLevel : "unknown";
    const levelZh = SERVER_LEVEL_TEXT[level];
    const staleSuffix = json && json.stale ? "（缓存）" : "";

    lamp.dataset.level = level;
    label.textContent = useAsia
      ? `Asia 服务器：${levelZh}${staleSuffix}`
      : `全区服务器：${levelZh}${staleSuffix}`;

    const updatedPart = json && json.fetchedAtBangkok ? `更新于 ${json.fetchedAtBangkok.slice(11, 16)}（曼谷）` : "";
    const alertText = json && json.alert && json.alert.text ? String(json.alert.text) : "";
    meta.textContent = [updatedPart, alertText].filter(Boolean).join(" · ") || "状态数据已更新。";

    if (popAttr && json && json.attribution && json.attribution.url) {
      popAttr.href = safeExternalUrl(json.attribution.url);
    }

    list.replaceChildren();
    const rows = useAsia ? asiaServices : (Array.isArray(json.services) ? json.services : []);
    rows.forEach((svc) => {
      if (!svc || typeof svc !== "object") return;
      const sLevel = SERVER_LEVEL_KEYS.has(svc.level) ? svc.level : "unknown";
      const li = el("li", "srv-service-item");
      const nameSpan = el("span", "srv-service-name", svc.serviceZh || svc.nameZh || svc.service || svc.name || "服务");
      const rightWrap = el("span", "srv-service-state");
      rightWrap.dataset.level = sLevel;
      const dot = el("span", "srv-dot-sm");
      dot.setAttribute("aria-hidden", "true");
      const stateText = svc.responseTime
        ? `${SERVER_LEVEL_TEXT[sLevel]} · ${svc.responseTime}`
        : SERVER_LEVEL_TEXT[sLevel];
      rightWrap.append(dot, el("span", "mono-label", stateText));
      li.append(nameSpan, rightWrap);
      list.appendChild(li);
    });
  }

  async function loadServersData() {
    if (window.location.protocol === "file:") {
      setServerUnknownState("本地 file:// 模式不读取实时服务器状态。");
      return;
    }
    try {
      const json = await fetchJsonWithTimeout("./api/servers", 8000, "no-store");
      if (!json || json.ok !== true || (!json.asia && !json.overall)) {
        throw new Error("Invalid servers payload");
      }
      renderServersData(json);
    } catch {
      setServerUnknownState("暂时无法获取服务器状态（不影响其他内容浏览）。");
    }
  }

  function initServers() {
    loadServersData();
    if (!serverRefreshInterval) {
      serverRefreshInterval = window.setInterval(() => {
        if (!document.hidden) loadServersData();
      }, 300_000);
    }
  }

  function renderPredatorData(json) {
    const card = $("#predator-card");
    const grid = $("#predator-grid");
    const splitEl = $("#predator-split");
    const updatedEl = $("#predator-updated");
    const attrEl = $("#predator-attribution");
    if (!card || !grid) return;

    const platforms = json && Array.isArray(json.platforms) ? json.platforms : [];
    if (platforms.length === 0) {
      card.hidden = true;
      return;
    }

    if (splitEl) {
      if (json.split) {
        splitEl.textContent = json.split;
        splitEl.hidden = false;
      } else {
        splitEl.hidden = true;
      }
    }
    if (updatedEl) {
      const parts = [];
      if (json.updatedLabel) parts.push(json.updatedLabel);
      if (json.stale) parts.push("缓存");
      updatedEl.textContent = parts.join(" · ");
    }
    if (attrEl && json.attribution && json.attribution.url) {
      attrEl.href = safeExternalUrl(json.attribution.url);
    }

    grid.replaceChildren();
    let renderedCount = 0;
    platforms.forEach((p) => {
      if (!p || typeof p !== "object" || !Number.isFinite(p.rp)) return;
      const platKey = PRED_PLAT_KEYS.has(p.key) ? p.key : "OTHER";
      const tile = el("article", "pred-plat-card");
      tile.dataset.platform = platKey;

      const platHead = el("div", "pred-plat-head");
      const platBar = el("span", "pred-plat-dot");
      platBar.setAttribute("aria-hidden", "true");
      platHead.append(platBar, el("span", "pred-plat-name", p.label || p.key || "Platform"));

      const rpWrap = el("div", "pred-rp-row");
      rpWrap.append(
        el("strong", "pred-rp mono-label", formatInt(p.rp)),
        el("span", "pred-rp-unit mono-label", "RP")
      );

      const deltaDir = p.deltaDir === "up" || p.deltaDir === "down" || p.deltaDir === "eq" ? p.deltaDir : "unknown";
      const deltaLabel = p.deltaText
        || (Number.isFinite(p.delta24h)
          ? (p.delta24h === 0 ? "24h 无变化" : `24h ${p.delta24h > 0 ? "+" : ""}${formatInt(p.delta24h)} RP`)
          : "24h 变化未知");
      const deltaEl = el("span", "pred-delta mono-label", deltaLabel);
      deltaEl.dataset.delta = deltaDir;

      const rows = el("dl", "pred-rows");
      if (Number.isFinite(p.mastersAndPreds)) {
        const dt = el("dt", "", "大师及猎杀*");
        const dd = el("dd", "mono-label", formatInt(p.mastersAndPreds));
        rows.append(dt, dd);
      }
      if (Number.isFinite(p.sevenDaysAgoRp)) {
        const dt = el("dt", "", "7 天前门槛");
        const dd = el("dd", "mono-label", `${formatInt(p.sevenDaysAgoRp)} RP`);
        rows.append(dt, dd);
      }

      tile.append(platHead, rpWrap, deltaEl);
      if (rows.childNodes.length > 0) tile.appendChild(rows);
      grid.appendChild(tile);
      renderedCount += 1;
    });

    card.hidden = renderedCount === 0;
  }

  async function loadPredatorData() {
    const card = $("#predator-card");
    if (!card) return;
    if (window.location.protocol === "file:") {
      card.hidden = true;
      return;
    }
    try {
      const json = await fetchJsonWithTimeout("./api/predator", 8000, "no-store");
      if (!json || json.ok !== true || !Array.isArray(json.platforms) || json.platforms.length === 0) {
        card.hidden = true;
        return;
      }
      renderPredatorData(json);
    } catch {
      card.hidden = true;
    }
  }

  function initPredator() {
    loadPredatorData();
  }

  function renderShopChips() {
    const wrap = $("#shop-filter-chips");
    if (!wrap) return;
    wrap.replaceChildren();
    if (!shopData || !Array.isArray(shopData.sections) || shopData.sections.length === 0) return;

    const totalItems = shopData.sections.reduce(
      (sum, sec) => sum + (Array.isArray(sec.items) ? sec.items.length : 0),
      0
    );
    const entries = [{ key: "all", label: "全部", count: totalItems }];
    shopData.sections.forEach((sec, idx) => {
      entries.push({
        key: String(idx),
        label: sec.title || `分区 ${idx + 1}`,
        count: Array.isArray(sec.items) ? sec.items.length : 0
      });
    });

    entries.forEach((entry) => {
      const btn = el("button", `chip${shopSelectedSection === entry.key ? " is-active" : ""}`);
      btn.type = "button";
      btn.dataset.shopSection = entry.key;
      btn.setAttribute("aria-pressed", String(shopSelectedSection === entry.key));
      btn.append(
        el("span", "", entry.label),
        el("span", "mono-label muted", `(${entry.count})`)
      );
      btn.addEventListener("click", () => {
        shopSelectedSection = entry.key;
        renderShopChips();
        renderShopSections();
      });
      wrap.appendChild(btn);
    });
  }

  function formatShopPrice(price) {
    if (!price || typeof price !== "object") return { main: "价格未注明", regular: null };
    if (price.label) return { main: String(price.label), regular: null };
    if (typeof price.amount === "number" && Number.isFinite(price.amount)) {
      if (price.amount === 0) return { main: "免费", regular: null };
      const currency = price.currency || "Apex Coins";
      const main = `${formatInt(price.amount)} ${currency}`;
      const regular = typeof price.regular === "number" && Number.isFinite(price.regular) && price.regular > price.amount
        ? formatInt(price.regular)
        : null;
      return { main, regular };
    }
    return { main: "价格未注明", regular: null };
  }

  function renderShopSections() {
    const container = $("#shop-sections");
    const empty = $("#shop-empty");
    const emptyText = $("#shop-empty-text");
    const countEl = $("#shop-count");
    if (!container || !empty || !countEl) return;

    container.replaceChildren();
    if (!shopData || !Array.isArray(shopData.sections) || shopData.sections.length === 0) {
      countEl.textContent = "";
      if (emptyText) emptyText.textContent = "商店数据暂不可用，请稍后刷新查看。";
      empty.hidden = false;
      return;
    }

    const visibleSections = shopSelectedSection === "all"
      ? shopData.sections
      : shopData.sections.filter((_, idx) => String(idx) === shopSelectedSection);

    let shownCount = 0;
    visibleSections.forEach((sec) => {
      const items = Array.isArray(sec.items) ? sec.items : [];
      if (items.length === 0) return;

      const group = el("div", "shop-group");
      const head = el("div", "shop-group-head");
      const titleWrap = el("div", "shop-group-title-wrap");
      titleWrap.append(
        el("h3", "shop-group-title", sec.title || "Featured"),
        el("span", "shop-group-count mono-label", `${items.length} 件`)
      );
      if (sec.upcoming) titleWrap.appendChild(el("span", "shop-badge is-upcoming mono-label", "即将上架"));
      const secEndsLabel = sec.endsAt ? formatShopRemaining(sec.endsAt, null) : "周期未注明";
      const secTimer = el("span", "shop-group-timer mono-label", secEndsLabel);
      if (sec.endsAt) secTimer.dataset.endsAt = sec.endsAt;
      head.append(titleWrap, secTimer);

      const grid = el("div", "shop-grid");
      items.forEach((item) => {
        if (!item || typeof item !== "object" || !item.name) return;
        const rarityObj = item.rarity && typeof item.rarity === "object" ? item.rarity : {};
        const rarityKey = SHOP_RARITY_KEYS.has(rarityObj.key) ? rarityObj.key : "unknown";
        const card = el("article", "shop-item");
        card.dataset.rarity = rarityKey;

        const topRow = el("div", "shop-item-top");
        const rarityLabel = rarityObj.name || "未标注稀有度";
        topRow.appendChild(el("span", "shop-item-rarity mono-label", rarityLabel));

        const tagsWrap = el("div", "shop-item-tags");
        if (item.badge) tagsWrap.appendChild(el("span", "shop-badge mono-label", item.badge));
        if (item.isBundle) tagsWrap.appendChild(el("span", "shop-badge mono-label", "同捆包"));
        if (item.soldOut) tagsWrap.appendChild(el("span", "shop-badge is-soldout mono-label", "已售罄"));
        if (tagsWrap.childNodes.length > 0) topRow.appendChild(tagsWrap);

        const nameEl = el("h4", "shop-item-name", item.name);
        const typeText = item.typeZh || item.type || "商店物品";
        const typeEl = el("p", "shop-item-type", typeText);

        const foot = el("div", "shop-item-foot");
        const priceInfo = formatShopPrice(item.price);
        const priceWrap = el("div", "shop-item-price-wrap");
        priceWrap.appendChild(el("strong", "shop-item-price mono-label", priceInfo.main));
        if (priceInfo.regular) {
          priceWrap.appendChild(el("span", "shop-item-regular mono-label", priceInfo.regular));
        }

        const avail = item.availability && typeof item.availability === "object" ? item.availability : {};
        const untilIso = avail.until || sec.endsAt || null;
        const timerEl = el("span", "shop-item-timer mono-label", formatShopRemaining(untilIso, avail.untilLabel));
        if (untilIso) timerEl.dataset.endsAt = untilIso;
        if (avail.untilLabel) timerEl.dataset.untilLabel = avail.untilLabel;

        foot.append(priceWrap, timerEl);
        card.append(topRow, nameEl, typeEl, foot);
        grid.appendChild(card);
        shownCount += 1;
      });

      if (grid.childNodes.length > 0) {
        group.append(head, grid);
        container.appendChild(group);
      }
    });

    const totalAll = shopData.sections.reduce((s, sec) => s + (Array.isArray(sec.items) ? sec.items.length : 0), 0);
    countEl.textContent = `显示 ${shownCount} / ${totalAll} 件商品 · 纯文字展示（无外链图）`;
    empty.hidden = shownCount > 0;
  }

  function tickShopTimers() {
    $$("#shop-sections [data-ends-at]").forEach((node) => {
      node.textContent = formatShopRemaining(node.dataset.endsAt, node.dataset.untilLabel || null);
    });
  }

  async function loadShopData() {
    const badge = $("#shop-source-badge");
    const stateEl = $("#shop-data-state");
    const attrEl = $("#shop-attribution");
    const empty = $("#shop-empty");
    const emptyText = $("#shop-empty-text");

    if (window.location.protocol === "file:") {
      if (badge) badge.textContent = "商店暂不可用（file:// 模式）";
      if (stateEl) stateEl.textContent = "数据源：需通过服务端访问";
      if (emptyText) emptyText.textContent = "本地 file:// 模式无法访问 /apex/api/shop 代理接口。";
      if (empty) empty.hidden = false;
      return;
    }

    try {
      const json = await fetchJsonWithTimeout("./api/shop", 10_000, "no-store");
      if (!json || json.ok !== true || !Array.isArray(json.sections) || json.sections.length === 0) {
        throw new Error("Invalid shop payload");
      }
      shopData = json;
      if (attrEl && json.attribution && json.attribution.url) {
        attrEl.href = safeExternalUrl(json.attribution.url);
      }
      const dateLabel = json.shopDate || (json.updatedAt ? json.updatedAt.slice(0, 10) : "");
      if (badge) {
        badge.textContent = dateLabel
          ? `实时商店 · ${dateLabel}${json.stale ? "（缓存）" : ""}`
          : `实时商店${json.stale ? "（缓存）" : ""}`;
      }
      if (stateEl) {
        stateEl.textContent = json.stale
          ? "数据源：./api/shop（旧缓存回退）"
          : "数据源：./api/shop（itemshop.gg · 缓存 1h）";
      }
      renderShopChips();
      renderShopSections();
      if (!shopTimerInterval) {
        shopTimerInterval = window.setInterval(() => {
          if (!document.hidden) tickShopTimers();
        }, 60_000);
      }
    } catch {
      shopData = null;
      if (badge) badge.textContent = "商店数据暂不可用";
      if (stateEl) stateEl.textContent = "数据源：./api/shop 暂不可用";
      renderShopChips();
      renderShopSections();
    }
  }

  function initShop() {
    loadShopData();
  }

  function initNews() {
    $$("#news-sort-tabs .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        newsSort = btn.dataset.sort === "date" ? "date" : "heat";
        $$("#news-sort-tabs .seg-btn").forEach((b) => {
          const active = b === btn;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-selected", String(active));
        });
        renderNewsCards();
      });
    });

    const resetBtn = $("#news-reset");
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        newsCategory = "all";
        renderNewsChips();
        renderNewsCards();
      });
    }

    // 先渲染内嵌示例数据避免空白闪烁，再异步尝试读取 ./news.json
    renderNewsHeaderState();
    renderNewsChips();
    renderNewsCards();
    loadNewsData();
  }

  /* =====================================================================
     02 地图轮换模块（真数据优先：./api/rotation；失败回退内置数据并重试）
     ===================================================================== */
  const ROTATION_MODE_KEYS = { br: "battle_royale", ranked: "ranked", mixtape: "mixtape" };

  function slotDisplayName(slot, fallbackMap) {
    if (!slot) return fallbackMap ? fallbackMap.name : "—";
    const base = slot.mapZh || slot.map || (fallbackMap && fallbackMap.name) || "—";
    return slot.subModeZh ? `${base} · ${slot.subModeZh}` : base;
  }
  function slotDisplayEn(slot, fallbackMap) {
    if (!slot) return fallbackMap ? fallbackMap.en : "";
    const base = slot.map || (fallbackMap && fallbackMap.en) || "";
    return slot.subMode ? `${base} - ${slot.subMode}` : base;
  }
  function slotWindowLabel(slot) {
    if (!slot || !slot.startBangkok || !slot.endBangkok) return "";
    return `${slot.startBangkok.slice(11, 16)}–${slot.endBangkok.slice(11, 16)}（曼谷）`;
  }

  // 统一视图模型：真数据与回退数据同形，渲染层不用分支猜字段
  function getRotationView(mode) {
    const liveMode = rotationData && rotationData.modes ? rotationData.modes[ROTATION_MODE_KEYS[mode]] : null;
    if (liveMode && liveMode.current && Number.isFinite(liveMode.current.end)) {
      const cur = liveMode.current;
      const nxt = liveMode.next || (Array.isArray(liveMode.upcoming) ? liveMode.upcoming[0] : null);
      const nowSec = Math.floor(Date.now() / 1000);
      return {
        isLive: true,
        stale: rotationStale || cur.end <= nowSec,
        currentSlot: cur,
        nextSlot: nxt || null,
        currentId: cur.mapId || null,
        nextId: nxt ? nxt.mapId || null : null,
        totalSec: Math.max(1, cur.end - cur.start),
        remainingSec: Math.max(0, cur.end - nowSec),
        endSec: cur.end,
        durationLabel: nxt
          ? `本轮 ${cur.durationMins || Math.round((cur.end - cur.start) / 60)} 分钟 · ${slotWindowLabel(cur)}`
          : `本轮 ${cur.durationMins || Math.round((cur.end - cur.start) / 60)} 分钟`,
      };
    }
    const s = SAMPLE_ROTATIONS[mode];
    return {
      isLive: false, stale: false, currentSlot: null, nextSlot: null,
      currentId: s.current, nextId: s.next,
      totalSec: s.totalSec, remainingSec: remainingSec, endSec: 0,
      durationLabel: s.durationLabel,
    };
  }

  function renderRotationBadge(view) {
    const badge = $("#rotation-source-badge");
    const pill = $("#rotation-status-pill");
    const nextPill = $("#rotation-next-pill");
    const timerLabel = $("#rotation-timer-label");
    if (!badge || !pill) return;
    if (view.isLive && !view.stale) {
      const fetched = rotationData.fetchedAtBangkok ? rotationData.fetchedAtBangkok.slice(11, 16) : "";
      badge.textContent = fetched ? `实时轮换 · 更新于 ${fetched}` : "实时轮换";
      pill.classList.add("is-live");
      pill.innerHTML = '<span class="status-dot" aria-hidden="true"></span>当前轮换';
      if (nextPill) nextPill.textContent = "下一张";
      if (timerLabel) timerLabel.textContent = "剩余时间";
    } else if (view.isLive && view.stale) {
      badge.textContent = "缓存数据（已过期）· 正在重试";
      pill.classList.remove("is-live");
      pill.textContent = "当前轮换（缓存）";
      if (nextPill) nextPill.textContent = "下一张（缓存）";
      if (timerLabel) timerLabel.textContent = "剩余时间（缓存）";
    } else if (!rotationLoadFailed) {
      badge.textContent = "实时轮换加载中…";
      pill.classList.remove("is-live");
      pill.textContent = "当前轮换";
      if (nextPill) nextPill.textContent = "下一张";
      if (timerLabel) timerLabel.textContent = "剩余时间";
    } else {
      badge.textContent = "实时接口暂不可用 · 自动重试中";
      pill.classList.remove("is-live");
      pill.textContent = "当前轮换";
      if (nextPill) nextPill.textContent = "下一张";
      if (timerLabel) timerLabel.textContent = "剩余时间";
    }
  }

  function renderRotationView() {
    const view = getRotationView(currentMode);
    totalSec = view.totalSec;
    if (view.isLive) remainingSec = view.remainingSec;
    if (!view.isLive && !rotationLoadFailed) {
      // 加载中：保持中性占位，不先闪内置地图冒充当前轮换
      renderRotationBadge(view);
      updateTimerUI();
      return;
    }
    const currentMap = (view.currentId && MAPS[view.currentId]) || null;
    const activeMap = currentMap;
    const nextMap = (view.nextId && MAPS[view.nextId]) || null;

    const imgEl = $("#current-map-img");
    if (activeMap) {
      imgEl.src = activeMap.img;
      imgEl.alt = `${activeMap.name} 地图全景`;
      $("#current-map-code").textContent = `MAP // ${activeMap.code}`;
    } else {
      imgEl.src = "./assets/hero-keyart.jpg";
      imgEl.alt = "Apex Legends 主视觉";
      $("#current-map-code").textContent = "MAP // --";
    }
    if (view.currentSlot) {
      $("#current-map-name").textContent = slotDisplayName(view.currentSlot, activeMap);
      $("#current-map-en").textContent = slotDisplayEn(view.currentSlot, activeMap);
      const parentZh = view.currentSlot.parentMapZh;
      const isSmallMap = parentZh && view.currentSlot.mapZh !== parentZh;
      $("#current-map-note").textContent = isSmallMap
        ? `所属主图：${parentZh}${view.currentSlot.subModeZh ? ` · ${view.currentSlot.subModeZh}` : ""}。${activeMap ? activeMap.note : ""}`
        : (activeMap ? activeMap.note : "");
    } else if (activeMap) {
      $("#current-map-name").textContent = activeMap.name;
      $("#current-map-en").textContent = activeMap.en;
      $("#current-map-note").textContent = activeMap.note;
    }

    renderRotationBadge(view);

    const nextImg = $("#next-map-img");
    if (nextMap) {
      nextImg.src = nextMap.img;
      nextImg.alt = `${nextMap.name} 地图全景`;
    } else {
      nextImg.src = "./assets/hero-keyart.jpg";
      nextImg.alt = "Apex Legends 主视觉";
    }
    $("#next-map-name").textContent = view.nextSlot
      ? slotDisplayName(view.nextSlot, nextMap)
      : (nextMap ? nextMap.name : "待公布");
    $("#next-map-en").textContent = view.nextSlot
      ? slotDisplayEn(view.nextSlot, nextMap)
      : (nextMap ? nextMap.en : "");
    $("#next-map-meta").textContent = view.nextSlot
      ? `下一轮 ${view.nextSlot.durationMins || Math.round((view.nextSlot.end - view.nextSlot.start) / 60)} 分钟 · ${slotWindowLabel(view.nextSlot)}`
      : view.durationLabel;
    updateTimerUI();
  }

  function updateTimerUI() {
    const view = getRotationView(currentMode);
    if (!view.isLive && !rotationLoadFailed) {
      $("#rotation-timer").textContent = "--:--:--";
      $("#rotation-progress").style.transform = "scaleX(0)";
      $("#next-map-window").textContent = "加载中…";
      return;
    }
    if (view.isLive) {
      remainingSec = view.remainingSec;
      totalSec = view.totalSec;
    }
    $("#rotation-timer").textContent = formatDuration(remainingSec);
    const ratio = totalSec > 0 ? Math.min(1, Math.max(0, (totalSec - remainingSec) / totalSec)) : 0;
    $("#rotation-progress").style.transform = `scaleX(${ratio.toFixed(4)})`;
    const minsLeft = Math.max(0, Math.ceil(remainingSec / 60));
    $("#next-map-window").textContent = remainingSec <= 0
      ? "即将换图…"
      : minsLeft >= 120 ? `约 ${Math.round(minsLeft / 60)}h 后` : `约 +${minsLeft}m 后`;
    // 真数据倒计时归零：延迟数秒只刷新一次，避免卡在 00:00:00 或高频重试
    if (view.isLive && remainingSec <= 0 && rotationExpiryHandledEnd !== view.endSec) {
      rotationExpiryHandledEnd = view.endSec;
      window.setTimeout(() => loadRotationData(), 4000);
    }
  }

  function scheduleRotationRefresh() {
    if (rotationRefreshTimer) window.clearTimeout(rotationRefreshTimer);
    if (!rotationData || !rotationData.modes) return;
    const nowSec = Math.floor(Date.now() / 1000);
    let soonestEnd = Infinity;
    Object.values(ROTATION_MODE_KEYS).forEach((key) => {
      const cur = rotationData.modes[key] && rotationData.modes[key].current;
      if (cur && Number.isFinite(cur.end)) soonestEnd = Math.min(soonestEnd, cur.end);
    });
    if (!Number.isFinite(soonestEnd)) return;
    const delayMs = Math.min(600_000, Math.max(15_000, (soonestEnd - nowSec + 4) * 1000));
    rotationRefreshTimer = window.setTimeout(() => loadRotationData(), delayMs);
  }

  async function loadRotationData() {
    if (rotationLoadInflight) return rotationLoadInflight;
    if (window.location.protocol === "file:") {
      rotationData = null;
      rotationLoadFailed = true;
      renderRotationView();
      return null;
    }
    rotationLoadInflight = (async () => {
      try {
        const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        const timeoutId = ctrl ? window.setTimeout(() => ctrl.abort(), 8000) : null;
        let res;
        try {
          res = await fetch("./api/rotation", {
            cache: "no-store",
            signal: ctrl ? ctrl.signal : undefined,
          });
        } finally {
          if (timeoutId) window.clearTimeout(timeoutId);
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (!json || json.isSample !== false || !json.modes || !json.modes.battle_royale) {
          throw new Error("Invalid rotation payload");
        }
        rotationData = json;
        rotationStale = Boolean(json.stale);
        rotationLoadFailed = false;
        renderRotationView();
        scheduleRotationRefresh();
        return json;
      } catch {
        if (!rotationData) rotationLoadFailed = true;
        else rotationStale = true;
        renderRotationView();
        // 无论首次失败还是刷新失败都自动重试，不卡在回退数据上
        if (rotationRefreshTimer) window.clearTimeout(rotationRefreshTimer);
        rotationRefreshTimer = window.setTimeout(() => loadRotationData(), 60_000);
        return null;
      } finally {
        rotationLoadInflight = null;
      }
    })();
    return rotationLoadInflight;
  }

  function initRotation() {
    $$("#rotation-mode-tabs .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentMode = btn.dataset.mode;
        const view = getRotationView(currentMode);
        if (!view.isLive) {
          remainingSec = SAMPLE_ROTATIONS[currentMode].remainingSec;
          totalSec = SAMPLE_ROTATIONS[currentMode].totalSec;
        }
        $$("#rotation-mode-tabs .seg-btn").forEach((b) => {
          const active = b === btn;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-selected", String(active));
        });
        renderRotationView();
      });
    });

    // 先显示加载态，拉到真数据再渲染；失败才回退内置数据
    renderRotationView();
    loadRotationData();
    // iOS Safari 后退缓存恢复时重新拉取，避免停留在旧页面状态
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) loadRotationData();
    });

    window.setInterval(() => {
      if (document.hidden) return;
      const view = getRotationView(currentMode);
      if (!view.isLive && remainingSec > 0) {
        remainingSec -= 1;
      } else if (!view.isLive) {
        remainingSec = totalSec;
      }
      updateTimerUI();
    }, 1000);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) updateTimerUI();
    });
  }

  /* =====================================================================
     03 个人战绩模块
     ===================================================================== */
  function loadStats() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_STATS };
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_STATS, ...parsed, isCustom: true };
    } catch {
      return { ...DEFAULT_STATS };
    }
  }

  function saveStats(next) {
    statsState = next;
    try {
      if (next.isCustom) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } else {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // 隐私模式可能禁用 localStorage，忽略即可
    }
  }

  function renderStats() {
    $("#stat-player-name").textContent = statsState.name || DEFAULT_STATS.name;
    $("#stat-platform").textContent = statsState.platform || "PC";
    $("#stat-rank").textContent = statsState.rank || DEFAULT_STATS.rank;
    $("#stat-kd").textContent = statsState.kd || "—";
    $("#stat-wins").textContent = statsState.wins ?? "—";
    $("#stat-avg-dmg").textContent = statsState.avgDmg ?? "—";
    const rate = String(statsState.winRate ?? "").replace(/%$/, "");
    $("#stat-win-rate").textContent = rate ? `${rate}%` : "—";

    const badge = $("#stats-source-badge");
    const note = $("#stat-season-note");
    if (statsState.isCustom) {
      badge.textContent = "本地试填";
      note.textContent = "已保存在当前浏览器 localStorage · 未上传服务器";
    } else {
      badge.textContent = "示例数据";
      note.textContent = "占位赛季存档 · 数据非真实战绩";
    }

    const editForm = $("#stats-edit-form");
    editForm.elements.name.value = statsState.name;
    editForm.elements.rank.value = statsState.rank;
    editForm.elements.kd.value = statsState.kd;
    editForm.elements.wins.value = statsState.wins;
    editForm.elements.avgDmg.value = statsState.avgDmg;
    editForm.elements.winRate.value = rate;
  }

  function renderMains() {
    const grid = $("#mains-grid");
    grid.innerHTML = DEFAULT_MAINS.map((m) => {
      const leg = LEGENDS.find((l) => l.id === m.legendId);
      if (!leg) return "";
      const role = ROLES[leg.role];
      return `
        <article class="main-card" data-accent="${leg.role}">
          <div class="role-emblem" aria-hidden="true">
            <svg viewBox="0 0 24 24">${role.svg}</svg>
          </div>
          <div class="main-card-body">
            <h4>${leg.name}</h4>
            <p>${role.label} · ${leg.en}</p>
          </div>
          <div class="main-stat">
            <strong>${m.kills}</strong>
            <span>示例击杀 / ${m.wins} 胜</span>
          </div>
        </article>`;
    }).join("");
  }

  function initStats() {
    renderStats();
    renderMains();

    $("#stats-lookup-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const id = $("#player-id-input").value.trim();
      const plat = $("#player-platform").value;
      const fb = $("#lookup-feedback");
      if (!id) {
        fb.textContent = "请输入玩家 ID 后测试（当前为静态原型，尚未连接查询 API）。";
        return;
      }
      fb.textContent = `已记录示例查询目标：${id}（${plat}）。当前原型未接入后端代理 API，暂不拉取真实战绩；你可点击右上角「本地试填」体验手动档案模式。`;
    });

    const toggleBtn = $("#toggle-stats-editor");
    const editorPanel = $("#stats-editor");
    toggleBtn.addEventListener("click", () => {
      const expanded = toggleBtn.getAttribute("aria-expanded") === "true";
      toggleBtn.setAttribute("aria-expanded", String(!expanded));
      editorPanel.hidden = expanded;
      if (!expanded && !isReducedMotion()) {
        editorPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });

    $("#stats-edit-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      saveStats({
        name: String(fd.get("name") || DEFAULT_STATS.name).trim(),
        platform: $("#player-platform").value,
        rank: String(fd.get("rank") || DEFAULT_STATS.rank).trim(),
        kd: String(fd.get("kd") || DEFAULT_STATS.kd).trim(),
        wins: Number(fd.get("wins") || 0),
        avgDmg: Number(fd.get("avgDmg") || 0),
        winRate: String(fd.get("winRate") || "0").trim(),
        isCustom: true
      });
      renderStats();
      flashConfirm(e.currentTarget.querySelector('button[type="submit"]'));
      $("#lookup-feedback").textContent = "已更新本地试填数据（仅保存在你的浏览器）。";
    });

    $("#reset-stats-btn").addEventListener("click", () => {
      saveStats({ ...DEFAULT_STATS });
      renderStats();
      $("#lookup-feedback").textContent = "已恢复默认示例数据。";
    });
  }

  /* =====================================================================
     04 传奇与武器资料卡模块
     ===================================================================== */
  function renderFilterChips() {
    const wrap = $("#filter-chips");
    if (catalogType === "legends") {
      const items = [
        { key: "all", label: "全部", icon: "" },
        ...Object.entries(ROLES).map(([key, r]) => ({
          key,
          label: r.label,
          icon: `<svg viewBox="0 0 24 24" aria-hidden="true">${r.svg}</svg>`
        }))
      ];
      wrap.innerHTML = items
        .map(
          (i) => `
          <button
            type="button"
            class="chip${catalogFilter === i.key ? " is-active" : ""}"
            data-filter="${i.key}"
            data-accent="${i.key}"
            aria-pressed="${catalogFilter === i.key}"
          >${i.icon}<span>${i.label}</span></button>`
        )
        .join("");
    } else {
      const items = [
        { key: "all", label: "全部", swatch: false },
        ...Object.entries(AMMO).map(([key, a]) => ({
          key,
          label: a.label,
          swatch: true
        }))
      ];
      wrap.innerHTML = items
        .map(
          (i) => `
          <button
            type="button"
            class="chip${catalogFilter === i.key ? " is-active" : ""}"
            data-filter="${i.key}"
            data-accent="${i.key}"
            aria-pressed="${catalogFilter === i.key}"
          >${i.swatch ? '<span class="ammo-swatch" aria-hidden="true"></span>' : ""}<span>${i.label}</span></button>`
        )
        .join("");
    }

    $$(".chip", wrap).forEach((btn) => {
      btn.addEventListener("click", () => {
        catalogFilter = btn.dataset.filter;
        renderFilterChips();
        renderCatalogCards();
      });
    });
  }

  const SVG_NS = "http://www.w3.org/2000/svg";

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgIcon(markup, viewBox = "0 0 24 24", className = "icon") {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("aria-hidden", "true");
    if (className) svg.setAttribute("class", className);
    // 仅解析本文件内置的静态受控 SVG 矢量路径常量
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<svg xmlns="${SVG_NS}">${markup}</svg>`, "image/svg+xml");
    Array.from(doc.documentElement.childNodes).forEach((child) => {
      svg.appendChild(document.importNode(child, true));
    });
    return svg;
  }

  function buildAlterSpotlightCard(l) {
    const r = ROLES[l.role];
    const card = el("article", "alter-featured-card");
    card.id = "alter-card";
    card.setAttribute("aria-label", "變幻 Alter 传奇专卡");

    // 左侧：迷你虚空传送门 + 官方透明立绘 + 相位残影
    const visual = el("div", "alter-card-visual");
    const miniBg = el("div", "mini-portal-bg");
    miniBg.setAttribute("aria-hidden", "true");
    const miniRingA = el("div", "mini-portal-ring is-a");
    miniRingA.setAttribute("aria-hidden", "true");
    const miniRingB = el("div", "mini-portal-ring is-b");
    miniRingB.setAttribute("aria-hidden", "true");
    visual.append(miniBg, miniRingA, miniRingB);

    const fig = el("div", "alter-card-figure");
    const mainImg = el("img", "alter-card-img");
    mainImg.src = "./assets/alter-portrait.png";
    mainImg.alt = "Apex 传奇「變幻」(Alter) 官方立绘";
    mainImg.width = 540;
    mainImg.height = 604;
    mainImg.loading = "lazy";
    mainImg.decoding = "async";

    fig.append(mainImg);
    visual.appendChild(fig);

    const badgeTop = el("span", "alter-card-code mono-label", `${l.no} // ${l.en.toUpperCase()}`);
    const badgeArt = el("span", "alter-art-credit mono-label", "EA 官方立绘");
    visual.append(badgeTop, badgeArt);

    // 右侧：档案与三技能详述
    const body = el("div", "alter-card-body");

    const topRow = el("div", "alter-card-top");
    const rolePill = el("span", "alter-role-pill");
    rolePill.append(svgIcon(r.svg, "0 0 24 24", "icon"), el("span", "", `${r.label} · ${r.en}`));
    const verifiedBadge = el("span", "verified-badge", "查证资料 · 机制以最新补丁为准");
    topRow.append(rolePill, verifiedBadge);

    const headBlock = el("div", "alter-card-heading");
    const titleWrap = el("div", "alter-title-glitch");
    titleWrap.dataset.text = l.name;
    const h3 = el("h3", "alter-card-title", l.name);
    const enSpan = el("span", "alter-card-en mono-label", `${l.en} · ${l.title} (${l.titleEn})`);
    titleWrap.appendChild(h3);
    headBlock.append(titleWrap, enSpan);

    const metaLine = el("p", "alter-card-lore", `${l.season} · 本名：${l.realName} — ${l.summary}`);

    const abilitiesWrap = el("div", "alter-abilities");
    const specs = [
      { kind: "passive", tag: "被动 PASSIVE", name: l.passiveName, en: l.passiveEn, desc: l.passive },
      { kind: "tactical", tag: "战术 TACTICAL", name: l.tacticalName, en: l.tacticalEn, desc: l.tactical },
      { kind: "ultimate", tag: "终极 ULTIMATE", name: l.ultimateName, en: l.ultimateEn, desc: l.ultimate }
    ];

    specs.forEach((ab) => {
      const box = el("div", `alter-ability is-${ab.kind}`);
      const abHead = el("div", "alter-ability-head");
      abHead.append(
        svgIcon(ALTER_ABILITY_ICONS[ab.kind], "0 0 24 24", "icon alter-ab-icon"),
        el("span", "alter-ab-tag mono-label", ab.tag)
      );
      const abTitle = el("strong", "alter-ab-name", `${ab.name} · ${ab.en}`);
      const abDesc = el("p", "alter-ab-desc", ab.desc);
      box.append(abHead, abTitle, abDesc);
      abilitiesWrap.appendChild(box);
    });

    const actions = el("div", "alter-card-actions");
    const detailBtn = el("button", "btn btn-void");
    detailBtn.type = "button";
    detailBtn.append(
      svgIcon('<path d="M4 6h16M4 12h10M4 18h14"/>', "0 0 24 24", "icon"),
      el("span", "", "档案与补丁演进")
    );
    detailBtn.addEventListener("click", () => openDetailDialog("legend", l.id));

    const warpBackBtn = el("button", "btn btn-void-ghost");
    warpBackBtn.type = "button";
    warpBackBtn.dataset.portalJump = "top";
    warpBackBtn.append(
      svgIcon('<ellipse cx="12" cy="12" rx="7" ry="10"/><path d="M12 6c2 2 2 10 0 12"/>', "0 0 24 24", "icon"),
      el("span", "", "相位跃迁回漩涡")
    );
    actions.append(detailBtn, warpBackBtn);

    body.append(topRow, headBlock, metaLine, abilitiesWrap, actions);
    card.append(visual, body);
    return card;
  }

  function renderCatalogCards() {
    const q = catalogQuery.trim().toLowerCase();
    const spotlightSlot = $("#alter-spotlight-slot");
    const grid = $("#catalog-grid");
    const empty = $("#catalog-empty");
    const countEl = $("#catalog-count");

    let list = [];
    if (catalogType === "legends") {
      list = LEGENDS.filter((l) => {
        const matchFilter = catalogFilter === "all" || l.role === catalogFilter;
        const hay = `${l.name} ${l.en} ${l.title || ""} ${l.titleEn || ""} ${ROLES[l.role].label} ${l.summary} ${l.keywords || ""}`.toLowerCase();
        return matchFilter && (!q || hay.includes(q));
      });
      const featured = list.find((l) => l.featured);
      const regular = list.filter((l) => !l.featured);

      if (spotlightSlot) {
        spotlightSlot.replaceChildren();
        if (featured) {
          spotlightSlot.hidden = false;
          spotlightSlot.appendChild(buildAlterSpotlightCard(featured));
        } else {
          spotlightSlot.hidden = true;
        }
      }

      const regularTotal = LEGENDS.filter((l) => !l.featured).length;
      countEl.textContent = `显示 ${list.length} / ${LEGENDS.length} 位传奇（1 张變幻查证专卡 + ${regularTotal} 位示例传奇）`;
      grid.innerHTML = regular
        .map((l) => {
          const r = ROLES[l.role];
          return `
            <button type="button" class="entity-card" data-kind="legend" data-id="${l.id}" data-accent="${l.role}">
              <div class="entity-visual">
                <span class="entity-num">${l.no}</span>
                <svg class="legend-glyph" viewBox="0 0 24 24" aria-hidden="true">${r.svg}</svg>
                <span class="entity-placeholder-label">头像占位 SVG</span>
              </div>
              <div class="entity-body">
                <div class="entity-title-row">
                  <h3>${l.name}</h3>
                  <span class="entity-en">${l.en}</span>
                </div>
                <span class="entity-role">${r.label} · ${r.en}</span>
                <p class="entity-summary">${l.summary}</p>
                <div class="entity-cta">
                  <span>技能与定位示例</span>
                  <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
                </div>
              </div>
            </button>`;
        })
        .join("");
    } else {
      if (spotlightSlot) {
        spotlightSlot.replaceChildren();
        spotlightSlot.hidden = true;
      }
      list = WEAPONS.filter((w) => {
        const matchFilter = catalogFilter === "all" || w.ammo === catalogFilter;
        const hay = `${w.name} ${w.en} ${w.category} ${AMMO[w.ammo].label} ${w.summary} ${w.keywords || ""}`.toLowerCase();
        return matchFilter && (!q || hay.includes(q));
      });
      countEl.textContent = `显示 ${list.length} / ${WEAPONS.length} 把示例武器（带 * 号均为 UI 占位示例数值）`;
      grid.innerHTML = list
        .map((w) => {
          const a = AMMO[w.ammo];
          return `
            <button type="button" class="entity-card" data-kind="weapon" data-id="${w.id}" data-accent="${w.ammo}">
              <div class="entity-visual">
                <span class="entity-num">${w.no}</span>
                <svg class="weapon-sketch" viewBox="0 0 200 68" aria-hidden="true">${WEAPON_SKETCHES[w.sketch]}</svg>
                <span class="entity-placeholder-label">线稿占位 SVG</span>
              </div>
              <div class="entity-body">
                <div class="entity-title-row">
                  <h3>${w.name}</h3>
                  <span class="entity-en">${w.category}</span>
                </div>
                <span class="entity-role">${a.label}弹药</span>
                <p class="entity-summary">${w.summary}</p>
                <div class="entity-metrics">
                  <div><span>单发</span><strong>${w.dmg}</strong></div>
                  <div><span>弹匣</span><strong>${w.mag}</strong></div>
                  <div><span>射速</span><strong>${w.rpm}</strong></div>
                </div>
              </div>
            </button>`;
        })
        .join("");
    }

    empty.hidden = list.length > 0;
    $$(".entity-card", grid).forEach((card) => {
      card.addEventListener("click", () => openDetailDialog(card.dataset.kind, card.dataset.id));
    });
  }

  function openDetailDialog(kind, id) {
    const dialog = $("#detail-dialog");
    const kicker = $("#dialog-kicker");
    const title = $("#dialog-title");
    const body = $("#dialog-body");
    const badge = $("#dialog-badge");

    const isAlter = kind === "legend" && id === "alter";
    dialog.classList.toggle("is-alter-dialog", isAlter);
    if (badge) {
      badge.textContent = isAlter ? "查证资料 · 数值以最新补丁为准" : "示例数据 · 非实时补丁值";
      badge.classList.toggle("is-verified", isAlter);
    }

    if (kind === "legend") {
      const l = LEGENDS.find((x) => x.id === id);
      if (!l) return;
      const r = ROLES[l.role];

      if (isAlter) {
        kicker.textContent = `ALTER // ${l.titleEn.toUpperCase()} · ${l.no}`;
        title.textContent = `${l.name} (${l.en}) — ${l.title}`;
        body.replaceChildren();

        const hero = el("div", "alter-dialog-banner");
        const bannerImg = el("img", "alter-dialog-banner-img");
        bannerImg.src = "./assets/alter-vs-wraith.jpg";
        bannerImg.alt = "變幻撕开虚空传送门与惡靈对峙官方宣传图";
        bannerImg.width = 1280;
        bannerImg.height = 720;
        bannerImg.decoding = "async";
        const bannerNote = el("span", "alter-dialog-banner-note mono-label", "EA S21 官方动作原画（本地副本）");
        hero.append(bannerImg, bannerNote);
        body.appendChild(hero);

        const rows = [
          { label: `档案信息 // ${l.season}`, text: `职能：${r.label}（${r.en} · ${r.perk}）｜本名：${l.realName}` },
          { label: `被动 // ${l.passiveName} (${l.passiveEn})`, text: l.passive },
          { label: `战术 // ${l.tacticalName} (${l.tacticalEn})`, text: l.tactical },
          { label: `终极 // ${l.ultimateName} (${l.ultimateEn})`, text: l.ultimate },
          { label: "战术简注", text: l.tip },
          { label: "版本演进与说明", text: l.patchNote }
        ];
        rows.forEach((item) => {
          const row = el("div", "detail-row is-void");
          row.append(el("strong", "", item.label), el("span", "", item.text));
          body.appendChild(row);
        });

        const srcRow = el("div", "alter-dialog-links");
        const eaLink = el("a", "btn btn-void-ghost", "查看 EA S21 官方补丁说明");
        eaLink.href = safeExternalUrl(l.sourceUrl);
        eaLink.target = "_blank";
        eaLink.rel = "noopener";
        const warpBtn = el("button", "btn btn-void", "相位跃迁回 Hero 漩涡");
        warpBtn.type = "button";
        warpBtn.addEventListener("click", () => {
          if (typeof dialog.close === "function") dialog.close();
          else dialog.removeAttribute("open");
          if (window.ApexAlterFX && typeof window.ApexAlterFX.triggerWarp === "function") {
            window.ApexAlterFX.triggerWarp("top");
          }
        });
        srcRow.append(eaLink, warpBtn);
        body.appendChild(srcRow);
      } else {
        kicker.textContent = `LEGEND // ${r.en.toUpperCase()} · ${l.no}`;
        title.textContent = `${l.name} (${l.en})`;
        body.innerHTML = `
          <div class="detail-row"><strong>职能天赋 // ${r.label}</strong>${r.perk}</div>
          <div class="detail-row"><strong>被动技能（示例）</strong>${l.passive}</div>
          <div class="detail-row"><strong>战术技能（示例）</strong>${l.tactical}</div>
          <div class="detail-row"><strong>终极技能（示例）</strong>${l.ultimate}</div>
          <div class="detail-row"><strong>使用简注</strong>${l.tip}</div>
        `;
      }
    } else {
      const w = WEAPONS.find((x) => x.id === id);
      if (!w) return;
      const a = AMMO[w.ammo];
      kicker.textContent = `WEAPON // ${w.category} · ${w.no}`;
      title.textContent = `${w.name} (${w.en})`;
      body.innerHTML = `
        <div class="detail-metrics">
          <div><span>单发伤害*</span><strong>${w.dmg}</strong></div>
          <div><span>弹匣容量*</span><strong>${w.mag}</strong></div>
          <div><span>射速 RPM*</span><strong>${w.rpm}</strong></div>
        </div>
        <div class="detail-row"><strong>弹药类型</strong>${a.label}弹药（${w.category}）</div>
        <div class="detail-row"><strong>武器简述</strong>${w.summary}</div>
        <div class="detail-row"><strong>定位提示</strong>${w.tip}</div>
      `;
    }

    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
  }

  function initCatalog() {
    const searchInput = $("#catalog-search");
    const clearBtn = $("#catalog-clear");

    $$("#catalog-type-tabs .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        catalogType = btn.dataset.type;
        catalogFilter = "all";
        $$("#catalog-type-tabs .seg-btn").forEach((b) => {
          const active = b === btn;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-selected", String(active));
        });
        renderFilterChips();
        renderCatalogCards();
      });
    });

    searchInput.addEventListener("input", () => {
      catalogQuery = searchInput.value;
      clearBtn.hidden = !catalogQuery;
      renderCatalogCards();
    });

    clearBtn.addEventListener("click", () => {
      catalogQuery = "";
      searchInput.value = "";
      clearBtn.hidden = true;
      searchInput.focus();
      renderCatalogCards();
    });

    $("#catalog-reset").addEventListener("click", () => {
      catalogFilter = "all";
      catalogQuery = "";
      searchInput.value = "";
      clearBtn.hidden = true;
      renderFilterChips();
      renderCatalogCards();
    });

    const dialog = $("#detail-dialog");
    const closeDialog = () => (typeof dialog.close === "function" ? dialog.close() : dialog.removeAttribute("open"));
    $("#dialog-close").addEventListener("click", closeDialog);
    $("#dialog-ok").addEventListener("click", closeDialog);
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) closeDialog();
    });

    // 响应 alter.js 相位跃迁：自动切回传奇 Tab 并重置筛选使變幻专卡可见
    document.addEventListener("apex:reveal-alter", () => {
      catalogType = "legends";
      catalogFilter = "all";
      catalogQuery = "";
      searchInput.value = "";
      clearBtn.hidden = true;
      $$("#catalog-type-tabs .seg-btn").forEach((b) => {
        const active = b.dataset.type === "legends";
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      renderFilterChips();
      renderCatalogCards();
    });

    renderFilterChips();
    renderCatalogCards();
  }

  /* =====================================================================
     05 极简小工具候选
     ===================================================================== */
  function evaluateSquad() {
    const selects = $$("#squad-slots select");
    const roles = selects.map((s) => s.value);
    const has = (r) => roles.includes(r);

    const perks = [
      { label: "造牌/支援箱", ok: has("support") },
      { label: "扫圈/控制台", ok: has("controller") },
      { label: "信标/敌情", ok: has("recon") },
      { label: "突击补给/弹药", ok: has("assault") },
      { label: "机动切入/空投", ok: has("skirmisher") }
    ];

    const missingCore = [];
    if (!has("support")) missingCore.push("支援（无造牌）");
    if (!has("controller") && !has("recon")) missingCore.push("信息或看圈位");
    const note =
      missingCore.length === 0
        ? "基础功能较均衡：既有续航造牌，也有信息/看圈能力。"
        : `可考虑补位：${missingCore.join("、")}。`;

    $("#squad-result").innerHTML = `
      <div class="tool-result-badges">
        ${perks.map((p) => `<span class="perk-pill${p.ok ? " is-ok" : ""}">${p.label}</span>`).join("")}
      </div>
      <div>${note}</div>
    `;
  }

  function initTools() {
    $$("#squad-slots select").forEach((sel) => sel.addEventListener("change", evaluateSquad));
    evaluateSquad();

    let lastPoi = "";
    const rollBtn = $("#roll-drop-btn");
    rollBtn.addEventListener("click", () => {
      const mapId = $("#drop-map-select").value;
      const map = MAPS[mapId] || MAPS["worlds-edge"];
      const candidates = map.pois.filter((p) => p !== lastPoi);
      const poi = candidates[Math.floor(Math.random() * candidates.length)] || map.pois[0];
      lastPoi = poi;
      const rule = DROP_RULES[Math.floor(Math.random() * DROP_RULES.length)];
      $("#drop-poi").textContent = `${map.name} · ${poi}`;
      $("#drop-rule").textContent = rule;
      flashConfirm(rollBtn);
    });
  }

  /* ---------- 悬浮回到顶部：滚动超过一屏才出现 ---------- */
  function initBackToTop() {
    const button = $("#back-to-top");
    if (!button) return;

    let ticking = false;

    const updateVisibility = () => {
      ticking = false;
      const shouldShow = window.scrollY > window.innerHeight;
      if (button.classList.contains("is-visible") === shouldShow) return;
      button.classList.toggle("is-visible", shouldShow);
      button.setAttribute("aria-hidden", String(!shouldShow));
      button.tabIndex = shouldShow ? 0 : -1;
      if (!shouldShow && document.activeElement === button) button.blur();
    };

    const requestUpdate = () => {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(updateVisibility);
    };

    window.addEventListener("scroll", requestUpdate, { passive: true });
    window.addEventListener("resize", requestUpdate, { passive: true });
    window.addEventListener("orientationchange", requestUpdate, { passive: true });

    button.addEventListener("click", () => {
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
    });

    updateVisibility();
  }

  /* ---------- 导航当前区块高亮 ---------- */
  function initScrollSpy() {
    const links = $$(".site-nav .nav-link");
    const sections = links
      .map((a) => document.querySelector(a.getAttribute("href")))
      .filter(Boolean);

    if (!("IntersectionObserver" in window)) return;
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const id = `#${entry.target.id}`;
          links.forEach((a) => {
            const active = a.getAttribute("href") === id;
            a.classList.toggle("is-current", active);
            if (active) a.setAttribute("aria-current", "location");
            else a.removeAttribute("aria-current");
          });
        });
      },
      { rootMargin: "-25% 0px -65% 0px", threshold: 0 }
    );
    sections.forEach((sec) => io.observe(sec));
  }

  /* ---------- 启动 ---------- */
  initNews();
  initShop();
  initRotation();
  initServers();
  initPredator();
  initStats();
  initCatalog();
  initTools();
  initBackToTop();
  initScrollSpy();
})();
