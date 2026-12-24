# Diagnostica lock sui file di installazione OPLAY: quali file sono tenuti
# aperti (e da chi, indirettamente) quando l'installer/uninstaller fallisce.
# Uso: powershell -File scripts\diag-locks.ps1 [-InstallDir <path>]
# Senza -InstallDir: Programs\OPLAY, fallback Programs\MasterHype
# (aggiornamento in-place dalla vecchia identita' — vedi diag-installer.ps1).
# ATTENZIONE: il test di rinomina dell'exe e' sicuro (rinomina e ripristina
# subito) ma non lanciarlo mentre l'app sta scrivendo dati.
param([string]$InstallDir)
if (-not $InstallDir) {
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\OPLAY'),
    (Join-Path $env:LOCALAPPDATA 'Programs\MasterHype')
  )
  $InstallDir = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $InstallDir) { $InstallDir = $candidates[0] }
}
Write-Output "=== Test lock esclusivo su tutti i file sotto $InstallDir ==="
$locked = @()
Get-ChildItem -Path $InstallDir -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object {
  $f = $null
  try {
    $f = [System.IO.File]::Open($_.FullName, 'Open', 'ReadWrite', 'None')
  } catch {
    $locked += $_.FullName
  } finally {
    if ($f) { $f.Close() }
  }
}
if ($locked.Count -eq 0) { Write-Output "  NESSUN file bloccato" } else {
  Write-Output "  FILE BLOCCATI:"
  $locked | ForEach-Object { Write-Output "   - $_" }
}
$exeName = @('OPLAY.exe', 'MasterHype.exe') | Where-Object { Test-Path (Join-Path $InstallDir $_) } | Select-Object -First 1
if ($exeName) {
  Write-Output "=== Chi tiene aperto $exeName? (prova rinomina sicura) ==="
  $exe = Join-Path $InstallDir $exeName
  try {
    Rename-Item $exe "$exeName.tmp" -ErrorAction Stop
    Rename-Item (Join-Path $InstallDir "$exeName.tmp") $exeName -ErrorAction Stop
    Write-Output "  rinomina OK -> exe NON bloccato"
  } catch {
    Write-Output ("  RINOMINA FALLITA -> exe BLOCCATO: " + $_.Exception.Message)
  }
} else {
  Write-Output "=== Nessun exe OPLAY.exe/MasterHype.exe in $InstallDir ==="
}
Write-Output "=== Processi con Path NULL (invisibili al check NSIS) ==="
Get-CimInstance -ClassName Win32_Process | Where-Object { $_.Path -eq $null -and $_.Name -notmatch '^(System|Registry|Memory Compression|smss|csrss|wininit|winlogon|services|lsass|svchost|fontdrvhost|dwm|sihost|taskhostw|RuntimeBroker|dllhost|WmiPrvSE|SearchIndexer|spoolsv|dasHost|audiodg|conhost|MoUsoCoreWorker|SecurityHealthService|MsMpEng|NisSrv)' } | Select-Object ProcessId, Name, ExecutablePath, Path | Format-Table -AutoSize
