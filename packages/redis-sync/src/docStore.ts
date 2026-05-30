import type { Redis } from 'ioredis';
import type { Operation, CursorPosition, OnlineUser } from '@collab/shared';
import { REDIS_KEYS } from './config';

export class DocStore {
  private client: Redis;

  constructor(client: Redis) {
    this.client = client;
  }

  async getDocContent(docId: string): Promise<string> {
    const content = await this.client.get(REDIS_KEYS.DOC_CONTENT(docId));
    return content || '';
  }

  async setDocContent(docId: string, content: string): Promise<void> {
    await this.client.set(REDIS_KEYS.DOC_CONTENT(docId), content);
  }

  async getDocVersion(docId: string): Promise<number> {
    const version = await this.client.get(REDIS_KEYS.DOC_VERSION(docId));
    return version ? parseInt(version, 10) : 0;
  }

  async incrementDocVersion(docId: string): Promise<number> {
    return this.client.incr(REDIS_KEYS.DOC_VERSION(docId));
  }

  async setDocVersion(docId: string, version: number): Promise<void> {
    await this.client.set(REDIS_KEYS.DOC_VERSION(docId), version.toString());
  }

  async appendOperation(docId: string, operation: Operation): Promise<void> {
    const key = REDIS_KEYS.DOC_OPERATIONS(docId);
    await this.client.rpush(key, JSON.stringify(operation));
  }

  async getOperations(docId: string, start?: number, end?: number): Promise<Operation[]> {
    const key = REDIS_KEYS.DOC_OPERATIONS(docId);
    const operations = await this.client.lrange(
      key,
      start ?? 0,
      end ?? -1
    );
    return operations.map(op => JSON.parse(op) as Operation);
  }

  async getOperationCount(docId: string): Promise<number> {
    return this.client.llen(REDIS_KEYS.DOC_OPERATIONS(docId));
  }

  async setCursor(docId: string, cursor: CursorPosition): Promise<void> {
    const key = REDIS_KEYS.DOC_CURSORS(docId);
    await this.client.hset(key, cursor.userId, JSON.stringify(cursor));
  }

  async getCursor(docId: string, userId: string): Promise<CursorPosition | null> {
    const key = REDIS_KEYS.DOC_CURSORS(docId);
    const cursor = await this.client.hget(key, userId);
    return cursor ? JSON.parse(cursor) as CursorPosition : null;
  }

  async getAllCursors(docId: string): Promise<CursorPosition[]> {
    const key = REDIS_KEYS.DOC_CURSORS(docId);
    const cursors = await this.client.hgetall(key);
    return Object.values(cursors).map(c => JSON.parse(c) as CursorPosition);
  }

  async removeCursor(docId: string, userId: string): Promise<void> {
    const key = REDIS_KEYS.DOC_CURSORS(docId);
    await this.client.hdel(key, userId);
  }

  async addUser(docId: string, user: OnlineUser): Promise<void> {
    const key = REDIS_KEYS.DOC_USERS(docId);
    await this.client.hset(key, user.userId, JSON.stringify(user));
  }

  async removeUser(docId: string, userId: string): Promise<void> {
    const key = REDIS_KEYS.DOC_USERS(docId);
    await this.client.hdel(key, userId);
    await this.removeCursor(docId, userId);
  }

  async getOnlineUsers(docId: string): Promise<OnlineUser[]> {
    const key = REDIS_KEYS.DOC_USERS(docId);
    const users = await this.client.hgetall(key);
    return Object.values(users).map(u => JSON.parse(u) as OnlineUser);
  }

  async isUserOnline(docId: string, userId: string): Promise<boolean> {
    const key = REDIS_KEYS.DOC_USERS(docId);
    const exists = await this.client.hexists(key, userId);
    return exists === 1;
  }

  async clearDoc(docId: string): Promise<void> {
    const pipeline = this.client.pipeline();
    pipeline.del(REDIS_KEYS.DOC_CONTENT(docId));
    pipeline.del(REDIS_KEYS.DOC_VERSION(docId));
    pipeline.del(REDIS_KEYS.DOC_OPERATIONS(docId));
    pipeline.del(REDIS_KEYS.DOC_CURSORS(docId));
    pipeline.del(REDIS_KEYS.DOC_USERS(docId));
    pipeline.del(REDIS_KEYS.OP_QUEUE(docId));
    await pipeline.exec();
  }

  async lockDoc(docId: string, lockId: string, ttlMs: number = 5000): Promise<boolean> {
    const key = `lock:doc:${docId}`;
    const result = await this.client.set(key, lockId, 'PX', ttlMs, 'NX');
    return result === 'OK';
  }

  async unlockDoc(docId: string, lockId: string): Promise<boolean> {
    const key = `lock:doc:${docId}`;
    const currentLock = await this.client.get(key);
    if (currentLock === lockId) {
      await this.client.del(key);
      return true;
    }
    return false;
  }
}
