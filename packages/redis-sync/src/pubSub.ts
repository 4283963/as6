import type { Redis } from 'ioredis';
import type { CollabMessage } from '@collab/shared';
import { REDIS_KEYS } from './config';

export type MessageHandler = (message: CollabMessage) => void | Promise<void>;

export class PubSubManager {
  private publisher: Redis;
  private subscriber: Redis;
  private handlers: Map<string, Set<MessageHandler>> = new Map();
  private subscribedChannels: Set<string> = new Set();

  constructor(publisher: Redis, subscriber: Redis) {
    this.publisher = publisher;
    this.subscriber = subscriber;
    this.setupSubscriber();
  }

  private setupSubscriber(): void {
    this.subscriber.on('message', (channel: string, message: string) => {
      try {
        const parsed = JSON.parse(message) as CollabMessage;
        const handlers = this.handlers.get(channel);
        if (handlers) {
          handlers.forEach(handler => {
            try {
              void handler(parsed);
            } catch (err) {
              console.error('[PubSub] Handler error:', err);
            }
          });
        }
      } catch (err) {
        console.error('[PubSub] Parse error:', err);
      }
    });
  }

  async subscribe(channel: string, handler: MessageHandler): Promise<void> {
    if (!this.handlers.has(channel)) {
      this.handlers.set(channel, new Set());
    }
    this.handlers.get(channel)!.add(handler);

    if (!this.subscribedChannels.has(channel)) {
      await this.subscriber.subscribe(channel);
      this.subscribedChannels.add(channel);
      console.log(`[PubSub] Subscribed to channel: ${channel}`);
    }
  }

  async unsubscribe(channel: string, handler?: MessageHandler): Promise<void> {
    if (handler) {
      const handlers = this.handlers.get(channel);
      if (handlers) {
        handlers.delete(handler);
        if (handlers.size === 0) {
          await this.subscriber.unsubscribe(channel);
          this.subscribedChannels.delete(channel);
          this.handlers.delete(channel);
          console.log(`[PubSub] Unsubscribed from channel: ${channel}`);
        }
      }
    } else {
      await this.subscriber.unsubscribe(channel);
      this.subscribedChannels.delete(channel);
      this.handlers.delete(channel);
      console.log(`[PubSub] Unsubscribed from channel: ${channel}`);
    }
  }

  async publish(channel: string, message: CollabMessage): Promise<number> {
    return this.publisher.publish(channel, JSON.stringify(message));
  }

  async publishToDoc(docId: string, message: CollabMessage): Promise<number> {
    return this.publish(REDIS_KEYS.CHANNEL_DOC(docId), message);
  }

  async publishGlobal(message: CollabMessage): Promise<number> {
    return this.publish(REDIS_KEYS.CHANNEL_GLOBAL, message);
  }

  async subscribeToDoc(docId: string, handler: MessageHandler): Promise<void> {
    await this.subscribe(REDIS_KEYS.CHANNEL_DOC(docId), handler);
  }

  async unsubscribeFromDoc(docId: string, handler?: MessageHandler): Promise<void> {
    await this.unsubscribe(REDIS_KEYS.CHANNEL_DOC(docId), handler);
  }

  async subscribeToGlobal(handler: MessageHandler): Promise<void> {
    await this.subscribe(REDIS_KEYS.CHANNEL_GLOBAL, handler);
  }

  async unsubscribeFromGlobal(handler?: MessageHandler): Promise<void> {
    await this.unsubscribe(REDIS_KEYS.CHANNEL_GLOBAL, handler);
  }

  getSubscribedChannels(): string[] {
    return Array.from(this.subscribedChannels);
  }

  async disconnect(): Promise<void> {
    for (const channel of this.subscribedChannels) {
      await this.subscriber.unsubscribe(channel);
    }
    this.subscribedChannels.clear();
    this.handlers.clear();
  }
}
