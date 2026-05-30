import { WebSocketServer, WebSocket } from 'ws';
import { v4 as uuidv4 } from 'uuid';
import type { Server } from 'http';
import type { CollabMessage, JoinMessage } from '@collab/shared';
import { generateUserColor } from '@collab/shared';
import type { ClientConnection } from './types';
import { DocumentManager } from './docManager';
import { createMessageHandlers } from './messageHandlers';
import { ConflictDetector } from './conflictDetector';
import { DEFAULT_CONFIG } from './config';

export class CollaborationWebSocketServer {
  private wss: WebSocketServer;
  private docManager: DocumentManager;
  private conflictDetector: ConflictDetector;
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private config = DEFAULT_CONFIG;

  constructor(server: Server, docManager: DocumentManager) {
    this.wss = new WebSocketServer({
      server,
      path: '/ws',
      maxPayload: this.config.maxMessageSize
    });
    this.docManager = docManager;
    this.conflictDetector = new ConflictDetector();
    this.setupEventListeners();
    this.startHeartbeatCheck();
  }

  private setupEventListeners(): void {
    this.wss.on('connection', (socket: WebSocket, request) => {
      this.handleConnection(socket, request);
    });

    this.wss.on('error', (error: Error) => {
      console.error('[WebSocketServer] Server error:', error);
    });

    this.wss.on('listening', () => {
      console.log('[WebSocketServer] WebSocket server listening');
    });
  }

  private handleConnection(socket: WebSocket, request: any): void {
    const url = new URL(request.url, `http://${request.headers.host}`);
    const docId = url.searchParams.get('docId') || 'default';
    const userId = url.searchParams.get('userId') || uuidv4();
    const userName = url.searchParams.get('userName') || `用户${Math.floor(Math.random() * 10000)}`;
    const color = url.searchParams.get('color') || generateUserColor(userId);

    const connection: ClientConnection = {
      id: uuidv4(),
      userId,
      userName,
      color,
      docId,
      socket,
      joinedAt: Date.now(),
      lastActiveAt: Date.now(),
      isAlive: true
    };

    console.log(`[WebSocketServer] Client connected: ${connection.id} (${userName}) to doc ${docId}`);

    const handlers = createMessageHandlers(this.docManager, this.conflictDetector);

    socket.on('message', (data: Buffer) => {
      this.handleMessage(connection, data, handlers);
    });

    socket.on('pong', () => {
      connection.isAlive = true;
      connection.lastActiveAt = Date.now();
    });

    socket.on('close', (code: number, reason: Buffer) => {
      this.handleClose(connection, code, reason);
    });

    socket.on('error', (error: Error) => {
      console.error(`[WebSocketServer] Client ${connection.id} error:`, error);
    });
  }

  private async safeHandleMessage(
    handler: Promise<void>,
    connection: ClientConnection,
    messageType: string
  ): Promise<void> {
    try {
      await handler;
    } catch (error) {
      console.error(`[WebSocketServer] Error handling ${messageType} from ${connection.id}:`, error);
      if (connection.socket.readyState === 1) {
        try {
          connection.socket.send(JSON.stringify({
            type: 'error',
            message: `Failed to process ${messageType} message`,
            details: error instanceof Error ? error.message : 'Unknown error'
          }));
        } catch (sendErr) {
          console.error('[WebSocketServer] Failed to send error response:', sendErr);
        }
      }
    }
  }

  private handleMessage(
    connection: ClientConnection,
    data: Buffer,
    handlers: ReturnType<typeof createMessageHandlers>
  ): void {
    try {
      const rawMessage = data.toString();
      if (!rawMessage || rawMessage.length > this.config.maxMessageSize) {
        console.warn(`[WebSocketServer] Invalid message size from ${connection.id}`);
        if (connection.socket.readyState === 1) {
          connection.socket.send(JSON.stringify({
            type: 'error',
            message: 'Invalid message size'
          }));
        }
        return;
      }

      const message = JSON.parse(rawMessage) as CollabMessage;

      if (!message || typeof message !== 'object') {
        throw new Error('Invalid message format');
      }

      if (!message.type || typeof message.type !== 'string') {
        throw new Error('Missing or invalid message type');
      }

      if (!message.docId || typeof message.docId !== 'string') {
        throw new Error('Missing or invalid docId');
      }

      if (!message.userId || typeof message.userId !== 'string') {
        throw new Error('Missing or invalid userId');
      }
      
      switch (message.type) {
        case 'join':
          void this.safeHandleMessage(
            handlers.handleJoin(connection, message as JoinMessage),
            connection,
            'join'
          );
          break;
        case 'operation':
          void this.safeHandleMessage(
            handlers.handleOperation(connection, message as any),
            connection,
            'operation'
          );
          break;
        case 'cursor':
          void this.safeHandleMessage(
            handlers.handleCursor(connection, message as any),
            connection,
            'cursor'
          );
          break;
        case 'leave':
          void this.safeHandleMessage(
            handlers.handleLeave(connection, message),
            connection,
            'leave'
          );
          break;
        case 'lock':
        case 'unlock':
          break;
        default:
          console.warn(`[WebSocketServer] Unknown message type: ${message.type} from ${connection.id}`);
          if (connection.socket.readyState === 1) {
            connection.socket.send(JSON.stringify({
              type: 'error',
              message: `Unknown message type: ${message.type}`
            }));
          }
      }
    } catch (error) {
      console.error('[WebSocketServer] Message parse/validation error from', connection.id, ':', error);
      if (connection.socket.readyState === 1) {
        try {
          connection.socket.send(JSON.stringify({
            type: 'error',
            message: error instanceof Error ? error.message : 'Invalid message format'
          }));
        } catch (sendErr) {
          console.error('[WebSocketServer] Failed to send error response:', sendErr);
        }
      }
    }
  }

  private handleClose(
    connection: ClientConnection,
    code: number,
    reason: Buffer
  ): void {
    console.log(`[WebSocketServer] Client disconnected: ${connection.id}, code: ${code}, reason: ${reason.toString()}`);
    
    const leaveMessage: CollabMessage = {
      type: 'leave',
      docId: connection.docId,
      userId: connection.userId,
      timestamp: Date.now(),
      payload: { userId: connection.userId }
    };

    this.docManager.broadcast(connection.docId, leaveMessage);
    void this.docManager.userLeave(connection.docId, connection.userId);
    this.docManager.removeClient(connection.docId, connection.id);
  }

  private startHeartbeatCheck(): void {
    this.heartbeatInterval = setInterval(() => {
      for (const client of this.wss.clients) {
        if (client.readyState === 1) {
          try {
            client.ping();
          } catch (err) {
            console.error('[WebSocketServer] Ping error:', err);
          }
        }
      }
    }, this.config.heartbeatInterval);
  }

  getConnectedClientsCount(): number {
    return this.wss.clients.size;
  }

  close(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
    }
    this.conflictDetector.destroy();
    this.wss.close();
    console.log('[WebSocketServer] Server closed');
  }
}
