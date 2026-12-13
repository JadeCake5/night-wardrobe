@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul

set "ROOT_DIR=%~dp0"
set "DESKTOP_DIR=%ROOT_DIR%desktop"

if not exist "%DESKTOP_DIR%\package.json" (
  echo [衣柜桌面端] 错误：未找到 desktop\package.json。
  pause
  exit /b 1
)

where npm.cmd >nul 2>&1
if errorlevel 1 (
  echo [衣柜桌面端] 错误：未找到 Node.js 或 npm，请先安装。
  pause
  exit /b 1
)

pushd "%DESKTOP_DIR%"
if errorlevel 1 (
  echo [衣柜桌面端] 错误：无法进入桌面端目录。
  pause
  exit /b 1
)

if not exist "node_modules\.bin\electron.cmd" (
  echo [衣柜桌面端] 正在按锁定版本安装依赖……
  call npm ci --no-audit --no-fund
  if errorlevel 1 goto failed
)

rem 每次启动同步构建，避免源码更新后继续加载旧的桥接与渲染产物。
echo [衣柜桌面端] 正在构建工作台与主进程……
call npm run build
if errorlevel 1 goto failed

echo [衣柜桌面端] 正在启动夜之主衣柜……
set "ELECTRON_RUN_AS_NODE="
call npm run start
set "EXIT_CODE=%ERRORLEVEL%"
popd
exit /b %EXIT_CODE%

:failed
set "EXIT_CODE=%ERRORLEVEL%"
echo [衣柜桌面端] 安装或构建失败，已停止启动。退出码：%EXIT_CODE%。
popd
pause
exit /b %EXIT_CODE%
