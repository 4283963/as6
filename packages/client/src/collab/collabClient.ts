import type {
  CollabMessage,
  JoinMessage,
  OperationMessage,
  CursorMessage,
  SyncMessage,
  AckMessage,
  Operation,
  CursorPosition,
  Op,
  OnlineUser,
  TextLock
} from '@collab/shared';
import {
  transformOperation,
  applyOperations,
  transformCursorByOperations,
  generateUserColor
} from '@collab/shared';
import { v4 as uuidv4 } from 'uuid';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface CollabClientOptions {
  wsUrl: string;
  docId: string;
  userId: string;
  userName: string;
  color?: string;
}

export interface CollabEventMap {
  status: (status: ConnectionStatus) => void;
  sync: (message: SyncMessage['payload']) => void;
  operation: (operation: Operation) => void;
  cursor: (cursor: CursorPosition) => void;
  join: (user: OnlineUser) => void;
  leave: (userId: string) => void;
  ack: (ack: AckMessage['payload']) => void;
  conflict: () => void;
  lock: (lock: TextLock) => void;
  unlock: (payload: { lockId: string; docId: string; start: number; end: number }) => void;
  error: (error: Error) => void;
}

export class CollaborationClient {
  private ws: WebSocket | null = null;
  private options: CollabClientOptions;
  private status: ConnectionStatus = 'disconnected';
  private eventListeners: Map<keyof CollabEventMap, Set<Function>> = new Map();
  private version: number = 0;
  private pendingOperations: Operation[] = [];
  private acknowledgedOperations: Set<string> = new Set();
  private reconnectAttempts: number = 0;
  private maxReconnectAttempts: number = 5;
  private reconnectDelay: number = 1000;
  private shouldReconnect: boolean = true;
  private isApplyingRemote: boolean = false;
  private activeLocks: Map<string, TextLock> = new Map();

  constructor(options: CollabClientOptions) {
    this.options = {
      ...options,
      color: options.color || generateUserColor(options.userId)
    };
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  getVersion(): number {
    return this.version;
  }

  getUserId(): string {
    return this.options.userId;
  }

  getUserName(): string {
    return this.options.userName;
  }

  getColor(): string {
    return this.options.color!;
  }

  getDocId(): string {
    return this.options.docId;
  }

  on<K extends keyof CollabEventMap>(
    event: K,
    handler: CollabEventMap[K]
  ): () => void {
    if (!this.eventListeners.has(event)) {
      this.eventListeners.set(event, new Set());
    }
    this.eventListeners.get(event)!.add(handler);

    return () => {
      this.eventListeners.get(event)?.delete(handler);
    };
  }

  private emit<K extends keyof CollabEventMap>(
    event: K,
    ...args: Parameters<CollabEventMap[K]>
  ): void {
    const handlers = this.eventListeners.get(event);
    if (handlers) {
      handlers.forEach(handler => {
        try {
          handler(...args);
        } catch (err) {
          console.error('[CollabClient] Event handler error:', err);
        }
      });
    }
  }

  private setStatus(status: ConnectionStatus): void {
    this.status = status;
    this.emit('status', status);
  }

  async connect(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return;
    }

    this.shouldReconnect = true;
    this.setStatus('connecting');

    const url = new URL(this.options.wsUrl);
    url.searchParams.set('docId', this.options.docId);
    url.searchParams.set('userId', this.options.userId);
    url.searchParams.set('userName', this.options.userName);
    url.searchParams.set('color', this.options.color!);

    try {
      this.ws = new WebSocket(url.toString());
      this.setupEventListeners();
    } catch (err) {
      this.setStatus('error');
      this.emit('error', err as Error);
      this.scheduleReconnect();
      throw err;
    }
  }

  private setupEventListeners(): void {
    if (!this.ws) return;

    this.ws.onopen = () => {
      console.log('[CollabClient] WebSocket connected');
      this.setStatus('connected');
      this.reconnectAttempts = 0;
      this.sendJoinMessage();
    };

    this.ws.onmessage = (event: MessageEvent) => {
      try {
        const message = JSON.parse(event.data) as CollabMessage;
        this.handleMessage(message);
      } catch (err) {
        console.error('[CollabClient] Message parse error:', err);
      }
    };

    this.ws.onerror = (event: Event) => {
      console.error('[CollabClient] WebSocket error:', event);
      this.setStatus('error');
      this.emit('error', new Error('WebSocket error'));
    };

    this.ws.onclose = (event: CloseEvent) => {
      console.log('[CollabClient] WebSocket closed:', event.code, event.reason);
      this.setStatus('disconnected');
      
      if (this.shouldReconnect) {
        this.scheduleReconnect();
      }
    };
  }

  private scheduleReconnect(): void {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.error('[CollabClient] Max reconnect attempts reached');
      this.setStatus('error');
      return;
    }

    this.reconnectAttempts++;
    const delay = this.reconnectDelay * Math.pow(2, this.reconnectAttempts - 1);
    
    console.log(`[CollabClient] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);
    
    setTimeout(() => {
      if (this.shouldReconnect) {
        void this.connect();
      }
    }, delay);
  }

  private handleMessage(message: CollabMessage): void {
    switch (message.type) {
      case 'sync':
        this.handleSync(message as SyncMessage);
        break;
      case 'operation':
        this.handleOperation(message as OperationMessage);
        break;
      case 'cursor':
        this.handleCursor(message as CursorMessage);
        break;
      case 'join':
        this.handleJoin(message);
        break;
      case 'leave':
        this.handleLeave(message);
        break;
      case 'ack':
        this.handleAck(message as AckMessage);
        break;
      case 'lock':
        this.handleLock(message);
        break;
      case 'unlock':
        this.handleUnlock(message);
        break;
      case 'error':
        console.error('[CollabClient] Server error:', message.payload);
        break;
      default:
        console.warn('[CollabClient] Unknown message type:', message.type);
    }
  }

  private handleSync(message: SyncMessage): void {
    this.version = message.payload.version;
    this.emit('sync', message.payload);
  }

  private handleOperation(message: OperationMessage): void {
    if (message.userId === this.options.userId) {
      return;
    }

    this.isApplyingRemote = true;

    try {
      if (this.pendingOperations.length > 0) {
        let transformedOps = message.payload.ops;
        for (const pendingOp of this.pendingOperations) {
          transformedOps = transformOperation(transformedOps, pendingOp.ops);
        }

        const transformedOperation: Operation = {
          ...message.payload,
          ops: transformedOps
        };

        this.emit('operation', transformedOperation);
        this.version = Math.max(this.version, message.payload.version);
      } else {
        this.emit('operation', message.payload);
        this.version = Math.max(this.version, message.payload.version);
      }
    } finally {
      this.isApplyingRemote = false;
    }
  }

  private handleCursor(message: CursorMessage): void {
    if (message.userId === this.options.userId) {
      return;
    }

    let transformedCursor = message.payload;

    if (this.pendingOperations.length > 0) {
      const allPendingOps = this.pendingOperations.flatMap(op => op.ops);
      transformedCursor = transformCursorByOperations(transformedCursor, allPendingOps);
    }

    this.emit('cursor', transformedCursor);
  }

  private handleJoin(message: CollabMessage): void {
    const user = (message.payload as { user: OnlineUser }).user;
    this.emit('join', user);
  }

  private handleLeave(message: CollabMessage): void {
    const userId = (message.payload as { userId: string }).userId;
    this.emit('leave', userId);
  }

  private handleAck(message: AckMessage): void {
    this.acknowledgedOperations.add(message.payload.operationId);
    this.version = Math.max(this.version, message.payload.version);
    
    this.pendingOperations = this.pendingOperations.filter(
      op => !this.acknowledgedOperations.has(op.id)
    );

    this.emit('ack', message.payload);
  }

  private handleLock(message: CollabMessage): void {
    try {
      const lock = message.payload as TextLock;
      if (!lock || !lock.lockId || typeof lock.start !== 'number' || typeof lock.end !== 'number') {
        console.warn('[CollabClient] Invalid lock payload:', message.payload);
        return;
      }

      this.activeLocks.set(lock.lockId, lock);
      this.emit('lock', lock);
    } catch (err) {
      console.error('[CollabClient] Error handling lock message:', err);
    }
  }

  private handleUnlock(message: CollabMessage): void {
    try {
      const payload = message.payload as { lockId: string; docId: string; start: number; end: number };
      if (!payload || !payload.lockId) {
        console.warn('[CollabClient] Invalid unlock payload:', message.payload);
        return;
      }

      this.activeLocks.delete(payload.lockId);
      this.emit('unlock', payload);
    } catch (err) {
      console.error('[CollabClient] Error handling unlock message:', err);
    }
  }

  isPositionLocked(index: number, length: number = 0): boolean {
    const end = index + length;
    for (const [, lock] of this.activeLocks) {
      if (index < lock.end && lock.start < end) {
        if (Date.now() < lock.unlockAt) {
          return true;
        }
      }
    }
    return false;
  }

  getActiveLocks(): TextLock[] {
    const now = Date.now();
    const locks: TextLock[] = [];
    for (const [, lock] of this.activeLocks) {
      if (now < lock.unlockAt) {
        locks.push(lock);
      }
    }
    return locks;
  }

  private sendJoinMessage(): void {
    const message: JoinMessage = {
      type: 'join',
      docId: this.options.docId,
      userId: this.options.userId,
      timestamp: Date.now(),
      payload: {
        userName: this.options.userName,
        color: this.options.color!
      }
    };
    this.send(message);
  }

  sendOperation(ops: Op[], currentContent: string): Operation {
    const operation: Operation = {
      id: uuidv4(),
      docId: this.options.docId,
      userId: this.options.userId,
      version: this.version,
      timestamp: Date.now(),
      ops
    };

    if (this.pendingOperations.length === 0) {
      const message: OperationMessage = {
        type: 'operation',
        docId: this.options.docId,
        userId: this.options.userId,
        timestamp: Date.now(),
        payload: operation
      };
      this.send(message);
    }

    this.pendingOperations.push(operation);
    
    return operation;
  }

  sendCursor(index: number, length: number = 0): void {
    const cursor: CursorPosition = {
      userId: this.options.userId,
      userName: this.options.userName,
      color: this.options.color!,
      index,
      length
    };

    const message: CursorMessage = {
      type: 'cursor',
      docId: this.options.docId,
      userId: this.options.userId,
      timestamp: Date.now(),
      payload: cursor
    };

    this.send(message);
  }

  transformLocalCursor(index: number, remoteOps: Op[]): number {
    return applyOperations('', remoteOps).length > 0
      ? applyOperations('', remoteOps).length + index
      : index;
  }

  private send(message: CollabMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('[CollabClient] WebSocket not connected, queuing message');
      return;
    }

    try {
      this.ws.send(JSON.stringify(message));
    } catch (err) {
      console.error('[CollabClient] Send error:', err);
    }
  }

  async disconnect(): Promise<void> {
    this.shouldReconnect = false;
    this.reconnectAttempts = 0;

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }

    this.setStatus('disconnected');
    this.eventListeners.clear();
    this.pendingOperations = [];
    this.acknowledgedOperations.clear();
  }

  getPendingOperations(): Operation[] {
    return [...this.pendingOperations];
  }

  getPendingOperationCount(): number {
    return this.pendingOperations.length;
  }

  isRemoteApplying(): boolean {
    return this.isApplyingRemote;
  }

  setApplyingRemote(applying: boolean): void {
    this.isApplyingRemote = applying;
  }
}
