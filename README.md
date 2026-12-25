# Altare 个人站 + AALC 控制台（`output/`）

零依赖、纯内存态、单进程 Node.js 服务（仅使用 `http` / `fs` / `path` / `crypto` 内置模块）。

## 目录结构

```text
output/
├── package.json              # npm start 直接启动 server.js（Node >= 20）
├── server.js                 # 单文件 HTTP 服务 + 安全中间件 + AALC 内存 API
├── .env.example              # 环境变量占位示例（不含任何真实口令）
├── .gitignore
├── public/
│   ├── index.html            # 极简复古首页 /
│   ├── styles.css            # 共用暗色主题与响应式样式（无外部字体/CDN）
│   ├── favicon.svg           # 几何 SVG 图标
│   └── aalc/
│       ├── index.html        # /aalc/ 控制台页面（零内联 JS/CSS）
│       └── aalc.js           # /aalc/ 交互脚本（会话 Cookie、按需截图、防 XSS）
└── agent/
    ├── remote_agent.ps1      # 加固版 Windows PowerShell 5.1 代理（UTF-8 BOM）
    ├── remote_settings.json  # 代理配置模板（token 为占位符）
    ├── 4_启动远程遥控代理.bat
    └── README_电脑端代理说明.md
```

## 快速启动

```bash
export PORT=3000
export AALC_REMOTE_TOKEN="<替换为至少 16 位的强随机口令>"
npm start
```

> 未设置 `AALC_REMOTE_TOKEN`（或长度不足 16 / 为占位符）时，首页 `/` 与 `/health` 仍可访问，但所有受保护的 `/aalc/api/*` 一律返回 `503 AALC_NOT_CONFIGURED` 拒绝服务。

完整部署、验证、回滚与自测记录见根目录的 `部署说明.md`；审计细节见 `审计报告.md`；设计说明与待确认项见 `设计说明.md`、`待拍板清单.md`。
