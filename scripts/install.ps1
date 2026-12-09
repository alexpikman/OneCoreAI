<#
.SYNOPSIS
    Установка OneCoreAI на Windows 10/11 одной командой PowerShell.
.DESCRIPTION
    irm https://raw.githubusercontent.com/alexpikman/OneCoreAI/main/scripts/install.ps1 | iex

    Исходники устанавливаются в %USERPROFILE%\OneCore_AI\OneCoreAI.
    Пользовательские данные хранятся отдельно в %USERPROFILE%\OneCore_AI\DATA
    и никогда не удаляются и не перезаписываются этим установщиком.
#>

$ErrorActionPreference = "Stop"
$RepoUrl = "https://github.com/alexpikman/OneCoreAI.git"
$Branch = "main"
$AppRoot = Join-Path $env:USERPROFILE "OneCore_AI"
$ProjectDir = Join-Path $AppRoot "OneCoreAI"
$DataDir = Join-Path $AppRoot "DATA"
$StageDir = Join-Path $AppRoot (".OneCoreAI-install-" + [guid]::NewGuid().ToString("N"))

function Write-Step {
    param([string]$Message)
    Write-Host ""
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Refresh-UserPath {
    $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $env:Path = @($machinePath, $userPath) -join ";"
}

function Install-WingetPackage {
    param(
        [string]$PackageId,
        [string]$DisplayName
    )

    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if (-not $winget) {
        throw "Не найден winget. Установи $DisplayName вручную и повтори запуск."
    }

    Write-Host "Устанавливаю $DisplayName..." -ForegroundColor Yellow
    & $winget.Source install --id $PackageId --exact --accept-package-agreements --accept-source-agreements --silent
    if ($LASTEXITCODE -ne 0) {
        throw "Не удалось установить $DisplayName через winget (код $LASTEXITCODE)."
    }

    Refresh-UserPath
}

Write-Host "=========================================================" -ForegroundColor Blue
Write-Host "          ONE CORE AI — УСТАНОВКА ИЗ GITHUB             " -ForegroundColor Blue
Write-Host "=========================================================" -ForegroundColor Blue
Write-Host "Исходники: $ProjectDir"
Write-Host "Данные:    $DataDir"
Write-Host "Ветка:     $Branch"

# Не трогаем существующую установку и пользовательские данные.
if (Test-Path -LiteralPath $ProjectDir) {
    throw ("Папка проекта уже существует: " + $ProjectDir + [Environment]::NewLine + "Установщик ничего не удалял и не перезаписывал.")
}

if (Test-Path -LiteralPath $StageDir) {
    throw "Временная папка установки уже существует: $StageDir"
}

# Git необходим для клонирования репозитория.
Write-Step "Проверка Git"
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Install-WingetPackage -PackageId "Git.Git" -DisplayName "Git"
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw "Git установлен, но команда git пока недоступна. Перезапусти PowerShell и повтори команду установки."
}

# Для проекта требуется Node.js 22 или новее.
Write-Step "Проверка Node.js"
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    Install-WingetPackage -PackageId "OpenJS.NodeJS.LTS" -DisplayName "Node.js LTS"
    $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
}

if (-not $nodeCommand) {
    throw "Node.js не найден после установки. Перезапусти PowerShell и повтори команду."
}

$nodeVersionText = (& node --version).Trim()
if ($nodeVersionText -notmatch "^v?(\d+)\.") {
    throw "Не удалось определить версию Node.js: $nodeVersionText"
}
$nodeMajor = [int]$Matches[1]
if ($nodeMajor -lt 22) {
    throw "Установлен Node.js $nodeVersionText. Для OneCoreAI требуется Node.js 22 или новее. Обнови Node.js и повтори запуск."
}
Write-Host "Node.js $nodeVersionText найден." -ForegroundColor Green

# Клонируем и устанавливаем зависимости во временный каталог.
# В целевую папку переносим только полностью подготовленный проект.
try {
    Write-Step "Клонирование ветки main с GitHub"
    New-Item -ItemType Directory -Force -Path $AppRoot | Out-Null
    & git clone --branch $Branch --single-branch $RepoUrl $StageDir
    if ($LASTEXITCODE -ne 0) {
        throw "git clone завершился с кодом $LASTEXITCODE."
    }

    Write-Step "Установка зависимостей npm"
    Push-Location $StageDir
    try {
        & npm install --legacy-peer-deps
        if ($LASTEXITCODE -ne 0) {
            throw "npm install завершился с кодом $LASTEXITCODE."
        }
    }
    finally {
        Pop-Location
    }

    # DATA создаётся только при отсутствии. Существующее содержимое не меняется.
    if (-not (Test-Path -LiteralPath $DataDir)) {
        New-Item -ItemType Directory -Path $DataDir | Out-Null
    }

    if (Test-Path -LiteralPath $ProjectDir) {
        throw "Папка проекта появилась во время установки: $ProjectDir. Она не была изменена."
    }

    Move-Item -LiteralPath $StageDir -Destination $ProjectDir

    Write-Host ""
    Write-Host "=========================================================" -ForegroundColor Green
    Write-Host "       ONE CORE AI УСПЕШНО УСТАНОВЛЕН                   " -ForegroundColor Green
    Write-Host "=========================================================" -ForegroundColor Green
    Write-Host "Исходники: $ProjectDir" -ForegroundColor Gray
    Write-Host "Данные:    $DataDir" -ForegroundColor Gray
    Write-Host "Запуск:    npm run dev" -ForegroundColor Gray
    Write-Host ""
    Write-Host "Запускаю OneCoreAI..." -ForegroundColor Cyan

    Set-Location $ProjectDir
    & npm run dev
    if ($LASTEXITCODE -ne 0) {
        throw "Сервер OneCoreAI завершился с кодом $LASTEXITCODE."
    }
}
catch {
    if (Test-Path -LiteralPath $StageDir) {
        Remove-Item -LiteralPath $StageDir -Recurse -Force
    }
    throw
}
