import { v4 as uuidv4 } from 'uuid';
import type {
  CollabMessage,
  JoinMessage,
  OperationMessage,
  CursorMessage,
  SyncMessage,
  AckMessage,
  Operation,
  CursorPosition,
  OnlineUser,
  Op,
  TextLock,
  LockMessage,
  UnlockMessage
} from '@collab/shared';
import type { ClientConnection } from './types';
import { DocumentManager } from './docManager';
import { ConflictDetector } from './conflictDetector';

function validateOperation(ops: unknown): ops is Op[] {
  if (!Array.isArray(ops)) return false;
  for (const op of ops) {
    if (!op || typeof op !== 'object') return false;
    if (typeof op.type !== 'string') return false;
    if (typeof op.position !== 'number' || isNaN(op.position) || op.position < 0) return false;
    
    switch (op.type) {
      case 'insert':
        if (typeof op.text !== 'string') return false;
        break;
      case 'delete':
        if (typeof op.length !== 'number' || isNaN(op.length) || op.length <= 0) return false;
        break;
      case 'retain':
        if (typeof op.length !== 'number' || isNaN(op.length) || op.length <= 0) return false;
        break;
      default:
        return false;
    }
  }
  return true;
}

function validateCursorPayload(payload: unknown): payload is { index: number; length: number } {
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as Record<string, unknown>;
  if (typeof p.index !== 'number' || isNaN(p.index) || p.index < 0) return false;
  if (typeof p.length !== 'number' || isNaN(p.length) || p.length < 0) return false;
  return true;
}

function validateJoinPayload(payload: unknown): payload is { userName: string; color: string } {
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as Record<string, unknown>;
  if (typeof p.userName !== 'string' || p.userName.trim() === '') return false;
  if (typeof p.color !== 'string' || p.color.trim() === '') return false;
  return true;
}

function normalizeOps(ops: Op[]): Op[] {
  return ops
    .filter(op => {
      if (op.type === 'insert' && op.text === '') return false;
      if (op.type === 'delete' && op.length <= 0) return false;
      if (op.type === 'retain' && op.length <= 0) return false;
      if (op.position < 0) return false;
      return true;
    })
    .map(op => ({
      ...op,
      position: Math.max(0, Math.floor(op.position))
    }));
}

export function createMessageHandlers(docManager: DocumentManager, conflictDetector: ConflictDetector) {
  async function handleJoin(
    connection: ClientConnection,
    message: JoinMessage
  ): Promise<void> {
    try {
      if (!validateJoinPayload(message.payload)) {
        console.warn(`[Handler] Invalid join payload from ${connection.id}`);
        if (connection.socket.readyState === 1) {
          try {
            connection.socket.send(JSON.stringify({
              type: 'error',
              message: 'Invalid join payload: userName and color are required'
            }));
          } catch (sendErr) {
            console.error('[Handler] Failed to send error response:', sendErr);
          }
        }
        return;
      }

      const { userName, color } = message.payload;
      
      connection.userName = userName;
      connection.color = color;
      connection.joinedAt = Date.now();
      connection.lastActiveAt = Date.now();

      docManager.addClient(connection);

      const user: OnlineUser = {
        userId: connection.userId,
        userName,
        color
      };

      let syncData;
      try {
        syncData = await docManager.userJoin(connection.docId, user);
      } catch (err) {
        console.error('[Handler] Error in userJoin:', err);
        throw new Error('Failed to join document');
      }

      const syncMessage: SyncMessage = {
        type: 'sync',
        docId: connection.docId,
        userId: 'server',
        timestamp: Date.now(),
        payload: {
          content: syncData.content,
          version: syncData.version,
          operations: syncData.operations,
          cursors: syncData.cursors,
          onlineUsers: syncData.onlineUsers
        }
      };

      if (connection.socket.readyState === 1) {
        try {
          connection.socket.send(JSON.stringify(syncMessage));
        } catch (sendErr) {
          console.error('[Handler] Failed to send sync message:', sendErr);
        }
      }

      const joinBroadcast: CollabMessage = {
        type: 'join',
        docId: connection.docId,
        userId: connection.userId,
        timestamp: Date.now(),
        payload: { user }
      };

      try {
        docManager.broadcast(connection.docId, joinBroadcast, connection.id);
      } catch (err) {
          console.error('[Handler] Failed to broadcast join:', err);
        }

      try {
        await docManager.subscribeToDocChanges(
          connection.docId,
          (message: unknown) => {
            try {
              const collabMsg = message as CollabMessage;
              if (collabMsg.userId !== connection.userId && connection.socket.readyState === 1) {
                try {
                  connection.socket.send(JSON.stringify(collabMsg));
                } catch (sendErr) {
                  console.error('[Handler] Failed to forward doc change:', sendErr);
                }
              }
            } catch (err) {
              console.error('[Handler] Error in doc change handler:', err);
            }
          }
        );
      } catch (err) {
        console.error('[Handler] Failed to subscribe to doc changes:', err);
      }
    } catch (error) {
      console.error('[Handler] Unexpected error in handleJoin:', error);
      throw error;
    }
  }

  async function handleOperation(
    connection: ClientConnection,
    message: OperationMessage
  ): Promise<void> {
    try {
      connection.lastActiveAt = Date.now();

      const payload = message.payload;
      
      if (!payload || typeof payload !== 'object') {
        console.warn(`[Handler] Invalid operation payload from ${connection.id}`);
        if (connection.socket.readyState === 1) {
          try {
            connection.socket.send(JSON.stringify({
              type: 'error',
              message: 'Invalid operation payload'
            }));
          } catch (sendErr) {
            console.error('[Handler] Failed to send error response:', sendErr);
          }
        }
        return;
      }

      const version = typeof payload.version !== 'undefined' ? payload.version : 0;
      if (typeof version !== 'number' || isNaN(version) || version < 0) {
        console.warn(`[Handler] Invalid operation version from ${connection.id}: ${version}`);
        if (connection.socket.readyState === 1) {
          try {
            connection.socket.send(JSON.stringify({
              type: 'error',
              message: 'Invalid operation version'
            }));
          } catch (sendErr) {
            console.error('[Handler] Failed to send error response:', sendErr);
          }
        }
        return;
      }

      if (!validateOperation(payload.ops)) {
        console.warn(`[Handler] Invalid ops array from ${connection.id}`);
        if (connection.socket.readyState === 1) {
          try {
            connection.socket.send(JSON.stringify({
              type: 'error',
              message: 'Invalid operation: ops array is required and must be valid'
            }));
          } catch (sendErr) {
            console.error('[Handler] Failed to send error response:', sendErr);
          }
        }
        return;
      }

      const normalizedOps = normalizeOps(payload.ops);
      
      if (normalizedOps.length === 0) {
        console.warn(`[Handler] No valid ops after normalization from ${connection.id}`);
        return;
      }

      const incomingOp: Operation = {
        id: payload.id || uuidv4(),
        docId: connection.docId,
        userId: connection.userId,
        version: version,
        timestamp: Date.now(),
        ops: normalizedOps
      };

      let result;
      try {
        result = await docManager.processOperation(
          connection.docId,
          incomingOp
        );
      } catch (err) {
        console.error('[Handler] Error processing operation:', err);
        if (connection.socket.readyState === 1) {
          connection.socket.send(JSON.stringify({
            type: 'error',
            message: 'Failed to process operation'
          }));
        }
        return;
      }

      const { operation: transformedOp } = result;

      const ackMessage: AckMessage = {
        type: 'ack',
        docId: connection.docId,
        userId: 'server',
        timestamp: Date.now(),
        payload: {
          version: transformedOp.version,
          operationId: incomingOp.id
        }
      };

      if (connection.socket.readyState === 1) {
        try {
          connection.socket.send(JSON.stringify(ackMessage));
        } catch (sendErr) {
          console.error('[Handler] Failed to send ack:', sendErr);
        }
      }

      const broadcastMessage: OperationMessage = {
        type: 'operation',
        docId: connection.docId,
        userId: connection.userId,
        timestamp: Date.now(),
        payload: transformedOp
      };

      try {
        docManager.broadcast(connection.docId, broadcastMessage, connection.id);
      } catch (err) {
          console.error('[Handler] Failed to broadcast operation:', err);
        }

      try {
        conflictDetector.recordOperation(connection.docId, connection.userId, normalizedOps);
        const lock = conflictDetector.detectConflict(connection.docId);

        if (lock) {
          console.log(`[Handler] Conflict detected in doc ${connection.docId}, locking region ${lock.start}-${lock.end} for ${lock.unlockAt - lock.lockedAt}ms`);

          const lockMessage: LockMessage = {
            type: 'lock',
            docId: connection.docId,
            userId: 'server',
            timestamp: Date.now(),
            payload: lock
          };

          try {
            docManager.broadcast(connection.docId, lockMessage);
          } catch (broadcastErr) {
            console.error('[Handler] Failed to broadcast lock:', broadcastErr);
          }

          conflictDetector.scheduleUnlock(lock.lockId, (expiredLock: TextLock) => {
            console.log(`[Handler] Unlocking region ${expiredLock.start}-${expiredLock.end} in doc ${expiredLock.docId}`);

            const unlockMessage: UnlockMessage = {
              type: 'unlock',
              docId: expiredLock.docId,
              userId: 'server',
              timestamp: Date.now(),
              payload: {
                lockId: expiredLock.lockId,
                docId: expiredLock.docId,
                start: expiredLock.start,
                end: expiredLock.end
              }
            };

            try {
              docManager.broadcast(expiredLock.docId, unlockMessage);
            } catch (broadcastErr) {
              console.error('[Handler] Failed to broadcast unlock:', broadcastErr);
            }
          });
        }
      } catch (conflictErr) {
        console.error('[Handler] Error in conflict detection:', conflictErr);
      }
    } catch (error) {
      console.error('[Handler] Unexpected error in handleOperation:', error);
      throw error;
    }
  }

  async function handleCursor(
    connection: ClientConnection,
    message: CursorMessage
  ): Promise<void> {
    try {
      connection.lastActiveAt = Date.now();

      if (!validateCursorPayload(message.payload)) {
        console.warn(`[Handler] Invalid cursor payload from ${connection.id}`);
        if (connection.socket.readyState === 1) {
          try {
            connection.socket.send(JSON.stringify({
              type: 'error',
              message: 'Invalid cursor payload: index and length are required non-negative numbers'
            }));
          } catch (sendErr) {
            console.error('[Handler] Failed to send error response:', sendErr);
          }
        }
        return;
      }

      const cursor: CursorPosition = {
        userId: connection.userId,
        userName: connection.userName,
        color: connection.color,
        index: message.payload.index,
        length: message.payload.length
      };

      let clampedCursor;
      try {
        clampedCursor = await docManager.updateCursor(connection.docId, cursor);
      } catch (err) {
        console.error('[Handler] Error updating cursor:', err);
        return;
      }

      const broadcastMessage: CursorMessage = {
        type: 'cursor',
        docId: connection.docId,
        userId: connection.userId,
        timestamp: Date.now(),
        payload: clampedCursor
      };

      try {
        docManager.broadcast(connection.docId, broadcastMessage, connection.id);
      } catch (err) {
          console.error('[Handler] Failed to broadcast cursor:', err);
        }
    } catch (error) {
      console.error('[Handler] Unexpected error in handleCursor:', error);
      throw error;
    }
  }

  async function handleLeave(
    connection: ClientConnection,
    _message: CollabMessage
  ): Promise<void> {
    try {
      try {
        await docManager.userLeave(connection.docId, connection.userId);
      } catch (err) {
        console.error('[Handler] Error in userLeave:', err);
      }

      docManager.removeClient(connection.docId, connection.id);

      const leaveMessage: CollabMessage = {
        type: 'leave',
        docId: connection.docId,
        userId: connection.userId,
        timestamp: Date.now(),
        payload: { userId: connection.userId }
      };

      try {
        docManager.broadcast(connection.docId, leaveMessage);
      } catch (err) {
          console.error('[Handler] Failed to broadcast leave:', err);
        }
    } catch (error) {
      console.error('[Handler] Unexpected error in handleLeave:', error);
      throw error;
    }
  }

  return {
    handleJoin,
    handleOperation,
    handleCursor,
    handleLeave
  };
}
