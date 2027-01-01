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
$fileCommand = "HKCU:\Software\Classes\HajjajMail.File.Calendar\shell\open\command"

function Assert($condition, $message) {
  if (-not $condition) { throw "Failed: $message" }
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
  Assert ((Get-ItemProperty "HKCU:\Software\Hajjaj Mail\Capabilities\URLAssociations").webcal -eq "HajjajMail.Url.Mailto") "calendar links can open this copy"
  Assert ((Get-ItemProperty "HKCU:\Software\Hajjaj Mail\Capabilities\FileAssociations").".ics" -eq "HajjajMail.File.Calendar") "calendar files can open this copy"
  Assert ((Get-ItemProperty $fileCommand).'(default)' -like "*$exe*") "calendar files open this copy"
  Assert (Test-Path $menuLink) "the Start menu shortcut exists"
}
function Uninstall($folder, [switch]$Busy) {
  $exe = Join-Path $folder "Hajjaj Mail.exe"
  $lock = $null
  if ($Busy) { $lock = [IO.File]::Open((Join-Path $folder "resources\core\hajjaj-core.exe"), "Open", "Read", "Read") }
  try {
    # The uninstaller continues from a temporary copy after the first process exits.
    Run (Join-Path $folder "Uninstall Hajjaj Mail.exe") @("/currentuser", "/S")
    if ($Busy) {
      $deadline = (Get-Date).AddSeconds(60)
      while ((Test-Path $exe) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
      Start-Sleep -Seconds 3
      Assert (Test-Path $lock.Name) "a locked file outlasts the first attempt"
    }
  } finally {
    if ($lock) { $lock.Dispose() }
  }
  $deadline = (Get-Date).AddSeconds(60)
  while (((Entries).Count -or (Test-Path $folder)) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
  Get-ChildItem $folder -Recurse -Force -ErrorAction SilentlyContinue | Select-Object -First 20 | ForEach-Object { Write-Host "left behind: $($_.FullName)" }
  Assert ((Entries).Count -eq 0) "Windows no longer lists the app"
  Assert (-not (Test-Path $folder)) "the app folder is gone"
  Assert (-not (Test-Path $command)) "the email link registration is gone"
  Assert (-not (Test-Path $fileCommand)) "the calendar file registration is gone"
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
Uninstall $custom -Busy
Write-Host "Installer checks passed."
