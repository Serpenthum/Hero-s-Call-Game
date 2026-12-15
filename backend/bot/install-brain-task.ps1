# Registers the Task Scheduler task "Hero's Call bot": when David logs on, it runs brain-start.ps1 from the brain-live
# worktree in a minimised window, as David, only while he is logged on (no stored password). If the task fails it
# is restarted every minute. Running this again replaces the task with the same settings.
# Run update-brain.ps1 once first, so the brain-live worktree exists.
$ErrorActionPreference = 'Stop'
$TaskName = "Hero's Call bot"

$common = (& git -C $PSScriptRoot rev-parse --path-format=absolute --git-common-dir).Trim()
$mainCheckout = Split-Path -Parent $common
$starter = Join-Path $mainCheckout '.worktrees\brain-live\backend\bot\brain-start.ps1'
if (-not (Test-Path -LiteralPath $starter)) {
    throw "Not found: $starter. Run update-brain.ps1 <commit> first."
}

$stableConfig = Join-Path $env:APPDATA 'HerosCallBot\brain.local.json'
if (-not (Test-Path -LiteralPath $stableConfig)) {
    Write-Warning "No $stableConfig yet. The bot cannot connect until it exists (see bot/README.md, Queue bot)."
}

$user = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File `"$starter`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal `
    -Settings $settings -Description "Hero's Call queue bot brain (backend/bot/README.md, Queue bot)" -Force | Out-Null
Write-Host "Registered `"$TaskName`". It starts at your next logon; to start it now: Start-ScheduledTask -TaskName `"$TaskName`""
