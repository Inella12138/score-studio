param([Parameter(Mandatory=$true)][string]$OutputDir)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$version = '1.0.3537.50'
$expected = '5EA526BBD728ADDA0DA4D31219267E96460494A427E4894C4E09D9F320F4B9AA'
$cache = Join-Path $PSScriptRoot '..\.test-runtime\webview'
New-Item -ItemType Directory -Force -Path $cache | Out-Null
$package = Join-Path $cache 'sdk.zip'
if (!(Test-Path -LiteralPath $package) -or (Get-FileHash -LiteralPath $package).Hash -ne $expected) {
    Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -UseBasicParsing -OutFile $package
}
if ((Get-FileHash -LiteralPath $package).Hash -ne $expected) { throw 'WebView2 SDK checksum mismatch' }
$files = @{
    'lib/net462/Microsoft.Web.WebView2.Core.dll' = 'Microsoft.Web.WebView2.Core.dll'
    'lib/net462/Microsoft.Web.WebView2.WinForms.dll' = 'Microsoft.Web.WebView2.WinForms.dll'
    'runtimes/win-x64/native/WebView2Loader.dll' = 'WebView2Loader.dll'
    'LICENSE.txt' = 'bin\LICENSE-WebView2.txt'
}
New-Item -ItemType Directory -Path (Join-Path $OutputDir 'bin') -Force | Out-Null
$archive = [System.IO.Compression.ZipFile]::OpenRead($package)
try {
    foreach ($entry in $files.Keys) {
        $target = Join-Path $OutputDir $files[$entry]
        $staged = Join-Path $cache (Split-Path $target -Leaf)
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($archive.GetEntry($entry), $staged, $true)
        if (!(Test-Path -LiteralPath $target) -or (Get-FileHash -LiteralPath $target).Hash -ne (Get-FileHash -LiteralPath $staged).Hash) {
            Copy-Item -LiteralPath $staged -Destination $target -Force
        }
    }
} finally { $archive.Dispose() }
