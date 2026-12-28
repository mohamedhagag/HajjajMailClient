# Installs over the previous release, updates, and uninstalls on a disposable Windows machine.
param(
  [Parameter(Mandatory)][string]$Setup,
  [Parameter(Mandatory)][string]$Previous
)
$ErrorActionPreference = "Stop"
if ($env:GITHUB_ACTIONS -ne "true") { throw "This test replaces any installed Hajjaj Mail. Run it in GitHub Actions." }

$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$standard = Join-Path $env:LOCALAPPDATA "Programs\hajjaj-mail"
$desktopLink = Join-Path ([Environment]::GetFolderPath("Desktop")) "Hajjaj Mail.lnk"
$menuLink = Join-Path ([Environment]::GetFolderPath("Programs")) "Hajjaj Mail.lnk"
$command = "HKCU:\Software\Classes\HajjajMail.Url.Mailto\shell\open\command"

function Assert($condition, $message) {
  if (-not $condition) { throw $message }
  Write-Host "ok: $message"
}
function Run($file, $arguments) {
  $process = Start-Process $file -ArgumentList $arguments -PassThru
  if (-not $process.WaitForExit(120000)) { $process.Kill(); throw "$file did not finish." }
  if ($process.ExitCode -ne 0) { throw "$file exited with $($process.ExitCode)." }
}
function Entries {
  @(Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*", "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*" -ErrorAction SilentlyContinue |
    Where-Object { $_.PSObject.Properties["DisplayName"] -and $_.DisplayName -like "Hajjaj Mail*" })
}
function Check-Installed($folder) {
  $exe = Join-Path $folder "Hajjaj Mail.exe"
  Assert (Test-Path $exe) "the app is in $folder"
  Assert (Test-Path (Join-Path $folder "resources\core\hajjaj-core.exe")) "the mail engine is installed"
  $entries = Entries
  Assert ($entries.Count -eq 1) "Windows lists one installation"
  Assert ($entries[0].DisplayVersion -eq $version) "Windows lists version $version"
  Assert ((Get-ItemProperty $command).'(default)' -like "*$exe*") "email links open this copy"
  Assert (Test-Path $menuLink) "the Start menu shortcut exists"
}
function Uninstall($folder) {
  Run (Join-Path $folder "Uninstall Hajjaj Mail.exe") @("/currentuser", "/S")
  # The uninstaller continues from a temporary copy after the first process exits.
  $deadline = (Get-Date).AddSeconds(60)
  while (((Entries).Count -or (Test-Path (Join-Path $folder "Hajjaj Mail.exe"))) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
  Assert ((Entries).Count -eq 0) "Windows no longer lists the app"
  Assert (-not (Test-Path (Join-Path $folder "Hajjaj Mail.exe"))) "the app files are gone"
  Assert (-not (Test-Path $command)) "the email link registration is gone"
}

Run $Previous @("/S")
Assert (Test-Path (Join-Path $standard "Hajjaj Mail.exe")) "the previous release is installed"
Remove-Item $desktopLink -ErrorAction SilentlyContinue

Run $Setup @("--updated", "/S")
Check-Installed $standard
Assert (-not (Test-Path $desktopLink)) "an update does not bring back a deleted desktop shortcut"
Uninstall $standard

$custom = Join-Path $env:RUNNER_TEMP "chosen\hajjaj-mail"
Run $Setup @("/S", "/D=$custom")
Check-Installed $custom
Assert (Test-Path $desktopLink) "a new installation adds a desktop shortcut"
Run $Setup @("--updated", "/S")
Check-Installed $custom
Assert (-not (Test-Path $standard)) "an update stays in the chosen folder"
Uninstall $custom
Write-Host "Installer checks passed."
