$ErrorActionPreference = 'Stop'
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\ego\bin'
$helper = Join-Path $PSScriptRoot 'path-helper.ps1'
if (Test-Path $helper) {
  & $helper remove $installDir
} else {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  if ($key) {
    $cur = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $parts = @($cur -split ';' | Where-Object { $_.Trim() -ne '' -and $_.Trim().TrimEnd('\') -ine $installDir.TrimEnd('\') })
    $key.SetValue('Path', ($parts -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
    $key.Close()
  }
}
$exe = Join-Path $installDir 'ego.exe'
if (Test-Path $exe) { Remove-Item -Force $exe }
if ((Test-Path $installDir) -and -not (Get-ChildItem -Force $installDir | Select-Object -First 1)) {
  Remove-Item -Force $installDir -ErrorAction SilentlyContinue
}
Write-Host "ego CLI 已卸载（用户 PATH 条目已移除）。" -ForegroundColor Green
exit 0
