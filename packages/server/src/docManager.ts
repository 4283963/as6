import type { Operation, CursorPosition, OnlineUser } from '@collab/shared';
import { StateSynchronizer } from '@collab/redis-sync';
import type { DocSession, ClientConnection } from './types';

export class DocumentManager {
  private sessions: Map<string, DocSession> = new Map();
  private stateSync: StateSynchronizer;

  constructor(stateSync: StateSynchronizer) {
    this.stateSync = stateSync;
  }

  getSession(docId: string): DocSession | undefined {
    return this.sessions.get(docId);
  }

  getOrCreateSession(docId: string): DocSession {
    let session = this.sessions.get(docId);
    if (!session) {
      session = {
        docId,
        clients: new Map(),
        version: 0,
        createdAt: Date.now(),
        lastModifiedAt: Date.now()
      };
      this.sessions.set(docId, session);
    }
    return session;
  }

  addClient(connection: ClientConnection): DocSession {
    const session = this.getOrCreateSession(connection.docId);
    session.clients.set(connection.id, connection);
    return session;
  }

  removeClient(docId: string, clientId: string): void {
    const session = this.sessions.get(docId);
    if (session) {
      session.clients.delete(clientId);
      if (session.clients.size === 0) {
        this.sessions.delete(docId);
      }
    }
  }

  getClient(docId: string, clientId: string): ClientConnection | undefined {
    return this.sessions.get(docId)?.clients.get(clientId);
  }

  getClients(docId: string): ClientConnection[] {
    const session = this.sessions.get(docId);
    return session ? Array.from(session.clients.values()) : [];
  }

  getOnlineUsers(docId: string): OnlineUser[] {
    return this.getClients(docId).map(client => ({
      userId: client.userId,
      userName: client.userName,
      color: client.color
    }));
  }

  async processOperation(
    docId: string,
    operation: Operation
  ): Promise<{ operation: Operation; conflict: boolean }> {
    try {
      if (!operation || !operation.ops || !Array.isArray(operation.ops)) {
        throw new Error('Invalid operation data');
      }

      const result = await this.stateSync.processOperation(docId, operation);
      
      const session = this.sessions.get(docId);
      if (session) {
        session.version = result.operation.version;
        session.lastModifiedAt = Date.now();
      }

      return result;
    } catch (error) {
      console.error('[DocManager] Error processing operation for doc', docId, ':', error);
      throw error;
    }
  }

  async updateCursor(
    docId: string,
    cursor: CursorPosition
  ): Promise<CursorPosition> {
    try {
      if (!cursor || typeof cursor.index !== 'number' || typeof cursor.length !== 'number') {
        throw new Error('Invalid cursor data');
      }
      return this.stateSync.updateCursor(docId, cursor);
    } catch (error) {
      console.error('[DocManager] Error updating cursor for doc', docId, ':', error);
      throw error;
    }
  }

  async userJoin(
    docId: string,
    user: OnlineUser
  ): Promise<{
    content: string;
    version: number;
    operations: Operation[];
    cursors: CursorPosition[];
    onlineUsers: OnlineUser[];
  }> {
    try {
      if (!user || !user.userId || !user.userName) {
        throw new Error('Invalid user data');
      }
      const syncData = await this.stateSync.userJoin(docId, user);
      this.getOrCreateSession(docId);
      return syncData;
    } catch (error) {
      console.error('[DocManager] Error in userJoin for doc', docId, ':', error);
      throw error;
    }
  }

  async userLeave(docId: string, userId: string): Promise<void> {
    try {
      if (!userId) {
        console.warn('[DocManager] userLeave called with empty userId');
        return;
      }
      await this.stateSync.userLeave(docId, userId);
    } catch (error) {
      console.error('[DocManager] Error in userLeave for doc', docId, ':', error);
    }
  }

  broadcast(
    docId: string,
    message: unknown,
    excludeClientId?: string
  ): void {
    const session = this.sessions.get(docId);
    if (!session) return;

    const messageStr = JSON.stringify(message);

    for (const client of session.clients.values()) {
      if (client.id !== excludeClientId && client.socket.readyState === 1) {
        try {
          client.socket.send(messageStr);
        } catch (err) {
          console.error('[DocManager] Broadcast error:', err);
        }
      }
    }
  }

  sendToClient(clientId: string, docId: string, message: unknown): boolean {
    const client = this.getClient(docId, clientId);
    if (!client || client.socket.readyState !== 1) return false;

    try {
      client.socket.send(JSON.stringify(message));
      return true;
    } catch (err) {
      console.error('[DocManager] Send error:', err);
      return false;
    }
  }

  getActiveDocCount(): number {
    return this.sessions.size;
  }

  getTotalClientCount(): number {
    let count = 0;
    for (const session of this.sessions.values()) {
      count += session.clients.size;
    }
    return count;
  }

  getStats(): {
    activeDocs: number;
    totalClients: number;
    docs: Array<{
      docId: string;
      clientCount: number;
      version: number;
      clients: OnlineUser[];
    }>;
  } {
    const docs = [];
    for (const [docId, session] of this.sessions) {
      docs.push({
        docId,
        clientCount: session.clients.size,
        version: session.version,
        clients: Array.from(session.clients.values()).map(c => ({
          userId: c.userId,
          userName: c.userName,
          color: c.color
        }))
      });
    }

    return {
      activeDocs: this.sessions.size,
      totalClients: this.getTotalClientCount(),
      docs
    };
  }

  subscribeToDocChanges(
    docId: string,
    handler: (message: unknown) => void | Promise<void>
  ): Promise<void> {
    return this.stateSync.subscribeToDoc(docId, handler);
  }

  unsubscribeFromDocChanges(
    docId: string,
    handler?: (message: unknown) => void | Promise<void>
  ): Promise<void> {
    return this.stateSync.unsubscribeFromDoc(docId, handler);
  }
}
