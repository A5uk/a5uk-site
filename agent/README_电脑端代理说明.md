# 电脑端代理说明（Windows PowerShell 5.1）

把整个 `agent/` 文件夹复制到挂机电脑（建议在 **`admin` 独立桌面** 内打开运行，确保启动 AALC 与截图都在该桌面进行）。

## 1. 填写 `remote_settings.json`

| 字段 | 填法说明 | 默认值 |
| :--- | :--- | :--- |
| `server_base_url` | 个人站 `/aalc` 完整地址，**必须为 `https://`**（结尾不要带 `/`） | `https://a5uk.go.altare.global/aalc` |
| `token` | **必填**：与服务器环境变量 `AALC_REMOTE_TOKEN` 完全一致（≥ 16 位强随机串，严禁保留占位符或提交到 Git） | `<REPLACE_WITH_SAME_AALC_REMOTE_TOKEN>` |
| `allow_insecure_http` | 仅本地 `http://127.0.0.1` 联调时才改 `true`，线上务必保持 `false` | `false` |
| `aalc_dir` | AALC 所在目录（JSON 中反斜杠需双写 `\\`） | `D:\\files\\AALC` |
| `team_id` | 统计进度对应的队伍编号（字母/数字/下划线/连字符） | `1` |
| `exit_mode` | 传给 `AALC.exe start --exit <N>` 的参数（0–9） | `6` |
| `poll_seconds` | 上报与拉取指令间隔（秒，范围 5–300） | `10` |
| `stall_minutes` | 日志多久未更新判定为「疑似卡死」（分钟，范围 2–120） | `8` |
| `enable_screenshot` | 是否响应远程 `screenshot` 指令 | `true` |
| `max_screenshot_bytes` | 截图上传体积上限（字节，≤ 358400） | `358400` |
| `auto_rescue_enabled` | 启动时自动重救开关（**默认关闭**） | `false` |
| `allow_remote_auto_rescue_toggle` | 是否允许网页控制台切换自动重救；想在本地硬锁定关闭可改为 `false` | `true` |
| `allow_remote_config_write` | 远程配置写入总开关（**默认 `false`，仅本地可改**；为 `false` 时仅允许只读快照与 `dry_run` 预演，真写一律拒绝） | `false` |
| `enable_stream` / `max_stream_frame_bytes` / `stream_fps` | 实时画面播放器推流开关 / 单帧体积上限（字节）/ 帧率（1–4） | `true` / `204800` / `3` |
| `auto_rescue_minutes` | 自动重救触发阈值（分钟，范围 5–240） | `15` |
| `auto_rescue_cooldown_minutes` | 两次自动重救最小冷却（分钟，范围 5–240） | `15` |
| `max_consecutive_auto_rescues` | 连续自动重救熔断次数（范围 1–10），达到后自动暂停 | `3` |

## 2. 生成强随机口令示例（二选一）

- **PowerShell（Windows）**：
  ```powershell
  [Convert]::ToBase64String((1..24 | ForEach-Object { Get-Random -Max 256 }))
  ```
- **Linux / macOS**：
  ```bash
  openssl rand -hex 24
  ```

## 3. 启动与语法自检

- （可选）先做 PowerShell 语法解析检查：
  ```powershell
  powershell -NoProfile -Command "$e=$null; [System.Management.Automation.Language.Parser]::ParseFile('.\config_ops.ps1', [ref]$null, [ref]$e) | Out-Null; [System.Management.Automation.Language.Parser]::ParseFile('.\remote_agent.ps1', [ref]$null, [ref]$e) | Out-Null; if($e){$e}else{'SYNTAX OK'}"
  ```
- `config_ops.ps1` 与 `presets/`（4 个预设 JSON）须与 `remote_agent.ps1` 放在同一 `agent/` 目录；配置写入前自动备份到 `agent/backups/`，审计日志 `agent/remote_config_audit.log`。
- 双击 **`4_启动远程遥控代理.bat`** 启动，保持窗口最小化运行即可。
- 容器休眠或重启时，代理每轮会自动重试上报；重启后 `auto_rescue_enabled` 以服务端内存态默认值（`false`）同步。

## 4. 安全提醒

- **切勿**把填入真实 `token` 的 `remote_settings.json` 上传到任何公开仓库、网盘或发给他人。
- 代理已启用 TLS 1.2+、禁止 HTTP 重定向、仅执行 6 个白名单指令（含 `apply_config` 网页配置）并校验 `session_id` / `seq` / `expires_at` 防重放。
