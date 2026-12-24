# Diagnostica installer OPLAY: cosa vede l'installer NSIS come "app in
# esecuzione" e cosa c'e' nella cartella di installazione.
# Uso: powershell -File scripts\diag-installer.ps1 [-InstallDir <path>]
# Senza -InstallDir: Programs\OPLAY (installazione pulita), con fallback a
# Programs\MasterHype (aggiornamento in-place dalla vecchia identita':
# stesso appId, cartella storica conservata — vedi build/installer.nsh).
param([string]$InstallDir)
if (-not $InstallDir) {
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\OPLAY'),
    (Join-Path $env:LOCALAPPDATA 'Programs\MasterHype')
  )
  $InstallDir = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $InstallDir) { $InstallDir = $candidates[0] }
}
Write-Output "INSTDIR: $InstallDir"
Write-Output "=== Processi sotto INSTDIR (quello che l'installer vede come 'app in esecuzione') ==="
$procs = Get-CimInstance -ClassName Win32_Process | Where-Object { $_.Path -and $_.Path.StartsWith($InstallDir, 'CurrentCultureIgnoreCase') }
if ($procs) { $procs | Select-Object ProcessId, Name, Path | Format-List } else { Write-Output '  nessuno' }
Write-Output "=== Tutti i processi OPLAY/MasterHype/electron/crashpad ==="
Get-CimInstance -ClassName Win32_Process | Where-Object { $_.Name -match 'oplay|masterhype|electron|crashpad' } | Select-Object ProcessId, Name, Path | Format-List
Write-Output "=== Tasklist OPLAY.exe / MasterHype.exe ==="
tasklist /FI "IMAGENAME eq OPLAY.exe" 2>$null
tasklist /FI "IMAGENAME eq MasterHype.exe" 2>$null
Write-Output "=== Contenuto dir installazione ==="
if (Test-Path $InstallDir) { Get-ChildItem $InstallDir | Select-Object Name, Length | Format-Table -AutoSize } else { Write-Output '  cartella ASSENTE' }
Write-Output "=== Processi con finestra Installazione/Setup ==="
Get-Process | Where-Object { $_.MainWindowTitle -match 'Installazione|OPLAY|MasterHype|Setup' } | Select-Object Id, ProcessName, MainWindowTitle, Responding | Format-List
