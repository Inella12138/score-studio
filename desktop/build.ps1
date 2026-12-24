param([switch]$Package, [switch]$SkipCompile, [string]$LauncherOutput)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $compiler)) { throw '.NET Framework C# compiler not found.' }
$exe = if ($LauncherOutput) { [IO.Path]::GetFullPath($LauncherOutput) } else { Join-Path $root 'ScoreStudio.exe' }
New-Item -ItemType Directory -Path (Split-Path $exe -Parent) -Force | Out-Null
if (!$SkipCompile) {
    & (Join-Path $PSScriptRoot 'webview.ps1') -OutputDir (Split-Path $exe -Parent)
    $core = Join-Path (Split-Path $exe -Parent) 'Microsoft.Web.WebView2.Core.dll'
    $forms = Join-Path (Split-Path $exe -Parent) 'Microsoft.Web.WebView2.WinForms.dll'
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ /reference:$core /reference:$forms /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Net.Http.dll /reference:System.Runtime.Serialization.dll /out:$exe /win32icon:$(Join-Path $root 'assets\app.ico') (Join-Path $PSScriptRoot 'Launcher.cs') (Join-Path $PSScriptRoot 'StudioWindow.cs') (Join-Path $PSScriptRoot 'AppVersion.cs') (Join-Path $PSScriptRoot 'UpdateChecker.cs')
    if ($LASTEXITCODE -ne 0) { throw 'Launcher build failed' }
} elseif (!(Test-Path -LiteralPath $exe)) { throw 'Cannot skip compilation: existing EXE is missing.' }
$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
$bin = Join-Path $root 'bin'
New-Item -ItemType Directory -Path $bin -Force | Out-Null
& $compiler /nologo /target:winexe /platform:anycpu /optimize+ /out:$(Join-Path $bin 'ScoreFileReveal.exe') (Join-Path $PSScriptRoot 'FileReveal.cs')
if ($LASTEXITCODE -ne 0) { throw 'File reveal helper build failed' }
$bundledNode = Join-Path $bin 'node.exe'
if (!(Test-Path -LiteralPath $bundledNode) -or (Get-FileHash -LiteralPath $nodePath).Hash -ne (Get-FileHash -LiteralPath $bundledNode).Hash) {
    Copy-Item -LiteralPath $nodePath -Destination $bundledNode -Force
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'LICENSE-node.txt') -Destination (Join-Path $bin 'LICENSE-node.txt') -Force
if ($Package) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $name = 'score-studio-desktop-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.zip'
    $output = Join-Path (Split-Path $root -Parent) $name
    $files = @('ScoreStudio.exe','index.html','app.js','core.js','style.css','explorer.css','README.md','install-autohotkey.ps1',
        'Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll','bin\LICENSE-WebView2.txt',
        'catalog.js','catalog.css','mini.js','playlist.js','desktop\categories.js',
        'pair.js','pair.css','phone.html','phone.js','phone.css','desktop\remote.js','desktop\vendor\qrcode.js','desktop\vendor\LICENSE-qrcode.txt',
        'player.js','player.css','desktop\player.js','desktop\player.ahk','installers\AutoHotkey_2.0.26.zip',
        'bin\node.exe','bin\LICENSE-node.txt','bin\ScoreFileReveal.exe','desktop\server.js','desktop\github.js','desktop\library.js','desktop\artifacts.js','desktop\contributions.js','assets\app.ico','assets\icon.png')
    if ((Test-Path -LiteralPath (Join-Path $root '.git')) -and (Get-Command git.exe -ErrorAction SilentlyContinue)) {
        # Do not publish untracked personal scores in the application release.
        $tracked = & git.exe -C $root -c core.quotepath=false ls-files -- 'scores/*.score.json' 'scores/categories.json'
        if ($LASTEXITCODE -ne 0) { throw 'Cannot enumerate published scores.' }
        $files += $tracked | ForEach-Object { $_.Replace('/', '\') }
    } else {
        if (Test-Path -LiteralPath (Join-Path $root 'scores\categories.json')) { $files += 'scores\categories.json' }
        $files += Get-ChildItem -LiteralPath (Join-Path $root 'scores') -File -Filter '*.score.json' | ForEach-Object { 'scores\' + $_.Name }
    }
    $files += Get-ChildItem -LiteralPath $root -File -Filter '*.cmd' | ForEach-Object { $_.Name }
    $files += Get-ChildItem -LiteralPath (Join-Path $root 'installers') -File -Filter '*.txt' | ForEach-Object { 'installers\' + $_.Name }
    $zip = [IO.Compression.ZipFile]::Open($output, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($file in $files) {
            $source = if ($file -eq 'ScoreStudio.exe') { $exe } else { Join-Path $root $file }
            if ($file -like '*.dll' -or $file -eq 'bin\LICENSE-WebView2.txt') { $source = Join-Path (Split-Path $exe -Parent) $file }
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $source,
                ('score-studio/' + $file.Replace('\','/')), [IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
    } finally { $zip.Dispose() }
    Write-Output $output
}
Write-Output $exe
