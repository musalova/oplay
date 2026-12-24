# Ispeziona le finestre (UI Automation) dell'uninstaller in esecuzione:
# durante un update electron-builder lancia la copia temporanea del vecchio
# uninstaller come 'old-uninstaller' — se si appende, qui si vede su quale
# pagina/dialogo e' fermo, piu' i suoi processi figli.
# Uso: powershell -File scripts\inspect-uninstaller.ps1 [-ProcessName <nome>]
#   -ProcessName  default 'old-uninstaller' (update); per disinstallazione
#                 manuale prova 'Uninstall OPLAY'.
param([string]$ProcessName = 'old-uninstaller')
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$proc = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $proc) { Write-Output "$ProcessName non trovato"; exit 1 }
Write-Output ('PID: ' + $proc.Id + ' | Title: ' + $proc.MainWindowTitle)
$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $proc.Id)
$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)
$i = 0
foreach ($w in $wins) {
  $i++
  Write-Output "--- finestra $i : $($w.Current.Name) ---"
  $all = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($el in $all) {
    $t = $el.Current.ControlType.ProgrammaticName
    $n = $el.Current.Name
    Write-Output "  $t : $n"
  }
}
Write-Output '=== processi figli e powershell/cmd appesi ==='
Get-CimInstance -ClassName Win32_Process | Where-Object { $_.ParentProcessId -eq $proc.Id -or $_.Name -match 'powershell|cmd|conhost|taskkill|tasklist|findstr' } | Select-Object ProcessId, ParentProcessId, Name, CommandLine | Format-List
