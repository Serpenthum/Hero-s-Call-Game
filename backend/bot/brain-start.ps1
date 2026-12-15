# Starts the queue bot's brain on this PC: node bot/brain-live.js at below-normal priority.
# The scheduled task "Hero's Call bot" runs this copy, from the brain-live worktree, at logon in a minimised window.
# If the program stops with an error it starts again after 30 seconds. A clean stop (Ctrl+C) ends this script.
$ErrorActionPreference = 'Stop'

$backend = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $backend
$Host.UI.RawUI.WindowTitle = "Hero's Call bot"

# Packages: this worktree's own node_modules (update-brain.ps1 installs them). If they are missing, borrow the main
# checkout's: <main checkout>\backend\node_modules, found from git's shared folder.
if (-not (Test-Path -LiteralPath (Join-Path $backend 'node_modules'))) {
    $common = (& git -C $backend rev-parse --path-format=absolute --git-common-dir).Trim()
    $mainModules = Join-Path (Split-Path -Parent $common) 'backend\node_modules'
    if (Test-Path -LiteralPath $mainModules) {
        $env:NODE_PATH = $mainModules
        Write-Host "Using packages from $mainModules"
    } else {
        Write-Host "No node_modules found. Run update-brain.ps1 first."
    }
}

$node = (Get-Command node -ErrorAction Stop).Source
# The full path lets update-brain.ps1 find (and stop) this program
$program = Join-Path $backend 'bot\brain-live.js'

while ($true) {
    $p = Start-Process -FilePath $node -ArgumentList "`"$program`"" -WorkingDirectory $backend -NoNewWindow -PassThru
    $null = $p.Handle # keeps the exit code readable after the program ends
    try { $p.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal } catch { }
    $p.WaitForExit()
    if ($p.ExitCode -eq 0) { break }
    Write-Host "$(Get-Date -Format T) The bot stopped (code $($p.ExitCode)). Starting again in 30 seconds."
    Start-Sleep -Seconds 30
}
