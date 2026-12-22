param(
    [ValidateRange(1, 65535)]
    [int]$Port = 3000,
    [switch]$LocalOnly
)

$ErrorActionPreference = 'Stop'

function Find-MahjongNodeRuntime {
    param([bool]$NeedNpm)
    $nvm = Get-Command nvm.exe -CommandType Application -ErrorAction SilentlyContinue
    $roots = @(
        $env:NVM_HOME
        if ($nvm) { Split-Path -Parent $nvm.Source }
        Join-Path $env:LOCALAPPDATA 'nvm'
        Join-Path $env:APPDATA 'nvm'
    )
    $candidates = @(
        Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue |
            Select-Object -First 1 -ExpandProperty Source
        foreach ($root in ($roots | Where-Object { $_ } | Select-Object -Unique)) {
            Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -match '^v\d+\.\d+\.\d+$' } |
                Sort-Object { [version]$_.Name.Substring(1) } -Descending |
                ForEach-Object { Join-Path $_.FullName 'node.exe' }
        }
        Join-Path $env:ProgramFiles 'nodejs\node.exe'
    )
    foreach ($file in ($candidates | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { continue }
        $npmFile = Join-Path (Split-Path -Parent $file) 'node_modules\npm\bin\npm-cli.js'
        if ($NeedNpm -and -not (Test-Path -LiteralPath $npmFile -PathType Leaf)) { continue }
        $version = & $file --version
        if ($version -match '^v(\d+\.\d+\.\d+)$' -and [version]$Matches[1] -ge [version]'22.13.0') {
            Write-Host "使用 Node.js $version  $file"
            return $file
        }
    }
    throw '牌局存档需要 Node.js 22.13 或更高版本。请安装含 npm 的 Node.js 后重试。'
}

$previousHost = $env:HOST
$previousPort = $env:PORT
Push-Location -LiteralPath $PSScriptRoot
try {
    $required = @(
        'node_modules\ws\index.js'
        'node_modules\nodemailer\lib\nodemailer.js'
        'node_modules\qrcode-generator\qrcode.js'
        'node_modules\three\build\three.module.js'
        'node_modules\three\build\three.core.js'
        'node_modules\three\examples\jsm\geometries\RoundedBoxGeometry.js'
    )
    $missing = $required | Where-Object { -not (Test-Path -LiteralPath $_ -PathType Leaf) }
    $node = Find-MahjongNodeRuntime -NeedNpm ([bool]$missing)
    if ($missing) {
        $npm = Join-Path (Split-Path -Parent $node) 'node_modules\npm\bin\npm-cli.js'
        Write-Host '缺少游戏依赖，正在按锁文件安装。首次启动需要联网。'
        & $node $npm ci --ignore-scripts --no-fund --no-audit
        if ($LASTEXITCODE -ne 0) { throw '依赖安装失败，请检查网络和 npm 软件源。' }
    }

    $env:HOST = if ($LocalOnly) { '127.0.0.1' } else { '0.0.0.0' }
    $env:PORT = "$Port"
    Write-Host '请用浏览器打开下方地址。保持本窗口开启，按 Ctrl+C 停止服务。'
    & $node 'server/index.js'
    if ($LASTEXITCODE -ne 0) {
        throw '游戏服务已退出。若出现 EADDRINUSE，说明端口被占用，可运行 .\start.cmd -Port 3001。'
    }
} finally {
    $env:HOST = $previousHost
    $env:PORT = $previousPort
    Pop-Location
}
