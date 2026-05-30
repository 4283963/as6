import type { Redis } from 'ioredis';
import type { Operation } from '@collab/shared';
import { v4 as uuidv4 } from 'uuid';
import { REDIS_KEYS } from './config';

export interface QueuedOperation {
  id: string;
  operation: Operation;
  timestamp: number;
  retryCount: number;
}

export class OperationQueue {
  private client: Redis;
  private processing: Map<string, boolean> = new Map();
  private maxRetries: number = 3;

  constructor(client: Redis) {
    this.client = client;
  }

  async enqueue(docId: string, operation: Operation): Promise<string> {
    const queueId = uuidv4();
    const queued: QueuedOperation = {
      id: queueId,
      operation,
      timestamp: Date.now(),
      retryCount: 0
    };

    const key = REDIS_KEYS.OP_QUEUE(docId);
    await this.client.rpush(key, JSON.stringify(queued));
    return queueId;
  }

  async dequeue(docId: string): Promise<QueuedOperation | null> {
    const key = REDIS_KEYS.OP_QUEUE(docId);
    const result = await this.client.lpop(key);
    if (!result) return null;
    return JSON.parse(result) as QueuedOperation;
  }

  async peek(docId: string): Promise<QueuedOperation | null> {
    const key = REDIS_KEYS.OP_QUEUE(docId);
    const result = await this.client.lindex(key, 0);
    if (!result) return null;
    return JSON.parse(result) as QueuedOperation;
  }

  async retry(docId: string, queued: QueuedOperation): Promise<boolean> {
    if (queued.retryCount >= this.maxRetries) {
      console.warn(`[OpQueue] Max retries exceeded for operation ${queued.id}`);
      return false;
    }

    const requeued: QueuedOperation = {
      ...queued,
      retryCount: queued.retryCount + 1,
      timestamp: Date.now()
    };

    const key = REDIS_KEYS.OP_QUEUE(docId);
    await this.client.lpush(key, JSON.stringify(requeued));
    return true;
  }

  async getLength(docId: string): Promise<number> {
    return this.client.llen(REDIS_KEYS.OP_QUEUE(docId));
  }

  async clear(docId: string): Promise<void> {
    await this.client.del(REDIS_KEYS.OP_QUEUE(docId));
  }

  async processQueue(
    docId: string,
    processor: (operation: Operation) => Promise<boolean>
  ): Promise<{ processed: number; failed: number }> {
    if (this.processing.get(docId)) {
      return { processed: 0, failed: 0 };
    }

    this.processing.set(docId, true);
    let processed = 0;
    let failed = 0;

    try {
      while (true) {
        const queued = await this.dequeue(docId);
        if (!queued) break;

        try {
          const success = await processor(queued.operation);
          if (success) {
            processed++;
          } else {
            const requeued = await this.retry(docId, queued);
            if (!requeued) {
              failed++;
            }
          }
        } catch (err) {
          console.error('[OpQueue] Processing error:', err);
          const requeued = await this.retry(docId, queued);
          if (!requeued) {
            failed++;
          }
        }
      }
    } finally {
      this.processing.set(docId, false);
    }

    return { processed, failed };
  }

  isProcessing(docId: string): boolean {
    return this.processing.get(docId) ?? false;
  }
}
