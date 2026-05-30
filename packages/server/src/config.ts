export interface ServerConfig {
  port: number;
  host: string;
  corsOrigin: string;
  heartbeatInterval: number;
  maxMessageSize: number;
}

export const DEFAULT_CONFIG: ServerConfig = {
  port: parseInt(process.env.SERVER_PORT || '3001', 10),
  host: process.env.SERVER_HOST || '0.0.0.0',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  heartbeatInterval: 30000,
  maxMessageSize: 1024 * 1024
};
