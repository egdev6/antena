param([string]$OutputDirectory = (Join-Path $PSScriptRoot 'build'))

$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc -PathType Leaf)) {
    $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path -LiteralPath $csc -PathType Leaf)) {
    throw 'Windows .NET Framework csc.exe was not found.'
}

$output = [IO.Path]::GetFullPath($OutputDirectory)
[void][IO.Directory]::CreateDirectory($output)
$dll = Join-Path $output 'mb_AntenaNowPlaying.dll'
$sources = 'MusicBeeApi.cs', 'Plugin.cs', 'LoopbackHttp.cs' | ForEach-Object { Join-Path $PSScriptRoot $_ }
& $csc /nologo /target:library /platform:x86 /langversion:5 /codepage:65001 /warnaserror+ /optimize+ /r:System.Web.Extensions.dll "/out:$dll" @sources
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Output $dll
