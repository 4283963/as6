# 多人协作冲突检测系统

腾讯文档风格的多人实时协作编辑系统，基于 Operational Transformation (OT) 算法实现冲突检测和解决。

## 系统架构

```
┌──────────────────────────────────────────────────────────────────┐
│                        前端 (Vue 3 + Quill)                       │
│  ┌─────────────┐   ┌─────────────┐   ┌─────────────────────────┐ │
│  │ 富文本编辑器 │   │ WebSocket  │   │ 协作客户端              │ │
│  │ (Quill)     │──►│ 客户端     │──►│ (CollaborationClient)   │ │
│  └─────────────┘   └─────────────┘   └─────────────────────────┘ │
│         │                              ▲                         │
│         ▼                              │                         │
│  ┌─────────────┐   ┌─────────────┐   ┌─────────────────────────┐ │
│  │ 操作生成器  │   │ 光标同步器  │   │ Quill 适配器             │ │
│  └─────────────┘   └─────────────┘   └─────────────────────────┘ │
└──────────────────────────────────┬───────────────────────────────┘
                                   │
                                   │ WebSocket (ws://)
                                   ▼
┌──────────────────────────────────────────────────────────────────┐
│                     后端协同网关 (Node.js)                        │
│  ┌─────────────────┐   ┌─────────────────┐   ┌─────────────────┐ │
│  │ WebSocket 服务器│   │ 文档管理器      │   │ 消息处理器      │ │
│  │ (ws)            │──►│ (DocManager)    │──►│ (MessageHandler)│ │
│  └─────────────────┘   └─────────────────┘   └─────────────────┘ │
│         │                                                            │
│         ▼                                                            │
└──────────────────────────────────┬───────────────────────────────┘
                                   │
                                   │ Redis 协议
                                   ▼
┌──────────────────────────────────────────────────────────────────┐
│                    Redis 状态同步器                               │
│  ┌─────────────────┐   ┌─────────────────┐   ┌─────────────────┐ │
│  │ 文档存储        │   │ 发布/订阅        │   │ 操作队列        │ │
│  │ (DocStore)      │   │ (PubSubManager) │   │ (OpQueue)       │ │
│  └─────────────────┘   └─────────────────┘   └─────────────────┘ │
│         │                      │                      │          │
│         ▼                      ▼                      ▼          │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │               状态同步器 (StateSynchronizer)              │   │
│  │  - OT 操作转换                                            │   │
│  │  - 冲突检测与解决                                          │   │
│  │  - 分布式锁                                              │   │
│  │  - 光标位置计算                                           │   │
│  └──────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────┘
```

## 核心模块

### 1. `@collab/shared` - 共享核心库

- **OT 算法** (`ot.ts`):
  - `transformPosition()` - 位置转换
  - `transformOp()` - 操作转换（insert/delete/retain）
  - `transformOperation()` - 批量操作转换
  - `applyOperations()` - 应用操作到文本
  - `detectConflict()` - 冲突检测
  - `resolveConflict()` - 冲突解决
  - `normalizeOps()` - 操作规范化

- **光标管理** (`cursor.ts`):
  - `transformCursor()` - 光标位置转换
  - `transformCursors()` - 批量光标转换
  - `generateUserColor()` - 用户颜色生成

### 2. `@collab/redis-sync` - Redis 状态同步器

- **文档存储** (`docStore.ts`):
  - 文档内容持久化
  - 操作历史记录
  - 光标状态存储
  - 在线用户管理
  - 分布式锁

- **发布订阅** (`pubSub.ts`):
  - 文档级频道订阅
  - 全局消息广播
  - 多节点消息同步

- **操作队列** (`opQueue.ts`):
  - 操作排队处理
  - 失败重试机制
  - 批量处理优化

- **状态同步** (`stateSync.ts`):
  - 操作合并与转换
  - 冲突检测与解决
  - 光标位置同步更新
  - 用户加入/离开处理

### 3. `@collab/server` - 后端协同网关

- **WebSocket 服务器** (`webSocketServer.ts`):
  - 客户端连接管理
  - 心跳检测
  - 消息路由
  - 自动重连

- **文档管理器** (`docManager.ts`):
  - 文档会话管理
  - 客户端连接池
  - 操作广播
  - 状态统计

- **消息处理器** (`messageHandlers.ts`):
  - `handleJoin()` - 用户加入处理
  - `handleOperation()` - 操作处理与 OT 转换
  - `handleCursor()` - 光标同步
  - `handleLeave()` - 用户离开处理

### 4. `@collab/client` - 前端协作客户端

- **协作客户端** (`collab/collabClient.ts`):
  - WebSocket 连接管理
  - 操作队列与确认
  - 本地操作暂存
  - 远程操作转换
  - 自动重连与重试

- **Quill 适配器** (`collab/quillAdapter.ts`):
  - Quill Delta ↔ OT 操作转换
  - 远程操作应用
  - 远程光标显示
  - 本地选区恢复

- **主组件** (`App.vue`):
  - 富文本编辑器集成
  - 在线用户列表
  - 操作日志显示
  - 冲突提示
  - 连接状态显示

## 冲突检测与解决流程

### 场景：两个用户同时编辑同一位置

```
用户A (本地)                      用户B (远程)
   │                               │
   │  在位置10插入"Hello"           │  在位置10插入"World"
   │                               │
   ▼                               ▼
操作A: {type:'insert', pos:10, text:'Hello'}
操作B: {type:'insert', pos:10, text:'World'}
   │                               │
   └───────────────┬───────────────┘
                   │
                   ▼
            服务器接收
                   │
                   ▼
            版本检查
  操作A版本=0, 当前版本=0 → 直接应用
  操作B版本=0, 当前版本=1 → 需要转换
                   │
                   ▼
         transformOp(操作B, 操作A)
  操作B转换为: {type:'insert', pos:15, text:'World'}
                   │
                   ▼
  最终文本: "...HelloWorld..." (位置10-14: Hello, 15-19: World)
                   │
     ┌─────────────┴─────────────┐
     ▼                           ▼
广播给所有用户               广播给所有用户
  (操作A)                      (转换后的操作B)
```

## 快速开始

### 前置要求

- Node.js >= 18
- Redis >= 6
- npm 或 yarn

### 安装依赖

```bash
npm install
```

### 启动 Redis

```bash
# 使用 Docker
docker run -d -p 6379:6379 redis:6-alpine

# 或本地启动
redis-server
```

### 构建共享库

```bash
npm run build --workspace=@collab/shared
npm run build --workspace=@collab/redis-sync
```

### 启动开发服务器

```bash
# 启动后端 (端口 3001)
npm run dev:server

# 启动前端 (端口 5173) - 另开一个终端
npm run dev:client

# 或同时启动前后端
npm run dev:all
```

### 访问应用

打开浏览器访问:
- 用户1: http://localhost:5173/?userName=张三
- 用户2: http://localhost:5173/?userName=李四&userId=user2

在两个窗口中同时输入文字，即可看到实时协作效果！

## API 接口

### HTTP 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/health` | 健康检查 |
| GET | `/api/docs/:docId` | 获取文档信息 |
| GET | `/api/docs/:docId/operations` | 获取操作历史 |
| GET | `/api/docs/:docId/users` | 获取在线用户 |
| GET | `/api/stats` | 获取系统统计 |
| DELETE | `/api/docs/:docId` | 清空文档数据 |

### WebSocket 消息协议

#### 客户端 → 服务器

```typescript
// 加入文档
{
  type: 'join',
  docId: 'demo-doc',
  userId: 'user1',
  timestamp: 1234567890,
  payload: { userName: '张三', color: '#FF6B6B' }
}

// 发送操作
{
  type: 'operation',
  docId: 'demo-doc',
  userId: 'user1',
  timestamp: 1234567890,
  payload: {
    id: 'op-uuid',
    version: 5,
    ops: [
      { type: 'insert', position: 10, text: 'Hello' }
    ]
  }
}

// 更新光标
{
  type: 'cursor',
  docId: 'demo-doc',
  userId: 'user1',
  timestamp: 1234567890,
  payload: {
    userId: 'user1',
    userName: '张三',
    color: '#FF6B6B',
    index: 15,
    length: 0
  }
}
```

#### 服务器 → 客户端

```typescript
// 同步初始状态
{
  type: 'sync',
  docId: 'demo-doc',
  userId: 'server',
  payload: {
    content: '文档内容...',
    version: 10,
    operations: [...],
    cursors: [...],
    onlineUsers: [...]
  }
}

// 操作确认
{
  type: 'ack',
  docId: 'demo-doc',
  userId: 'server',
  payload: {
    version: 11,
    operationId: 'op-uuid'
  }
}
```

## OT 算法原理

### 核心概念

1. **操作 (Operation)**: 描述对文档的一次修改
   - `insert(position, text)`: 在指定位置插入文本
   - `delete(position, length)`: 删除指定位置的文本
   - `retain(position, length)`: 保留指定位置的文本（用于属性修改）

2. **版本向量 (Version)**: 每个操作都基于某个版本，确保操作的顺序性

3. **操作转换 (Operation Transformation)**:
   - 当两个并发操作基于同一版本时，需要转换其中一个
   - 转换函数: `transform(op1, op2) → op1'`
   - 保证: `apply(apply(doc, op1), transform(op2, op1))` == `apply(apply(doc, op2), transform(op1, op2))`

### 转换规则

| 操作类型 | 相对于 insert | 相对于 delete |
|---------|--------------|---------------|
| **insert** | 位置后移（如果在插入点之后或相同位置） | 位置前移（如果在删除区域之后）；夹在删除区域中则移到删除起点 |
| **delete** | 位置后移（如果插入在删除区域之前或中间） | 重叠部分抵消，非重叠部分保留 |
| **retain** | 位置相应调整 | 位置相应调整 |

## 项目结构

```
as6/
├── packages/
│   ├── shared/                    # 共享核心库
│   │   ├── src/
│   │   │   ├── types.ts           # 类型定义
│   │   │   ├── ot.ts              # OT 算法实现
│   │   │   ├── cursor.ts          # 光标管理
│   │   │   └── index.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── redis-sync/                # Redis 状态同步器
│   │   ├── src/
│   │   │   ├── config.ts
│   │   │   ├── connection.ts      # Redis 连接
│   │   │   ├── docStore.ts        # 文档存储
│   │   │   ├── pubSub.ts          # 发布订阅
│   │   │   ├── opQueue.ts         # 操作队列
│   │   │   ├── stateSync.ts       # 状态同步核心
│   │   │   └── index.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── server/                    # 后端协同网关
│   │   ├── src/
│   │   │   ├── config.ts
│   │   │   ├── types.ts
│   │   │   ├── httpServer.ts      # HTTP + WebSocket 服务器
│   │   │   ├── webSocketServer.ts # WebSocket 处理
│   │   │   ├── docManager.ts      # 文档管理器
│   │   │   ├── messageHandlers.ts # 消息处理器
│   │   │   └── index.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   └── client/                    # 前端 Vue 应用
│       ├── src/
│       │   ├── collab/
│       │   │   ├── collabClient.ts    # 协作客户端
│       │   │   └── quillAdapter.ts    # Quill 适配器
│       │   ├── App.vue
│       │   ├── main.ts
│       │   ├── style.css
│       │   └── vite-env.d.ts
│       ├── index.html
│       ├── package.json
│       ├── vite.config.ts
│       └── tsconfig.json
├── package.json
├── tsconfig.base.json
└── README.md
```

## 技术栈

| 层级 | 技术 | 说明 |
|------|------|------|
| 前端 | Vue 3 | 渐进式 JavaScript 框架 |
|  | Quill | 富文本编辑器 |
|  | Vite | 下一代前端构建工具 |
|  | TypeScript | 类型安全 |
| 后端 | Node.js | JavaScript 运行时 |
|  | Express | Web 框架 |
|  | ws | WebSocket 库 |
|  | ioredis | Redis 客户端 |
| 数据层 | Redis | 内存数据库，用于状态同步和 Pub/Sub |
| 算法 | OT | Operational Transformation 操作转换 |

## 特性

- ✅ **实时协作**: 多人同时编辑，毫秒级同步
- ✅ **冲突检测**: 自动检测并解决编辑冲突
- ✅ **操作转换**: 基于 OT 算法保证最终一致性
- ✅ **光标同步**: 实时显示其他用户的光标位置
- ✅ **操作历史**: 完整的操作日志记录
- ✅ **自动重连**: 网络中断后自动恢复连接
- ✅ **分布式**: 支持多节点部署，Redis 同步状态
- ✅ **离线队列**: 操作排队，确保不丢失
- ✅ **用户管理**: 在线用户列表，用户颜色标识
- ✅ **类型安全**: 全链路 TypeScript

## 测试

构建并编译 TypeScript:

```bash
# 构建所有包
npm run build

# 或单独构建
npm run build --workspace=@collab/shared
npm run build --workspace=@collab/redis-sync
npm run build --workspace=@collab/server
```

## 扩展建议

1. **CRDT 支持**: 除了 OT，可增加 CRDT (Conflict-free Replicated Data Type) 算法支持
2. **离线编辑**: 支持离线编辑，联网后自动同步
3. **版本回溯**: 支持查看历史版本和回滚
4. **评论系统**: 增加文档评论和批注功能
5. **权限控制**: 细粒度的文档访问权限
6. **加密传输**: WebSocket wss 加密，内容加密存储
7. **性能优化**: 操作批量合并，增量同步
8. **监控告警**: 系统运行状态监控，异常告警

## License

MIT
