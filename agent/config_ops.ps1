# AALC 远程配置安全引擎（Windows PowerShell 5.1 零依赖）
# 由 remote_agent.ps1 dot-source 引入，也可供本地脚本后续复用。
# 禁止使用 Invoke-Expression / cmd /c / Read-Host；仅允许白名单预设与受控标量/定长 0-1 数组。

$script:AllowedPresetIds = @(
    "1_fast_normal_burn",
    "2_fast_no_shop",
    "3_save_starlight",
    "4_weekly_hard"
)
$script:AllowedApplyModes = @("save_only", "stop_apply_start")
$script:TopBoolKeys = @("hard_mirror", "no_weekly_bonuses", "floor_3_exit", "mirror_keyboard_navigation")
$script:TopIntKeys = @("set_mirror_count")
$script:TopReadOnlyBoolKeys = @("background_click", "use_post_message")
$script:TeamBoolKeys = @("avoid_skill_3", "use_starlight", "do_not_buy", "do_not_fuse", "do_not_sell", "do_not_heal")
$script:TeamBitArrayLens = [ordered]@{
    "ignore_shop"   = 5
    "opening_bonus" = 10
}
$script:PresetMetaKeys = @("id", "schema_version", "name", "description", "notes", "comment", "risk", "tags", "warnings")
$script:HardLockedExact = @(
    "background_click",
    "win_input_type",
    "use_post_message",
    "token",
    "auth",
    "password",
    "secret",
    "server_base_url",
    "aalc_dir",
    "enable_screenshot",
    "max_screenshot_bytes",
    "allow_insecure_http",
    "exit_mode",
    "team_id",
    "team_code",
    "formation_code",
    "preset_code",
    "mirror_normal_count",
    "mirror_hard_count",
    "total_mirror_time_normal",
    "total_mirror_time_hard",
    "__proto__",
    "constructor",
    "prototype"
)
$script:MinMirrorCount = 1
$script:MaxMirrorCount = 50
$script:MinWeightValue = -5
$script:MaxWeightValue = 5
$script:MaxPresetBytes = 65536
$script:MaxBackupKeepRemote = 30
$script:MaxAuditBytes = 1048576

function Test-NoForbiddenChars([string]$Value) {
    if ($null -eq $Value) { return $true }
    if ($Value -match '[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\u200e\u200f]') { return $false }
    return $true
}

function Sanitize-ConfigText([string]$Value, [int]$MaxLen = 120) {
    if ([string]::IsNullOrEmpty($Value)) { return "" }
    $s = [regex]::Replace($Value, '\x1b\[[0-9;?]*[ -/]*[@-~]', '')
    $s = [regex]::Replace($s, '[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\u200e\u200f]', ' ')
    $s = $s.Trim()
    if ($s.Length -gt $MaxLen) {
        $s = $s.Substring(0, $MaxLen)
    }
    return $s
}

function Test-IsHardLockedKey([string]$Key) {
    if ([string]::IsNullOrWhiteSpace($Key)) { return $true }
    foreach ($lk in $script:HardLockedExact) {
        if ([string]::Equals($Key, $lk, [System.StringComparison]::OrdinalIgnoreCase)) {
            return $true
        }
    }
    if ($Key -match '(?i)^(system_|allow_remote_|total_mirror_time_|mirror_.*_count$)') {
        return $true
    }
    return $false
}

function Test-IsSafeWeightKey([string]$Key) {
    if ([string]::IsNullOrWhiteSpace($Key)) { return $false }
    if ($Key.Length -gt 40) { return $false }
    if (-not (Test-NoForbiddenChars $Key)) { return $false }
    if (Test-IsHardLockedKey $Key) { return $false }
    # 拒绝 YAML 语法字符与引号/路径字符，且要求写入时键必须已存在于队伍专属权重文件中
    if ($Key -match '[:#\[\]{},&*!|>''"%@`\\/\r\n\t]') { return $false }
    return $true
}

function Test-PathInsideDir([string]$BaseDir, [string]$CandidatePath) {
    if ([string]::IsNullOrWhiteSpace($BaseDir) -or [string]::IsNullOrWhiteSpace($CandidatePath)) {
        return $false
    }
    try {
        $sep = [System.IO.Path]::DirectorySeparatorChar
        $baseFull = [System.IO.Path]::GetFullPath($BaseDir).TrimEnd('\', '/') + $sep
        $candFull = [System.IO.Path]::GetFullPath($CandidatePath)
        return $candFull.StartsWith($baseFull, [System.StringComparison]::OrdinalIgnoreCase)
    } catch {
        return $false
    }
}

function Test-ItemNotReparse([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $true }
    try {
        $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
        return (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq 0)
    } catch {
        return $false
    }
}

function Test-SafeChainNoReparse([string]$BaseDir, [string]$TargetPath) {
    if (-not (Test-PathInsideDir -BaseDir $BaseDir -CandidatePath $TargetPath)) {
        return $false
    }
    if (-not (Test-ItemNotReparse $BaseDir)) {
        return $false
    }
    try {
        $baseFull = [System.IO.Path]::GetFullPath($BaseDir).TrimEnd('\', '/')
        $targetFull = [System.IO.Path]::GetFullPath($TargetPath)
        $rel = $targetFull.Substring($baseFull.Length).TrimStart('\', '/')
        if ([string]::IsNullOrEmpty($rel)) { return $false }
        $curr = $baseFull
        foreach ($seg in ($rel -split '[\\/]')) {
            if ([string]::IsNullOrEmpty($seg)) { continue }
            $curr = Join-Path $curr $seg
            if (-not (Test-ItemNotReparse $curr)) { return $false }
        }
        return $true
    } catch {
        return $false
    }
}

function Get-SafePresetPath([string]$PresetsDir, [string]$PresetId) {
    if ([string]::IsNullOrEmpty($PresetId)) { return $null }
    if ($PresetId -notmatch '^[A-Za-z0-9_-]{1,48}$') { return $null }
    if ($PresetId -match '\.\.|[\\/]') { return $null }
    if (-not ($script:AllowedPresetIds -ccontains $PresetId)) { return $null }

    $fileName = $null
    switch -Exact -CaseSensitive ($PresetId) {
        "1_fast_normal_burn" { $fileName = "1_fast_normal_burn.json" }
        "2_fast_no_shop"     { $fileName = "2_fast_no_shop.json" }
        "3_save_starlight"   { $fileName = "3_save_starlight.json" }
        "4_weekly_hard"      { $fileName = "4_weekly_hard.json" }
        default              { return $null }
    }
    $fullPath = Join-Path $PresetsDir $fileName
    if (-not (Test-SafeChainNoReparse -BaseDir $PresetsDir -TargetPath $fullPath)) {
        return $null
    }
    return $fullPath
}

function Get-SafeWeightPath([string]$AalcDir, [string]$TeamId) {
    if ($TeamId -notmatch '^[A-Za-z0-9_-]{1,16}$') { return $null }
    # 严禁回退写 theme_pack_list.yaml，仅允许队伍专属权重文件
    $weightFile = Join-Path (Join-Path $AalcDir "theme_pack_weight") "theme_pack_weight_team_$TeamId.yaml"
    if (-not (Test-SafeChainNoReparse -BaseDir $AalcDir -TargetPath $weightFile)) {
        return $null
    }
    return $weightFile
}

function Read-FileBytesShared([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    try {
        $fs = New-Object System.IO.FileStream($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        try {
            $ms = New-Object System.IO.MemoryStream
            try {
                $fs.CopyTo($ms)
                return ,$ms.ToArray()
            } finally {
                $ms.Dispose()
            }
        } finally {
            $fs.Dispose()
        }
    } catch {
        return $null
    }
}

function Get-Sha256Hex16([byte[]]$Bytes) {
    if ($null -eq $Bytes) { return "" }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hash = $sha.ComputeHash($Bytes)
        $sb = New-Object System.Text.StringBuilder 16
        for ($i = 0; $i -lt 8; $i++) {
            [void]$sb.Append($hash[$i].ToString("x2"))
        }
        return $sb.ToString()
    } finally {
        $sha.Dispose()
    }
}

function Get-AalcConfigHash([string]$AalcDir, [string]$TeamId) {
    $configPath = Join-Path $AalcDir "config.yaml"
    if (-not (Test-SafeChainNoReparse -BaseDir $AalcDir -TargetPath $configPath)) { return "" }
    $cfgBytes = Read-FileBytesShared $configPath
    if ($null -eq $cfgBytes) { return "" }

    $weightPath = Get-SafeWeightPath -AalcDir $AalcDir -TeamId $TeamId
    if ($null -ne $weightPath -and (Test-Path -LiteralPath $weightPath -PathType Leaf)) {
        $wtBytes = Read-FileBytesShared $weightPath
        if ($null -ne $wtBytes) {
            # config.yaml 字节 + 0x00 + theme_pack_weight_team_<id>.yaml 字节
            $combined = New-Object byte[] ($cfgBytes.Length + 1 + $wtBytes.Length)
            [System.Buffer]::BlockCopy([byte[]]$cfgBytes, 0, $combined, 0, $cfgBytes.Length)
            $combined[$cfgBytes.Length] = 0
            [System.Buffer]::BlockCopy([byte[]]$wtBytes, 0, $combined, $cfgBytes.Length + 1, $wtBytes.Length)
            return (Get-Sha256Hex16 $combined)
        }
    }
    # 若队伍权重文件不存在，则仅 hash config.yaml 字节
    return (Get-Sha256Hex16 $cfgBytes)
}

function Get-ConfigHashFromBytes([byte[]]$ConfigBytes, [byte[]]$WeightBytes) {
    if ($null -eq $ConfigBytes) { return "" }
    if ($null -ne $WeightBytes) {
        $combined = New-Object byte[] ($ConfigBytes.Length + 1 + $WeightBytes.Length)
        [System.Buffer]::BlockCopy([byte[]]$ConfigBytes, 0, $combined, 0, $ConfigBytes.Length)
        $combined[$ConfigBytes.Length] = 0
        [System.Buffer]::BlockCopy([byte[]]$WeightBytes, 0, $combined, $ConfigBytes.Length + 1, $WeightBytes.Length)
        return (Get-Sha256Hex16 $combined)
    }
    return (Get-Sha256Hex16 $ConfigBytes)
}

function Decode-Utf8PreserveMeta([byte[]]$Bytes) {
    if ($null -eq $Bytes) { throw "文件字节为空" }
    $hasBom = ($Bytes.Length -ge 3 -and $Bytes[0] -eq 0xEF -and $Bytes[1] -eq 0xBB -and $Bytes[2] -eq 0xBF)
    $offset = if ($hasBom) { 3 } else { 0 }
    $utf8Strict = New-Object System.Text.UTF8Encoding($false, $true)
    $text = $utf8Strict.GetString($Bytes, $offset, $Bytes.Length - $offset)
    if ($text.IndexOf([char]0) -ge 0) {
        throw "文件包含非法 NUL 字节"
    }
    $crlfCount = ([regex]::Matches($text, "\r\n")).Count
    $lfCount = ([regex]::Matches($text, "(?<!\r)\n")).Count
    $newline = if ($crlfCount -ge $lfCount -and $crlfCount -gt 0) { "`r`n" } elseif ($lfCount -gt 0) { "`n" } else { "`r`n" }
    $trailingNl = ($text.EndsWith("`r`n") -or $text.EndsWith("`n"))
    return @{
        text        = $text
        has_bom     = $hasBom
        newline     = $newline
        trailing_nl = $trailingNl
    }
}

function Encode-Utf8PreserveMeta([string]$Text, [bool]$HasBom) {
    $enc = New-Object System.Text.UTF8Encoding($HasBom, $true)
    $contentBytes = $enc.GetBytes($Text)
    if ($HasBom) {
        $preamble = $enc.GetPreamble()
        $out = New-Object byte[] ($preamble.Length + $contentBytes.Length)
        [System.Buffer]::BlockCopy([byte[]]$preamble, 0, $out, 0, $preamble.Length)
        [System.Buffer]::BlockCopy([byte[]]$contentBytes, 0, $out, $preamble.Length, $contentBytes.Length)
        return ,$out
    }
    return ,$contentBytes
}

function Split-YamlLines([string]$Text) {
    $norm = $Text -replace "\r\n", "`n"
    $parts = @($norm -split "`n")
    $trailingNl = $false
    if ($parts.Count -gt 0 -and $parts[$parts.Count - 1] -eq "") {
        $trailingNl = $true
        if ($parts.Count -eq 1) {
            $parts = @()
        } else {
            $parts = @($parts[0..($parts.Count - 2)])
        }
    }
    return @{
        lines       = [string[]]$parts
        trailing_nl = $trailingNl
    }
}

function Join-YamlLines([string[]]$Lines, [string]$Newline, [bool]$TrailingNl) {
    $joined = [string]::Join($Newline, $Lines)
    if ($TrailingNl) {
        return $joined + $Newline
    }
    return $joined
}

function Split-InlineComment([string]$ValuePart) {
    if ($null -eq $ValuePart) { return @{ value = ""; comment = "" } }
    if ($ValuePart -match '^(.*?)(\s+#.*)$') {
        return @{
            value   = $Matches[1].Trim()
            comment = $Matches[2]
        }
    }
    return @{
        value   = $ValuePart.Trim()
        comment = ""
    }
}

function ConvertTo-StrictBool($Value) {
    if ($null -eq $Value) { return $null }
    if ($Value -is [bool]) { return [bool]$Value }
    if ($Value -is [string]) {
        if (-not (Test-NoForbiddenChars $Value)) { return $null }
        $t = $Value.Trim()
        if ($t -match '^(?i)true$') { return $true }
        if ($t -match '^(?i)false$') { return $false }
    }
    return $null
}

function ConvertTo-StrictInt($Value, [int]$Min, [int]$Max) {
    if ($null -eq $Value -or $Value -is [bool]) { return $null }
    if ($Value -is [double] -or $Value -is [single] -or $Value -is [decimal]) { return $null }
    $n = $null
    if ($Value -is [int] -or $Value -is [long] -or $Value -is [int16] -or $Value -is [byte]) {
        try {
            $lv = [long]$Value
            if ($lv -lt $Min -or $lv -gt $Max) { return $null }
            return [int]$lv
        } catch {
            return $null
        }
    }
    if ($Value -is [string]) {
        if (-not (Test-NoForbiddenChars $Value)) { return $null }
        $t = $Value.Trim()
        if ($t -notmatch '^-?\d+$') { return $null }
        $parsed = 0
        if (-not [int]::TryParse($t, [System.Globalization.NumberStyles]::Integer, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$parsed)) {
            return $null
        }
        if ($parsed -lt $Min -or $parsed -gt $Max) { return $null }
        return $parsed
    }
    return $null
}

function ConvertTo-StrictBitArray($Value, [int]$ExpectedLen) {
    if ($null -eq $Value) { return $null }
    if ($Value -is [string] -or $Value -is [System.Collections.IDictionary]) { return $null }
    if (-not ($Value -is [System.Collections.IEnumerable])) { return $null }
    $out = New-Object 'System.Collections.Generic.List[int]'
    foreach ($item in $Value) {
        $iv = ConvertTo-StrictInt -Value $item -Min 0 -Max 1
        if ($null -eq $iv) { return $null }
        $out.Add([int]$iv)
    }
    if ($out.Count -ne $ExpectedLen) { return $null }
    return ,([int[]]$out.ToArray())
}

function Format-YamlBool([bool]$Value) {
    if ($Value) { return "true" }
    return "false"
}

function Format-YamlInt([int]$Value) {
    return $Value.ToString([System.Globalization.CultureInfo]::InvariantCulture)
}

function Format-DiffValue($Value) {
    if ($null -eq $Value) { return "" }
    if ($Value -is [bool]) { return (Format-YamlBool $Value) }
    if ($Value -is [int] -or $Value -is [long]) { return ([int]$Value).ToString([System.Globalization.CultureInfo]::InvariantCulture) }
    if ($Value -is [int[]] -or $Value -is [object[]]) {
        $parts = @()
        foreach ($x in $Value) { $parts += [string]$x }
        return "[" + ([string]::Join(", ", $parts)) + "]"
    }
    return (Sanitize-ConfigText ([string]$Value) 80)
}

function Get-ObjectPropertyNames($Obj) {
    if ($null -eq $Obj) { return @() }
    if ($Obj -is [System.Collections.IDictionary]) {
        return @($Obj.Keys | ForEach-Object { [string]$_ })
    }
    return @($Obj.PSObject.Properties | ForEach-Object { [string]$_.Name })
}

function Get-ObjectPropertyValue($Obj, [string]$Name) {
    if ($null -eq $Obj) { return $null }
    if ($Obj -is [System.Collections.IDictionary]) {
        if ($Obj.Contains($Name)) { return $Obj[$Name] }
        return $null
    }
    $p = $Obj.PSObject.Properties[$Name]
    if ($null -ne $p) { return $p.Value }
    return $null
}

function Has-ObjectProperty($Obj, [string]$Name) {
    if ($null -eq $Obj) { return $false }
    if ($Obj -is [System.Collections.IDictionary]) { return $Obj.Contains($Name) }
    return ($null -ne $Obj.PSObject.Properties[$Name])
}

function Test-IsJsonObject($Obj) {
    if ($null -eq $Obj) { return $false }
    return ($Obj -is [System.Management.Automation.PSCustomObject] -or $Obj -is [System.Collections.IDictionary])
}

function Find-TeamsBounds([string[]]$Lines, [string]$TeamId) {
    $teamsHeaderIndices = @()
    for ($i = 0; $i -lt $Lines.Count; $i++) {
        if ($Lines[$i] -match '^teams:\s*(#.*)?$') {
            $teamsHeaderIndices += $i
        }
    }
    if ($teamsHeaderIndices.Count -gt 1) {
        return @{ ok = $false; error = "config.yaml 存在重复 teams 段" }
    }
    if ($teamsHeaderIndices.Count -eq 0) {
        return @{ ok = $true; found = $false }
    }

    $teamsStart = $teamsHeaderIndices[0] + 1
    $teamsEnd = $Lines.Count
    for ($i = $teamsStart; $i -lt $Lines.Count; $i++) {
        $line = $Lines[$i]
        if ($line -match '^\S' -and $line -notmatch '^#') {
            $teamsEnd = $i
            break
        }
    }

    $escapedTeam = [regex]::Escape($TeamId)
    $matchesIdx = @()
    $headerIndent = ""
    for ($i = $teamsStart; $i -lt $teamsEnd; $i++) {
        if ($Lines[$i] -match "^( {1,6})['""]?$escapedTeam['""]?:\s*(#.*)?$") {
            $matchesIdx += $i
            $headerIndent = $Matches[1]
        }
    }
    if ($matchesIdx.Count -gt 1) {
        return @{ ok = $false; error = "config.yaml 存在重复队伍段: $TeamId" }
    }
    if ($matchesIdx.Count -eq 0) {
        return @{ ok = $true; found = $false }
    }

    $teamStart = $matchesIdx[0] + 1
    $teamEnd = $teamsEnd
    $hdrLen = $headerIndent.Length
    $escapedHdrIndent = [regex]::Escape($headerIndent)
    for ($i = $teamStart; $i -lt $teamsEnd; $i++) {
        $line = $Lines[$i]
        if ($line -match "^$escapedHdrIndent['""]?[A-Za-z0-9_-]+['""]?:\s*(#.*)?$") {
            $teamEnd = $i
            break
        }
        if ($line -match '^\S' -and $line -notmatch '^#') {
            $teamEnd = $i
            break
        }
    }

    $propIndent = ""
    for ($i = $teamStart; $i -lt $teamEnd; $i++) {
        if ($Lines[$i] -match '^( +)[A-Za-z0-9_-]+:') {
            $ind = $Matches[1]
            if ($ind.Length -gt $hdrLen) {
                $propIndent = $ind
                break
            }
        }
    }
    if ([string]::IsNullOrEmpty($propIndent)) {
        $propIndent = $headerIndent + "  "
    }

    return @{
        ok            = $true
        found         = $true
        header_indent = $headerIndent
        prop_indent   = $propIndent
        start         = $teamStart
        end           = $teamEnd
    }
}

function Parse-BitArrayAtLines([string[]]$Lines, [int]$KeyIdx, [int]$SectionEnd, [string]$PropIndent, [string]$KeyName, [int]$ExpectedLen) {
    $line = $Lines[$KeyIdx]
    $escProp = [regex]::Escape($PropIndent)
    $escKey = [regex]::Escape($KeyName)
    if ($line -notmatch "^$escProp$escKey`:(.*)$") {
        return @{ ok = $false; format = "unknown" }
    }
    $sc = Split-InlineComment $Matches[1]
    $valPart = $sc.value
    $comment = $sc.comment

    if (-not [string]::IsNullOrEmpty($valPart)) {
        if ($valPart -match '^\[\s*([01](?:\s*,\s*[01])*)?\s*\]$') {
            $inner = $Matches[1]
            $arr = @()
            if (-not [string]::IsNullOrWhiteSpace($inner)) {
                foreach ($tok in ($inner -split ',')) {
                    $arr += [int]($tok.Trim())
                }
            }
            return @{
                ok          = $true
                format      = "flow"
                values      = [int[]]$arr
                comment     = $comment
                item_start  = $KeyIdx + 1
                item_end    = $KeyIdx + 1
                item_indent = ""
            }
        }
        return @{ ok = $false; format = "invalid_flow" }
    }

    # block 列表格式
    $i = $KeyIdx + 1
    $items = New-Object 'System.Collections.Generic.List[int]'
    $itemIndent = $null
    while ($i -lt $SectionEnd) {
        $curr = $Lines[$i]
        if ($curr -match '^( +)-\s*([01])(\s+#.*)?$') {
            $ind = $Matches[1]
            if ($ind.Length -lt $PropIndent.Length) { break }
            if ($null -eq $itemIndent) {
                $itemIndent = $ind
            } elseif ($ind -ne $itemIndent) {
                return @{ ok = $false; format = "mixed_indent" }
            }
            $items.Add([int]$Matches[2])
            $i += 1
            continue
        }
        break
    }

    # 若紧随其后仍是列表项但格式非法（例如非 0/1 或缩进突变），拒绝修改
    if ($i -lt $SectionEnd) {
        $nextLine = $Lines[$i]
        if ($nextLine -match '^( +)-\s+') {
            $nInd = $Matches[1]
            if ($nInd.Length -ge $PropIndent.Length) {
                return @{ ok = $false; format = "invalid_block_item" }
            }
        }
    }

    if ($items.Count -eq 0) {
        return @{ ok = $false; format = "empty_block" }
    }

    return @{
        ok          = $true
        format      = "block"
        values      = [int[]]$items.ToArray()
        comment     = $comment
        item_start  = $KeyIdx + 1
        item_end    = $i
        item_indent = $itemIndent
    }
}

function Get-AalcConfigSnapshot([string]$Text, [string]$TeamId) {
    $snap = [ordered]@{
        team_id = $TeamId
    }
    if ([string]::IsNullOrEmpty($Text)) { return $snap }
    $split = Split-YamlLines $Text
    $lines = $split.lines

    # 顶层白名单标量
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $line = $lines[$i]
        if ($line -match '^set_mirror_count:(.*)$') {
            $sc = Split-InlineComment $Matches[1]
            $iv = ConvertTo-StrictInt -Value $sc.value -Min $script:MinMirrorCount -Max 9999
            if ($null -ne $iv) { $snap["set_mirror_count"] = [int]$iv }
        }
        elseif ($line -match '^(hard_mirror|no_weekly_bonuses|floor_3_exit|mirror_keyboard_navigation|background_click|use_post_message):(.*)$') {
            $k = $Matches[1]
            $sc = Split-InlineComment $Matches[2]
            $bv = ConvertTo-StrictBool $sc.value
            if ($null -ne $bv) { $snap[$k] = [bool]$bv }
        }
        elseif ($line -match '^win_input_type:(.*)$') {
            $sc = Split-InlineComment $Matches[1]
            $rawIdent = $sc.value.Trim().Trim("'", '"')
            if ($rawIdent -match '^[A-Za-z0-9_-]{1,24}$') {
                $snap["win_input_type"] = $rawIdent
            }
        }
    }

    # teams.<teamId> 白名单字段
    $tb = Find-TeamsBounds -Lines $lines -TeamId $TeamId
    if ($tb.ok -and $tb.found) {
        $teamOut = [ordered]@{}
        $escProp = [regex]::Escape($tb.prop_indent)
        for ($i = $tb.start; $i -lt $tb.end; $i++) {
            $line = $lines[$i]
            if ($line -match "^$escProp(avoid_skill_3|use_starlight|do_not_buy|do_not_fuse|do_not_sell|do_not_heal):(.*)$") {
                $tk = $Matches[1]
                $sc = Split-InlineComment $Matches[2]
                $bv = ConvertTo-StrictBool $sc.value
                if ($null -ne $bv) { $teamOut[$tk] = [bool]$bv }
            }
            elseif ($line -match "^$escProp(ignore_shop|opening_bonus):") {
                $ak = $Matches[1]
                $expectedLen = [int]$script:TeamBitArrayLens[$ak]
                $parsedArr = Parse-BitArrayAtLines -Lines $lines -KeyIdx $i -SectionEnd $tb.end -PropIndent $tb.prop_indent -KeyName $ak -ExpectedLen $expectedLen
                if ($parsedArr.ok -and $parsedArr.values.Count -eq $expectedLen) {
                    $teamOut[$ak] = [int[]]$parsedArr.values
                }
            }
        }
        if ($teamOut.Count -gt 0) {
            $snap["team"] = $teamOut
        }
    }
    return $snap
}

function Read-NormalizedPreset([string]$PresetsDir, [string]$PresetId) {
    $presetPath = Get-SafePresetPath -PresetsDir $PresetsDir -PresetId $PresetId
    if ($null -eq $presetPath) {
        return @{ ok = $false; error = "非白名单预设 ID 或路径校验失败: $PresetId" }
    }
    if (-not (Test-Path -LiteralPath $presetPath -PathType Leaf)) {
        return @{ ok = $false; error = "未找到本地预设文件: $PresetId.json" }
    }
    try {
        $fi = Get-Item -LiteralPath $presetPath -Force -ErrorAction Stop
        if ($fi.Length -gt $script:MaxPresetBytes) {
            return @{ ok = $false; error = "预设文件体积超出上限: $PresetId.json" }
        }
        $bytes = Read-FileBytesShared $presetPath
        if ($null -eq $bytes) {
            return @{ ok = $false; error = "读取预设文件失败: $PresetId.json" }
        }
        $decoded = Decode-Utf8PreserveMeta $bytes
        $json = $decoded.text | ConvertFrom-Json -ErrorAction Stop
    } catch {
        return @{ ok = $false; error = "预设文件 JSON 解析失败: $PresetId.json" }
    }
    if (-not (Test-IsJsonObject $json)) {
        return @{ ok = $false; error = "预设文件根节点必须为 JSON 对象" }
    }

    # 检查硬编码/原型污染键
    foreach ($pk in (Get-ObjectPropertyNames $json)) {
        if ($pk -in @("__proto__", "constructor", "prototype")) {
            return @{ ok = $false; error = "预设文件包含非法键: $pk" }
        }
    }

    # 校验可选 id 字段与请求一致性
    if (Has-ObjectProperty $json "id") {
        $declaredId = [string](Get-ObjectPropertyValue $json "id")
        if (-not [string]::IsNullOrWhiteSpace($declaredId) -and $declaredId -cne $PresetId) {
            return @{ ok = $false; error = "预设文件 id 与文件名不一致: $PresetId" }
        }
    }

    $schemaVer = 1
    if (Has-ObjectProperty $json "schema_version") {
        $sv = ConvertTo-StrictInt -Value (Get-ObjectPropertyValue $json "schema_version") -Min 1 -Max 99
        if ($null -ne $sv) { $schemaVer = [int]$sv }
    }

    $name = $PresetId
    if (Has-ObjectProperty $json "name") {
        $n = Sanitize-ConfigText ([string](Get-ObjectPropertyValue $json "name")) 64
        if (-not [string]::IsNullOrEmpty($n)) { $name = $n }
    }
    $desc = ""
    if (Has-ObjectProperty $json "description") {
        $desc = Sanitize-ConfigText ([string](Get-ObjectPropertyValue $json "description")) 160
    }

    $topNorm = [ordered]@{}
    $teamNorm = [ordered]@{}
    $weightsNorm = [ordered]@{}
    $skipped = New-Object 'System.Collections.Generic.List[string]'

    $hasGrouped = (
        (Has-ObjectProperty $json "top") -or
        (Has-ObjectProperty $json "config_top") -or
        (Has-ObjectProperty $json "config_team") -or
        (Has-ObjectProperty $json "team") -or
        (Has-ObjectProperty $json "theme_pack_weights") -or
        (Has-ObjectProperty $json "top_level") -or
        (Has-ObjectProperty $json "global") -or
        (Has-ObjectProperty $json "config") -or
        (Has-ObjectProperty $json "team_level") -or
        (Has-ObjectProperty $json "team_config") -or
        (Has-ObjectProperty $json "theme_weights") -or
        (Has-ObjectProperty $json "weights") -or
        (Has-ObjectProperty $json "theme_pack_weight")
    )

    $normalizeTopEntry = {
        param([string]$K, $V)
        if (Test-IsHardLockedKey $K) { $skipped.Add("top.$K"); return }
        if ($script:TopBoolKeys -ccontains $K) {
            $bv = ConvertTo-StrictBool $V
            if ($null -eq $bv) { $skipped.Add("top.$K"); return }
            $topNorm[$K] = [bool]$bv
            return
        }
        if ($script:TopIntKeys -ccontains $K) {
            $iv = ConvertTo-StrictInt -Value $V -Min $script:MinMirrorCount -Max $script:MaxMirrorCount
            if ($null -eq $iv) { $skipped.Add("top.$K"); return }
            $topNorm[$K] = [int]$iv
            return
        }
        $skipped.Add("top.$K")
    }

    $normalizeTeamEntry = {
        param([string]$K, $V)
        if (Test-IsHardLockedKey $K) { $skipped.Add("team.$K"); return }
        if ($script:TeamBoolKeys -ccontains $K) {
            $bv = ConvertTo-StrictBool $V
            if ($null -eq $bv) { $skipped.Add("team.$K"); return }
            $teamNorm[$K] = [bool]$bv
            return
        }
        if ($script:TeamBitArrayLens.Contains($K)) {
            $arr = ConvertTo-StrictBitArray -Value $V -ExpectedLen ([int]$script:TeamBitArrayLens[$K])
            if ($null -eq $arr) { $skipped.Add("team.$K"); return }
            $teamNorm[$K] = [int[]]$arr
            return
        }
        $skipped.Add("team.$K")
    }

    $normalizeWeightEntry = {
        param([string]$K, $V)
        if (-not (Test-IsSafeWeightKey $K)) { $skipped.Add("weight.$(Sanitize-ConfigText $K 32)"); return }
        $iv = ConvertTo-StrictInt -Value $V -Min $script:MinWeightValue -Max $script:MaxWeightValue
        if ($null -eq $iv) { $skipped.Add("weight.$K"); return }
        $weightsNorm[$K] = [int]$iv
    }

    if ($hasGrouped) {
        $topGroupName = $null
        foreach ($cand in @("top", "config_top", "top_level", "global", "config")) {
            if (Has-ObjectProperty $json $cand) { $topGroupName = $cand; break }
        }
        if ($null -ne $topGroupName) {
            $topObj = Get-ObjectPropertyValue $json $topGroupName
            if (Test-IsJsonObject $topObj) {
                foreach ($k in (Get-ObjectPropertyNames $topObj)) {
                    & $normalizeTopEntry $k (Get-ObjectPropertyValue $topObj $k)
                }
            } else {
                $skipped.Add("group.$topGroupName")
            }
        }

        $teamGroupName = $null
        foreach ($cand in @("team", "config_team", "team_level", "team_config")) {
            if (Has-ObjectProperty $json $cand) { $teamGroupName = $cand; break }
        }
        if ($null -ne $teamGroupName) {
            $teamObj = Get-ObjectPropertyValue $json $teamGroupName
            if (Test-IsJsonObject $teamObj) {
                foreach ($k in (Get-ObjectPropertyNames $teamObj)) {
                    & $normalizeTeamEntry $k (Get-ObjectPropertyValue $teamObj $k)
                }
            } else {
                $skipped.Add("group.$teamGroupName")
            }
        }

        $wtGroupName = $null
        foreach ($cand in @("theme_pack_weights", "theme_weights", "weights", "theme_pack_weight")) {
            if (Has-ObjectProperty $json $cand) { $wtGroupName = $cand; break }
        }
        if ($null -ne $wtGroupName) {
            $wtObj = Get-ObjectPropertyValue $json $wtGroupName
            if (Test-IsJsonObject $wtObj) {
                foreach ($k in (Get-ObjectPropertyNames $wtObj)) {
                    & $normalizeWeightEntry $k (Get-ObjectPropertyValue $wtObj $k)
                }
            } else {
                $skipped.Add("group.$wtGroupName")
            }
        }

        # 记录未识别的顶层分组键（跳过元数据键）
        $knownGroups = @("top", "config_top", "top_level", "global", "config", "team", "config_team", "team_level", "team_config", "theme_pack_weights", "theme_weights", "weights", "theme_pack_weight")
        foreach ($rk in (Get-ObjectPropertyNames $json)) {
            if ($script:PresetMetaKeys -ccontains $rk -or $knownGroups -ccontains $rk) { continue }
            $skipped.Add("$(Sanitize-ConfigText $rk 40)")
        }
    } else {
        # 兼容旧扁平结构：按白名单归类并做强类型归一化
        foreach ($k in (Get-ObjectPropertyNames $json)) {
            if ($script:PresetMetaKeys -ccontains $k) { continue }
            $val = Get-ObjectPropertyValue $json $k
            if (Test-IsHardLockedKey $k) {
                $skipped.Add("$(Sanitize-ConfigText $k 40)")
            } elseif (($script:TopBoolKeys -ccontains $k) -or ($script:TopIntKeys -ccontains $k)) {
                & $normalizeTopEntry $k $val
            } elseif (($script:TeamBoolKeys -ccontains $k) -or $script:TeamBitArrayLens.Contains($k)) {
                & $normalizeTeamEntry $k $val
            } else {
                $skipped.Add("$(Sanitize-ConfigText $k 40)")
            }
        }
    }

    $hasHardWarn = ($topNorm.Contains("hard_mirror") -and $topNorm["hard_mirror"] -eq $true)
    $hasWeeklyWarn = ($topNorm.Contains("no_weekly_bonuses") -and $topNorm["no_weekly_bonuses"] -eq $false)
    $hasStarlightWarn = $false
    if ($teamNorm.Contains("use_starlight") -and $teamNorm["use_starlight"] -eq $true) {
        $hasStarlightWarn = $true
    } elseif ($teamNorm.Contains("opening_bonus")) {
        foreach ($b in $teamNorm["opening_bonus"]) {
            if ($b -eq 1) { $hasStarlightWarn = $true; break }
        }
    }

    return @{
        ok                      = $true
        id                      = $PresetId
        schema_version          = $schemaVer
        name                    = $name
        description             = $desc
        top                     = $topNorm
        team                    = $teamNorm
        theme_pack_weights      = $weightsNorm
        skipped_keys            = $skipped.ToArray()
        has_hard_mirror_warning = $hasHardWarn
        has_weekly_warning      = $hasWeeklyWarn
        has_starlight_warning   = $hasStarlightWarn
    }
}

function Get-AvailablePresets([string]$PresetsDir) {
    if (-not (Test-Path -LiteralPath $PresetsDir -PathType Container)) { return @() }
    if (-not (Test-ItemNotReparse $PresetsDir)) { return @() }
    $out = New-Object 'System.Collections.Generic.List[object]'
    foreach ($presetKey in $script:AllowedPresetIds) {
        $p = Read-NormalizedPreset -PresetsDir $PresetsDir -PresetId $presetKey
        if ($p.ok) {
            $out.Add(@{
                id                      = $p.id
                schema_version          = $p.schema_version
                name                    = $p.name
                description             = $p.description
                has_weekly_warning      = [bool]$p.has_weekly_warning
                has_hard_mirror_warning = [bool]$p.has_hard_mirror_warning
                has_starlight_warning   = [bool]$p.has_starlight_warning
            })
        }
    }
    return $out.ToArray()
}

function Get-AvailableBackups([string]$BackupsDir, [int]$MaxItems = 10) {
    if (-not (Test-Path -LiteralPath $BackupsDir -PathType Container)) { return @() }
    if (-not (Test-ItemNotReparse $BackupsDir)) { return @() }
    $out = New-Object 'System.Collections.Generic.List[object]'
    try {
        $dirs = @(Get-ChildItem -LiteralPath $BackupsDir -Directory -Force -ErrorAction Stop |
            Where-Object {
                ($_.Name -match '^\d{8}_\d{6}_(local|remote)(_\d+)?$') -and
                (($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq 0)
            } |
            Sort-Object -Property Name -Descending |
            Select-Object -First $MaxItems)
        foreach ($d in $dirs) {
            $source = if ($d.Name -match '_local') { "local" } else { "remote" }
            $entry = @{
                id         = $d.Name
                created_at = $d.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss")
                source     = $source
                summary    = ""
            }
            $metaPath = Join-Path $d.FullName "meta.json"
            if ((Test-Path -LiteralPath $metaPath -PathType Leaf) -and (Test-SafeChainNoReparse -BaseDir $BackupsDir -TargetPath $metaPath)) {
                try {
                    $mBytes = Read-FileBytesShared $metaPath
                    if ($null -ne $mBytes -and $mBytes.Length -le 16384) {
                        $mText = (Decode-Utf8PreserveMeta $mBytes).text
                        $mObj = $mText | ConvertFrom-Json -ErrorAction Stop
                        if ($null -ne $mObj.created_at) {
                            $entry.created_at = Sanitize-ConfigText ([string]$mObj.created_at) 32
                        }
                        if ($null -ne $mObj.seq) {
                            $si = ConvertTo-StrictInt -Value $mObj.seq -Min 0 -Max 1000000000
                            if ($null -ne $si) { $entry.seq = [int]$si }
                        }
                        if ($null -ne $mObj.preset_id -and ($script:AllowedPresetIds -ccontains ([string]$mObj.preset_id))) {
                            $entry.preset_id = [string]$mObj.preset_id
                        }
                        if ($null -ne $mObj.summary) {
                            $entry.summary = Sanitize-ConfigText ([string]$mObj.summary) 120
                        }
                    }
                } catch {}
            }
            $out.Add($entry)
        }
    } catch {}
    return $out.ToArray()
}

function Count-DuplicateTopKeys([string[]]$Lines) {
    $seen = @{}
    $dups = @()
    foreach ($line in $Lines) {
        if ($line -match '^([A-Za-z0-9_]+):') {
            $k = $Matches[1]
            if ($seen.ContainsKey($k)) {
                $dups += $k
            } else {
                $seen[$k] = $true
            }
        }
    }
    return @($dups | Select-Object -Unique)
}

function Count-TabIndentLines([string[]]$Lines) {
    $c = 0
    foreach ($line in $Lines) {
        if ($line -match '^ *\t') { $c += 1 }
    }
    return $c
}

function Patch-ConfigYamlText([string]$OriginalText, [string]$TeamId, $TopPatch, $TeamPatch, [string]$Newline = "") {
    if ([string]::IsNullOrEmpty($Newline)) {
        $crlfCnt = ([regex]::Matches($OriginalText, "\r\n")).Count
        $lfCnt = ([regex]::Matches($OriginalText, "(?<!\r)\n")).Count
        $Newline = if ($crlfCnt -ge $lfCnt -and $crlfCnt -gt 0) { "`r`n" } elseif ($lfCnt -gt 0) { "`n" } else { "`r`n" }
    }
    $origSplit = Split-YamlLines $OriginalText
    $origLines = $origSplit.lines
    $lines = New-Object 'System.Collections.Generic.List[string]'
    foreach ($l in $origLines) { $lines.Add($l) }

    $diff = New-Object 'System.Collections.Generic.List[object]'
    $skipped = New-Object 'System.Collections.Generic.List[string]'
    $expectedTop = [ordered]@{}
    $expectedTeam = [ordered]@{}
    $patchedTopLineIndices = New-Object 'System.Collections.Generic.HashSet[int]'
    $hasBlockLengthChange = $false

    # 1. 顶层标量补丁
    if ($null -ne $TopPatch) {
        foreach ($k in @($TopPatch.Keys)) {
            $newVal = $TopPatch[$k]
            $isBool = ($script:TopBoolKeys -ccontains $k)
            $isInt = ($script:TopIntKeys -ccontains $k)
            if ((-not $isBool -and -not $isInt) -or (Test-IsHardLockedKey $k)) {
                $skipped.Add("top.$k")
                continue
            }
            $escKey = [regex]::Escape($k)
            $hitIndices = @()
            for ($i = 0; $i -lt $lines.Count; $i++) {
                if ($lines[$i] -match "^$escKey`:(.*)$") {
                    $hitIndices += $i
                }
            }
            if ($hitIndices.Count -gt 1) {
                return @{ ok = $false; error = "config.yaml 存在重复顶层键: $k" }
            }
            if ($hitIndices.Count -eq 0) {
                $skipped.Add("top.$k")
                continue
            }
            $idx = $hitIndices[0]
            if ($lines[$idx] -notmatch "^$escKey`:(.*)$") {
                $skipped.Add("top.$k")
                continue
            }
            $sc = Split-InlineComment $Matches[1]
            if ($isBool) {
                $oldParsed = ConvertTo-StrictBool $sc.value
                if ($null -eq $oldParsed) { $skipped.Add("top.$k"); continue }
                $formatted = Format-YamlBool ([bool]$newVal)
                $expectedTop[$k] = [bool]$newVal
                if ([bool]$oldParsed -ne [bool]$newVal) {
                    $lines[$idx] = "$k`: $formatted$($sc.comment)"
                    [void]$patchedTopLineIndices.Add($idx)
                    $diff.Add(@{ key = $k; from = (Format-YamlBool ([bool]$oldParsed)); to = $formatted })
                }
            } else {
                $oldParsed = ConvertTo-StrictInt -Value $sc.value -Min $script:MinMirrorCount -Max 9999
                if ($null -eq $oldParsed) { $skipped.Add("top.$k"); continue }
                $formatted = Format-YamlInt ([int]$newVal)
                $expectedTop[$k] = [int]$newVal
                if ([int]$oldParsed -ne [int]$newVal) {
                    $lines[$idx] = "$k`: $formatted$($sc.comment)"
                    [void]$patchedTopLineIndices.Add($idx)
                    $diff.Add(@{ key = $k; from = (Format-YamlInt ([int]$oldParsed)); to = $formatted })
                }
            }
        }
    }

    # 2. 队伍段标量与列表补丁
    if ($null -ne $TeamPatch -and $TeamPatch.Count -gt 0) {
        $tbCheck = Find-TeamsBounds -Lines ([string[]]$lines.ToArray()) -TeamId $TeamId
        if (-not $tbCheck.ok) {
            return @{ ok = $false; error = $tbCheck.error }
        }
        if (-not $tbCheck.found) {
            foreach ($k in @($TeamPatch.Keys)) {
                $skipped.Add("teams.$TeamId.$k")
            }
        } else {
            # 2a. 队伍布尔标量
            foreach ($k in @($TeamPatch.Keys)) {
                if (-not ($script:TeamBoolKeys -ccontains $k)) { continue }
                if (Test-IsHardLockedKey $k) { $skipped.Add("teams.$TeamId.$k"); continue }
                $newVal = [bool]$TeamPatch[$k]
                $tb = Find-TeamsBounds -Lines ([string[]]$lines.ToArray()) -TeamId $TeamId
                $escProp = [regex]::Escape($tb.prop_indent)
                $escKey = [regex]::Escape($k)
                $hitIndices = @()
                for ($i = $tb.start; $i -lt $tb.end; $i++) {
                    if ($lines[$i] -match "^$escProp$escKey`:(.*)$") {
                        $hitIndices += $i
                    }
                }
                if ($hitIndices.Count -gt 1) {
                    return @{ ok = $false; error = "teams.$TeamId 存在重复键: $k" }
                }
                if ($hitIndices.Count -eq 0) {
                    $skipped.Add("teams.$TeamId.$k")
                    continue
                }
                $idx = $hitIndices[0]
                if ($lines[$idx] -notmatch "^$escProp$escKey`:(.*)$") {
                    $skipped.Add("teams.$TeamId.$k")
                    continue
                }
                $sc = Split-InlineComment $Matches[1]
                $oldParsed = ConvertTo-StrictBool $sc.value
                if ($null -eq $oldParsed) { $skipped.Add("teams.$TeamId.$k"); continue }
                $formatted = Format-YamlBool $newVal
                $expectedTeam[$k] = $newVal
                if ([bool]$oldParsed -ne $newVal) {
                    $lines[$idx] = "$($tb.prop_indent)$k`: $formatted$($sc.comment)"
                    [void]$patchedTopLineIndices.Add($idx)
                    $diff.Add(@{ key = "teams.$TeamId.$k"; from = (Format-YamlBool ([bool]$oldParsed)); to = $formatted })
                }
            }

            # 2b. 队伍定长 0-1 数组（ignore_shop / opening_bonus，支持 flow 与 block 两种格式）
            foreach ($k in @($TeamPatch.Keys)) {
                if (-not $script:TeamBitArrayLens.Contains($k)) { continue }
                if (Test-IsHardLockedKey $k) { $skipped.Add("teams.$TeamId.$k"); continue }
                $expectedLen = [int]$script:TeamBitArrayLens[$k]
                $newArr = [int[]]$TeamPatch[$k]
                if ($newArr.Count -ne 0 -and $newArr.Count -ne $expectedLen) {
                    $skipped.Add("teams.$TeamId.$k")
                    continue
                }
                $tb = Find-TeamsBounds -Lines ([string[]]$lines.ToArray()) -TeamId $TeamId
                $escProp = [regex]::Escape($tb.prop_indent)
                $escKey = [regex]::Escape($k)
                $hitIndices = @()
                for ($i = $tb.start; $i -lt $tb.end; $i++) {
                    if ($lines[$i] -match "^$escProp$escKey`:(.*)$") {
                        $hitIndices += $i
                    }
                }
                if ($hitIndices.Count -gt 1) {
                    return @{ ok = $false; error = "teams.$TeamId 存在重复列表键: $k" }
                }
                if ($hitIndices.Count -eq 0) {
                    $skipped.Add("teams.$TeamId.$k")
                    continue
                }
                $idx = $hitIndices[0]
                $parsed = Parse-BitArrayAtLines -Lines ([string[]]$lines.ToArray()) -KeyIdx $idx -SectionEnd $tb.end -PropIndent $tb.prop_indent -KeyName $k -ExpectedLen $expectedLen
                if (-not $parsed.ok) {
                    $skipped.Add("teams.$TeamId.$k")
                    continue
                }
                if (@($parsed.values).Count -ne 0 -and @($parsed.values).Count -ne $expectedLen) {
                    $skipped.Add("teams.$TeamId.$k")
                    continue
                }
                $oldStr = Format-DiffValue $parsed.values
                $newStr = Format-DiffValue $newArr
                if ($newArr.Count -eq $expectedLen) {
                    $expectedTeam[$k] = [int[]]$newArr
                }
                if ($oldStr -ne $newStr) {
                    if ($parsed.format -eq "flow") {
                        $lines[$idx] = "$($tb.prop_indent)$k`: $newStr$($parsed.comment)"
                        [void]$patchedTopLineIndices.Add($idx)
                    } else {
                        $oldCount = $parsed.item_end - $parsed.item_start
                        if ($newArr.Count -eq 0) {
                            # 空数组显式输出 []
                            $lines[$idx] = "$($tb.prop_indent)$k`: []$($parsed.comment)"
                            if ($oldCount -gt 0) {
                                $lines.RemoveRange($parsed.item_start, $oldCount)
                                $hasBlockLengthChange = $true
                            }
                        } else {
                            $replacement = New-Object 'System.Collections.Generic.List[string]'
                            foreach ($bit in $newArr) {
                                $replacement.Add("$($parsed.item_indent)- $bit")
                            }
                            if ($oldCount -gt 0) {
                                $lines.RemoveRange($parsed.item_start, $oldCount)
                            }
                            $lines.InsertRange($parsed.item_start, [string[]]$replacement.ToArray())
                            for ($rj = 0; $rj -lt $replacement.Count; $rj++) {
                                [void]$patchedTopLineIndices.Add($parsed.item_start + $rj)
                            }
                            if ($replacement.Count -ne $oldCount) {
                                $hasBlockLengthChange = $true
                            }
                        }
                    }
                    $diff.Add(@{ key = "teams.$TeamId.$k"; from = $oldStr; to = $newStr })
                }
            }
        }
    }

    $patchedLines = [string[]]$lines.ToArray()
    $patchedText = Join-YamlLines -Lines $patchedLines -Newline $Newline -TrailingNl $origSplit.trailing_nl

    # 3. 补丁后内存预检
    if ($patchedText -match '[\x00\u202a-\u202e\u2066-\u2069\u200e\u200f]') {
        return @{ ok = $false; error = "补丁预检失败：检测到非法控制/双向字符" }
    }
    $dupTops = Count-DuplicateTopKeys $patchedLines
    if ($dupTops.Count -gt 0) {
        return @{ ok = $false; error = "补丁预检失败：存在重复顶层键 ($($dupTops -join ', '))" }
    }
    if ((Count-TabIndentLines $patchedLines) -gt (Count-TabIndentLines $origLines)) {
        return @{ ok = $false; error = "补丁预检失败：新增了 Tab 缩进" }
    }
    # 最小 diff 不变量（未触碰行必须字节完全一致）
    if (-not $hasBlockLengthChange -and $patchedLines.Count -eq $origLines.Count) {
        for ($i = 0; $i -lt $origLines.Count; $i++) {
            if ($patchedLines[$i] -cne $origLines[$i]) {
                if (-not $patchedTopLineIndices.Contains($i)) {
                    return @{ ok = $false; error = "补丁预检失败：检测到非目标行被修改" }
                }
                if ($patchedLines[$i] -cmatch ':\s*(True|False)(\s+#.*)?$') {
                    return @{ ok = $false; error = "补丁预检失败：布尔值必须为小写 true/false" }
                }
            }
        }
    }
    # 严格回读目标字段断言相等
    $reSnap = Get-AalcConfigSnapshot -Text $patchedText -TeamId $TeamId
    foreach ($ek in @($expectedTop.Keys)) {
        if (-not $reSnap.Contains($ek) -or $reSnap[$ek] -ne $expectedTop[$ek]) {
            return @{ ok = $false; error = "补丁回读校验失败：顶层键 $ek 与期望不一致" }
        }
    }
    if ($expectedTeam.Count -gt 0) {
        if (-not $reSnap.Contains("team")) {
            return @{ ok = $false; error = "补丁回读校验失败：未能回读 teams.$TeamId" }
        }
        foreach ($ek in @($expectedTeam.Keys)) {
            if (-not $reSnap["team"].Contains($ek)) {
                return @{ ok = $false; error = "补丁回读校验失败：teams.$TeamId.$ek 缺失" }
            }
            $gotStr = Format-DiffValue $reSnap["team"][$ek]
            $expStr = Format-DiffValue $expectedTeam[$ek]
            if ($gotStr -cne $expStr) {
                return @{ ok = $false; error = "补丁回读校验失败：teams.$TeamId.$ek 期望 $expStr 实际 $gotStr" }
            }
        }
    }

    return @{
        ok           = $true
        patched_text = $patchedText
        changed      = ($diff.Count -gt 0)
        diff         = $diff.ToArray()
        skipped_keys = $skipped.ToArray()
    }
}

function Patch-ThemeWeightsYamlText([string]$OriginalText, $WeightPatch, [string]$Newline = "") {
    if ([string]::IsNullOrEmpty($Newline)) {
        $crlfCnt = ([regex]::Matches($OriginalText, "\r\n")).Count
        $lfCnt = ([regex]::Matches($OriginalText, "(?<!\r)\n")).Count
        $Newline = if ($crlfCnt -ge $lfCnt -and $crlfCnt -gt 0) { "`r`n" } elseif ($lfCnt -gt 0) { "`n" } else { "`r`n" }
    }
    $origSplit = Split-YamlLines $OriginalText
    $origLines = $origSplit.lines
    $lines = [string[]]$origLines.Clone()
    $patchedWeightIndices = New-Object 'System.Collections.Generic.HashSet[int]'
    $diff = New-Object 'System.Collections.Generic.List[object]'
    $skipped = New-Object 'System.Collections.Generic.List[string]'

    foreach ($k in @($WeightPatch.Keys)) {
        if (-not (Test-IsSafeWeightKey $k)) {
            $skipped.Add("weight.$(Sanitize-ConfigText $k 32)")
            continue
        }
        $newVal = ConvertTo-StrictInt -Value $WeightPatch[$k] -Min $script:MinWeightValue -Max $script:MaxWeightValue
        if ($null -eq $newVal) {
            $skipped.Add("weight.$k")
            continue
        }
        $escKey = [regex]::Escape($k)
        $hitIndices = @()
        for ($i = 0; $i -lt $lines.Count; $i++) {
            if ($lines[$i] -match "^( {0,8})(['""]?)$escKey\2:\s*(-?\d+)(\s+#.*)?$") {
                $hitIndices += $i
            }
        }
        if ($hitIndices.Count -gt 1) {
            return @{ ok = $false; error = "主题包权重文件存在重复键: $k" }
        }
        if ($hitIndices.Count -eq 0) {
            $skipped.Add("weight.$k")
            continue
        }
        $idx = $hitIndices[0]
        if ($lines[$idx] -match "^( {0,8})(['""]?)$escKey\2:\s*(-?\d+)(\s+#.*)?$") {
            $ind = $Matches[1]
            $q = $Matches[2]
            $oldVal = [int]$Matches[3]
            $cmt = $Matches[4]
            if ($oldVal -ne [int]$newVal) {
                $fmtNew = Format-YamlInt ([int]$newVal)
                $fmtOld = Format-YamlInt $oldVal
                $lines[$idx] = "$ind$q$k$q`: $fmtNew$cmt"
                [void]$patchedWeightIndices.Add($idx)
                $diff.Add(@{ key = "weight.$k"; from = $fmtOld; to = $fmtNew })
            }
        }
    }

    $patchedText = Join-YamlLines -Lines $lines -Newline $Newline -TrailingNl $origSplit.trailing_nl

    if ($patchedText -match '[\x00\u202a-\u202e\u2066-\u2069\u200e\u200f]') {
        return @{ ok = $false; error = "权重文件补丁预检失败：检测到非法字符" }
    }
    if ((Count-TabIndentLines $lines) -gt (Count-TabIndentLines $origLines)) {
        return @{ ok = $false; error = "权重文件补丁预检失败：新增了 Tab 缩进" }
    }
    for ($i = 0; $i -lt $origLines.Count; $i++) {
        if ($lines[$i] -cne $origLines[$i] -and -not $patchedWeightIndices.Contains($i)) {
            return @{ ok = $false; error = "权重文件补丁预检失败：检测到非目标行被修改" }
        }
    }

    return @{
        ok           = $true
        patched_text = $patchedText
        changed      = ($diff.Count -gt 0)
        diff         = $diff.ToArray()
        skipped_keys = $skipped.ToArray()
    }
}

function Write-FileAtomic([string]$BaseDir, [string]$TargetPath, [byte[]]$Bytes) {
    if ($null -eq $Bytes -or $Bytes.Length -eq 0) {
        throw "拒绝写入空文件: $TargetPath"
    }
    if (-not (Test-SafeChainNoReparse -BaseDir $BaseDir -TargetPath $TargetPath)) {
        throw "目标路径安全校验失败（越界或 ReparsePoint）"
    }
    $parentDir = Split-Path -Parent $TargetPath
    $leaf = Split-Path -Leaf $TargetPath
    $tmpPath = Join-Path $parentDir (".$leaf.tmp." + [guid]::NewGuid().ToString("N"))
    $expectedHash = Get-Sha256Hex16 $Bytes
    try {
        $fs = New-Object System.IO.FileStream($tmpPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        try {
            $fs.Write($Bytes, 0, $Bytes.Length)
            $fs.Flush($true)
        } finally {
            $fs.Dispose()
        }
        $writtenBytes = Read-FileBytesShared $tmpPath
        if ($null -eq $writtenBytes -or $writtenBytes.Length -ne $Bytes.Length -or (Get-Sha256Hex16 $writtenBytes) -ne $expectedHash) {
            throw "临时文件写入校验失败"
        }
        if (Test-Path -LiteralPath $TargetPath -PathType Leaf) {
            [System.IO.File]::Replace($tmpPath, $TargetPath, $null, $true)
        } else {
            [System.IO.File]::Move($tmpPath, $TargetPath)
        }
    } finally {
        if (Test-Path -LiteralPath $tmpPath) {
            try { Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue } catch {}
        }
    }
}

function Write-ConfigAuditLog([string]$AuditPath, [hashtable]$Entry) {
    try {
        $parent = Split-Path -Parent $AuditPath
        if (-not (Test-SafeChainNoReparse -BaseDir $parent -TargetPath $AuditPath)) { return }
        if (Test-Path -LiteralPath $AuditPath -PathType Leaf) {
            $fi = Get-Item -LiteralPath $AuditPath -Force -ErrorAction Stop
            if ($fi.Length -ge $script:MaxAuditBytes) {
                $rotPath = "$AuditPath.1"
                if (Test-ItemNotReparse $rotPath) {
                    if (Test-Path -LiteralPath $rotPath -PathType Leaf) {
                        Remove-Item -LiteralPath $rotPath -Force -ErrorAction SilentlyContinue
                    }
                    Move-Item -LiteralPath $AuditPath -Destination $rotPath -Force -ErrorAction SilentlyContinue
                }
            }
        }
        $line = ($Entry | ConvertTo-Json -Depth 5 -Compress) + "`r`n"
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        $fs = New-Object System.IO.FileStream($AuditPath, [System.IO.FileMode]::Append, [System.IO.FileAccess]::Write, [System.IO.FileShare]::Read)
        try {
            $bytes = $utf8NoBom.GetBytes($line)
            $fs.Write($bytes, 0, $bytes.Length)
            $fs.Flush()
        } finally {
            $fs.Dispose()
        }
    } catch {}
}

function Remove-OldRemoteBackups([string]$BackupsDir, [int]$KeepCount = 30) {
    if (-not (Test-Path -LiteralPath $BackupsDir -PathType Container)) { return }
    if (-not (Test-ItemNotReparse $BackupsDir)) { return }
    try {
        $remoteDirs = @(Get-ChildItem -LiteralPath $BackupsDir -Directory -Force -ErrorAction Stop |
            Where-Object {
                ($_.Name -match '^\d{8}_\d{6}_remote(_\d+)?$') -and
                (($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq 0)
            } |
            Sort-Object -Property Name -Descending)
        if ($remoteDirs.Count -le $KeepCount) { return }
        for ($i = $KeepCount; $i -lt $remoteDirs.Count; $i++) {
            $victim = $remoteDirs[$i].FullName
            if (Test-SafeChainNoReparse -BaseDir $BackupsDir -TargetPath $victim) {
                Remove-Item -LiteralPath $victim -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {}
}

function Invoke-ApplyConfigCommand {
    param(
        [string]$ScriptDir,
        [string]$AalcDir,
        [string]$TeamId,
        [bool]$AllowRemoteConfigWrite,
        [string]$SessionId,
        [int]$Seq,
        $Params,
        [scriptblock]$GetAalcProcs,
        [scriptblock]$StopGraceful,
        [scriptblock]$StartAalc
    )

    $presetsDir = Join-Path $ScriptDir "presets"
    $backupsDir = Join-Path $ScriptDir "backups"
    $lockPath = Join-Path $ScriptDir ".aalc_config.lock"
    $auditPath = Join-Path $ScriptDir "remote_config_audit.log"
    $configPath = Join-Path $AalcDir "config.yaml"
    $weightPath = Get-SafeWeightPath -AalcDir $AalcDir -TeamId $TeamId
    $sessPrefix = if ($SessionId.Length -ge 8) { $SessionId.Substring(0, 8) } else { $SessionId }

    $finish = {
        param(
            [bool]$Ok,
            [string]$Code,
            [string]$Message,
            [bool]$DryRun,
            [string]$ApplyMode,
            [string]$PresetId,
            $MirrorCount,
            [string]$OldHash,
            [string]$NewHash,
            [string]$BackupId,
            $DiffArr,
            $SkippedArr
        )
        $diffList = if ($null -ne $DiffArr) { @($DiffArr | Select-Object -First 40) } else { @() }
        $skList = if ($null -ne $SkippedArr) { @($SkippedArr | Select-Object -First 40) } else { @() }
        $auditEntry = [ordered]@{
            ts               = (Get-Date).ToString("o")
            source           = "remote"
            session_prefix   = $sessPrefix
            seq              = $Seq
            action           = "apply_config"
            dry_run          = $DryRun
            apply_mode       = $ApplyMode
            preset_id        = $PresetId
            set_mirror_count = $MirrorCount
            old_config_hash  = $OldHash
            new_config_hash  = $NewHash
            backup_id        = $BackupId
            ok               = $Ok
            code             = $Code
            message          = (Sanitize-ConfigText $Message 240)
            diff             = $diffList
            skipped_keys     = $skList
        }
        Write-ConfigAuditLog -AuditPath $auditPath -Entry $auditEntry

        $res = @{
            ok           = $Ok
            code         = $Code
            message      = (Sanitize-ConfigText $Message 240)
            dry_run      = $DryRun
            apply_mode   = $ApplyMode
            diff         = $diffList
            skipped_keys = $skList
        }
        if (-not [string]::IsNullOrEmpty($PresetId)) { $res.preset_id = $PresetId }
        if (-not [string]::IsNullOrEmpty($OldHash)) { $res.old_config_hash = $OldHash }
        if (-not [string]::IsNullOrEmpty($NewHash)) { $res.new_config_hash = $NewHash }
        if (-not [string]::IsNullOrEmpty($BackupId)) { $res.backup_id = $BackupId }
        return $res
    }

    # 1. 参数白名单校验（代理端最终裁决）
    if (-not (Test-IsJsonObject $Params)) {
        return (& $finish $false "VALIDATION_FAILED" "参数格式非法" $false "" "" $null "" "" "" @() @())
    }
    $allowedParamKeys = @("preset_id", "set_mirror_count", "apply_mode", "dry_run", "expected_config_hash")
    foreach ($pk in (Get-ObjectPropertyNames $Params)) {
        if ($allowedParamKeys -cnotcontains $pk) {
            return (& $finish $false "VALIDATION_FAILED" "拒绝非法或硬锁定参数键: $pk" $false "" "" $null "" "" "" @() @())
        }
    }

    $applyMode = [string](Get-ObjectPropertyValue $Params "apply_mode")
    if (-not ($script:AllowedApplyModes -ccontains $applyMode)) {
        return (& $finish $false "VALIDATION_FAILED" "非法的 apply_mode" $false "" "" $null "" "" "" @() @())
    }

    $dryRun = $false
    if (Has-ObjectProperty $Params "dry_run") {
        $rawDry = Get-ObjectPropertyValue $Params "dry_run"
        if (-not ($rawDry -is [bool])) {
            return (& $finish $false "VALIDATION_FAILED" "dry_run 必须为布尔值" $false $applyMode "" $null "" "" "" @() @())
        }
        $dryRun = [bool]$rawDry
    }

    $presetId = ""
    if (Has-ObjectProperty $Params "preset_id") {
        $rawPid = Get-ObjectPropertyValue $Params "preset_id"
        if (-not ($rawPid -is [string]) -or -not ($script:AllowedPresetIds -ccontains $rawPid)) {
            return (& $finish $false "VALIDATION_FAILED" "preset_id 不在白名单内" $dryRun $applyMode "" $null "" "" "" @() @())
        }
        $presetId = $rawPid
    }

    $mirrorCount = $null
    if (Has-ObjectProperty $Params "set_mirror_count") {
        $rawCnt = Get-ObjectPropertyValue $Params "set_mirror_count"
        if (($rawCnt -is [string]) -or ($rawCnt -is [bool]) -or ($rawCnt -is [double]) -or ($rawCnt -is [single]) -or ($rawCnt -is [decimal])) {
            return (& $finish $false "VALIDATION_FAILED" "set_mirror_count 必须为整数 1..50" $dryRun $applyMode $presetId $null "" "" "" @() @())
        }
        $mirrorCount = ConvertTo-StrictInt -Value $rawCnt -Min $script:MinMirrorCount -Max $script:MaxMirrorCount
        if ($null -eq $mirrorCount) {
            return (& $finish $false "VALIDATION_FAILED" "set_mirror_count 超出范围 1..50" $dryRun $applyMode $presetId $null "" "" "" @() @())
        }
    }

    if ([string]::IsNullOrEmpty($presetId) -and $null -eq $mirrorCount) {
        return (& $finish $false "VALIDATION_FAILED" "preset_id 与 set_mirror_count 至少需要提供一项" $dryRun $applyMode "" $null "" "" "" @() @())
    }

    $expectedHash = ""
    if (Has-ObjectProperty $Params "expected_config_hash") {
        $rawHash = Get-ObjectPropertyValue $Params "expected_config_hash"
        if (-not ($rawHash -is [string]) -or $rawHash -notmatch '^[a-f0-9]{16}$') {
            return (& $finish $false "VALIDATION_FAILED" "expected_config_hash 格式非法" $dryRun $applyMode $presetId $mirrorCount "" "" "" @() @())
        }
        $expectedHash = $rawHash
    } elseif (-not $dryRun) {
        return (& $finish $false "VALIDATION_FAILED" "真写请求必须提供 expected_config_hash" $dryRun $applyMode $presetId $mirrorCount "" "" "" @() @())
    }

    # 2. 本地总开关（dry_run 只读预览可放行；真写必须强拦截）
    if (-not $dryRun -and -not $AllowRemoteConfigWrite) {
        return (& $finish $false "CONFIG_WRITE_DISABLED" "电脑端未开启远程配置写入（remote_settings.json 中 allow_remote_config_write 为 false）" $false $applyMode $presetId $mirrorCount "" "" "" @() @())
    }

    # 3. 读取并归一化预设，叠加显式 set_mirror_count
    $topPatch = [ordered]@{}
    $teamPatch = [ordered]@{}
    $weightPatch = [ordered]@{}
    $allSkipped = New-Object 'System.Collections.Generic.List[string]'

    if (-not [string]::IsNullOrEmpty($presetId)) {
        $preset = Read-NormalizedPreset -PresetsDir $presetsDir -PresetId $presetId
        if (-not $preset.ok) {
            return (& $finish $false "VALIDATION_FAILED" $preset.error $dryRun $applyMode $presetId $mirrorCount "" "" "" @() @())
        }
        foreach ($k in @($preset.top.Keys)) { $topPatch[$k] = $preset.top[$k] }
        foreach ($k in @($preset.team.Keys)) { $teamPatch[$k] = $preset.team[$k] }
        foreach ($k in @($preset.theme_pack_weights.Keys)) { $weightPatch[$k] = $preset.theme_pack_weights[$k] }
        foreach ($sk in $preset.skipped_keys) { $allSkipped.Add([string]$sk) }
    }
    if ($null -ne $mirrorCount) {
        $topPatch["set_mirror_count"] = [int]$mirrorCount
    }

    # 4. 读取当前文件并计算补丁（dry_run 仅在此结束，绝不写盘、不停机、不备份）
    $computePatch = {
        if (-not (Test-SafeChainNoReparse -BaseDir $AalcDir -TargetPath $configPath)) {
            return @{ ok = $false; error = "config.yaml 路径越界或为符号链接" }
        }
        $cfgBytes = Read-FileBytesShared $configPath
        if ($null -eq $cfgBytes) {
            return @{ ok = $false; error = "未找到或无法读取 config.yaml" }
        }
        $wtExists = ($null -ne $weightPath -and (Test-Path -LiteralPath $weightPath -PathType Leaf))
        $wtBytes = if ($wtExists) { Read-FileBytesShared $weightPath } else { $null }
        if ($wtExists -and $null -eq $wtBytes) {
            return @{ ok = $false; error = "读取队伍主题包权重文件失败" }
        }

        $oldHash = Get-ConfigHashFromBytes -ConfigBytes $cfgBytes -WeightBytes $wtBytes
        try {
            $cfgMeta = Decode-Utf8PreserveMeta $cfgBytes
        } catch {
            return @{ ok = $false; error = "config.yaml 不是有效 UTF-8 文件" }
        }

        $cfgRes = Patch-ConfigYamlText -OriginalText $cfgMeta.text -TeamId $TeamId -TopPatch $topPatch -TeamPatch $teamPatch -Newline $cfgMeta.newline
        if (-not $cfgRes.ok) {
            return @{ ok = $false; error = $cfgRes.error; old_hash = $oldHash }
        }

        $combinedDiff = New-Object 'System.Collections.Generic.List[object]'
        $combinedSkip = New-Object 'System.Collections.Generic.List[string]'
        foreach ($sk in $allSkipped) { $combinedSkip.Add($sk) }
        foreach ($d in $cfgRes.diff) { $combinedDiff.Add($d) }
        foreach ($sk in $cfgRes.skipped_keys) { $combinedSkip.Add($sk) }

        $newCfgBytes = if ($cfgRes.changed) { Encode-Utf8PreserveMeta -Text $cfgRes.patched_text -HasBom $cfgMeta.has_bom } else { $cfgBytes }
        $newWtBytes = $wtBytes
        $wtChanged = $false
        $wtMeta = $null

        if ($weightPatch.Count -gt 0) {
            if (-not $wtExists) {
                foreach ($wk in @($weightPatch.Keys)) { $combinedSkip.Add("weight.$wk") }
            } else {
                try {
                    $wtMeta = Decode-Utf8PreserveMeta $wtBytes
                } catch {
                    return @{ ok = $false; error = "队伍主题包权重文件不是有效 UTF-8 文件"; old_hash = $oldHash }
                }
                $wtRes = Patch-ThemeWeightsYamlText -OriginalText $wtMeta.text -WeightPatch $weightPatch -Newline $wtMeta.newline
                if (-not $wtRes.ok) {
                    return @{ ok = $false; error = $wtRes.error; old_hash = $oldHash }
                }
                foreach ($d in $wtRes.diff) { $combinedDiff.Add($d) }
                foreach ($sk in $wtRes.skipped_keys) { $combinedSkip.Add($sk) }
                if ($wtRes.changed) {
                    $wtChanged = $true
                    $newWtBytes = Encode-Utf8PreserveMeta -Text $wtRes.patched_text -HasBom $wtMeta.has_bom
                }
            }
        }

        $newHash = Get-ConfigHashFromBytes -ConfigBytes $newCfgBytes -WeightBytes $newWtBytes
        return @{
            ok          = $true
            old_hash    = $oldHash
            new_hash    = $newHash
            cfg_changed = [bool]$cfgRes.changed
            wt_changed  = $wtChanged
            wt_exists   = $wtExists
            old_cfg     = $cfgBytes
            new_cfg     = $newCfgBytes
            old_wt      = $wtBytes
            new_wt      = $newWtBytes
            diff        = $combinedDiff.ToArray()
            skipped     = @($combinedSkip | Select-Object -Unique)
        }
    }

    $plan = & $computePatch
    if (-not $plan.ok) {
        return (& $finish $false "VALIDATION_FAILED" $plan.error $dryRun $applyMode $presetId $mirrorCount ([string]$plan.old_hash) "" "" @() $allSkipped.ToArray())
    }

    if (-not [string]::IsNullOrEmpty($expectedHash) -and $plan.old_hash -cne $expectedHash) {
        return (& $finish $false "CONFLICT" "配置已变更（hash 不一致），请刷新核对后再试" $dryRun $applyMode $presetId $mirrorCount $plan.old_hash "" "" @() @($plan.skipped))
    }

    if ($dryRun) {
        $skipHint = if ($plan.skipped.Count -gt 0) { "，跳过 $($plan.skipped.Count) 项" } else { "" }
        $msg = if ($plan.diff.Count -eq 0) { "预演完成：无字段变化$skipHint" } else { "预演完成：将变更 $($plan.diff.Count) 项$skipHint（未写盘）" }
        return (& $finish $true "DRY_RUN" $msg $true $applyMode $presetId $mirrorCount $plan.old_hash $plan.new_hash "" $plan.diff $plan.skipped)
    }

    # 5. 真写：跨桌面 Session 目录内独占锁文件
    if (-not (Test-SafeChainNoReparse -BaseDir $ScriptDir -TargetPath $lockPath)) {
        return (& $finish $false "LOCK_BUSY" "锁文件路径异常（拒绝 ReparsePoint）" $false $applyMode $presetId $mirrorCount $plan.old_hash "" "" @() @())
    }
    $lockStream = $null
    try {
        $lockStream = New-Object System.IO.FileStream($lockPath, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
    } catch {
        return (& $finish $false "LOCK_BUSY" "另一个配置操作正在进行中，请稍后重试" $false $applyMode $presetId $mirrorCount $plan.old_hash "" "" @() @())
    }

    $stoppedAalc = $false
    $backupId = ""
    try {
        # 锁内复核 hash（先于停机，尽量避免无效停机）
        $liveHash = Get-AalcConfigHash -AalcDir $AalcDir -TeamId $TeamId
        if ($liveHash -cne $expectedHash) {
            return (& $finish $false "CONFLICT" "写前检测到配置已变更（hash 不一致），未修改任何文件" $false $applyMode $presetId $mirrorCount $liveHash "" "" @() @($plan.skipped))
        }

        # 检查 AALC 进程状态
        $procs = @(& $GetAalcProcs)
        if ($procs.Count -gt 0) {
            if ($applyMode -eq "save_only") {
                return (& $finish $false "AALC_RUNNING" "AALC 正在运行中，save_only 模式已拒绝写入" $false $applyMode $presetId $mirrorCount $liveHash "" "" @() @($plan.skipped))
            }
            # stop_apply_start: 专用优雅停机（最多 15 秒，超时中止，绝不强杀后写盘）
            $stopRes = & $StopGraceful 15
            if (-not $stopRes.ok) {
                return (& $finish $false "STOP_TIMEOUT" $stopRes.message $false $applyMode $presetId $mirrorCount $liveHash "" "" @() @($plan.skipped))
            }
            $stoppedAalc = $true
            Start-Sleep -Seconds 1
            if (@(& $GetAalcProcs).Count -gt 0) {
                return (& $finish $false "STOP_TIMEOUT" "AALC 优雅退出后仍检测到残留进程，已中止写入" $false $applyMode $presetId $mirrorCount $liveHash "" "" @() @($plan.skipped))
            }
            # 优雅退出后重算 hash（若退出期间 AALC 回写统计导致变化，按乐观锁规则保守拒绝且不盲目重启）
            $postStopHash = Get-AalcConfigHash -AalcDir $AalcDir -TeamId $TeamId
            if ($postStopHash -cne $expectedHash) {
                return (& $finish $false "CONFLICT" "AALC 退出期间配置已变更（hash 更新），已中止写入；AALC 保持停止，请刷新核对" $false $applyMode $presetId $mirrorCount $postStopHash "" "" @() @($plan.skipped))
            }
        }

        # 停机后重新生成补丁并预检
        $plan = & $computePatch
        if (-not $plan.ok) {
            $extra = if ($stoppedAalc) { "（AALC 保持停止，请核对）" } else { "" }
            return (& $finish $false "VALIDATION_FAILED" ($plan.error + $extra) $false $applyMode $presetId $mirrorCount ([string]$plan.old_hash) "" "" @() $allSkipped.ToArray())
        }
        if ($plan.old_hash -cne $expectedHash) {
            $extra = if ($stoppedAalc) { "（AALC 保持停止，请刷新核对）" } else { "" }
            return (& $finish $false "CONFLICT" ("配置已变更，未修改任何文件" + $extra) $false $applyMode $presetId $mirrorCount $plan.old_hash "" "" @() @($plan.skipped))
        }

        # 若无实际变更，不写盘不生成冗余备份
        if (-not $plan.cfg_changed -and -not $plan.wt_changed) {
            $restartNote = ""
            if ($applyMode -eq "stop_apply_start") {
                $stRes = & $StartAalc
                if (-not $stRes.ok) {
                    return (& $finish $false "RESTART_FAILED" "配置已是目标值（未改写文件），但重启 AALC 失败: $($stRes.message)" $false $applyMode $presetId $mirrorCount $plan.old_hash $plan.old_hash "" @() $plan.skipped)
                }
                $restartNote = "，已重启 AALC"
            }
            $skipHint = if ($plan.skipped.Count -gt 0) { "（跳过 $($plan.skipped.Count) 项）" } else { "" }
            return (& $finish $true "OK" "配置已是目标值，未改动文件$restartNote$skipHint" $false $applyMode $presetId $mirrorCount $plan.old_hash $plan.old_hash "" @() $plan.skipped)
        }

        # 6. 写前自动备份到 backups\<yyyyMMdd_HHmmss>_remote_<seq>\
        if (-not (Test-ItemNotReparse $backupsDir)) {
            return (& $finish $false "VALIDATION_FAILED" "backups 目录异常（拒绝 ReparsePoint）" $false $applyMode $presetId $mirrorCount $plan.old_hash "" "" @() @($plan.skipped))
        }
        if (-not (Test-Path -LiteralPath $backupsDir -PathType Container)) {
            New-Item -ItemType Directory -Path $backupsDir -Force | Out-Null
        }
        $tsPart = (Get-Date).ToString("yyyyMMdd_HHmmss")
        $backupId = "${tsPart}_remote_${Seq}"
        $backupDir = Join-Path $backupsDir $backupId
        $suffix = 1
        while (Test-Path -LiteralPath $backupDir) {
            $backupId = "${tsPart}_remote_${Seq}_${suffix}"
            $backupDir = Join-Path $backupsDir $backupId
            $suffix += 1
        }
        if (-not (Test-SafeChainNoReparse -BaseDir $backupsDir -TargetPath $backupDir)) {
            return (& $finish $false "VALIDATION_FAILED" "备份路径校验失败" $false $applyMode $presetId $mirrorCount $plan.old_hash "" "" @() @($plan.skipped))
        }
        New-Item -ItemType Directory -Path $backupDir -Force | Out-Null

        $changedFiles = @()
        if ($plan.cfg_changed) {
            [System.IO.File]::WriteAllBytes((Join-Path $backupDir "config.yaml"), $plan.old_cfg)
            $changedFiles += "config.yaml"
        }
        if ($plan.wt_changed -and $plan.wt_exists) {
            $wtLeaf = Split-Path -Leaf $weightPath
            [System.IO.File]::WriteAllBytes((Join-Path $backupDir $wtLeaf), $plan.old_wt)
            $changedFiles += $wtLeaf
        }
        $summaryText = if (-not [string]::IsNullOrEmpty($presetId)) { "预设 $presetId ($($plan.diff.Count) 项)" } else { "把数 $mirrorCount ($($plan.diff.Count) 项)" }
        $metaObj = [ordered]@{
            id              = $backupId
            created_at      = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
            source          = "remote"
            seq             = $Seq
            session_prefix  = $sessPrefix
            preset_id       = $presetId
            apply_mode      = $applyMode
            old_config_hash = $plan.old_hash
            new_config_hash = $plan.new_hash
            changed_files   = $changedFiles
            summary         = $summaryText
            diff            = @($plan.diff | Select-Object -First 40)
            skipped_keys    = @($plan.skipped | Select-Object -First 40)
        }
        $metaBytes = Encode-Utf8PreserveMeta -Text ($metaObj | ConvertTo-Json -Depth 5) -HasBom $false
        [System.IO.File]::WriteAllBytes((Join-Path $backupDir "meta.json"), $metaBytes)

        # 7. 原子替换 + 写后校验；任何失败立即用当次备份回滚
        $writtenCfg = $false
        $writtenWt = $false
        try {
            if ($plan.cfg_changed) {
                Write-FileAtomic -BaseDir $AalcDir -TargetPath $configPath -Bytes $plan.new_cfg
                $writtenCfg = $true
            }
            if ($plan.wt_changed -and $plan.wt_exists) {
                Write-FileAtomic -BaseDir $AalcDir -TargetPath $weightPath -Bytes $plan.new_wt
                $writtenWt = $true
            }
            # 写后重读校验
            $verifyHash = Get-AalcConfigHash -AalcDir $AalcDir -TeamId $TeamId
            if ($verifyHash -cne $plan.new_hash) {
                throw "写后 hash 校验不一致（期望 $($plan.new_hash)，实际 $verifyHash）"
            }
            $verifyCfgBytes = Read-FileBytesShared $configPath
            if ($null -eq $verifyCfgBytes -or $verifyCfgBytes.Length -eq 0) {
                throw "写后 config.yaml 读回为空"
            }
            $null = Decode-Utf8PreserveMeta $verifyCfgBytes
        } catch {
            $errDetail = Sanitize-ConfigText $_.Exception.Message 100
            $rbErrors = @()
            if ($writtenCfg) {
                try {
                    Write-FileAtomic -BaseDir $AalcDir -TargetPath $configPath -Bytes $plan.old_cfg
                } catch {
                    $rbErrors += "config.yaml"
                }
            }
            if ($writtenWt -and $plan.wt_exists) {
                try {
                    Write-FileAtomic -BaseDir $AalcDir -TargetPath $weightPath -Bytes $plan.old_wt
                } catch {
                    $rbErrors += (Split-Path -Leaf $weightPath)
                }
            }
            $rbHash = Get-AalcConfigHash -AalcDir $AalcDir -TeamId $TeamId
            if ($rbErrors.Count -eq 0 -and $rbHash -ceq $plan.old_hash) {
                $stopNote = if ($stoppedAalc) { "；AALC 保持停止，请核对后手动启动" } else { "" }
                return (& $finish $false "WRITE_FAILED_ROLLED_BACK" "写入失败（$errDetail），已从备份 $backupId 完整回滚$stopNote" $false $applyMode $presetId $mirrorCount $plan.old_hash $rbHash $backupId @() $plan.skipped)
            } else {
                $rbList = if ($rbErrors.Count -gt 0) { $rbErrors -join "," } else { "hash校验不符" }
                return (& $finish $false "WRITE_FAILED_ROLLED_BACK" "写入失败且回滚需人工确认（$rbList），备份位于 $backupId；AALC 保持停止" $false $applyMode $presetId $mirrorCount $plan.old_hash $rbHash $backupId @() $plan.skipped)
            }
        }

        # 8. 保留最近 30 份 remote 备份
        Remove-OldRemoteBackups -BackupsDir $backupsDir -KeepCount $script:MaxBackupKeepRemote

        # 9. stop_apply_start 成功后重启 AALC
        $restartNote = ""
        if ($applyMode -eq "stop_apply_start") {
            $stRes = & $StartAalc
            if (-not $stRes.ok) {
                return (& $finish $false "RESTART_FAILED" "配置已写入并校验（备份 $backupId），但重启 AALC 失败: $($stRes.message)" $false $applyMode $presetId $mirrorCount $plan.old_hash $plan.new_hash $backupId $plan.diff $plan.skipped)
            }
            $restartNote = "，已重启 AALC"
        }

        $skipHint = if ($plan.skipped.Count -gt 0) { "，跳过 $($plan.skipped.Count) 项" } else { "" }
        return (& $finish $true "OK" "已应用 $($plan.diff.Count) 项变更（备份 $backupId$restartNote$skipHint）" $false $applyMode $presetId $mirrorCount $plan.old_hash $plan.new_hash $backupId $plan.diff $plan.skipped)
    } finally {
        if ($null -ne $lockStream) {
            try { $lockStream.Dispose() } catch {}
        }
    }
}
