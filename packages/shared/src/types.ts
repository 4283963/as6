export type OpType = 'insert' | 'delete' | 'retain';

export interface BaseOp {
  type: OpType;
}

export interface InsertOp extends BaseOp {
  type: 'insert';
  position: number;
  text: string;
  attributes?: Record<string, unknown>;
}

export interface DeleteOp extends BaseOp {
  type: 'delete';
  position: number;
  length: number;
}

export interface RetainOp extends BaseOp {
  type: 'retain';
  position: number;
  length: number;
  attributes?: Record<string, unknown>;
}

export type Op = InsertOp | DeleteOp | RetainOp;

export interface Operation {
  id: string;
  docId: string;
  userId: string;
  version: number;
  timestamp: number;
  ops: Op[];
}

export interface CursorPosition {
  userId: string;
  userName: string;
  color: string;
  index: number;
  length: number;
}

export interface DocState {
  docId: string;
  content: string;
  version: number;
  operations: Operation[];
  cursors: Map<string, CursorPosition>;
}

export interface CollabMessage {
  type: 'join' | 'leave' | 'operation' | 'cursor' | 'sync' | 'ack' | 'lock' | 'unlock';
  payload: unknown;
  userId: string;
  docId: string;
  timestamp: number;
}

export interface JoinMessage extends CollabMessage {
  type: 'join';
  payload: {
    userName: string;
    color: string;
  };
}

export interface OperationMessage extends CollabMessage {
  type: 'operation';
  payload: Operation;
}

export interface CursorMessage extends CollabMessage {
  type: 'cursor';
  payload: CursorPosition;
}

export interface SyncMessage extends CollabMessage {
  type: 'sync';
  payload: {
    content: string;
    version: number;
    operations: Operation[];
    cursors: CursorPosition[];
    onlineUsers: OnlineUser[];
  };
}

export interface AckMessage extends CollabMessage {
  type: 'ack';
  payload: {
    version: number;
    operationId: string;
  };
}

export interface OnlineUser {
  userId: string;
  userName: string;
  color: string;
}

export interface TextLock {
  lockId: string;
  docId: string;
  start: number;
  end: number;
  reason: string;
  lockedBy: string[];
  lockedAt: number;
  unlockAt: number;
}

export interface LockMessage extends CollabMessage {
  type: 'lock';
  payload: TextLock;
}

export interface UnlockMessage extends CollabMessage {
  type: 'unlock';
  payload: {
    lockId: string;
    docId: string;
    start: number;
    end: number;
  };
}

export interface EditRegion {
  start: number;
  end: number;
  userId: string;
  timestamp: number;
  opType: OpType;
}
