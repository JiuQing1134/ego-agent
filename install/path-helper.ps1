param(
  [Parameter(Mandatory = $true)][ValidateSet('add', 'remove')][string]$Action,
  [Parameter(Mandatory = $true)][string]$Dir
)
$ErrorActionPreference = 'Stop'

# Edit the user PATH directly in the registry as REG_EXPAND_SZ, preserving %VAR% entries
# and avoiding setx's 1024-character truncation.
$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
if (-not $key) { $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment') }
$cur = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
$parts = @($cur -split ';' | Where-Object { $_.Trim() -ne '' })
$norm = $Dir.Trim().TrimEnd('\').ToLowerInvariant()
$exists = @($parts | Where-Object { $_.Trim().TrimEnd('\').ToLowerInvariant() -eq $norm }).Count -gt 0

if ($Action -eq 'add') {
  if (-not $exists) { $parts += $Dir.Trim() }
} else {
  $parts = @($parts | Where-Object { $_.Trim().TrimEnd('\').ToLowerInvariant() -ne $norm })
}
$new = ($parts -join ';')
$key.SetValue('Path', $new, [Microsoft.Win32.RegistryValueKind]::ExpandString)
$key.Close()

# Broadcast WM_SETTINGCHANGE so new processes pick up the change (best effort).
try {
  Add-Type -Namespace EgoNative -Name User32 -MemberDefinition '[DllImport("user32.dll", SetLastError=true, CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);' -ErrorAction Stop
  $res = [UIntPtr]::Zero
  [void][EgoNative.User32]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$res)
} catch {}
exit 0
