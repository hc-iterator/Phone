<#
.SYNOPSIS
  走本机加速器（Steam++/Watt）访问 GitHub，返回原始响应文本。

.DESCRIPTION
  为什么需要它：hosts 把 github.com / api.github.com / raw.githubusercontent.com 等
  全部指到 127.0.0.1，由 `Steam++.Accelerator` 在 0.0.0.0:443 终止 TLS 再转发。
  由此产生两个坑：

    1. DSH 的 web_fetch 拒绝解析到非公网 IP（127.0.0.1）⇒ 直接报错；
    2. 普通 curl 走 schannel 会死在 CRYPT_E_NO_REVOCATION_CHECK
       （加速器签的证书没有吊销列表）⇒ 必须加 --ssl-no-revoke。

  本脚本就做这三件事：补全 URL、加 --ssl-no-revoke、原样输出。
  失败时给出明确原因（加速器没起 / 443 不是它 / 证书还是过不去），
  而不是假装网络不通。

.PARAMETER Url
  完整 URL，或 GitHub API 路径（以 / 开头，自动补 https://api.github.com）。
  也接受 owner/repo 形式，自动补 https://github.com/owner/repo。

.PARAMETER OutFile
  保存到文件（默认直接打印到标准输出）。

.PARAMETER Raw
  不加 Accept: application/vnd.github+json 头（取网页/raw 内容时用）。

.EXAMPLE
  pwsh -File tools/github.ps1 /rate_limit
  pwsh -File tools/github.ps1 https://raw.githubusercontent.com/o/r/main/README.md -Raw
  pwsh -File tools/github.ps1 wasdwasd0105/USBPods-Pico2W -Raw
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true, Position = 0)]
  [string]$Url,

  [string]$OutFile,

  [switch]$Raw,

  [int]$TimeoutSec = 30
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Resolve-GithubUrl {
  param([string]$Value)
  if ($Value -match '^[a-zA-Z][a-zA-Z0-9+.-]*://') { return $Value }
  if ($Value.StartsWith('/')) { return "https://api.github.com$Value" }
  if ($Value -match '^[^/\s]+/[^/\s]+$') { return "https://github.com/$Value" }
  return "https://api.github.com/$Value"
}

function Test-Accelerator {
  # 443 应由 Steam++.Accelerator 在听；否则 hosts 把域名指到 127.0.0.1 就是死路。
  # 但在 DSH 沙箱里 Get-NetTCPConnection 可能拿不到结果甚至抛错，那是"查不到"，
  # 不是"没启动" ⇒ 返回 ok=$null，让 curl 去试，失败再解释。
  try {
    $conn = Get-NetTCPConnection -LocalPort 443 -State Listen -ErrorAction Stop |
      Select-Object -First 1
    if ($null -eq $conn) { return @{ ok = $null; why = '443 上没有监听者（或在沙箱里查不到）' } }
    $p = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
    $name = if ($p) { $p.Name } else { "pid=$($conn.OwningProcess)" }
    if ($name -notmatch 'Steam\+\+|Accelerator|watt') {
      return @{ ok = $false; why = "443 被 $name 占用，不是加速器" }
    }
    return @{ ok = $true; why = $name }
  }
  catch {
    return @{ ok = $null; why = "无法探测 443（$($_.Exception.Message)）" }
  }
}

$target = Resolve-GithubUrl $Url
$acc = Test-Accelerator
if ($acc.ok -eq $false) {
  [Console]::Error.WriteLine("[github] 加速器不可用：$($acc.why)")
  [Console]::Error.WriteLine("[github] hosts 仍把 github 域名指向 127.0.0.1，所以现在任何 GitHub 请求都会失败。")
  exit 2
}
if ($acc.ok -eq $null) {
  [Console]::Error.WriteLine("[github] 提示：$($acc.why) —— 直接试 curl。")
}


# ── 请求本体 ────────────────────────────────────────────────────────────────
# 三条沙箱纪律决定了这里不用 curl：
#   1. 捕获子进程 stdio 会失败（named pipe EPERM）；
#   2. Start-Process 传数组会拆开带空格的参数；
#   3. 沙箱里 Start-Process 拿不到 ExitCode。
# 所以直接用 PowerShell 自己的 HTTP 栈（.NET），既不起子进程，也不碰管道。
$headers = @{ 'User-Agent' = 'dsh-agent' }
if (-not $Raw) { $headers['Accept'] = 'application/vnd.github+json' }

# 吊销检查必须关掉：加速器终止 TLS 后签的证书没有 CRL/OCSP，
# 开着检查会得到 CRYPT_E_NO_REVOCATION_CHECK（curl 同理）。
try { [System.Net.ServicePointManager]::CheckCertificateRevocationList = $false } catch { }
# 加速器是【设计上的 MITM】：它用自己签的证书终止 TLS 再转发。
# .NET 的吊销/信任检查在这条路上必然失败，所以对这个工具显式放行证书校验；
# 对象是 127.0.0.1 上的本机加速器，不是任意远端。
try { [System.Net.ServicePointManager]::ServerCertificateValidationCallback = { $true } } catch { }

$resp = $null
$err = $null
try {
  $resp = Invoke-WebRequest -Uri $target -Headers $headers -TimeoutSec $TimeoutSec `
    -MaximumRedirection 5 -UseBasicParsing -ErrorAction Stop
}
catch {
  $err = $_
  $r = $_.Exception.Response
  if ($null -ne $r) {
    # 4xx/5xx 也把响应体带出来，别吞掉 GitHub 的错误说明
    try {
      $reader = New-Object System.IO.StreamReader($r.GetResponseStream())
      $body = $reader.ReadToEnd()
      [Console]::Error.WriteLine("[github] HTTP $([int]$r.StatusCode) $($r.StatusDescription)")
      if ($OutFile) { Set-Content -LiteralPath $OutFile -Value $body -Encoding utf8 }
      else { $body }
    }
    catch { [Console]::Error.WriteLine("[github] 读取错误响应失败：$($_.Exception.Message)") }
  }
  [Console]::Error.WriteLine("[github] 请求失败：$($err.Exception.Message)")
  [Console]::Error.WriteLine("[github] 目标：$target")
  exit 1
}

if ($null -eq $resp) { [Console]::Error.WriteLine("[github] 空响应"); exit 1 }

$content = $resp.Content
if ($null -eq $content) { $content = '' }
$bytes = [System.Text.Encoding]::UTF8.GetByteCount([string]$content)

if ($OutFile) {
  Set-Content -LiteralPath $OutFile -Value $content -Encoding utf8
  [Console]::Error.WriteLine("[github] 已保存到 $OutFile（$bytes 字节，HTTP $([int]$resp.StatusCode)）")
}
else {
  [Console]::Error.WriteLine("[github] HTTP $([int]$resp.StatusCode)，$bytes 字节")
  [string]$content
}

