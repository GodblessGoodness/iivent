import { createHmac, timingSafeEqual } from 'node:crypto';
import { DomainError } from '../domain/errors.js';

const DEFAULT_SECRET = 'dev-insecure-secret-change-in-production';

function base64UrlEncode(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function base64UrlDecode(segment) {
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  } catch {
    throw new DomainError('UNAUTHENTICATED', 'Invalid authentication token');
  }
}

export function signToken(payload, { secret = DEFAULT_SECRET, expiresInSeconds = 86400, now = () => new Date() } = {}) {
  const issuedAt = Math.floor(now().getTime() / 1000);
  const header = base64UrlEncode({ alg: 'HS256', typ: 'JWT' });
  const body = base64UrlEncode({
    ...payload,
    iat: issuedAt,
    exp: issuedAt + expiresInSeconds,
  });

  const signature = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

export function verifyToken(token, { secret = DEFAULT_SECRET, now = () => new Date() } = {}) {
  if (typeof token !== 'string' || token.trim() === '') {
    throw new DomainError('UNAUTHENTICATED', 'Authentication token is required');
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new DomainError('UNAUTHENTICATED', 'Invalid authentication token');
  }

  const [headerSegment, payloadSegment, signatureSegment] = parts;
  const header = base64UrlDecode(headerSegment);

  if (!header || header.alg !== 'HS256') {
    throw new DomainError('UNAUTHENTICATED', 'Unsupported token algorithm');
  }

  const expectedSig = createHmac('sha256', secret)
    .update(`${headerSegment}.${payloadSegment}`)
    .digest('base64url');

  const actualBuf = Buffer.from(signatureSegment, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');

  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    throw new DomainError('UNAUTHENTICATED', 'Invalid authentication token');
  }

  const payload = base64UrlDecode(payloadSegment);
  const nowSeconds = Math.floor(now().getTime() / 1000);
  if (typeof payload.exp !== 'number' || nowSeconds >= payload.exp) {
    throw new DomainError('UNAUTHENTICATED', 'Authentication token has expired');
  }

  return payload;
}
