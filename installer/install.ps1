param([string]$Root = $(if ($env:OPL_SUITE_ROOT) { $env:OPL_SUITE_ROOT } else { Join-Path $env:APPDATA 'OPL DSH Suite' }),[string]$Payload = $PSScriptRoot,[switch]$NoLaunch,[switch]$UnicodeOutput)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($UnicodeOutput) { [Console]::OutputEncoding = [Text.Encoding]::Unicode }
New-Item -ItemType Directory -Force -Path (Join-Path $Root 'cache') | Out-Null
Start-Transcript -Path (Join-Path $Root 'installer.log') -Append | Out-Null
$lock = $null
try {
  $lock = [IO.File]::Open((Join-Path $Root 'install.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
  function Assert-OfficialSignature([string]$Path) {
    try {
      $s = Get-AuthenticodeSignature -LiteralPath $Path -ErrorAction SilentlyContinue
      if ($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match '^CN="?Hangzhou DeepSeek Artificial Intelligence Co\., Ltd\.') { return }
    } catch {}
    $legacy = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    if (Test-Path -LiteralPath $legacy) {
      $env:OPL_SIGNED_PATH = $Path
      try {
        $code = '$s=Get-AuthenticodeSignature -LiteralPath $env:OPL_SIGNED_PATH; if($s.Status -eq "Valid"){"OPL_SIGNATURE_OK"}'
        $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))
        $result = & $legacy -NoProfile -NonInteractive -EncodedCommand $encoded 2>$null
        if ($result -contains 'OPL_SIGNATURE_OK') { return }
      } finally {
        Remove-Item Env:OPL_SIGNED_PATH -ErrorAction SilentlyContinue
      }
    }
    $certutil = Get-Command certutil.exe -ErrorAction SilentlyContinue
    if ($certutil) {
      & $certutil.Source -verify -urlfetch $Path *> $null
      if ($LASTEXITCODE -eq 0) { return }
      & $certutil.Source -verify $Path *> $null
      if ($LASTEXITCODE -eq 0) { return }
    }
    $signtool = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if ($signtool) {
      & $signtool.Source verify /pa /all $Path *> $null
      if ($LASTEXITCODE -eq 0) { return }
    }
    throw 'DeepSeek 官方签名验证失败。'
  }
  function Get-HashHex([string]$Path, [string]$Algorithm) {
    $hasher = [Security.Cryptography.HashAlgorithm]::Create($Algorithm)
    if (-not $hasher) { throw ('无法创建校验算法：' + $Algorithm) }
    try {
      return [BitConverter]::ToString($hasher.ComputeHash([IO.File]::ReadAllBytes($Path))).Replace('-', '').ToLowerInvariant()
    } finally {
      $hasher.Dispose()
    }
  }
  function Feed-Scalar([string]$Text,[string]$Name) {
    $m = [regex]::Matches($Text, '(?m)^' + $Name + ':\s*(?:[>|]-?\r?\n[ \t]+)?([^\r\n]+)\r?$')
    if ($m.Count -ne 1) { throw '官方更新清单无效。' }
    return $m[0].Groups[1].Value.Trim()
  }
  function Format-ByteSize([long]$Bytes) {
    if ($Bytes -lt 1024) { return "$Bytes B" }
    if ($Bytes -lt 1MB) { return ('{0:N1} KB' -f ($Bytes / 1KB)) }
    if ($Bytes -lt 1GB) { return ('{0:N1} MB' -f ($Bytes / 1MB)) }
    return ('{0:N2} GB' -f ($Bytes / 1GB))
  }
  function Download-OfficialInstaller([string]$Uri, [string]$Destination, [string]$VersionLabel) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $partPath = $Destination + '.part'
    $maxAttempts = 3
    for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
      $response = $null
      $responseStream = $null
      $fileStream = $null
      try {
        if (Test-Path -LiteralPath $partPath) { Remove-Item -LiteralPath $partPath -Force -ErrorAction SilentlyContinue }
        $request = [Net.HttpWebRequest]::Create($Uri)
        $request.Method = 'GET'
        $request.Timeout = 30000
        $request.ReadWriteTimeout = 30000
        $request.AllowAutoRedirect = $true
        $response = $request.GetResponse()
        if ($response.ResponseUri.Scheme -cne 'https') { throw '官方下载重定向到非 HTTPS 地址。' }
        $totalBytes = [long]$response.ContentLength
        $responseStream = $response.GetResponseStream()
        $fileStream = [IO.File]::Create($partPath)
        $buffer = New-Object byte[] 131072
        [long]$downloaded = 0
        $lastReportMs = -1000
        $lastPct = -1
        $sw = [Diagnostics.Stopwatch]::StartNew()
        while (($read = $responseStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
          $fileStream.Write($buffer, 0, $read)
          $downloaded += $read
          $nowMs = $sw.ElapsedMilliseconds
          if ($nowMs - $lastReportMs -ge 1000) {
            $lastReportMs = $nowMs
            $sec = [Math]::Max(0.1, $sw.Elapsed.TotalSeconds)
            $rate = [long]($downloaded / $sec)
            if ($totalBytes -gt 0) {
              $lastPct = [Math]::Min(100, [int][Math]::Floor(($downloaded * 100.0) / $totalBytes))
              Write-Output ('正在下载官方 DeepSeek Harness {0}：{1}%（{2} / {3}，{4}/s）' -f $VersionLabel, $lastPct, (Format-ByteSize $downloaded), (Format-ByteSize $totalBytes), (Format-ByteSize $rate))
            } else {
              Write-Output ('正在下载官方 DeepSeek Harness {0}：已下载 {1}（{2}/s）' -f $VersionLabel, (Format-ByteSize $downloaded), (Format-ByteSize $rate))
            }
          }
        }
        $sec = [Math]::Max(0.1, $sw.Elapsed.TotalSeconds)
        $rate = [long]($downloaded / $sec)
        if ($totalBytes -gt 0 -and $lastPct -lt 100) {
          Write-Output ('正在下载官方 DeepSeek Harness {0}：100%（{1} / {2}，{3}/s）' -f $VersionLabel, (Format-ByteSize $downloaded), (Format-ByteSize $totalBytes), (Format-ByteSize $rate))
        } elseif ($totalBytes -le 0 -and $downloaded -gt 0) {
          Write-Output ('正在下载官方 DeepSeek Harness {0}：完成（{1}，{2}/s）' -f $VersionLabel, (Format-ByteSize $downloaded), (Format-ByteSize $rate))
        }
        $fileStream.Flush()
        $fileStream.Dispose(); $fileStream = $null
        $responseStream.Dispose(); $responseStream = $null
        $response.Dispose(); $response = $null
        Move-Item -LiteralPath $partPath -Destination $Destination -Force
        return
      } catch {
        if ($fileStream) { try { $fileStream.Dispose() } catch {} }
        if ($responseStream) { try { $responseStream.Dispose() } catch {} }
        if ($response) { try { $response.Dispose() } catch {} }
        if (Test-Path -LiteralPath $partPath) { Remove-Item -LiteralPath $partPath -Force -ErrorAction SilentlyContinue }
        if ($attempt -ge $maxAttempts) { throw }
        Write-Output ('下载中断，正在重试（第 {0}/{1} 次）…' -f ($attempt + 1), $maxAttempts)
        Start-Sleep -Seconds 1
      }
    }
  }
  if ($UnicodeOutput) {
    Write-Output 'OPL DSH: 正在检查 DeepSeek 官方桌面更新…'
  } else {
    Write-Output '正在检查 DeepSeek 官方桌面更新…'
  }
  $content = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 -Uri 'https://download.deepseek.com/dsh-desk/feeds/win-x64/nightly.yml').Content
  $feed = if ($content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($content) } else { [string]$content }
  $officialVersion = Feed-Scalar $feed 'version'
  $url = Feed-Scalar $feed 'path'
  $sha512 = Feed-Scalar $feed 'sha512'
  if ($officialVersion -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$' -or $sha512 -notmatch '^[A-Za-z0-9+/]{86}==$') { throw '官方版本或校验信息无效。' }
  if ($url -cnotmatch ('^https://download\.deepseek\.com/dsh-desk/bin/win-x64/(?:(?:stable|nightly)/)?deepseek-harness-' + [regex]::Escape($officialVersion) + '-win-x64\.exe$')) { throw '官方更新地址无效。' }
  function Test-SemVerLessThan([string]$Left, [string]$Right) {
    $parse = {
      param([string]$v)
      $idx = $v.IndexOf('-')
      $core = if ($idx -ge 0) { $v.Substring(0, $idx) } else { $v }
      $pre = if ($idx -ge 0) { $v.Substring($idx + 1) } else { '' }
      $nums = $core.Split('.') | ForEach-Object { [int]$_ }
      return @{ Nums = $nums; HasPre = ($pre -ne ''); Pre = $pre }
    }
    $a = & $parse $Left
    $b = & $parse $Right
    for ($i = 0; $i -lt 3; $i++) {
      if ($a.Nums[$i] -ne $b.Nums[$i]) { return $a.Nums[$i] -lt $b.Nums[$i] }
    }
    if ($a.HasPre -ne $b.HasPre) { return $a.HasPre }
    if (-not $a.HasPre) { return $false }
    $pa = $a.Pre.Split('.')
    $pb = $b.Pre.Split('.')
    $len = [Math]::Min($pa.Count, $pb.Count)
    for ($i = 0; $i -lt $len; $i++) {
      $ia = $pa[$i]
      $ib = $pb[$i]
      $numa = $ia -match '^[0-9]+$'
      $numb = $ib -match '^[0-9]+$'
      if ($numa -and $numb) {
        if ([int]$ia -ne [int]$ib) { return [int]$ia -lt [int]$ib }
      } elseif ($numa -ne $numb) {
        return $numa
      } elseif ($ia -cne $ib) {
        return ([string]::CompareOrdinal($ia, $ib) -lt 0)
      }
    }
    return $pa.Count -lt $pb.Count
  }
  $minOfficialVersion = if ($null -ne $env:OPL_OFFICIAL_MIN_VERSION) { $env:OPL_OFFICIAL_MIN_VERSION } else { '0.2.3-alpha.3' }
  if ($minOfficialVersion -eq '0.2.3-alpha.3' -and (Test-SemVerLessThan $officialVersion '0.2.3-alpha.3')) {
    $officialVersion = '0.2.3-alpha.3'
    $url = 'https://download.deepseek.com/dsh-desk/bin/win-x64/deepseek-harness-0.2.3-alpha.3-win-x64.exe'
    $sha512 = 'ASvnfqTY2VoFKnidUtWN8zLTvBj7wEJXanTY4a0SdN1tliLgePPkw94BHNAHvv2aekex0rYnvUHcHiuxr8QX1w=='
  }
  $app = $null
  $needsInstall = $true
  $previous = Join-Path $Root 'installation.json'
  if (Test-Path -LiteralPath $previous) {
    $installed = Get-Content -LiteralPath $previous -Raw -Encoding UTF8 | ConvertFrom-Json
    $app = $installed.app
    if (-not (Test-Path -LiteralPath (Join-Path $app 'DeepSeek Harness.exe'))) {
      $app = Join-Path $Root 'runtime\DeepSeek Harness'
    }
  } else {
    # Reuse the vendor's registered per-user desktop. Avoid a second installation
    # and preserve its official updater's directory and uninstall registration.
    $registrations = @(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
      ForEach-Object { Get-ItemProperty $_.PSPath } |
      Where-Object { $_.DisplayName -match '^DeepSeek Harness( |$)' -and $_.InstallLocation })
    $registered = $registrations | Select-Object -First 1
    if ($registered) { $app = $registered.InstallLocation.TrimEnd('\') }
  }
  if (-not $app) { $app = Join-Path ${env:LOCALAPPDATA} 'Programs\DeepSeek Harness' }
  # Older receipts may use forward slashes; NSIS rejects those in /D= paths.
  $app = [IO.Path]::GetFullPath($app)
  $oldExe = Join-Path $app 'DeepSeek Harness.exe'
  if (Test-Path -LiteralPath $oldExe) {
    Assert-OfficialSignature $oldExe
    if (Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $oldExe }) { throw '请先退出 DeepSeek Harness，再运行安装器。' }
    $env:ELECTRON_RUN_AS_NODE='1'
    $args = @((Join-Path $Payload 'compare.cjs'), $app, (Get-Item $oldExe).VersionInfo.FileVersion, $officialVersion) | ForEach-Object { '"' + $_ + '"' }
    $comparison = Start-Process -FilePath $oldExe -ArgumentList $args -Wait -PassThru
    if ($comparison.ExitCode -eq 0) {
      $needsInstall = $false
      Write-Output ('已安装官方 DeepSeek Harness {0}，跳过下载。' -f $officialVersion)
    }
  }
  $exe = Join-Path $app 'DeepSeek Harness.exe'
  if (Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }) { throw '请先退出 DeepSeek Harness，再运行安装器。' }
  if ($needsInstall) {
    $archive = Join-Path $Root ('cache\deepseek-harness-' + $officialVersion + '-win-x64.exe')
    if (-not (Test-Path -LiteralPath $archive)) {
      Write-Output ('正在下载官方 DeepSeek Harness ' + $officialVersion + '…')
      Download-OfficialInstaller -Uri $url -Destination $archive -VersionLabel $officialVersion
    } else {
      Write-Output ('已命中本地缓存：DeepSeek Harness ' + $officialVersion + '。')
    }
    Write-Output '正在校验官方安装包完整性…'
    $expected = [BitConverter]::ToString([Convert]::FromBase64String($sha512)).Replace('-', '')
    if ((Get-HashHex $archive 'SHA512') -ne $expected.ToLowerInvariant()) { throw '官方安装文件校验失败。' }
    Write-Output '正在验证官方数字签名…'
    Assert-OfficialSignature $archive
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    # NSIS requires the destination to remain one argument when the suite path
    # contains spaces, which is the default under AppData.
    Write-Output ('正在安装官方 DeepSeek Harness ' + $officialVersion + '…')
    $destination = '"/D=' + $app + '"'
    $process = Start-Process -FilePath $archive -ArgumentList @('/S', $destination) -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw ('官方运行环境安装失败（退出码 ' + $process.ExitCode + '）。') }
    if ((Get-Item -LiteralPath $exe).VersionInfo.FileVersion -ne $officialVersion) { throw '官方版本与清单不符。' }
  }
  Assert-OfficialSignature $exe
  Write-Output '正在安装 OPL 增强与配置…'
  $env:ELECTRON_RUN_AS_NODE = '1'
  $env:NODE_USE_SYSTEM_CA = '1'
  $installArgs = @((Join-Path $Payload 'install.mjs'), $app, $Root, $Payload)
  if ($NoLaunch -or $env:OPL_INSTALL_NO_LAUNCH -eq '1') { $installArgs += '--no-launch' }
  $installArgs = $installArgs | ForEach-Object { '"' + $_ + '"' }
  $installed = Start-Process -FilePath $exe -ArgumentList $installArgs -Wait -PassThru
  if ($installed.ExitCode -ne 0) { throw 'OPL 增强安装失败。' }
  Write-Output 'OPL DSH 安装完成。'
} catch {
  Write-Error $_ -ErrorAction Continue
  exit 1
} finally {
  if ($lock) { $lock.Dispose() }
  Stop-Transcript | Out-Null
}
