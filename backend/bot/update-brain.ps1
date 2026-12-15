# Moves the brain-live worktree (Game\.worktrees\brain-live) to a commit and restarts the bot.
#   powershell -NoProfile -ExecutionPolicy Bypass -File backend\bot\update-brain.ps1 <commit>
# The commit must be on origin/main (the deployed code). The first run creates the worktree. Packages are installed
# again (npm ci) only when package-lock.json changed or node_modules is missing.
param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Commit
)
$ErrorActionPreference = 'Stop'
$TaskName = "Hero's Call bot"

function Invoke-Git {
    & git @args
    if ($LASTEXITCODE -ne 0) { throw "git $($args -join ' ') failed (code $LASTEXITCODE)" }
}

$common = (& git -C $PSScriptRoot rev-parse --path-format=absolute --git-common-dir).Trim()
$mainCheckout = Split-Path -Parent $common
$brainLive = Join-Path $mainCheckout '.worktrees\brain-live'

# 1. The commit must be on origin/main
Invoke-Git -C $mainCheckout fetch --quiet origin main
$sha = (& git -C $mainCheckout rev-parse --verify --quiet "$Commit^{commit}")
if ($LASTEXITCODE -ne 0 -or -not $sha) { throw "Unknown commit: $Commit" }
$sha = $sha.Trim()
& git -C $mainCheckout merge-base --is-ancestor $sha origin/main
if ($LASTEXITCODE -ne 0) {
    Write-Host -ForegroundColor Red "Refused: $sha is not on origin/main. The bot only runs code that is on main."
    exit 1
}

# 2. Stop the bot (the task, then any brain program still running from brain-live)
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) { Stop-ScheduledTask -TaskName $TaskName }
# brain-start.ps1 uses full paths, so only programs from this worktree match (the starter first: it restarts node)
$botFolder = Join-Path $brainLive 'backend\bot'
foreach ($file in 'brain-start.ps1', 'brain-live.js') {
    $full = Join-Path $botFolder $file
    Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'node.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($full, [StringComparison]::OrdinalIgnoreCase) -ge 0 } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
Start-Sleep -Seconds 1 # lets Windows release the files before git moves them

# 3. Move (or create) the worktree, detached at the commit
if (Test-Path -LiteralPath $brainLive) {
    Invoke-Git -C $brainLive checkout --quiet --force --detach $sha
} else {
    Invoke-Git -C $mainCheckout worktree prune
    Invoke-Git -C $mainCheckout worktree add --detach $brainLive $sha
}

# 4. Packages, only when the lock file changed since the last install (or none were installed)
$backend = Join-Path $brainLive 'backend'
$modules = Join-Path $backend 'node_modules'
$marker = Join-Path $modules '.brain-lock-hash'
$lockHash = (Get-FileHash -LiteralPath (Join-Path $backend 'package-lock.json') -Algorithm SHA256).Hash
$installed = if (Test-Path -LiteralPath $marker) { (Get-Content -LiteralPath $marker -Raw).Trim() } else { '' }
if (-not (Test-Path -LiteralPath $modules) -or $installed -ne $lockHash) {
    Write-Host 'Installing packages (npm ci)...'
    Push-Location -LiteralPath $backend
    try {
        & npm.cmd ci --omit=dev --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed (code $LASTEXITCODE)" }
    } finally { Pop-Location }
    Set-Content -LiteralPath $marker -Value $lockHash -Encoding ascii
} else {
    Write-Host 'Packages unchanged.'
}

# 5. Start the bot again
if ($task -and $task.State -eq 'Disabled') {
    Write-Host "brain-live is at $($sha.Substring(0, 7)). The `"$TaskName`" task is disabled, so the bot was not started."
} elseif ($task) {
    Start-ScheduledTask -TaskName $TaskName
    Write-Host "brain-live is at $($sha.Substring(0, 7)); the bot was restarted."
} else {
    Write-Host "brain-live is at $($sha.Substring(0, 7)). No `"$TaskName`" task yet: run install-brain-task.ps1."
}
