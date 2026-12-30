import { DomainError } from '../domain/errors.js';
import { verifyToken } from '../lib/token.js';

export function requireUser(request, { tokenSecret, now } = {}) {
  const header = request.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    throw new DomainError('UNAUTHENTICATED', 'Missing or invalid Authorization header');
  }

  const token = header.slice('Bearer '.length).trim();
  const payload = verifyToken(token, { secret: tokenSecret, now });

  if (!payload.sub || !payload.role) {
    throw new DomainError('UNAUTHENTICATED', 'Invalid authentication token');
  }

  return {
    id: payload.sub,
    email: payload.email,
    name: payload.name,
    role: payload.role,
  };
}

export function requireRole(user, ...allowedRoles) {
  if (!user || !allowedRoles.includes(user.role)) {
    throw new DomainError('FORBIDDEN', 'You do not have permission to perform this action');
  }
  return user;
}
