import { createHttpServer } from './httpServer';
import { DEFAULT_CONFIG } from './config';

const { server } = createHttpServer();

server.listen(DEFAULT_CONFIG.port, DEFAULT_CONFIG.host, () => {
  console.log(`
╔══════════════════════════════════════════════════════════════╗
║              协作文档后端网关已启动                            ║
╠══════════════════════════════════════════════════════════════╣
║  HTTP 服务:    http://${DEFAULT_CONFIG.host}:${DEFAULT_CONFIG.port}         ║
║  WebSocket:    ws://${DEFAULT_CONFIG.host}:${DEFAULT_CONFIG.port}/ws         ║
║  健康检查:     http://${DEFAULT_CONFIG.host}:${DEFAULT_CONFIG.port}/health    ║
╚══════════════════════════════════════════════════════════════╝
  `);
});

process.on('SIGINT', () => {
  console.log('\n[Server] Shutting down...');
  server.close(() => {
    console.log('[Server] Server closed');
    process.exit(0);
  });
});

process.on('SIGTERM', () => {
  console.log('\n[Server] Shutting down...');
  server.close(() => {
    console.log('[Server] Server closed');
    process.exit(0);
  });
});
