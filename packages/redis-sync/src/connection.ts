import Redis from 'ioredis';
import type { RedisConfig } from './config';
import { DEFAULT_REDIS_CONFIG } from './config';

export class RedisConnection {
  private client: Redis;
  private subscriber: Redis;
  private config: RedisConfig;
  private connected: boolean = false;

  constructor(config: Partial<RedisConfig> = {}) {
    this.config = { ...DEFAULT_REDIS_CONFIG, ...config };
    this.client = this.createClient();
    this.subscriber = this.createClient();
    this.setupEventListeners();
  }

  private createClient(): Redis {
    return new Redis({
      host: this.config.host,
      port: this.config.port,
      password: this.config.password,
      db: this.config.db,
      keyPrefix: this.config.keyPrefix,
      enableReadyCheck: true,
      maxRetriesPerRequest: 3
    } as any);
  }

  private setupEventListeners(): void {
    this.client.on('connect', () => {
      this.connected = true;
      console.log('[Redis] Client connected');
    });

    this.client.on('error', (err) => {
      console.error('[Redis] Client error:', err);
    });

    this.client.on('close', () => {
      this.connected = false;
      console.log('[Redis] Client disconnected');
    });

    this.subscriber.on('connect', () => {
      console.log('[Redis] Subscriber connected');
    });

    this.subscriber.on('error', (err) => {
      console.error('[Redis] Subscriber error:', err);
    });
  }

  getClient(): Redis {
    return this.client;
  }

  getSubscriber(): Redis {
    return this.subscriber;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async ping(): Promise<string> {
    return this.client.ping();
  }

  async disconnect(): Promise<void> {
    await this.client.quit();
    await this.subscriber.quit();
    this.connected = false;
  }
}

let connectionInstance: RedisConnection | null = null;

export function getRedisConnection(config?: Partial<RedisConfig>): RedisConnection {
  if (!connectionInstance) {
    connectionInstance = new RedisConnection(config);
  }
  return connectionInstance;
}
