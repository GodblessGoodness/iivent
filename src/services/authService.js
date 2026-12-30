import { DomainError } from '../domain/errors.js';
import { newId } from '../domain/ids.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { signToken } from '../lib/token.js';

const ALLOWED_ROLES = new Set(['attendee', 'organizer', 'staff']);
const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';

function requireObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new DomainError('VALIDATION', 'Request body must be a JSON object');
  }
  return value;
}

function toPublicUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    createdAt: user.createdAt,
  };
}

export function createAuthService(
  repository,
  {
    tokenSecret = 'dev-insecure-secret-change-in-production',
    tokenTtlSeconds = 86400,
    now = () => new Date(),
  } = {},
) {
  if (!repository) {
    throw new TypeError('createAuthService requires a repository');
  }

  function issueToken(user) {
    return signToken(
      {
        sub: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
      { secret: tokenSecret, expiresInSeconds: tokenTtlSeconds, now },
    );
  }

  return {
    async signup(rawInput) {
      const input = requireObject(rawInput);

      const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
      if (!email || !email.includes('@')) {
        throw new DomainError('VALIDATION', 'A valid email address is required');
      }

      const password = input.password;
      if (typeof password !== 'string' || password.length < 8) {
        throw new DomainError('VALIDATION', 'Password must be at least 8 characters');
      }

      const role = input.role === undefined ? 'attendee' : String(input.role).trim().toLowerCase();
      if (!ALLOWED_ROLES.has(role)) {
        throw new DomainError('VALIDATION', 'Role must be attendee, organizer, or staff');
      }

      const name =
        typeof input.name === 'string' && input.name.trim() !== ''
          ? input.name.trim()
          : email.split('@')[0];

      const existing = await repository.findUserByEmail(email);
      if (existing) {
        throw new DomainError('EMAIL_TAKEN', 'An account with this email already exists');
      }

      const user = await repository.createUser({
        id: newId(),
        email,
        name,
        role,
        passwordHash: hashPassword(password),
        createdAt: now().toISOString(),
      });

      return {
        user: toPublicUser(user),
        token: issueToken(user),
      };
    },

    async login(rawInput) {
      const input = requireObject(rawInput);
      const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
      const password = typeof input.password === 'string' ? input.password : '';

      if (!email || !password) {
        throw new DomainError('INVALID_CREDENTIALS', INVALID_CREDENTIALS_MESSAGE);
      }

      const user = await repository.findUserByEmail(email);
      if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
        throw new DomainError('INVALID_CREDENTIALS', INVALID_CREDENTIALS_MESSAGE);
      }

      return {
        user: toPublicUser(user),
        token: issueToken(user),
      };
    },

    async me(userId) {
      if (!userId) {
        throw new DomainError('UNAUTHENTICATED', 'Authentication required');
      }
      const user = await repository.findUserById(userId);
      if (!user) {
        throw new DomainError('UNAUTHENTICATED', 'Authentication required');
      }
      return toPublicUser(user);
    },
  };
}
