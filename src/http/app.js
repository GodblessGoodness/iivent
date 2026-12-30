import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { openDatabase } from '../db/connection.js';
import { DomainError } from '../domain/errors.js';
import { createMockPaymentGateway } from '../lib/mockPaymentGateway.js';
import { createSqliteRepository } from '../repositories/sqlite.js';
import { createAuthService } from '../services/authService.js';
import { createBookingService } from '../services/bookingService.js';
import { createEventService } from '../services/eventService.js';
import { requireRole, requireUser } from './guards.js';
import { Router } from './router.js';

const DEFAULT_PUBLIC_DIRECTORY = fileURLToPath(new URL('../../public/', import.meta.url));
const MAX_JSON_BODY_BYTES = 1024 * 1024; // 1 MB

const CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
};

const DOMAIN_ERROR_STATUS = {
  VALIDATION: 400,
  INVALID_JSON: 400,
  INVALID_PATH: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  PAYMENT_DECLINED: 402,
  SOLD_OUT: 409,
  NOT_SOLD_OUT: 409,
  ALREADY_ON_WAITLIST: 409,
  BOOKING_EXPIRED: 410,
  INVALID_STATE: 409,
  INVALID_TRANSITION: 409,
  EMAIL_TAKEN: 409,
  PAYLOAD_TOO_LARGE: 413,
};

function sendJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

function sendError(response, status, code, message) {
  sendJson(response, status, { error: { code, message } });
}

function isInsideDirectory(rootDir, targetPath) {
  const rel = relative(rootDir, targetPath);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}

async function readJsonBody(request) {
  const rawType = request.headers['content-type'];
  const contentType = rawType?.split(';', 1)[0].trim().toLowerCase();
  const isJsonContentType = contentType === 'application/json';
  const mayContainJson = isJsonContentType || (!contentType && ['POST', 'PUT', 'PATCH'].includes(request.method));

  if (!mayContainJson) return undefined;

  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new DomainError('PAYLOAD_TOO_LARGE', 'Request body exceeds maximum allowed size');
    }
    chunks.push(chunk);
  }

  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return undefined;

  try {
    return JSON.parse(text);
  } catch {
    throw new DomainError('INVALID_JSON', 'Request body must contain valid JSON');
  }
}

async function servePublicFile(response, pathname, publicDirectory, method) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    sendError(response, 400, 'INVALID_PATH', 'The request path is invalid');
    return;
  }

  if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
    sendError(response, 404, 'NOT_FOUND', 'File not found');
    return;
  }

  const root = resolve(publicDirectory);
  const relativeTarget = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const requestedPath = resolve(root, relativeTarget);

  if (!isInsideDirectory(root, requestedPath)) {
    sendError(response, 404, 'NOT_FOUND', 'File not found');
    return;
  }

  try {
    const [realRoot, realFile] = await Promise.all([realpath(root), realpath(requestedPath)]);
    if (!isInsideDirectory(realRoot, realFile)) {
      sendError(response, 404, 'NOT_FOUND', 'File not found');
      return;
    }

    const fileStats = await stat(realFile);
    if (!fileStats.isFile()) {
      sendError(response, 404, 'NOT_FOUND', 'File not found');
      return;
    }

    response.writeHead(200, {
      'content-length': fileStats.size,
      'content-type': CONTENT_TYPES[extname(realFile).toLowerCase()] ?? 'application/octet-stream',
    });

    if (method === 'HEAD') {
      response.end();
      return;
    }

    const stream = createReadStream(realFile);
    stream.on('error', () => {
      if (response.headersSent) response.destroy();
      else sendError(response, 500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    });
    stream.pipe(response);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      sendError(response, 404, 'NOT_FOUND', 'File not found');
      return;
    }
    throw error;
  }
}

export function registerApiRoutes(
  router,
  { authService, eventService, bookingService, tokenSecret = config.tokenSecret, now },
) {
  const authOpts = { tokenSecret, now };

  // Auth routes
  router.post('/api/auth/signup', async ({ body }) => {
    const result = await authService.signup(body);
    return { status: 201, body: result };
  });

  router.post('/api/auth/login', async ({ body }) => {
    const result = await authService.login(body);
    return { status: 200, body: result };
  });

  router.get('/api/auth/me', async ({ request }) => {
    const caller = requireUser(request, authOpts);
    const user = await authService.me(caller.id);
    return { status: 200, body: { user } };
  });

  // Organizer event routes (organizer role + ownership enforced)
  router.post('/api/events', async ({ request, body }) => {
    const user = requireRole(requireUser(request, authOpts), 'organizer');
    const event = await eventService.createEvent(user.id, body);
    return { status: 201, body: { event } };
  });

  router.patch('/api/events/:id', async ({ request, params, body }) => {
    const user = requireRole(requireUser(request, authOpts), 'organizer');
    const event = await eventService.editEvent(user.id, params.id, body);
    return { status: 200, body: { event } };
  });

  router.post('/api/events/:id/tiers', async ({ request, params, body }) => {
    const user = requireRole(requireUser(request, authOpts), 'organizer');
    const tier = await eventService.addTier(user.id, params.id, body);
    return { status: 201, body: { tier } };
  });

  router.post('/api/events/:id/publish', async ({ request, params }) => {
    const user = requireRole(requireUser(request, authOpts), 'organizer');
    const event = await eventService.publishEvent(user.id, params.id);
    return { status: 200, body: { event } };
  });

  router.post('/api/events/:id/unpublish', async ({ request, params }) => {
    const user = requireRole(requireUser(request, authOpts), 'organizer');
    const event = await eventService.unpublishEvent(user.id, params.id);
    return { status: 200, body: { event } };
  });

  router.get('/api/organizer/events', async ({ request }) => {
    const user = requireRole(requireUser(request, authOpts), 'organizer');
    const events = await eventService.listOrganizerEvents(user.id);
    return { status: 200, body: { events } };
  });

  // Public event browsing
  router.get('/api/events', async ({ url }) => {
    const query = Object.fromEntries(url.searchParams.entries());
    const events = await eventService.searchPublishedEvents(query);
    return { status: 200, body: { events } };
  });

  router.get('/api/events/:id', async ({ params }) => {
    const event = await eventService.getEvent(params.id);
    return { status: 200, body: { event } };
  });

  // Bookings (verified user + ownership enforced)
  router.get('/api/bookings', async ({ request }) => {
    const user = requireUser(request, authOpts);
    const bookings = await bookingService.listBookingsByUser(user.id);
    return { status: 200, body: { bookings } };
  });

  router.post('/api/bookings', async ({ request, body }) => {
    const user = requireUser(request, authOpts);
    const booking = await bookingService.bookTickets(user.id, body);
    return { status: 201, body: { booking } };
  });

  router.post('/api/bookings/:reference/pay', async ({ request, params, body }) => {
    const user = requireUser(request, authOpts);
    const booking = await bookingService.payBooking(user.id, params.reference, body);
    return { status: 200, body: { booking } };
  });

  router.post('/api/bookings/:reference/cancel', async ({ request, params }) => {
    const user = requireUser(request, authOpts);
    const booking = await bookingService.cancelBooking(user.id, params.reference);
    return { status: 200, body: { booking } };
  });

  router.get('/api/bookings/:reference', async ({ request, params }) => {
    const user = requireUser(request, authOpts);
    const booking = await bookingService.getBooking(user.id, params.reference);
    return { status: 200, body: { booking } };
  });

  // Waitlist
  router.post('/api/events/:eventId/waitlist', async ({ request, params, body }) => {
    const user = requireUser(request, authOpts);
    const waitlist = await bookingService.joinWaitlist(user.id, body, params.eventId);
    return { status: 201, body: { waitlist } };
  });

  router.get('/api/events/:eventId/waitlist', async ({ params, url }) => {
    const tierId = url.searchParams.get('tierId') || undefined;
    const waitlist = await bookingService.listWaitlistByEvent(params.eventId, tierId);
    return { status: 200, body: { waitlist } };
  });

  router.post('/api/waitlist', async ({ request, body }) => {
    const user = requireUser(request, authOpts);
    const waitlist = await bookingService.joinWaitlist(user.id, body);
    return { status: 201, body: { waitlist } };
  });

  router.get('/api/waitlist', async ({ url }) => {
    const tierId = url.searchParams.get('tierId') || '';
    const waitlist = await bookingService.listWaitlistByTier(tierId);
    return { status: 200, body: { waitlist } };
  });

  return router;
}

export function createAppServer({
  router,
  publicDirectory = DEFAULT_PUBLIC_DIRECTORY,
  dbPath = ':memory:',
  repository,
  paymentGateway = createMockPaymentGateway(),
  authService,
  eventService,
  bookingService,
  tokenSecret = config.tokenSecret,
  tokenTtlSeconds = config.tokenTtlSeconds,
  now,
} = {}) {
  const ownedDb = repository ? null : openDatabase(dbPath);
  const activeRepository = repository ?? createSqliteRepository(ownedDb);
  const activeAuthService =
    authService ?? createAuthService(activeRepository, { tokenSecret, tokenTtlSeconds, now });
  const activeEventService = eventService ?? createEventService(activeRepository);
  const activeBookingService = bookingService ?? createBookingService(activeRepository, paymentGateway, { now });

  const activeRouter =
    router ??
    registerApiRoutes(new Router(), {
      authService: activeAuthService,
      eventService: activeEventService,
      bookingService: activeBookingService,
      tokenSecret,
      now,
    });

  if (!activeRouter.match('GET', '/health')) {
    activeRouter.get('/health', () => ({ status: 200, body: { status: 'ok' } }));
  }

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      const method = (request.method ?? 'GET').toUpperCase();
      const route = activeRouter.match(method, url.pathname);
      const body = await readJsonBody(request);

      if (route) {
        const result = await route.handler({ request, url, params: route.params, body });
        sendJson(response, result?.status ?? 200, result?.body ?? result ?? null);
      } else if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        sendError(response, 404, 'NOT_FOUND', 'API route not found');
      } else if (method === 'GET' || method === 'HEAD') {
        await servePublicFile(response, url.pathname, publicDirectory, method);
      } else {
        sendError(response, 404, 'NOT_FOUND', 'Route not found');
      }
    } catch (error) {
      if (response.headersSent) {
        response.destroy(error);
        return;
      }
      if (error instanceof DomainError) {
        const status = DOMAIN_ERROR_STATUS[error.code] ?? 400;
        sendError(response, status, error.code, error.message);
        return;
      }
      sendError(response, 500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    }
  });

  if (ownedDb) {
    server.on('close', () => {
      ownedDb.close();
    });
  }

  return server;
}
