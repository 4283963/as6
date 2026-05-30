import express from 'express';
import http from 'http';
import cors from 'cors';
import { StateSynchronizer } from '@collab/redis-sync';
import { DocumentManager } from './docManager';
import { CollaborationWebSocketServer } from './webSocketServer';
import { DEFAULT_CONFIG } from './config';

export function createHttpServer(): {
  app: express.Express;
  server: http.Server;
  docManager: DocumentManager;
  wsServer: CollaborationWebSocketServer;
} {
  const app = express();
  const server = http.createServer(app);

  app.use(cors({ origin: DEFAULT_CONFIG.corsOrigin }));
  app.use(express.json({ limit: '10mb' }));

  const stateSync = new StateSynchronizer();
  const docManager = new DocumentManager(stateSync);

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: Date.now(),
      stats: docManager.getStats()
    });
  });

  app.get('/api/docs/:docId', async (req, res) => {
    try {
      const { docId } = req.params;
      const state = await stateSync.getDocState(docId);
      res.json({
        docId: state.docId,
        content: state.content,
        version: state.version,
        operationCount: state.operations.length,
        onlineUsers: await stateSync.getOnlineUsers(docId)
      });
    } catch (error) {
      console.error('[HTTP] Get doc error:', error);
      res.status(500).json({ error: 'Failed to get document' });
    }
  });

  app.get('/api/docs/:docId/operations', async (req, res) => {
    try {
      const { docId } = req.params;
      const start = req.query.start ? parseInt(req.query.start as string, 10) : undefined;
      const end = req.query.end ? parseInt(req.query.end as string, 10) : undefined;
      
      const operations = await stateSync.getDocStore().getOperations(docId, start, end);
      res.json({
        docId,
        count: operations.length,
        operations
      });
    } catch (error) {
      console.error('[HTTP] Get operations error:', error);
      res.status(500).json({ error: 'Failed to get operations' });
    }
  });

  app.get('/api/docs/:docId/users', async (req, res) => {
    try {
      const { docId } = req.params;
      const users = await stateSync.getOnlineUsers(docId);
      res.json({
        docId,
        count: users.length,
        users
      });
    } catch (error) {
      console.error('[HTTP] Get users error:', error);
      res.status(500).json({ error: 'Failed to get online users' });
    }
  });

  app.delete('/api/docs/:docId', async (req, res) => {
    try {
      const { docId } = req.params;
      await stateSync.getDocStore().clearDoc(docId);
      res.json({ status: 'ok', message: `Document ${docId} cleared` });
    } catch (error) {
      console.error('[HTTP] Clear doc error:', error);
      res.status(500).json({ error: 'Failed to clear document' });
    }
  });

  app.get('/api/stats', (_req, res) => {
    res.json(docManager.getStats());
  });

  const wsServer = new CollaborationWebSocketServer(server, docManager);

  return { app, server, docManager, wsServer };
}
