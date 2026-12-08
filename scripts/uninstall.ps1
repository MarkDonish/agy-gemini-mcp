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

$onWindows = ($env:OS -eq 'Windows_NT')
if (Get-Variable -Name IsWindows -ErrorAction SilentlyContinue) {
    $onWindows = [bool](Get-Variable -Name IsWindows -ValueOnly)
}
if (-not $onWindows) {
    Fail 'Run scripts/uninstall.ps1 on Windows 10 or 11 as a regular user.'
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Fail 'Run scripts/uninstall.ps1 from a regular non-administrator PowerShell window.'
}
$userSid = $identity.User.Value

$overrideHome = $env:GEMINI_BRIDGE_INSTALL_HOME
if (-not [string]::IsNullOrWhiteSpace($overrideHome)) {
    $installHome = Resolve-CleanDir $overrideHome
    $localAppData = Join-Path $installHome 'AppData\Local'
} else {
    $installHome = Resolve-CleanDir $env:USERPROFILE
    $localAppData = Resolve-CleanDir $env:LOCALAPPDATA
}

$configDir = Join-Path $installHome '.gemini\config'
$markerName = '.gemini-web-bridge-install'
$markerValue = 'gemini-web-bridge-mcp-v1'

$parentDirs = @(
    $installHome,
    (Split-Path -Parent $localAppData),
    $localAppData,
    (Join-Path $installHome '.gemini'),
    $configDir,
    (Join-Path $configDir 'plugins'),
    (Join-Path $configDir 'skills')
)
$writeRights = [int](
    [System.Security.AccessControl.FileSystemRights]::Write `
    -bor [System.Security.AccessControl.FileSystemRights]::Delete `
    -bor [System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles `
    -bor [System.Security.AccessControl.FileSystemRights]::ChangePermissions `
    -bor [System.Security.AccessControl.FileSystemRights]::TakeOwnership
) -bor 0x50000000

foreach ($folder in $parentDirs) {
    $attrs = Get-RawAttributes $folder
    if ($null -eq $attrs) { continue }
    if (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
        Fail "An install parent is a symbolic link or junction: $folder"
    }
    if (($attrs -band [System.IO.FileAttributes]::Directory) -eq 0) {
        Fail "An install parent is not a directory: $folder"
    }
    $acl = Get-Acl -LiteralPath $folder
    $ownerSid = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    $allowed = @($userSid, 'S-1-5-18', 'S-1-5-32-544')
    if ($allowed -notcontains $ownerSid) {
        Fail "An install parent belongs to another user: $folder"
    }
    foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
        $sid = $rule.IdentityReference.Value
        if (($allowed -notcontains $sid) -and (([int]$rule.FileSystemRights -band $writeRights) -ne 0)) {
            Fail "An install parent has overly permissive writable ACLs: $folder"
        }
    }
}

$lockDir = Join-Path $configDir '.gemini-web-bridge.lock'
$locked = $false
if (-not $DryRun -and (Test-Path -LiteralPath $configDir -PathType Container)) {
    try {
        $null = New-Item -ItemType Directory -Path $lockDir -ErrorAction Stop
        $locked = $true
    } catch {
        Fail 'Another bridge install or uninstall holds the installation lock.'
    }
}

try {
    $removed = $false
    $targets = @(
        (Join-Path $configDir 'skills\gemini'),
        (Join-Path $configDir 'plugins\gemini-web-bridge'),
        (Join-Path $localAppData 'AntigravityGeminiBridge')
    )
    foreach ($dir in $targets) {
        $dirAttrs = Get-RawAttributes $dir
        if ($null -eq $dirAttrs) { continue }
        $leaf = Split-Path -Leaf $dir
        $isManaged = $false
        if ((($dirAttrs -band [System.IO.FileAttributes]::Directory) -ne 0) -and (($dirAttrs -band [System.IO.FileAttributes]::ReparsePoint) -eq 0)) {
            $markerPath = Join-Path $dir $markerName
            $markerAttrs = Get-RawAttributes $markerPath
            if ($null -ne $markerAttrs -and (($markerAttrs -band [System.IO.FileAttributes]::Directory) -eq 0) -and (($markerAttrs -band [System.IO.FileAttributes]::ReparsePoint) -eq 0)) {
                $raw = [System.IO.File]::ReadAllText($markerPath).Trim()
                if ($raw -eq $markerValue) {
                    $isManaged = $true
                }
            }
        }
        if ($isManaged) {
            if ($DryRun) {
                Write-Output ("Would remove managed directory {0}." -f $leaf)
            } else {
                Remove-Item -LiteralPath $dir -Recurse -Force
                Write-Output ("Removed managed directory {0}." -f $leaf)
            }
            $removed = $true
        } else {
            Write-Output ("Preserved unmanaged directory {0}." -f $leaf)
        }
    }
    if (-not $removed) {
        Write-Output 'No managed bridge installation found.'
    }
    Write-Output 'Chrome browser data and local Docker images are preserved.'
}
finally {
    if ($locked -and (Test-Path -LiteralPath $lockDir)) {
        try { Remove-Item -LiteralPath $lockDir -Force } catch {}
    }
}
