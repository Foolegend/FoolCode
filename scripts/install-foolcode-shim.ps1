#Requires -Version 5.1
<#
.SYNOPSIS
    把 scripts 目录加入用户 PATH，使 `FoolCode` 命令在任何终端可用。

.DESCRIPTION
    幂等：已在 PATH 中则不做修改。只需运行一次，之后新开的终端即可使用。

    安装后：
      FoolCode              用默认模式启动
      FoolCode --mode plan  以只读规划模式启动
      FoolCode --modes      列出所有可用模式

    撤销：从用户 PATH 中删除该目录即可。
#>

$ScriptsDir = $PSScriptRoot
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$parts = @($userPath -split ';' | Where-Object { $_ })

if ($parts -contains $ScriptsDir) {
    Write-Host "已在用户 PATH 中: $ScriptsDir" -ForegroundColor Green
} else {
    [Environment]::SetEnvironmentVariable('Path', (($parts + $ScriptsDir) -join ';'), 'User')
    Write-Host "已添加到用户 PATH: $ScriptsDir" -ForegroundColor Green
}

Write-Host ""
Write-Host "请新开一个终端后使用 FoolCode：" -ForegroundColor Cyan
Write-Host "  FoolCode                用默认模式启动"
Write-Host "  FoolCode --mode plan    以只读规划模式启动"
Write-Host "  FoolCode --modes        列出所有可用模式"
Write-Host ""
Write-Host "启动模式也可以写进配置文件（优先级从高到低）：" -ForegroundColor DarkGray
Write-Host "  1. 命令行 --mode <模式>"
Write-Host "  2. 环境变量 FOOLCODE_MODE"
Write-Host "  3. <仓库>/scripts/foolcode.config.json"
Write-Host "  4. ~/.fool/foolcode.config.json"
Write-Host ""
Write-Host "用户级配置示例（复制后修改 mode 即可）：" -ForegroundColor DarkGray
Write-Host "  Copy-Item .\scripts\foolcode.config.example.json ~\.fool\foolcode.config.json"
