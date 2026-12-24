$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'ego.exe'
if (-not (Test-Path $source)) { $source = Join-Path $PSScriptRoot '..\dist\ego.exe' }
if (-not (Test-Path $source)) {
  Write-Host "未找到 ego.exe。请把本脚本和 ego.exe 放在同一目录，或先在 ego 目录运行 npm run build:exe。" -ForegroundColor Red
  exit 1
}
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\ego\bin'
New-Item -ItemType Directory -Force -Path $installDir | Out-Null
Copy-Item -Force $source (Join-Path $installDir 'ego.exe')

$helper = Join-Path $PSScriptRoot 'path-helper.ps1'
if (Test-Path $helper) {
  & $helper add $installDir
} else {
  # Inline fallback if path-helper.ps1 is missing
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  $cur = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $parts = @($cur -split ';' | Where-Object { $_.Trim() -ne '' })
  if (-not (@($parts | Where-Object { $_.Trim().TrimEnd('\') -ieq $installDir.TrimEnd('\') }).Count -gt 0)) {
    $parts += $installDir
    $key.SetValue('Path', ($parts -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
  }
  $key.Close()
}

$version = (& (Join-Path $installDir 'ego.exe') --version 2>$null | Select-Object -First 1)
Write-Host ""
Write-Host "ego CLI $version 已安装到: $installDir" -ForegroundColor Green
Write-Host "已加入用户 PATH。请重新打开终端，然后运行:"
Write-Host "  ego doctor --ping"
Write-Host "  ego `"给我解释这个项目`""
Write-Host "  ego            # 交互式 chat"
exit 0
