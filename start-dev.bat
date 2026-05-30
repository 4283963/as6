@echo off
chcp 65001 >nul
echo ==========================================
echo   协作文档系统 - 开发环境启动脚本 (Windows)
echo ==========================================
echo.

echo 🔍 检查 Redis 服务...
redis-cli ping >nul 2>&1
if errorlevel 1 (
    echo ⚠️  Redis 未运行，请先启动 Redis
    echo    下载地址: https://github.com/microsoftarchive/redis/releases
    pause
    exit /b 1
) else (
    echo ✅ Redis 运行正常
)

echo.
echo 📦 安装依赖...
call npm install

echo.
echo 🔨 构建共享库...
call npm run build --workspace=@collab/shared
call npm run build --workspace=@collab/redis-sync

echo.
echo 🚀 启动服务...
echo    后端服务: http://localhost:3001
echo    前端页面: http://localhost:5173
echo.
echo 📝 使用方式:
echo    用户1: http://localhost:5173/?userName=张三
echo    用户2: http://localhost:5173/?userName=李四^&userId=user2
echo.

call npm run dev:all
