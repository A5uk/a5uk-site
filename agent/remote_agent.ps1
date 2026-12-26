$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# Enforce TLS 1.2 (and TLS 1.3 when available on the OS)
$proto = [Net.SecurityProtocolType]::Tls12
if ([Enum]::IsDefined([Net.SecurityProtocolType], "Tls13")) {
    $proto = $proto -bor [Net.SecurityProtocolType]::Tls13
}
[Net.ServicePointManager]::SecurityProtocol = $proto

Add-Type -AssemblyName System.Drawing -ErrorAction SilentlyContinue
Add-Type -AssemblyName System.Windows.Forms -ErrorAction SilentlyContinue

$AgentVersion = "1.3.2"
$AllowedActions = @("start", "stop", "restart_aalc", "rescue_all", "screenshot", "apply_config")
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$SettingsPath = Join-Path $ScriptDir "remote_settings.json"
$ConfigOpsPath = Join-Path $ScriptDir "config_ops.ps1"

if (-not (Test-Path -LiteralPath $ConfigOpsPath -PathType Leaf)) {
    Write-Host "[错误] 未找到配置模块: $ConfigOpsPath（请将 agent/ 目录内全部文件一并复制）" -ForegroundColor Red
    exit 1
}
. $ConfigOpsPath

function Get-CfgValue($Obj, [string]$Name, $Default) {
    if ($null -eq $Obj) { return $Default }
    $prop = $Obj.PSObject.Properties[$Name]
    if ($null -eq $prop -or $null -eq $prop.Value) { return $Default }
    return $prop.Value
}

function Clamp-Int($Value, [int]$Min, [int]$Max, [int]$Default) {
    try {
        $n = [int]$Value
        if ($n -lt $Min) { return $Min }
        if ($n -gt $Max) { return $Max }
        return $n
    } catch {
        return $Default
    }
}

function Test-TokenValid([string]$Token) {
    if ([string]::IsNullOrWhiteSpace($Token)) { return $false }
    $t = $Token.Trim()
    if ($t.Length -lt 16 -or $t.Length -gt 256) { return $false }
    if ($t -match '[\s\x00-\x1f\x7f]') { return $false }
    if ($t -match '(?i)(请替换|替换|随机口令|口令|placeholder|replace|changeme|your[_-]?token|example|sample|default|todo|secret[_-]?here|^<.*>$)') {
        return $false
    }
    $uniqueChars = New-Object 'System.Collections.Generic.HashSet[char]'
    foreach ($ch in $t.ToCharArray()) { [void]$uniqueChars.Add($ch) }
    if ($uniqueChars.Count -lt 4) { return $false }
    return $true
}

if (-not (Test-Path -LiteralPath $SettingsPath)) {
    Write-Host "[错误] 未找到配置文件: $SettingsPath" -ForegroundColor Red
    exit 1
}

try {
    $cfgText = [System.IO.File]::ReadAllText($SettingsPath, [System.Text.Encoding]::UTF8)
    $cfg = $cfgText | ConvertFrom-Json -ErrorAction Stop
} catch {
    Write-Host "[错误] remote_settings.json 解析失败，请检查 JSON 格式。" -ForegroundColor Red
    exit 1
}

$baseUrl = ([string](Get-CfgValue $cfg "server_base_url" "")).Trim().TrimEnd('/')
$allowInsecureHttp = [bool](Get-CfgValue $cfg "allow_insecure_http" $false)
$token = ([string](Get-CfgValue $cfg "token" "")).Trim()
$aalcDir = ([string](Get-CfgValue $cfg "aalc_dir" "")).Trim()
$teamId = ([string](Get-CfgValue $cfg "team_id" "1")).Trim()
$exitMode = Clamp-Int (Get-CfgValue $cfg "exit_mode" 6) 0 9 6
$pollSec = Clamp-Int (Get-CfgValue $cfg "poll_seconds" 10) 5 300 10
$stallMinutes = Clamp-Int (Get-CfgValue $cfg "stall_minutes" 8) 2 120 8
$enableShot = [bool](Get-CfgValue $cfg "enable_screenshot" $true)
$maxShotBytes = Clamp-Int (Get-CfgValue $cfg "max_screenshot_bytes" 358400) 32768 358400 358400
$enableStream = [bool](Get-CfgValue $cfg "enable_stream" $true)
$effectiveEnableStream = ($enableShot -and $enableStream)
$maxStreamFrameBytes = Clamp-Int (Get-CfgValue $cfg "max_stream_frame_bytes" 204800) 32768 204800 204800
$streamFps = Clamp-Int (Get-CfgValue $cfg "stream_fps" 3) 1 4 3
$streamFrameIntervalMs = [int][math]::Max(260, [math]::Round(1000.0 / $streamFps))
$autoRescue = [bool](Get-CfgValue $cfg "auto_rescue_enabled" $false)
$allowRemoteToggle = [bool](Get-CfgValue $cfg "allow_remote_auto_rescue_toggle" $true)
$rawAllowConfigWrite = Get-CfgValue $cfg "allow_remote_config_write" $false
$allowRemoteConfigWrite = ($rawAllowConfigWrite -is [bool] -and $rawAllowConfigWrite -eq $true)
$autoRescueMin = Clamp-Int (Get-CfgValue $cfg "auto_rescue_minutes" 15) 5 240 15
$autoRescueCooldownMin = Clamp-Int (Get-CfgValue $cfg "auto_rescue_cooldown_minutes" 15) 5 240 15
$maxAutoRescue = Clamp-Int (Get-CfgValue $cfg "max_consecutive_auto_rescues" 3) 1 10 3

# Validate server URL (HTTPS mandatory unless explicit loopback dev override)
$parsedUri = $null
if (-not [System.Uri]::TryCreate($baseUrl, [System.UriKind]::Absolute, [ref]$parsedUri)) {
    Write-Host "[错误] server_base_url 格式无效，请填写完整地址（例如 https://a5uk.go.altare.global/aalc）。" -ForegroundColor Red
    exit 1
}
$scheme = $parsedUri.Scheme.ToLowerInvariant()
$uriHost = $parsedUri.Host.ToLowerInvariant()
$isLoopback = ($uriHost -eq "127.0.0.1" -or $uriHost -eq "localhost" -or $uriHost -eq "::1")
if ($scheme -ne "https") {
    if (-not ($scheme -eq "http" -and $allowInsecureHttp -and $isLoopback)) {
        Write-Host "[错误] 出于安全要求，server_base_url 必须使用 https:// 协议（禁止明文传输口令）。" -ForegroundColor Red
        exit 1
    }
}

if (-not (Test-TokenValid $token)) {
    Write-Host "[错误] 请先在 remote_settings.json 的 token 字段填入与服务器 AALC_REMOTE_TOKEN 一致的随机口令（长度 >= 16，不得为占位符或弱口令）。" -ForegroundColor Red
    exit 1
}

if ([string]::IsNullOrWhiteSpace($aalcDir)) {
    Write-Host "[错误] 请在 remote_settings.json 中填写有效的 aalc_dir。" -ForegroundColor Red
    exit 1
}

if ($teamId -notmatch '^[A-Za-z0-9_-]{1,16}$') {
    Write-Host "[错误] team_id 格式不合法，仅允许字母、数字、下划线或连字符（1-16 位）。" -ForegroundColor Red
    exit 1
}

$aalcExe = Join-Path $aalcDir "AALC.exe"
$configPath = Join-Path $aalcDir "config.yaml"
$logPath = Join-Path $aalcDir "logs\debugLog.log"
$presetsDir = Join-Path $ScriptDir "presets"
$backupsDir = Join-Path $ScriptDir "backups"

$lastSessionId = ""
$lastSeq = 0
$lastCmdResult = $null
$lastAutoRescueAt = [DateTime]::MinValue
$autoRescueConsecutive = 0
$autoRescueTripped = $false

$script:streamActive = $false
$script:streamExpiresLocal = [DateTime]::MinValue
$script:lastDesiredErrLogAt = [DateTime]::MinValue
$script:lastFrameErrLogAt = [DateTime]::MinValue

function Sanitize-LogLine([string]$Line) {
    if ([string]::IsNullOrEmpty($Line)) { return "" }
    # Strip ANSI escape sequences, ASCII control chars, Unicode bidi overrides
    $s = [regex]::Replace($Line, '\x1b\[[0-9;?]*[ -/]*[@-~]', '')
    $s = [regex]::Replace($s, '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', '')
    $s = [regex]::Replace($s, '[\u202a-\u202e\u2066-\u2069\u200e\u200f]', '')
    # Redact common local path usernames and accidental secret-looking tokens
    $s = [regex]::Replace($s, '(?i)([A-Z]:\\Users\\)[^\\/\s"]+', '${1}<USER>')
    $s = [regex]::Replace($s, '(?i)(Bearer\s+)\S+', '${1}<REDACTED>')
    $s = [regex]::Replace($s, '(?i)((?:token|password|secret)\s*[:=]\s*)\S+', '${1}<REDACTED>')
    $s = $s.TrimEnd()
    if ($s.Length -gt 260) {
        $s = $s.Substring(0, 260) + "..."
    }
    return $s
}

function Read-SharedText([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try {
        $fs = New-Object System.IO.FileStream($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        try {
            $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8, $true)
            try { return $sr.ReadToEnd() } finally { $sr.Dispose() }
        } finally { $fs.Dispose() }
    } catch { return $null }
}

function Read-LogTail([string]$Path, [int]$MaxLines = 10) {
    if (-not (Test-Path -LiteralPath $Path)) { return @() }
    try {
        $fs = New-Object System.IO.FileStream($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        try {
            $maxBytes = 16384
            $didSeek = $false
            if ($fs.Length -gt $maxBytes) {
                $fs.Seek(-$maxBytes, [System.IO.SeekOrigin]::End) | Out-Null
                $didSeek = $true
            }
            $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8, $true)
            try {
                $text = $sr.ReadToEnd()
            } finally {
                $sr.Dispose()
            }
            $rawLines = @($text -split "\r?\n")
            if ($didSeek -and $rawLines.Count -gt 1) {
                # Drop potentially truncated first line after seeking into mid-file
                $rawLines = @($rawLines | Select-Object -Skip 1)
            }
            $cleanLines = New-Object 'System.Collections.Generic.List[string]'
            foreach ($line in $rawLines) {
                $clean = Sanitize-LogLine $line
                if (-not [string]::IsNullOrWhiteSpace($clean)) {
                    $cleanLines.Add($clean)
                }
            }
            if ($cleanLines.Count -gt $MaxLines) {
                return $cleanLines.GetRange($cleanLines.Count - $MaxLines, $MaxLines).ToArray()
            }
            return $cleanLines.ToArray()
        } finally { $fs.Dispose() }
    } catch { return @() }
}

function Parse-ConfigStats([string]$Text, [string]$TeamId) {
    $res = @{
        target_count = 0
        normal_count = 0
        hard_count = 0
        hard_mirror = $false
        avg_sec = 0
        recent_times = @()
    }
    if ([string]::IsNullOrEmpty($Text)) { return $res }
    $inTeam = $false
    $inList = ""
    $tNorm = @()
    $tHard = @()
    $escapedTeam = [regex]::Escape($TeamId)
    foreach ($line in ($Text -split "\r?\n")) {
        if ($line -match '^set_mirror_count:\s*(\d+)') { $res.target_count = [int]$Matches[1] }
        elseif ($line -match '^hard_mirror:\s*(true|false)') { $res.hard_mirror = ($Matches[1] -eq "true") }

        if ($line -match "^  '?$escapedTeam'?:\s*$") { $inTeam = $true; $inList = ""; continue }
        if ($inTeam -and ($line -match "^  '?[A-Za-z0-9_-]+'?:\s*$|^[A-Za-z0-9_]+:")) { $inTeam = $false; $inList = ""; continue }

        if ($inTeam) {
            if ($line -match '^    mirror_normal_count:\s*(\d+)') { $res.normal_count = [int]$Matches[1]; $inList = "" }
            elseif ($line -match '^    mirror_hard_count:\s*(\d+)') { $res.hard_count = [int]$Matches[1]; $inList = "" }
            elseif ($line -match '^    total_mirror_time_normal:\s*(\[\])?\s*$') {
                $marker = $Matches[1]
                $inList = if ($marker -eq "[]") { "" } else { "normal" }
            }
            elseif ($line -match '^    total_mirror_time_hard:\s*(\[\])?\s*$') {
                $marker = $Matches[1]
                $inList = if ($marker -eq "[]") { "" } else { "hard" }
            }
            elseif ($inList -ne "" -and $line -match '^    -\s*([0-9]+(?:\.[0-9]+)?)') {
                $val = [math]::Round([double]$Matches[1], 1)
                if ($val -ge 0 -and $val -le 86400) {
                    if ($inList -eq "normal") { $tNorm += $val } else { $tHard += $val }
                }
            }
            elseif ($line -match '^    [A-Za-z0-9_]+:') { $inList = "" }
        }
    }
    $uNorm = @($tNorm | Select-Object -Unique)
    $uHard = @($tHard | Select-Object -Unique)
    $active = if ($res.hard_mirror -and $uHard.Count -gt 0) { $uHard } else { $uNorm }
    if ($active.Count -gt 0) {
        $res.avg_sec = [math]::Round(($active | Measure-Object -Average).Average, 1)
        $res.recent_times = @($active | Select-Object -Last 5)
    }
    return $res
}

function Get-AalcProcesses() {
    $all = @(Get-Process -Name "AALC" -ErrorAction SilentlyContinue)
    if ($all.Count -eq 0) { return @() }
    $matched = @()
    $normalizedTarget = $aalcExe.ToLowerInvariant()
    foreach ($p in $all) {
        $pPath = $null
        try { $pPath = $p.Path } catch { $pPath = $null }
        if ($null -eq $pPath -or $pPath.ToLowerInvariant() -eq $normalizedTarget) {
            $matched += $p
        }
    }
    return @($matched)
}

function Get-MemMB($Procs) {
    if (-not $Procs -or $Procs.Count -eq 0) { return 0 }
    $sum = ($Procs | Measure-Object -Property WorkingSet64 -Sum).Sum
    return [math]::Round($sum / 1MB)
}

function Start-Aalc() {
    $running = @(Get-AalcProcesses).Count -gt 0
    if ($running) { return @{ ok = $true; message = "AALC 已在运行" } }
    if (-not (Test-Path -LiteralPath $aalcExe)) { return @{ ok = $false; message = "未找到 AALC.exe" } }
    try {
        Start-Process -FilePath $aalcExe -WorkingDirectory $aalcDir -ArgumentList @("start", "--exit", "$exitMode") | Out-Null
        return @{ ok = $true; message = "已启动 AALC.exe start --exit $exitMode" }
    } catch {
        return @{ ok = $false; message = "启动 AALC 失败" }
    }
}

function Stop-Aalc() {
    $procs = @(Get-AalcProcesses)
    if ($procs.Count -eq 0) { return @{ ok = $true; message = "AALC 未在运行" } }
    foreach ($p in $procs) {
        try { [void]$p.CloseMainWindow() } catch {}
    }
    Start-Sleep -Seconds 2
    $still = @(Get-AalcProcesses)
    if ($still.Count -gt 0) {
        try {
            $still | Stop-Process -Force -ErrorAction Stop
            return @{ ok = $true; message = "已强制停止 AALC.exe" }
        } catch {
            return @{ ok = $false; message = "停止 AALC.exe 失败（检查是否权限不足）" }
        }
    }
    return @{ ok = $true; message = "已停止 AALC.exe" }
}

function Stop-AalcGraceful([int]$TimeoutSec = 15) {
    $procs = @(Get-AalcProcesses)
    if ($procs.Count -eq 0) { return @{ ok = $true; message = "AALC 未在运行" } }
    foreach ($p in $procs) {
        try { [void]$p.CloseMainWindow() } catch {}
    }
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 1
        if (@(Get-AalcProcesses).Count -eq 0) {
            return @{ ok = $true; message = "已优雅停止 AALC.exe" }
        }
    }
    return @{ ok = $false; message = "等待 AALC.exe 优雅退出超时 (${TimeoutSec}s)，已中止写入（未强杀）" }
}

function Stop-Game() {
    $procs = @(Get-Process -Name "LimbusCompany" -ErrorAction SilentlyContinue)
    if ($procs.Count -gt 0) {
        try { $procs | Stop-Process -Force -ErrorAction SilentlyContinue } catch {}
    }
}

function Test-JpegBytes([byte[]]$Bytes) {
    if ($null -eq $Bytes -or $Bytes.Length -lt 128) { return $false }
    return (
        $Bytes[0] -eq 0xFF -and
        $Bytes[1] -eq 0xD8 -and
        $Bytes[2] -eq 0xFF -and
        $Bytes[$Bytes.Length - 2] -eq 0xFF -and
        $Bytes[$Bytes.Length - 1] -eq 0xD9
    )
}

function Capture-ScreenJpegBytes {
    param(
        [int]$MaxWidth = 960,
        [int]$MaxBytes = 358400
    )
    $bmp = $null; $g = $null
    try {
        $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)

        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
            Where-Object { $_.MimeType -eq "image/jpeg" } |
            Select-Object -First 1
        if ($null -eq $codec) {
            return @{ ok = $false; bytes = $null; message = "系统缺少 JPEG 编码器" }
        }

        $ladder = @(
            @{ maxW = $MaxWidth; quality = 58L },
            @{ maxW = $MaxWidth; quality = 45L },
            @{ maxW = [math]::Min($MaxWidth, 800); quality = 40L },
            @{ maxW = [math]::Min($MaxWidth, 640); quality = 32L }
        )
        if ($MaxBytes -le 204800) {
            $ladder += @{ maxW = [math]::Min($MaxWidth, 480); quality = 28L }
        }

        foreach ($step in $ladder) {
            $scaled = $null; $g2 = $null; $encParams = $null; $encParam = $null; $ms = $null
            try {
                $scale = if ($bmp.Width -gt $step.maxW) { $step.maxW / $bmp.Width } else { 1.0 }
                $newW = [int][math]::Max(1, [math]::Round($bmp.Width * $scale))
                $newH = [int][math]::Max(1, [math]::Round($bmp.Height * $scale))
                $scaled = New-Object System.Drawing.Bitmap($newW, $newH)
                $g2 = [System.Drawing.Graphics]::FromImage($scaled)
                $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
                $g2.DrawImage($bmp, 0, 0, $newW, $newH)

                $encParams = New-Object System.Drawing.Imaging.EncoderParameters(1)
                $encParam = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$step.quality)
                $encParams.Param[0] = $encParam
                $ms = New-Object System.IO.MemoryStream
                $scaled.Save($ms, $codec, $encParams)
                $candidate = $ms.ToArray()
                if ($candidate.Length -le $MaxBytes -and (Test-JpegBytes $candidate)) {
                    return @{ ok = $true; bytes = $candidate; message = "ok" }
                }
            } finally {
                if ($g2) { $g2.Dispose() }
                if ($scaled) { $scaled.Dispose() }
                if ($encParam) { $encParam.Dispose() }
                if ($encParams) { $encParams.Dispose() }
                if ($ms) { $ms.Dispose() }
            }
        }

        return @{ ok = $false; bytes = $null; message = "压缩后仍超过体积上限 ($([math]::Round($MaxBytes / 1024)) KB)" }
    } catch {
        return @{ ok = $false; bytes = $null; message = "抓屏失败: $($_.Exception.Message)" }
    } finally {
        if ($g) { $g.Dispose() }
        if ($bmp) { $bmp.Dispose() }
    }
}

function Upload-Screenshot() {
    if (-not $script:enableShot) { return @{ ok = $false; message = "本地配置已禁用截图功能" } }
    $cap = Capture-ScreenJpegBytes -MaxWidth 960 -MaxBytes $script:maxShotBytes
    if (-not $cap.ok) {
        return @{ ok = $false; message = "$($cap.message)，已放弃上传" }
    }
    try {
        $chosenBytes = [byte[]]$cap.bytes
        $shotHeaders = @{ "Authorization" = "Bearer $script:token"; "Content-Type" = "image/jpeg" }
        Invoke-RestMethod -Uri "$script:baseUrl/api/screenshot" -Method Post -Headers $shotHeaders -Body $chosenBytes -TimeoutSec 15 -MaximumRedirection 0 | Out-Null
        return @{ ok = $true; message = "截图已上传 ($([math]::Round($chosenBytes.Length / 1024)) KB)" }
    } catch {
        return @{ ok = $false; message = "截图上传失败: $($_.Exception.Message)" }
    }
}

function Apply-StreamDesired($Desired) {
    if ($null -eq $Desired) { return }
    $activeProp = $Desired.PSObject.Properties["active"]
    if ($null -eq $activeProp -or $null -eq $activeProp.Value) { return }
    $isActive = [bool]$activeProp.Value
    $remSec = [double](Get-CfgValue $Desired "remaining_sec" 0)
    $isFs = [bool](Get-CfgValue $Desired "fullscreen" $false)
    $wasActive = $script:streamActive

    if ($isActive -and $remSec -gt 0 -and $script:effectiveEnableStream) {
        $script:streamActive = $true
        $script:streamExpiresLocal = [DateTime]::UtcNow.AddSeconds($remSec)
        if (-not $wasActive) {
            $modeText = if ($isFs) { "全屏持续" } else { "定时 $([int][math]::Ceiling($remSec))s" }
            Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 画面推流已启动 ($modeText, ${script:streamFps}fps)" -ForegroundColor Cyan
        }
    } else {
        $script:streamActive = $false
        $script:streamExpiresLocal = [DateTime]::MinValue
        if ($wasActive) {
            Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 画面推流已停止" -ForegroundColor DarkGray
        }
    }
}

function Poll-StreamDesired() {
    if (-not $script:effectiveEnableStream) { return }
    try {
        $desiredHeaders = @{ "Authorization" = "Bearer $script:token" }
        $resp = Invoke-RestMethod -Uri "$script:baseUrl/api/stream/desired" -Method Get -Headers $desiredHeaders -TimeoutSec 5 -MaximumRedirection 0
        Apply-StreamDesired $resp
    } catch {
        if (([DateTime]::UtcNow - $script:lastDesiredErrLogAt).TotalSeconds -ge 30) {
            $script:lastDesiredErrLogAt = [DateTime]::UtcNow
            Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 查询推流状态失败（已节流）: $($_.Exception.Message)" -ForegroundColor Yellow
        }
    }
}

function Push-StreamFrame() {
    if (-not $script:effectiveEnableStream -or -not $script:streamActive) { return }
    if ([DateTime]::UtcNow -ge $script:streamExpiresLocal) {
        $script:streamActive = $false
        $script:streamExpiresLocal = [DateTime]::MinValue
        Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 画面推流已到期停止" -ForegroundColor DarkGray
        return
    }
    $cap = Capture-ScreenJpegBytes -MaxWidth 960 -MaxBytes $script:maxStreamFrameBytes
    if (-not $cap.ok) {
        if (([DateTime]::UtcNow - $script:lastFrameErrLogAt).TotalSeconds -ge 15) {
            $script:lastFrameErrLogAt = [DateTime]::UtcNow
            Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 推流抓帧跳过（已节流）: $($cap.message)" -ForegroundColor Yellow
        }
        return
    }
    try {
        $frameBytes = [byte[]]$cap.bytes
        $frameHeaders = @{ "Authorization" = "Bearer $script:token"; "Content-Type" = "image/jpeg" }
        $resp = Invoke-RestMethod -Uri "$script:baseUrl/api/stream/frame" -Method Post -Headers $frameHeaders -Body $frameBytes -TimeoutSec 5 -MaximumRedirection 0
        if ($null -ne $resp) {
            $desiredObj = Get-CfgValue $resp "desired" $null
            if ($null -ne $desiredObj) {
                Apply-StreamDesired $desiredObj
            }
        }
    } catch {
        if (([DateTime]::UtcNow - $script:lastFrameErrLogAt).TotalSeconds -ge 15) {
            $script:lastFrameErrLogAt = [DateTime]::UtcNow
            Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 推流帧上传失败（已节流）: $($_.Exception.Message)" -ForegroundColor Yellow
        }
    }
}

function Invoke-WhitelistCommand([string]$Action, $Cmd = $null) {
    switch -Exact -CaseSensitive ($Action) {
        "start"        { return Start-Aalc }
        "stop"         { return Stop-Aalc }
        "restart_aalc" { $null = Stop-Aalc; Start-Sleep -Seconds 3; return Start-Aalc }
        "rescue_all"   { $null = Stop-Aalc; Stop-Game; Start-Sleep -Seconds 5; return Start-Aalc }
        "screenshot"   { return Upload-Screenshot }
        "apply_config" {
            $cmdSid = if ($null -ne $Cmd) { [string](Get-CfgValue $Cmd "session_id" "") } else { "" }
            $cmdSeq = if ($null -ne $Cmd) { [int](Get-CfgValue $Cmd "seq" 0) } else { 0 }
            $cmdParams = if ($null -ne $Cmd) { Get-CfgValue $Cmd "params" $null } else { $null }
            return Invoke-ApplyConfigCommand `
                -ScriptDir $ScriptDir `
                -AalcDir $aalcDir `
                -TeamId $teamId `
                -AllowRemoteConfigWrite $allowRemoteConfigWrite `
                -SessionId $cmdSid `
                -Seq $cmdSeq `
                -Params $cmdParams `
                -GetAalcProcs { Get-AalcProcesses } `
                -StopGraceful { param($t) Stop-AalcGraceful -TimeoutSec $t } `
                -StartAalc { Start-Aalc }
        }
        default        { return @{ ok = $false; message = "已拒绝非白名单指令" } }
    }
}

Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host "  AALC 远程遥控代理 v$AgentVersion (建议放在 admin 桌面运行)" -ForegroundColor Cyan
Write-Host "  上报地址: $baseUrl" -ForegroundColor Gray
Write-Host "  轮询间隔: ${pollSec}s | 截图: $enableShot | 画面流: $effectiveEnableStream (${streamFps}fps, 上限 $([math]::Round($maxStreamFrameBytes / 1024))KB) | 自动重救: $autoRescue (允许远程切换: $allowRemoteToggle)" -ForegroundColor Gray
Write-Host "  远程改配置总开关 (allow_remote_config_write): $allowRemoteConfigWrite (仅本地可改，false 时仅只读快照与预演)" -ForegroundColor Gray
Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host ""

$nextReportAt = [DateTime]::UtcNow
$immediateReport = $false
$nextDesiredAt = [DateTime]::UtcNow
$nextFrameAt = [DateTime]::UtcNow

while ($true) {
    $nowUtc = [DateTime]::UtcNow

    if ($script:streamActive -and $nowUtc -ge $script:streamExpiresLocal) {
        $script:streamActive = $false
        $script:streamExpiresLocal = [DateTime]::MinValue
        Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 画面推流已到期停止" -ForegroundColor DarkGray
    }

    if ($nowUtc -ge $nextReportAt) {
        $immediateReport = $false
        try {
            $aalcProcs = @(Get-AalcProcesses)
            $gameProcs = @(Get-Process -Name "LimbusCompany" -ErrorAction SilentlyContinue)
            $aalcRunning = $aalcProcs.Count -gt 0
            $gameRunning = $gameProcs.Count -gt 0

            $cfgText = Read-SharedText $configPath
            $stats = Parse-ConfigStats -Text $cfgText -TeamId $teamId
            $configHash = ""
            $configSnapshot = [ordered]@{ team_id = $teamId }
            $availablePresets = @()
            $availableBackups = @()
            try {
                $configHash = Get-AalcConfigHash -AalcDir $aalcDir -TeamId $teamId
            } catch {
                Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 配置 hash 计算失败（不影响上报）: $($_.Exception.Message)" -ForegroundColor Yellow
            }
            $configMtime = ""
            if (Test-Path -LiteralPath $configPath -PathType Leaf) {
                try {
                    $ci = Get-Item -LiteralPath $configPath -ErrorAction Stop
                    $configMtime = $ci.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss")
                } catch {}
            }
            try {
                $configSnapshot = Get-AalcConfigSnapshot -Text $cfgText -TeamId $teamId
            } catch {
                Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 配置快照失败（不影响上报）: $($_.Exception.Message)" -ForegroundColor Yellow
            }
            try {
                $availablePresets = @(Get-AvailablePresets -PresetsDir $presetsDir)
            } catch {
                Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 预设列表失败（不影响上报）: $($_.Exception.Message)" -ForegroundColor Yellow
            }
            try {
                $availableBackups = @(Get-AvailableBackups -BackupsDir $backupsDir -MaxItems 10)
            } catch {
                Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 备份列表失败（不影响上报）: $($_.Exception.Message)" -ForegroundColor Yellow
            }

            $logAgeSec = -1
            $logUpdatedAt = ""
            if (Test-Path -LiteralPath $logPath) {
                try {
                    $li = Get-Item -LiteralPath $logPath -ErrorAction Stop
                    $logUpdatedAt = $li.LastWriteTime.ToString("HH:mm:ss")
                    $age = ((Get-Date) - $li.LastWriteTime).TotalSeconds
                    $logAgeSec = [math]::Max(0, [int][math]::Round($age))
                } catch {}
            }
            $stalled = ($aalcRunning -and $logAgeSec -ge ($stallMinutes * 60))

            # Reset auto-rescue breaker once logs resume moving
            if ($logAgeSec -ge 0 -and $logAgeSec -lt ($stallMinutes * 60)) {
                $autoRescueConsecutive = 0
                $autoRescueTripped = $false
            }

            # Optional auto-rescue (disabled by default, cooldown + consecutive circuit breaker)
            if ($autoRescue -and -not $autoRescueTripped -and $aalcRunning -and $logAgeSec -ge ($autoRescueMin * 60)) {
                if (((Get-Date) - $lastAutoRescueAt).TotalMinutes -ge $autoRescueCooldownMin) {
                    $autoRescueConsecutive += 1
                    $lastAutoRescueAt = Get-Date
                    if ($autoRescueConsecutive -gt $maxAutoRescue) {
                        $autoRescueTripped = $true
                        Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 自动重救达到连续上限 ($maxAutoRescue 次)，已熔断暂停。" -ForegroundColor Red
                        $lastCmdResult = @{
                            action = "auto_rescue"
                            ok = $false
                            message = "已达连续上限 ($maxAutoRescue 次)，已自动熔断暂停"
                            at = (Get-Date -Format 'HH:mm:ss')
                        }
                    } else {
                        Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 触发自动重救 #$autoRescueConsecutive/$maxAutoRescue (日志卡顿 $([math]::Round($logAgeSec / 60, 1)) 分钟)" -ForegroundColor Yellow
                        $rRes = Invoke-WhitelistCommand "rescue_all"
                        $lastCmdResult = @{
                            action = "auto_rescue"
                            ok = [bool]$rRes.ok
                            message = "#$autoRescueConsecutive/$maxAutoRescue $($rRes.message)"
                            at = (Get-Date -Format 'HH:mm:ss')
                        }
                    }
                }
            }

            $payload = @{
                aalc_running = $aalcRunning
                game_running = $gameRunning
                aalc_mem_mb = Get-MemMB $aalcProcs
                game_mem_mb = Get-MemMB $gameProcs
                hard_mirror = [bool]$stats.hard_mirror
                target_count = [int]$stats.target_count
                normal_count = [int]$stats.normal_count
                hard_count = [int]$stats.hard_count
                avg_sec = [double]$stats.avg_sec
                recent_times = @($stats.recent_times)
                log_age_sec = $logAgeSec
                log_updated_at = $logUpdatedAt
                stalled = $stalled
                log_tail = @(Read-LogTail -Path $logPath -MaxLines 10)
                auto_rescue_enabled = $autoRescue
                auto_rescue_tripped = $autoRescueTripped
                allow_remote_auto_rescue_toggle = $allowRemoteToggle
                allow_remote_config_write = $allowRemoteConfigWrite
                exit_mode = $exitMode
                config_hash = $configHash
                config_mtime = $configMtime
                config_snapshot = $configSnapshot
                available_presets = $availablePresets
                available_backups = $availableBackups
                agent_version = $AgentVersion
                last_command_result = $lastCmdResult
            } | ConvertTo-Json -Depth 6 -Compress

            $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
            $postHeaders = @{ "Authorization" = "Bearer $token"; "Content-Type" = "application/json; charset=utf-8" }
            $resp = Invoke-RestMethod -Uri "$baseUrl/api/report" -Method Post -Headers $postHeaders -Body $bodyBytes -TimeoutSec 12 -MaximumRedirection 0

            $statusTag = if ($stalled) { "疑似卡死" } elseif ($aalcRunning) { "运行中" } else { "待机" }
            Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 已上报 | $statusTag | 日志距今 ${logAgeSec}s" -ForegroundColor DarkGray

            # Sync remote auto_rescue toggle and stream desired (fallback channel; old-server safe)
            $cfgObj = Get-CfgValue $resp "config" $null
            if ($null -ne $cfgObj) {
                if ($allowRemoteToggle) {
                    $remoteARProp = $cfgObj.PSObject.Properties["auto_rescue_enabled"]
                    if ($null -ne $remoteARProp -and $null -ne $remoteARProp.Value) {
                        $remoteAR = [bool]$remoteARProp.Value
                        if ($remoteAR -ne $autoRescue) {
                            $autoRescue = $remoteAR
                            $autoRescueConsecutive = 0
                            $autoRescueTripped = $false
                            Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 自动重救开关已同步为: $autoRescue" -ForegroundColor Magenta
                        }
                    }
                }
                $streamCfg = Get-CfgValue $cfgObj "stream" $null
                if ($null -ne $streamCfg) {
                    Apply-StreamDesired $streamCfg
                }
            }

            # Validate command with strict whitelist + session/seq anti-replay + expiration
            $cmd = Get-CfgValue $resp "command" $null
            if ($null -ne $cmd) {
                $respSid = [string](Get-CfgValue $resp "session_id" "")
                $serverTime = [double](Get-CfgValue $resp "server_time" 0)
                $cmdSid = [string](Get-CfgValue $cmd "session_id" "")
                $cmdSeq = [int](Get-CfgValue $cmd "seq" 0)
                $cmdExpires = [double](Get-CfgValue $cmd "expires_at" 0)
                $action = [string](Get-CfgValue $cmd "action" "")

                $validSid = ($cmdSid -match '^[a-f0-9]{16,32}$' -and ($respSid -eq "" -or $cmdSid -eq $respSid))
                $notExpired = ($cmdExpires -gt 0 -and ($serverTime -le 0 -or $serverTime -le $cmdExpires))
                $notReplay = ($cmdSeq -gt 0 -and -not ($cmdSid -eq $lastSessionId -and $cmdSeq -le $lastSeq))
                $inWhitelist = ($AllowedActions -ccontains $action)

                if (-not ($validSid -and $notExpired -and $notReplay -and $inWhitelist)) {
                    Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 已丢弃无效/过期/重放指令" -ForegroundColor Yellow
                } else {
                    $lastSessionId = $cmdSid
                    $lastSeq = $cmdSeq
                    Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 执行远程指令: $action (#$cmdSeq)" -ForegroundColor Cyan
                    $execRes = Invoke-WhitelistCommand -Action $action -Cmd $cmd
                    $okFlag = [bool]$execRes.ok
                    $msgText = [string]$execRes.message
                    $color = if ($okFlag) { "Green" } else { "Red" }
                    Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 执行结果: $msgText" -ForegroundColor $color
                    $lastCmdResult = @{
                        session_id = $cmdSid
                        seq = $cmdSeq
                        action = $action
                        ok = $okFlag
                        message = $msgText
                        at = (Get-Date -Format 'HH:mm:ss')
                    }
                    if ($action -eq "apply_config") {
                        foreach ($ek in @("code", "dry_run", "apply_mode", "preset_id", "old_config_hash", "new_config_hash", "backup_id", "diff", "skipped_keys")) {
                            if ($execRes.ContainsKey($ek) -and $null -ne $execRes[$ek]) {
                                $lastCmdResult[$ek] = $execRes[$ek]
                            }
                        }
                        # 配置指令执行完毕立即补发一次上报（回传回执与最新快照，避免等待轮询间隔）
                        $immediateReport = $true
                    }
                }
            }
        } catch {
            Write-Host "[$(Get-Date -Format 'HH:mm:ss')] 上报失败（容器休眠或网络抖动，下轮自动重试）: $($_.Exception.Message)" -ForegroundColor Yellow
            Write-Host "  位置: $($_.ScriptStackTrace -replace "`r?`n", ' <- ')" -ForegroundColor DarkYellow
        }
        if ($immediateReport) {
            $nextReportAt = [DateTime]::UtcNow.AddMilliseconds(200)
        } else {
            $nextReportAt = [DateTime]::UtcNow.AddSeconds($pollSec)
        }
    }

    $nowUtc = [DateTime]::UtcNow
    if ($script:effectiveEnableStream -and $nowUtc -ge $nextDesiredAt) {
        Poll-StreamDesired
        $nextDesiredAt = [DateTime]::UtcNow.AddSeconds(2)
    }

    $nowUtc = [DateTime]::UtcNow
    if ($script:effectiveEnableStream -and $script:streamActive -and $nowUtc -ge $nextFrameAt) {
        $nextFrameAt = $nowUtc.AddMilliseconds($streamFrameIntervalMs)
        Push-StreamFrame
    }

    $sleepMs = 150
    if ($script:effectiveEnableStream -and $script:streamActive) {
        $msToFrame = ($nextFrameAt - [DateTime]::UtcNow).TotalMilliseconds
        $sleepMs = [int][math]::Max(20, [math]::Min(120, [math]::Ceiling($msToFrame)))
    }
    Start-Sleep -Milliseconds $sleepMs
}
