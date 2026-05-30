#!/bin/bash

echo "=========================================="
echo "  协作文档系统 - 开发环境启动脚本"
echo "=========================================="
echo ""

# 检查 Redis 是否运行
echo "🔍 检查 Redis 服务..."
if ! command -v redis-cli &> /dev/null; then
    echo "❌ redis-cli 未找到，请先安装 Redis"
    echo "   macOS: brew install redis"
    echo "   Ubuntu: sudo apt-get install redis-tools"
    exit 1
fi

if ! redis-cli ping | grep -q "PONG"; then
    echo "⚠️  Redis 未运行，尝试启动..."
    if command -v brew &> /dev/null; then
        brew services start redis 2>/dev/null || redis-server --daemonize yes
    else
        redis-server --daemonize yes
    fi
    sleep 2
    if redis-cli ping | grep -q "PONG"; then
        echo "✅ Redis 已启动"
    else
        echo "❌ 无法启动 Redis，请手动启动后重试"
        exit 1
    fi
else
    echo "✅ Redis 运行正常"
fi

echo ""
echo "📦 安装依赖..."
npm install

echo ""
echo "🔨 构建共享库..."
npm run build --workspace=@collab/shared
npm run build --workspace=@collab/redis-sync

echo ""
echo "🚀 启动服务..."
echo "   后端服务: http://localhost:3001"
echo "   前端页面: http://localhost:5173"
echo ""
echo "📝 使用方式:"
echo "   用户1: http://localhost:5173/?userName=张三"
echo "   用户2: http://localhost:5173/?userName=李四&userId=user2"
echo ""

npm run dev:all
