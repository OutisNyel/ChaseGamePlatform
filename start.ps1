param(
    [ValidateRange(1, 65535)]
    [int]$Port = 8765,
    [switch]$NoOpen
)

$ErrorActionPreference = 'Stop'
$platformRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$coreRoot = Join-Path (Split-Path -Parent $platformRoot) 'ChaseGameCore'
$platformSource = Join-Path $platformRoot 'src'

if (-not (Test-Path -LiteralPath (Join-Path $coreRoot 'src\chase_gamecore\__init__.py'))) {
    throw "ChaseGameCore was not found next to ChaseGamePlatform: $coreRoot"
}

$env:CHASE_GAMECORE_PATH = $coreRoot
$env:PYTHONPATH = if ($env:PYTHONPATH) {
    "$platformSource$([IO.Path]::PathSeparator)$env:PYTHONPATH"
} else {
    $platformSource
}

$arguments = @('-m', 'chase_game_platform', '--port', $Port)
if (-not $NoOpen) {
    $arguments += '--open'
}

& python @arguments
exit $LASTEXITCODE
