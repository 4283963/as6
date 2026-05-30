import type WebSocket from 'ws';
import type { CollabMessage, CursorPosition, OnlineUser } from '@collab/shared';

export interface ClientConnection {
  id: string;
  userId: string;
  userName: string;
  color: string;
  docId: string;
  socket: WebSocket;
  joinedAt: number;
  lastActiveAt: number;
  isAlive: boolean;
}

export interface DocSession {
  docId: string;
  clients: Map<string, ClientConnection>;
  version: number;
  createdAt: number;
  lastModifiedAt: number;
}

export type MessageHandler = (
  connection: ClientConnection,
  message: CollabMessage
) => Promise<void> | void;

export interface HandlerContext {
  docSessions: Map<string, DocSession>;
  broadcast: (docId: string, message: CollabMessage, excludeClientId?: string) => void;
  sendToClient: (clientId: string, message: CollabMessage) => void;
}
