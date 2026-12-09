@echo off
setlocal
chcp 65001 >nul
title FreeWebCad 本地伺服器

rem 自動定位 FreeWebCad 目錄
set "TARGET_DIR=%~dp0"
if exist "%~dp0FreeWebCad\package.json" (
    set "TARGET_DIR=%~dp0FreeWebCad"
)
cd /d "%TARGET_DIR%"

rem 優先使用內置的綠色可攜版 Node.js
if exist "%TARGET_DIR%\node-v24.21.0-win-x64\node.exe" (
    set "PATH=%TARGET_DIR%\node-v24.21.0-win-x64;%PATH%"
    set "NODE_EXE=%TARGET_DIR%\node-v24.21.0-win-x64\node.exe"
    set "NPM_CMD=%TARGET_DIR%\node-v24.21.0-win-x64\npm.cmd"
) else (
    set "NODE_EXE=node"
    set "NPM_CMD=npm"
)

rem 檢查 Node.js 是否可用
"%NODE_EXE%" -v >nul 2>&1
if errorlevel 1 (
    echo [錯誤] 找不到可用的 Node.js 環境！
    echo 請確認專案目錄內包含 node-v24.21.0-win-x64 或系統已安裝 Node.js。
    pause
    exit /b 1
)

rem 檢查 node_modules
if not exist "node_modules" (
    echo [提示] 偵測到尚未安裝依賴套件，正在執行 npm install ...
    call "%NPM_CMD%" install --legacy-peer-deps
    if errorlevel 1 (
        echo [錯誤] npm install 失敗，請檢查網路或套件設定。
        pause
        exit /b 1
    )
)

echo.
echo ========================================================
echo   FreeWebCad 本地開發伺服器啟動中...
echo   本機訪問網址: http://localhost:3000/
echo.
echo   [提示] 系統將自動為您開啟瀏覽器。
echo   [注意] 請保持此視窗開啟，關閉此視窗將停止伺服器！
echo ========================================================
echo.

call "%NODE_EXE%" "%TARGET_DIR%\node_modules\vite\bin\vite.js" --port=3000 --host=0.0.0.0 --open
if errorlevel 1 (
    echo.
    echo [伺服器已停止或發生錯誤]
    pause
)