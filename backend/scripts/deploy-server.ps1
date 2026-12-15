# Deploys the game server and moves the PC bot to the same code.
#   npm run deploy:server                      (from the project folder)
#   npm run deploy:server -- -SkipBotUpdate    (deploy a commit that is not on main; bots stop until the next deploy)
# Refuses when backend has uncommitted changes: the server is told the commit it was deployed from (DEPLOY_COMMIT),
# and the PC bot only plays when it runs that same commit.
param(
    [switch]$SkipBotUpdate
)
$ErrorActionPreference = 'Stop'

$backend = Split-Path -Parent $PSScriptRoot

$dirty = & git -C $backend status --porcelain -- .
if ($LASTEXITCODE -ne 0) { throw 'git status failed' }
if ($dirty) {
    Write-Host $($dirty -join "`n")
    Write-Host -ForegroundColor Red 'Refused: backend has uncommitted changes. Commit them first, so the deployed code has a commit.'
    exit 1
}
$sha = (& git -C $backend rev-parse HEAD).Trim()

if (-not $SkipBotUpdate) {
    & git -C $backend fetch --quiet origin main
    if ($LASTEXITCODE -ne 0) { throw 'git fetch failed' }
    & git -C $backend merge-base --is-ancestor $sha origin/main
    if ($LASTEXITCODE -ne 0) {
        Write-Host -ForegroundColor Red ("Refused: $($sha.Substring(0, 7)) is not on origin/main, so the PC bot cannot follow it. " +
            'Push or merge to main first, or deploy with -SkipBotUpdate (no new bot matches until a deploy from main).')
        exit 1
    }
}

Write-Host "Deploying the server from $($sha.Substring(0, 7))..."
Push-Location -LiteralPath $backend
try {
    & npx.cmd wrangler deploy --var "DEPLOY_COMMIT:$sha"
    if ($LASTEXITCODE -ne 0) { throw "wrangler deploy failed (code $LASTEXITCODE)" }
} finally { Pop-Location }

if ($SkipBotUpdate) {
    Write-Host 'Deployed. The PC bot was not updated (-SkipBotUpdate): it shows "update needed" and seats no new bots.'
    exit 0
}

& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $backend 'bot\update-brain.ps1') $sha
if ($LASTEXITCODE -ne 0) {
    Write-Host -ForegroundColor Red ("Deployed, but the PC bot update failed. No new bots join until it is fixed: " +
        "run backend\bot\update-brain.ps1 $sha")
    exit 1
}
Write-Host 'Deployed, and the PC bot runs the same code.'
