import type {
  Operation,
  CursorPosition,
  CollabMessage,
  OnlineUser,
  DocState
} from '@collab/shared';
import { transformOperation, applyOperations, transformCursors } from '@collab/shared';
import { v4 as uuidv4 } from 'uuid';
import { DocStore } from './docStore';
import { PubSubManager } from './pubSub';
import { OperationQueue } from './opQueue';
import { RedisConnection, getRedisConnection } from './connection';

export class StateSynchronizer {
  private connection: RedisConnection;
  private docStore: DocStore;
  private pubSub: PubSubManager;
  private opQueue: OperationQueue;
  private nodeId: string;

  constructor(connection?: RedisConnection) {
    this.nodeId = uuidv4();
    this.connection = connection || getRedisConnection();
    this.docStore = new DocStore(this.connection.getClient());
    this.pubSub = new PubSubManager(
      this.connection.getClient(),
      this.connection.getSubscriber()
    );
    this.opQueue = new OperationQueue(this.connection.getClient());
  }

  getNodeId(): string {
    return this.nodeId;
  }

  getDocStore(): DocStore {
    return this.docStore;
  }

  getPubSub(): PubSubManager {
    return this.pubSub;
  }

  getOpQueue(): OperationQueue {
    return this.opQueue;
  }

  async getDocState(docId: string): Promise<DocState> {
    const [content, version, operations, cursors, users] = await Promise.all([
      this.docStore.getDocContent(docId),
      this.docStore.getDocVersion(docId),
      this.docStore.getOperations(docId),
      this.docStore.getAllCursors(docId),
      this.docStore.getOnlineUsers(docId)
    ]);

    const cursorMap = new Map<string, CursorPosition>();
    cursors.forEach(c => cursorMap.set(c.userId, c));

    return {
      docId,
      content,
      version,
      operations,
      cursors: cursorMap
    };
  }

  async processOperation(
    docId: string,
    incomingOp: Operation
  ): Promise<{ operation: Operation; conflict: boolean }> {
    try {
      if (!incomingOp || !Array.isArray(incomingOp.ops)) {
        throw new Error('Invalid operation: ops must be an array');
      }

      if (incomingOp.ops.length === 0) {
        console.warn('[StateSync] Empty operation received for doc', docId);
        return { operation: incomingOp, conflict: false };
      }

      for (const op of incomingOp.ops) {
        if (!op || typeof op !== 'object') {
          throw new Error('Invalid op: must be an object');
        }
        if (typeof op.type !== 'string') {
          throw new Error('Invalid op: type must be a string');
        }
        if (typeof op.position !== 'number' || isNaN(op.position) || op.position < 0) {
          throw new Error('Invalid op: position must be a non-negative number');
        }
        if (op.type === 'insert' && typeof op.text !== 'string') {
          throw new Error('Invalid insert op: text must be a string');
        }
        if ((op.type === 'delete' || op.type === 'retain') && 
            (typeof op.length !== 'number' || isNaN(op.length) || op.length <= 0)) {
          throw new Error(`Invalid ${op.type} op: length must be a positive number`);
        }
      }

      const lockId = uuidv4();
      let lockAcquired = false;
      
      try {
        lockAcquired = await this.docStore.lockDoc(docId, lockId, 10000);
      } catch (lockErr) {
        console.error('[StateSync] Failed to acquire lock for doc', docId, ':', lockErr);
        await this.opQueue.enqueue(docId, incomingOp);
        return { operation: incomingOp, conflict: false };
      }

      if (!lockAcquired) {
        try {
          await this.opQueue.enqueue(docId, incomingOp);
        } catch (queueErr) {
          console.error('[StateSync] Failed to enqueue operation for doc', docId, ':', queueErr);
        }
        return { operation: incomingOp, conflict: false };
      }

      try {
        return await this.applyOperationWithLock(docId, incomingOp);
      } catch (applyErr) {
        console.error('[StateSync] Failed to apply operation for doc', docId, ':', applyErr);
        try {
          await this.opQueue.enqueue(docId, incomingOp);
        } catch (queueErr) {
          console.error('[StateSync] Failed to enqueue after apply error for doc', docId, ':', queueErr);
        }
        throw applyErr;
      } finally {
        if (lockAcquired) {
          try {
            await this.docStore.unlockDoc(docId, lockId);
          } catch (unlockErr) {
            console.error('[StateSync] Failed to unlock doc', docId, ':', unlockErr);
          }
        }
      }
    } catch (error) {
      console.error('[StateSync] Error in processOperation for doc', docId, ':', error);
      throw error;
    }
  }

  private async applyOperationWithLock(
    docId: string,
    incomingOp: Operation
  ): Promise<{ operation: Operation; conflict: boolean }> {
    try {
      let currentContent: string;
      let currentVersion: number;
      
      try {
        [currentContent, currentVersion] = await Promise.all([
          this.docStore.getDocContent(docId),
          this.docStore.getDocVersion(docId)
        ]);
      } catch (err) {
        console.error('[StateSync] Failed to get doc state for', docId, ':', err);
        throw new Error('Failed to retrieve document state');
      }

      if (typeof currentVersion !== 'number' || isNaN(currentVersion) || currentVersion < 0) {
        console.warn('[StateSync] Invalid version for doc', docId, ', resetting to 0');
        currentVersion = 0;
        try {
          await this.docStore.setDocVersion(docId, 0);
        } catch (err) {
          console.error('[StateSync] Failed to reset version for doc', docId, ':', err);
        }
      }

      if (typeof currentContent !== 'string') {
        currentContent = '';
      }

      let conflict = false;
      let transformedOps = incomingOp.ops;

      if (typeof incomingOp.version === 'number' && incomingOp.version >= 0 && incomingOp.version < currentVersion) {
        let concurrentOps: Operation[] = [];
        try {
          concurrentOps = await this.docStore.getOperations(
            docId,
            incomingOp.version,
            currentVersion - 1
          );
        } catch (err) {
          console.error('[StateSync] Failed to get concurrent ops for doc', docId, ':', err);
        }

        if (concurrentOps.length > 0) {
          try {
            const allConcurrentOps = concurrentOps.flatMap(op => {
              if (op && Array.isArray(op.ops)) {
                return op.ops;
              }
              return [];
            });
            
            if (allConcurrentOps.length > 0) {
              try {
                transformedOps = transformOperation(incomingOp.ops, allConcurrentOps);
                conflict = true;
              } catch (transformErr) {
                console.error('[StateSync] Failed to transform operation for doc', docId, ':', transformErr);
                transformedOps = incomingOp.ops;
              }
            }
          } catch (err) {
            console.error('[StateSync] Error processing concurrent ops for doc', docId, ':', err);
          }
        }
      }

      let newContent: string;
      try {
        newContent = applyOperations(currentContent, transformedOps);
      } catch (applyErr) {
        console.error('[StateSync] Failed to apply operations for doc', docId, ':', applyErr);
        newContent = currentContent;
      }

      let newVersion: number;
      try {
        newVersion = await this.docStore.incrementDocVersion(docId);
      } catch (err) {
        console.error('[StateSync] Failed to increment version for doc', docId, ':', err);
        newVersion = currentVersion + 1;
      }

      const finalOperation: Operation = {
        ...incomingOp,
        ops: transformedOps,
        version: newVersion
      };

      try {
        await Promise.all([
          this.docStore.setDocContent(docId, newContent),
          this.docStore.appendOperation(docId, finalOperation)
        ]);
      } catch (err) {
        console.error('[StateSync] Failed to save doc state for', docId, ':', err);
      }

      try {
        const currentCursors = await this.docStore.getAllCursors(docId);
        const cursorMap = new Map<string, CursorPosition>();
        
        for (const c of currentCursors) {
          if (c && c.userId && typeof c.index === 'number' && typeof c.length === 'number') {
            cursorMap.set(c.userId, c);
          }
        }
        
        let transformedCursors: Map<string, CursorPosition>;
        try {
          transformedCursors = transformCursors(
            cursorMap,
            transformedOps,
            incomingOp.userId
          );
        } catch (transformErr) {
          console.error('[StateSync] Failed to transform cursors for doc', docId, ':', transformErr);
          transformedCursors = cursorMap;
        }

        for (const [userId, cursor] of transformedCursors) {
          if (userId !== incomingOp.userId && cursor) {
            try {
              await this.docStore.setCursor(docId, cursor);
            } catch (err) {
              console.error('[StateSync] Failed to update cursor for user', userId, ':', err);
            }
          }
        }
      } catch (err) {
        console.error('[StateSync] Error processing cursors for doc', docId, ':', err);
      }

      try {
        await this.processQueuedOperations(docId);
      } catch (err) {
        console.error('[StateSync] Error processing queued ops for doc', docId, ':', err);
      }

      return { operation: finalOperation, conflict };
    } catch (error) {
      console.error('[StateSync] Unexpected error in applyOperationWithLock for doc', docId, ':', error);
      throw error;
    }
  }

  private async processQueuedOperations(docId: string): Promise<void> {
    const result = await this.opQueue.processQueue(
      docId,
      async (operation: Operation) => {
        try {
          await this.applyOperationWithLock(docId, operation);
          return true;
        } catch {
          return false;
        }
      }
    );

    if (result.failed > 0) {
      console.warn(`[StateSync] ${result.failed} operations failed in queue for doc ${docId}`);
    }
  }

  async updateCursor(
    docId: string,
    cursor: CursorPosition
  ): Promise<CursorPosition> {
    try {
      if (!cursor || typeof cursor.userId !== 'string') {
        throw new Error('Invalid cursor data: userId is required');
      }

      let content = '';
      try {
        content = await this.docStore.getDocContent(docId);
      } catch (err) {
        console.error('[StateSync] Failed to get doc content for cursor update:', err);
        content = '';
      }
      
      const contentLength = typeof content === 'string' ? content.length : 0;

      let index = 0;
      let length = 0;

      if (typeof cursor.index === 'number' && !isNaN(cursor.index)) {
        index = Math.max(0, Math.min(cursor.index, contentLength));
      }
      
      if (typeof cursor.length === 'number' && !isNaN(cursor.length)) {
        length = Math.max(0, Math.min(cursor.length, contentLength - index));
      }

      const clampedCursor: CursorPosition = {
        ...cursor,
        index,
        length
      };

      try {
        await this.docStore.setCursor(docId, clampedCursor);
      } catch (err) {
        console.error('[StateSync] Failed to save cursor for doc', docId, ':', err);
      }
      
      return clampedCursor;
    } catch (error) {
      console.error('[StateSync] Error in updateCursor for doc', docId, ':', error);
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
        throw new Error('Invalid user data: userId and userName are required');
      }

      try {
        await this.docStore.addUser(docId, user);
      } catch (err) {
        console.error('[StateSync] Failed to add user to doc', docId, ':', err);
      }

      let content = '';
      let version = 0;
      let operations: Operation[] = [];
      let cursors: CursorPosition[] = [];
      let onlineUsers: OnlineUser[] = [];

      try {
        const results = await Promise.all([
          this.docStore.getDocContent(docId).catch(err => {
            console.error('[StateSync] Failed to get content:', err);
            return '';
          }),
          this.docStore.getDocVersion(docId).catch(err => {
            console.error('[StateSync] Failed to get version:', err);
            return 0;
          }),
          this.docStore.getOperations(docId).catch(err => {
            console.error('[StateSync] Failed to get operations:', err);
            return [];
          }),
          this.docStore.getAllCursors(docId).catch(err => {
            console.error('[StateSync] Failed to get cursors:', err);
            return [];
          }),
          this.docStore.getOnlineUsers(docId).catch(err => {
            console.error('[StateSync] Failed to get online users:', err);
            return [];
          })
        ]);

        content = typeof results[0] === 'string' ? results[0] : '';
        version = typeof results[1] === 'number' ? results[1] : 0;
        operations = Array.isArray(results[2]) ? results[2] : [];
        cursors = Array.isArray(results[3]) ? results[3] : [];
        onlineUsers = Array.isArray(results[4]) ? results[4] : [];
      } catch (err) {
        console.error('[StateSync] Failed to get sync data for doc', docId, ':', err);
      }

      return { content, version, operations, cursors, onlineUsers };
    } catch (error) {
      console.error('[StateSync] Error in userJoin for doc', docId, ':', error);
      throw error;
    }
  }

  async userLeave(docId: string, userId: string): Promise<void> {
    try {
      if (!userId || !docId) {
        console.warn('[StateSync] userLeave called with invalid parameters');
        return;
      }
      
      try {
        await this.docStore.removeUser(docId, userId);
      } catch (err) {
        console.error('[StateSync] Failed to remove user from doc', docId, ':', err);
      }
    } catch (error) {
      console.error('[StateSync] Error in userLeave for doc', docId, ':', error);
    }
  }

  async broadcast(
    docId: string,
    message: CollabMessage,
    includeSelf: boolean = false
  ): Promise<number> {
    if (!includeSelf) {
      message = { ...message, timestamp: Date.now() };
    }
    return this.pubSub.publishToDoc(docId, message);
  }

  async subscribeToDoc(
    docId: string,
    handler: (message: CollabMessage) => void | Promise<void>
  ): Promise<void> {
    await this.pubSub.subscribeToDoc(docId, handler);
  }

  async unsubscribeFromDoc(
    docId: string,
    handler?: (message: CollabMessage) => void | Promise<void>
  ): Promise<void> {
    await this.pubSub.unsubscribeFromDoc(docId, handler);
  }

  async getOnlineUsers(docId: string): Promise<OnlineUser[]> {
    return this.docStore.getOnlineUsers(docId);
  }

  async disconnect(): Promise<void> {
    await this.pubSub.disconnect();
    await this.connection.disconnect();
  }
}
