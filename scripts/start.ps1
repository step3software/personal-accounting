param(
    [int]$Port = 4317,
    [string]$DataDirectory,
    [switch]$OpenBrowser
)

$projectDirectory = Split-Path -Parent $PSScriptRoot
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
$nodeExecutable = if ($nodeCommand) { $nodeCommand.Source } else { $null }

if (-not $nodeExecutable) {
    $runtime = Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime*' -ErrorAction SilentlyContinue |
        Sort-Object Version -Descending | Select-Object -First 1
    if ($runtime) {
        $candidate = Join-Path $runtime.InstallLocation 'dependencies\node\bin\node.exe'
        if (Test-Path -LiteralPath $candidate) { $nodeExecutable = $candidate }
    }
}

if (-not $nodeExecutable) {
    Write-Host 'Node.js was not found. Install Node.js 20 or newer, then run this launcher again.'
    exit 1
}

$nodeArguments = @((Join-Path $projectDirectory 'server.mjs'), '--port', $Port)
if ($DataDirectory) { $nodeArguments += @('--data-dir', $DataDirectory) }
if ($OpenBrowser) { Start-Process "http://127.0.0.1:$Port" }
& $nodeExecutable @nodeArguments
