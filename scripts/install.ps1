# SPDX-License-Identifier: GPL-3.0-or-later
[CmdletBinding()]
param(
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Fail {
    param([Parameter(Mandatory = $true)][string]$Message)
    [Console]::Error.WriteLine($Message)
    exit 1
}

function Write-Utf8NoBom {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Text
    )
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $Text, $enc)
}

function Get-RawAttributes {
    param([Parameter(Mandatory = $true)][string]$Path)
    try {
        return [System.IO.File]::GetAttributes($Path)
    } catch [System.IO.FileNotFoundException], [System.IO.DirectoryNotFoundException] {
        return $null
    }
}

function Test-ReparsePoint {
    param([Parameter(Mandatory = $true)][string]$Path)
    $attrs = Get-RawAttributes $Path
    if ($null -eq $attrs) { return $false }
    return (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
}

function Resolve-CleanDir {
    param([Parameter(Mandatory = $true)][string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path) -or -not [System.IO.Path]::IsPathRooted($Path)) {
        Fail "Path must be a rooted existing directory: $Path"
    }
    $attrs = Get-RawAttributes $Path
    if ($null -eq $attrs -or (($attrs -band [System.IO.FileAttributes]::Directory) -eq 0) -or (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
        Fail "Unsafe or missing directory: $Path"
    }
    return (Resolve-Path -LiteralPath $Path).ProviderPath
}

function Lock-PrivateAcl {
    param(
        [Parameter(Mandatory = $true)][string]$TargetPath,
        [Parameter(Mandatory = $true)][string]$UserSid,
        [switch]$Directory
    )
    if (Test-ReparsePoint $TargetPath) {
        Fail "Refusing to set ACL on symlink or junction: $TargetPath"
    }
    $grantUser = if ($Directory) { "*${UserSid}:(OI)(CI)F" } else { "*${UserSid}:F" }
    $grantSys = if ($Directory) { '*S-1-5-18:(OI)(CI)F' } else { '*S-1-5-18:F' }
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & $icaclsBin $TargetPath '/inheritance:r' '/grant:r' $grantUser $grantSys 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }
    if ($code -ne 0) {
        Fail ("Failed to lock ACL on {0}: {1}" -f $TargetPath, ($out -join ' '))
    }
}

$onWindows = ($env:OS -eq 'Windows_NT')
if (Get-Variable -Name IsWindows -ErrorAction SilentlyContinue) {
    $onWindows = [bool](Get-Variable -Name IsWindows -ValueOnly)
}
if (-not $onWindows) {
    Fail 'Run scripts/install.ps1 on Windows 10 or 11 as a regular user.'
}

$icaclsBin = Join-Path $env:SystemRoot 'System32\icacls.exe'
if (-not (Test-Path -LiteralPath $icaclsBin -PathType Leaf) -or (Test-ReparsePoint $icaclsBin)) {
    Fail 'icacls.exe could not be verified in System32.'
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Fail 'Run scripts/install.ps1 from a regular non-administrator PowerShell window.'
}
$userSid = $identity.User.Value

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path -LiteralPath (Join-Path $scriptDir '..')).ProviderPath

$overrideHome = $env:GEMINI_BRIDGE_INSTALL_HOME
if (-not [string]::IsNullOrWhiteSpace($overrideHome)) {
    $installHome = Resolve-CleanDir $overrideHome
    $localAppData = Join-Path $installHome 'AppData\Local'
} else {
    $installHome = Resolve-CleanDir $env:USERPROFILE
    $localAppData = Resolve-CleanDir $env:LOCALAPPDATA
}

$configDir = Join-Path $installHome '.gemini\config'
$appDest = Join-Path $localAppData 'AntigravityGeminiBridge'
$pluginDest = Join-Path $configDir 'plugins\gemini-web-bridge'
$skillDest = Join-Path $configDir 'skills\gemini'
$destinations = @($appDest, $pluginDest, $skillDest)
$markerName = '.gemini-web-bridge-install'
$markerValue = 'gemini-web-bridge-mcp-v1'

$nodeCmd = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
if (-not $nodeCmd) { $nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue }
if (-not $nodeCmd -or [string]::IsNullOrWhiteSpace($nodeCmd.Source) -or -not (Test-Path -LiteralPath $nodeCmd.Source -PathType Leaf)) {
    Fail 'Node.js 22 or newer must be available on PATH.'
}
$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
    $nodeBinRaw = & $nodeCmd.Source -e "if (Number(process.versions.node.split('.')[0]) < 22) process.exit(1); console.log(process.execPath)" 2>$null
    $nodeCode = $LASTEXITCODE
} finally {
    $ErrorActionPreference = $prevEap
}
$nodeBin = ([string](@($nodeBinRaw) | Select-Object -First 1)).Trim()
if ($nodeCode -ne 0 -or [string]::IsNullOrWhiteSpace($nodeBin)) {
    Fail 'Node.js 22 or newer is required.'
}

$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
    $dockerBinRaw = & $nodeBin (Join-Path $repo 'host\host-bridge.cjs') '--docker-path' 2>$null
    $dockerPathCode = $LASTEXITCODE
} finally {
    $ErrorActionPreference = $prevEap
}
$dockerBin = ([string](@($dockerBinRaw) | Select-Object -First 1)).Trim()
if ($dockerPathCode -ne 0 -or [string]::IsNullOrWhiteSpace($dockerBin)) {
    Fail 'Docker CLI unavailable. Install Docker Desktop or set DOCKER_BIN to an absolute docker.exe path.'
}

$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
    $null = & $dockerBin --context desktop-linux info 2>$null
    $dockerInfoCode = $LASTEXITCODE
} finally {
    $ErrorActionPreference = $prevEap
}
if ($dockerInfoCode -ne 0) {
    Fail 'Start Docker Desktop (Linux containers / desktop-linux context) and wait until it is ready.'
}

$writeRights = [int](
    [System.Security.AccessControl.FileSystemRights]::Write `
    -bor [System.Security.AccessControl.FileSystemRights]::Delete `
    -bor [System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles `
    -bor [System.Security.AccessControl.FileSystemRights]::ChangePermissions `
    -bor [System.Security.AccessControl.FileSystemRights]::TakeOwnership
) -bor 0x50000000

function Assert-SafeParents {
    param([string[]]$Folders)
    foreach ($folder in $Folders) {
        $attrs = Get-RawAttributes $folder
        if ($null -eq $attrs) { continue }
        if (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            Fail "Unsafe install parent (symlink or junction): $folder"
        }
        if (($attrs -band [System.IO.FileAttributes]::Directory) -eq 0) {
            Fail "Install parent is not a directory: $folder"
        }
        $acl = Get-Acl -LiteralPath $folder
        $ownerSid = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
        $allowed = @($userSid, 'S-1-5-18', 'S-1-5-32-544')
        if ($allowed -notcontains $ownerSid) {
            Fail "Unsafe owner on install parent: $folder"
        }
        foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
            if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
            $sid = $rule.IdentityReference.Value
            if (($allowed -notcontains $sid) -and (([int]$rule.FileSystemRights -band $writeRights) -ne 0)) {
                Fail ("Unsafe writable ACL principal ({0}) on install parent: {1}" -f $sid, $folder)
            }
        }
    }
}

function Test-OwnedInstall {
    param([Parameter(Mandatory = $true)][string]$DirPath)
    $dirAttrs = Get-RawAttributes $DirPath
    if ($null -eq $dirAttrs -or (($dirAttrs -band [System.IO.FileAttributes]::Directory) -eq 0) -or (($dirAttrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
        return $false
    }
    $markerPath = Join-Path $DirPath $markerName
    $markerAttrs = Get-RawAttributes $markerPath
    if ($null -eq $markerAttrs -or (($markerAttrs -band [System.IO.FileAttributes]::Directory) -ne 0) -or (($markerAttrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
        return $false
    }
    $raw = [System.IO.File]::ReadAllText($markerPath).Trim()
    return ($raw -eq $markerValue)
}

function Assert-Destinations {
    foreach ($dir in $destinations) {
        if (($null -ne (Get-RawAttributes $dir)) -and -not (Test-OwnedInstall $dir)) {
            $leaf = Split-Path -Leaf $dir
            if ($DryRun) {
                Write-Output ("Existing unmanaged destination ({0}). A real install requires moving it first." -f $leaf)
            } else {
                Fail ("Existing unmanaged destination ({0}). Move it before installing." -f $leaf)
            }
        }
    }
}

$parentDirs = @(
    $installHome,
    (Split-Path -Parent $localAppData),
    $localAppData,
    (Join-Path $installHome '.gemini'),
    $configDir,
    (Join-Path $configDir 'plugins'),
    (Join-Path $configDir 'skills')
)
Assert-SafeParents $parentDirs
Assert-Destinations

if ($DryRun) {
    Write-Output 'Dry run passed Node.js and local Docker Desktop checks.'
    Write-Output 'Would build and load a local image, then pin its SHA-256 image ID in the plugin MCP config.'
    Write-Output 'Would generate or retain a 64-hex local pairing secret with private Windows ACLs and install the extension, plugin, /gemini skill and launcher.'
    Write-Output 'Dry run made no installation changes.'
    exit 0
}

$null = New-Item -ItemType Directory -Path $localAppData -Force
$null = New-Item -ItemType Directory -Path (Join-Path $configDir 'plugins') -Force
$null = New-Item -ItemType Directory -Path (Join-Path $configDir 'skills') -Force
Assert-SafeParents $parentDirs

$lockDir = Join-Path $configDir '.gemini-web-bridge.lock'
try {
    $null = New-Item -ItemType Directory -Path $lockDir -ErrorAction Stop
} catch {
    Fail 'Another bridge install or uninstall holds the installation lock.'
}

$stages = @($null, $null, $null)
$committing = $false
$committed = $false

try {
    Assert-Destinations

    for ($i = 0; $i -lt 3; $i++) {
        $dir = $destinations[$i]
        $parent = Split-Path -Parent $dir
        $stageName = '.gemini-web-bridge.' + [System.Guid]::NewGuid().ToString('N').Substring(0, 8)
        $stage = Join-Path $parent $stageName
        $null = New-Item -ItemType Directory -Path $stage -ErrorAction Stop
        $newDir = Join-Path $stage 'new'
        $null = New-Item -ItemType Directory -Path $newDir -ErrorAction Stop
        $stages[$i] = $stage
        Write-Utf8NoBom -Path (Join-Path $newDir $markerName) -Text ($markerValue + "`n")
    }

    $metadata = Join-Path $stages[0] 'image.json'
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $dockerBin --context desktop-linux build --load --provenance=false --sbom=false --metadata-file $metadata (Join-Path $repo 'container')
        $buildCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }
    if ($buildCode -ne 0) {
        Fail 'Docker image build failed.'
    }

    $metaScript = "const m=JSON.parse(require('node:fs').readFileSync(process.argv[1],'utf8')); for (const k of ['containerimage.digest','containerimage.config.digest']) { if (/^sha256:[0-9a-f]{64}$/.test(m[k])) console.log(m[k]); }"
    $imageRefs = & $nodeBin -e $metaScript $metadata
    if ($LASTEXITCODE -ne 0) {
        Fail 'Could not parse Docker build metadata.'
    }

    $imageId = $null
    foreach ($ref in @($imageRefs)) {
        if ([string]::IsNullOrWhiteSpace($ref)) { continue }
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $inspected = & $dockerBin --context desktop-linux image inspect --format '{{.Id}}' $ref.Trim() 2>$null
            $inspectCode = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $prevEap
        }
        $inspectedStr = ([string](@($inspected) | Select-Object -First 1)).Trim()
        if ($inspectCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($inspectedStr)) {
            $imageId = $inspectedStr
            break
        }
    }
    if (-not $imageId -or $imageId -notmatch '^sha256:[0-9a-f]{64}$') {
        Fail 'The local engine did not return an immutable image ID.'
    }

    $appNew = Join-Path $stages[0] 'new'
    $pluginNew = Join-Path $stages[1] 'new'
    $skillNew = Join-Path $stages[2] 'new'

    $null = New-Item -ItemType Directory -Path (Join-Path $appNew 'pairing') -Force
    $null = New-Item -ItemType Directory -Path (Join-Path $appNew 'sample') -Force
    $null = New-Item -ItemType Directory -Path (Join-Path $appNew 'extension\icons') -Force
    $null = New-Item -ItemType Directory -Path (Join-Path $pluginNew 'skills\gemini') -Force

    Copy-Item -LiteralPath (Join-Path $repo 'host\host-bridge.cjs') -Destination (Join-Path $appNew 'host-bridge.cjs')
    Copy-Item -LiteralPath (Join-Path $repo 'sample\hello.txt') -Destination (Join-Path $appNew 'sample\hello.txt')
    foreach ($extFile in @('manifest.json', 'content.js', 'popup.html', 'popup.css', 'popup.js', 'guide.html')) {
        Copy-Item -LiteralPath (Join-Path $repo ("extension\{0}" -f $extFile)) -Destination (Join-Path $appNew ("extension\{0}" -f $extFile))
    }
    foreach ($iconFile in @('icon16.png', 'icon48.png', 'icon128.png')) {
        Copy-Item -LiteralPath (Join-Path $repo ("extension\icons\{0}" -f $iconFile)) -Destination (Join-Path $appNew ("extension\icons\{0}" -f $iconFile))
    }
    Copy-Item -LiteralPath (Join-Path $repo 'LICENSE') -Destination (Join-Path $appNew 'extension\LICENSE')
    Copy-Item -LiteralPath (Join-Path $repo 'NOTICE') -Destination (Join-Path $appNew 'extension\NOTICE')
    Copy-Item -LiteralPath (Join-Path $repo 'plugin\plugin.json') -Destination (Join-Path $pluginNew 'plugin.json')
    Copy-Item -LiteralPath (Join-Path $repo 'plugin\README.md') -Destination (Join-Path $pluginNew 'README.md')
    Copy-Item -LiteralPath (Join-Path $repo 'plugin\skills\gemini\SKILL.md') -Destination (Join-Path $pluginNew 'skills\gemini\SKILL.md')
    Copy-Item -LiteralPath (Join-Path $repo 'plugin\skills\gemini\SKILL.md') -Destination (Join-Path $skillNew 'SKILL.md')

    if ($null -ne (Get-RawAttributes $appDest)) {
        $existingPairingDir = Join-Path $appDest 'pairing'
        $existingSecretFile = Join-Path $existingPairingDir 'secret'
        Assert-SafeParents @($existingPairingDir)
        $secretAttrs = Get-RawAttributes $existingSecretFile
        if ($null -eq $secretAttrs -or (($secretAttrs -band [System.IO.FileAttributes]::Directory) -ne 0) -or (($secretAttrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
            Fail 'The managed pairing file is invalid. Uninstall and reinstall to generate a new pair.'
        }
        $secretAcl = Get-Acl -LiteralPath $existingSecretFile
        $secretOwner = $secretAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value
        $allowed = @($userSid, 'S-1-5-18', 'S-1-5-32-544')
        if ($allowed -notcontains $secretOwner) {
            Fail 'The managed pairing file owner is invalid. Uninstall and reinstall to generate a new pair.'
        }
        $seenSecretMe = $false
        foreach ($rule in $secretAcl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
            if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
            $ruleSid = $rule.IdentityReference.Value
            if ($allowed -notcontains $ruleSid) {
                Fail 'The managed pairing file permissions are invalid. Uninstall and reinstall to generate a new pair.'
            }
            if ($ruleSid -eq $userSid) { $seenSecretMe = $true }
        }
        if (-not $seenSecretMe) {
            Fail 'The managed pairing file permissions are invalid. Uninstall and reinstall to generate a new pair.'
        }
    }

    $renderScriptText = @'
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const [repo, installed, app, plugin, nodeBin, dockerBin, image] = process.argv.slice(2);
const hex = /^[0-9a-f]{64}$/;
let secret;
if (fs.existsSync(installed)) {
    const parent = path.join(installed, "pairing");
    const file = path.join(parent, "secret");
    const folder = fs.lstatSync(parent, { throwIfNoEntry: false });
    if (!folder?.isDirectory() || folder.isSymbolicLink()) {
        throw new Error("The managed pairing directory is invalid. Uninstall and reinstall to generate a new pair.");
    }
    const lstat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!lstat?.isFile() || lstat.isSymbolicLink() || lstat.nlink !== 1 || lstat.size > 65) {
        throw new Error("The managed pairing file is invalid. Uninstall and reinstall to generate a new pair.");
    }
    const fd = fs.openSync(file, fs.constants.O_RDONLY);
    try {
        const fstat = fs.fstatSync(fd);
        if (!fstat.isFile() || fstat.nlink !== 1 || fstat.size > 65 ||
            fstat.dev !== lstat.dev || fstat.ino !== lstat.ino) {
            throw new Error("The managed pairing file is invalid. Uninstall and reinstall to generate a new pair.");
        }
        secret = fs.readFileSync(fd, { encoding: "utf8" }).trim();
    } finally {
        fs.closeSync(fd);
    }
} else {
    secret = randomBytes(32).toString("hex");
}
if (!hex.test(secret)) throw new Error("Invalid local pairing configuration.");
fs.writeFileSync(path.join(app, "pairing", "secret"), secret + "\n", { flag: "wx", encoding: "utf8" });
fs.writeFileSync(path.join(app, "extension", "pairing.js"), "const AGY_BRIDGE_PAIRING = " + JSON.stringify(secret) + ";\n", { flag: "wx", encoding: "utf8" });

const configuration = JSON.parse(fs.readFileSync(path.join(repo, "plugin", "mcp_config.template.json"), "utf8"));
const server = configuration.mcpServers.bridge;
server.command = nodeBin;
server.args[0] = path.join(installed, "host-bridge.cjs");
server.args[2] = image;
server.env.DOCKER_BIN = dockerBin;
fs.writeFileSync(path.join(plugin, "mcp_config.json"), JSON.stringify(configuration, null, 2) + "\n", { flag: "wx", encoding: "utf8" });
'@
    $renderScriptPath = Join-Path $stages[0] 'render.cjs'
    Write-Utf8NoBom -Path $renderScriptPath -Text ($renderScriptText + "`n")
    & $nodeBin $renderScriptPath $repo $appDest $appNew $pluginNew $nodeBin $dockerBin $imageId
    if ($LASTEXITCODE -ne 0) {
        Fail 'Failed to render local bridge configuration and pairing files.'
    }

    foreach ($badCharCheck in @($nodeBin, $dockerBin)) {
        if ($badCharCheck -match '["\r\n]') {
            Fail "Unsupported quote or newline in executable path: $badCharCheck"
        }
    }
    $cmdDocker = $dockerBin.Replace('%', '%%')

    $cmdLines = @(
        '@echo off',
        'setlocal EnableExtensions',
        'chcp 65001 >nul 2>&1',
        'set "APP_DIR=%~dp0"',
        'if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"',
        'for %%I in ("%APP_DIR%\..") do set "SUPPORT_DIR=%%~fI"',
        'set "BROWSER_DATA=%SUPPORT_DIR%\AntigravityGeminiBridgeBrowser"',
        ('set "DOCKER_BIN={0}"' -f $cmdDocker),
        'set "CHOICE=%~1"',
        'if "%CHOICE%"=="" set "CHOICE=auto"',
        'if /I not "%CHOICE%"=="auto" if /I not "%CHOICE%"=="--app" if /I not "%CHOICE%"=="--prism" (',
        '  echo Usage: Open Gemini Web Bridge.cmd [--app^|--prism] >&2',
        '  exit /b 2',
        ')',
        '',
        'set "PRISM_BIN="',
        'if exist "%LOCALAPPDATA%\Programs\Antigravity Prism\Antigravity Prism.exe" set "PRISM_BIN=%LOCALAPPDATA%\Programs\Antigravity Prism\Antigravity Prism.exe"',
        'if not defined PRISM_BIN if exist "%ProgramFiles%\Antigravity Prism\Antigravity Prism.exe" set "PRISM_BIN=%ProgramFiles%\Antigravity Prism\Antigravity Prism.exe"',
        'if /I "%CHOICE%"=="--prism" if not defined PRISM_BIN (',
        '  echo Antigravity Prism was not found in standard Windows application folders. >&2',
        '  exit /b 1',
        ')',
        '',
        'set "APP_BIN="',
        'if exist "%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe" set "APP_BIN=%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe"',
        'if not defined APP_BIN if exist "%ProgramFiles%\Antigravity\Antigravity.exe" set "APP_BIN=%ProgramFiles%\Antigravity\Antigravity.exe"',
        'if not defined APP_BIN if exist "%LOCALAPPDATA%\Antigravity\Antigravity.exe" set "APP_BIN=%LOCALAPPDATA%\Antigravity\Antigravity.exe"',
        '',
        '"%DOCKER_BIN%" --context desktop-linux info >nul 2>&1',
        'if not errorlevel 1 goto docker_ready',
        'set "DOCKER_DESKTOP="',
        'if exist "%ProgramFiles%\Docker\Docker\Docker Desktop.exe" set "DOCKER_DESKTOP=%ProgramFiles%\Docker\Docker\Docker Desktop.exe"',
        'if not defined DOCKER_DESKTOP if exist "%LOCALAPPDATA%\Docker\Docker Desktop.exe" set "DOCKER_DESKTOP=%LOCALAPPDATA%\Docker\Docker Desktop.exe"',
        'if not defined DOCKER_DESKTOP if exist "%LOCALAPPDATA%\Programs\Docker\Docker\Docker Desktop.exe" set "DOCKER_DESKTOP=%LOCALAPPDATA%\Programs\Docker\Docker\Docker Desktop.exe"',
        'if defined DOCKER_DESKTOP start "" "%DOCKER_DESKTOP%"',
        'set /a TRY_COUNT=0',
        ':wait_docker',
        '"%DOCKER_BIN%" --context desktop-linux info >nul 2>&1',
        'if not errorlevel 1 goto docker_ready',
        'set /a TRY_COUNT+=1',
        'if %TRY_COUNT% GEQ 25 (',
        '  echo Docker Desktop is unavailable. Start Docker Desktop Linux containers and try again. >&2',
        '  exit /b 1',
        ')',
        'ping -n 3 127.0.0.1 >nul',
        'goto wait_docker',
        ':docker_ready',
        '',
        'if /I "%CHOICE%"=="--app" (',
        '  if defined APP_BIN (',
        '    start "" "%APP_BIN%"',
        '  ) else (',
        '    echo Antigravity App was not found in standard Windows folders. Open it manually if installed elsewhere. >&2',
        '  )',
        ') else if defined PRISM_BIN (',
        '  start "" "%PRISM_BIN%"',
        ') else if defined APP_BIN (',
        '  start "" "%APP_BIN%"',
        ') else (',
        '  echo Neither Antigravity Prism nor Antigravity App was found in standard Windows folders. Open your editor manually. >&2',
        ')',
        '',
        'set "CHROME_BIN="',
        'if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME_BIN=%ProgramFiles%\Google\Chrome\Application\chrome.exe"',
        'if not defined CHROME_BIN if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME_BIN=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"',
        'if not defined CHROME_BIN if exist "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" set "CHROME_BIN=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"',
        'if not defined CHROME_BIN (',
        '  echo Google Chrome was not found in standard Windows folders. >&2',
        '  exit /b 1',
        ')',
        'start "" "%CHROME_BIN%" "--user-data-dir=%BROWSER_DATA%" --no-first-run --no-default-browser-check --disable-sync --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling --new-window "https://gemini.google.com/app"',
        'exit /b 0'
    )
    $launcherPath = Join-Path $appNew 'Open Gemini Web Bridge.cmd'
    Write-Utf8NoBom -Path $launcherPath -Text (($cmdLines -join "`r`n") + "`r`n")

    Lock-PrivateAcl -TargetPath $appNew -UserSid $userSid -Directory
    Lock-PrivateAcl -TargetPath (Join-Path $appNew 'pairing') -UserSid $userSid -Directory
    Lock-PrivateAcl -TargetPath (Join-Path $appNew 'sample') -UserSid $userSid -Directory
    Lock-PrivateAcl -TargetPath (Join-Path $appNew 'extension') -UserSid $userSid -Directory
    Lock-PrivateAcl -TargetPath (Join-Path $appNew 'pairing\secret') -UserSid $userSid
    Lock-PrivateAcl -TargetPath (Join-Path $appNew 'extension\pairing.js') -UserSid $userSid
    Lock-PrivateAcl -TargetPath $launcherPath -UserSid $userSid
    Lock-PrivateAcl -TargetPath (Join-Path $pluginNew 'mcp_config.json') -UserSid $userSid

    Assert-SafeParents $parentDirs
    Assert-Destinations
    $committing = $true
    for ($i = 0; $i -lt 3; $i++) {
        $dir = $destinations[$i]
        $oldBackup = Join-Path $stages[$i] 'old'
        if ($null -ne (Get-RawAttributes $dir)) {
            Move-Item -LiteralPath $dir -Destination $oldBackup
        }
        if ($null -ne (Get-RawAttributes $dir)) {
            Fail ("Destination reappeared before swap: {0}" -f (Split-Path -Leaf $dir))
        }
        Move-Item -LiteralPath (Join-Path $stages[$i] 'new') -Destination $dir
    }
    $committed = $true
    Write-Output 'Installed Gemini Web Bridge. Open Open Gemini Web Bridge.cmd and load the installed extension in Chrome.'
}
finally {
    $recoveryFailed = $false
    for ($i = 2; $i -ge 0; $i--) {
        $stage = $stages[$i]
        if ([string]::IsNullOrWhiteSpace($stage)) { continue }
        $dir = $destinations[$i]
        if ($committing -and -not $committed) {
            $newBackup = Join-Path $stage 'new'
            $oldBackup = Join-Path $stage 'old'
            if ((Test-Path -LiteralPath $dir) -and -not (Test-Path -LiteralPath $newBackup)) {
                try { Move-Item -LiteralPath $dir -Destination $newBackup } catch { $recoveryFailed = $true; continue }
            }
            if ((Test-Path -LiteralPath $oldBackup) -and -not (Test-Path -LiteralPath $dir)) {
                try { Move-Item -LiteralPath $oldBackup -Destination $dir } catch { $recoveryFailed = $true; continue }
            }
        }
        try {
            if (Test-Path -LiteralPath $stage) {
                Remove-Item -LiteralPath $stage -Recurse -Force
            }
        } catch {
            $recoveryFailed = $true
        }
    }
    if ($recoveryFailed) {
        [Console]::Error.WriteLine('Rollback needs attention. The staged backups and installation lock were retained.')
    } else {
        if (Test-Path -LiteralPath $lockDir) {
            try { Remove-Item -LiteralPath $lockDir -Force } catch {}
        }
    }
}
