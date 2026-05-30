export interface RedisConfig {
  host: string;
  port: number;
  password?: string;
  db?: number;
  keyPrefix?: string;
}

export const DEFAULT_REDIS_CONFIG: RedisConfig = {
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: parseInt(process.env.REDIS_PORT || '6379', 10),
  password: process.env.REDIS_PASSWORD,
  db: parseInt(process.env.REDIS_DB || '0', 10),
  keyPrefix: 'collab:'
};

export const REDIS_KEYS = {
  DOC_CONTENT: (docId: string) => `doc:${docId}:content`,
  DOC_VERSION: (docId: string) => `doc:${docId}:version`,
  DOC_OPERATIONS: (docId: string) => `doc:${docId}:operations`,
  DOC_CURSORS: (docId: string) => `doc:${docId}:cursors`,
  DOC_USERS: (docId: string) => `doc:${docId}:users`,
  OP_QUEUE: (docId: string) => `doc:${docId}:op_queue`,
  CHANNEL_DOC: (docId: string) => `channel:doc:${docId}`,
  CHANNEL_GLOBAL: 'channel:global'
};
