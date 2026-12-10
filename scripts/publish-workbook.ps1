param(
    [Parameter(Mandatory=$true)][string]$Candidate,
    [Parameter(Mandatory=$true)][string]$Destination,
    [AllowEmptyString()][string]$Backup = ''
)
$ErrorActionPreference = 'Stop'
try {
    if ($Backup) {
        # One filesystem operation saves the exact displaced version, not an earlier copy.
        [IO.File]::Replace($Candidate, $Destination, $Backup)
    } else {
        # File.Move does not overwrite a concurrent first creator.
        [IO.File]::Move($Candidate, $Destination)
    }
} catch {
    $cause = $_.Exception
    while ($cause.InnerException) { $cause = $cause.InnerException }
    $nativeCode = $cause.HResult -band 0xFFFF
    [Console]::Error.WriteLine($cause.Message)
    if ($nativeCode -in @(80,183)) { exit 17 }
    if ($nativeCode -in @(2,3)) { exit 2 }
    exit 1
}
