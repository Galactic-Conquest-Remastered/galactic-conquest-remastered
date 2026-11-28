# Builds the vendored Lua 5.5 interpreter with MSVC into target/lua/lua.exe for the plugin tests.
$ErrorActionPreference = "Stop"

$Root = Resolve-Path (Join-Path $PSScriptRoot "../..")
$Source = Join-Path $Root "third_party\Kyber\Module\ThirdParty\lua\lua\onelua.c"
$OutDir = Join-Path $Root "target\lua"
$Exe = Join-Path $OutDir "lua.exe"
$VsWhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"

# Path of vcvars64.bat from the newest Visual Studio install that has the x64 C++ tools.
function Find-VcVars {
    if (-not (Test-Path $VsWhere)) {
        throw "vswhere.exe not found; install the Visual Studio C++ build tools."
    }
    $install = & $VsWhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if (-not $install) {
        throw "No Visual Studio install with the x64 C++ tools."
    }
    return Join-Path $install "VC\Auxiliary\Build\vcvars64.bat"
}

if (-not (Test-Path $Source)) {
    throw "Missing $Source; check out the third_party/Kyber submodule."
}
New-Item -ItemType Directory -Force $OutDir | Out-Null
$vcvars = Find-VcVars
Push-Location $OutDir
try {
    & cmd.exe /c "`"$vcvars`" >nul 2>&1 && cl.exe /nologo /O2 /W1 /Fe:`"$Exe`" `"$Source`" 2>&1"
    if ($LASTEXITCODE -ne 0) {
        throw "cl.exe failed with exit code $LASTEXITCODE."
    }
}
finally {
    Pop-Location
}
Write-Output "Built $Exe"
