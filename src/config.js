import { fileURLToPath } from 'node:url';

const DEFAULT_DB_PATH = fileURLToPath(new URL('../../data/iivent.sqlite', import.meta.url));

export function loadConfig(env = process.env) {
  const rawPort = env.PORT;
  let port = 3000;

  if (rawPort !== undefined && rawPort !== '') {
    const parsed = Number(rawPort);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
      throw new RangeError(`Invalid PORT environment variable: ${rawPort}`);
    }
    port = parsed;
  }

  const rawTtl = env.TOKEN_TTL_SECONDS;
  let tokenTtlSeconds = 86400;
  if (rawTtl !== undefined && rawTtl !== '') {
    const parsedTtl = Number(rawTtl);
    if (!Number.isInteger(parsedTtl) || parsedTtl < 1) {
      throw new RangeError(`Invalid TOKEN_TTL_SECONDS environment variable: ${rawTtl}`);
    }
    tokenTtlSeconds = parsedTtl;
  }

  return Object.freeze({
    port,
    host: env.HOST?.trim() || '127.0.0.1',
    dbPath: env.DB_PATH?.trim() || DEFAULT_DB_PATH,
    tokenSecret: env.TOKEN_SECRET?.trim() || 'dev-insecure-secret-change-in-production',
    tokenTtlSeconds,
  });
}

export const config = loadConfig();
