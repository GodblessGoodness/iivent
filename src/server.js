import { config } from './config.js';
import { openDatabase } from './db/connection.js';
import { createAppServer } from './http/app.js';
import { createMockPaymentGateway } from './lib/mockPaymentGateway.js';
import { createSqliteRepository } from './repositories/sqlite.js';
import { createBookingService } from './services/bookingService.js';
import { createEventService } from './services/eventService.js';
import { createExpirationWorker } from './services/expirationWorker.js';

const db = openDatabase(config.dbPath);
const repository = createSqliteRepository(db);
const paymentGateway = createMockPaymentGateway();
const eventService = createEventService(repository);
const bookingService = createBookingService(repository, paymentGateway);
const expirationWorker = createExpirationWorker({ bookingService });

const server = createAppServer({
  repository,
  paymentGateway,
  eventService,
  bookingService,
});

server.listen(config.port, config.host, () => {
  const address = server.address();
  const activePort = typeof address === 'object' && address ? address.port : config.port;
  expirationWorker.start();
  console.log(`iivent server listening on http://${config.host}:${activePort} (db: ${config.dbPath})`);
});

function shutdown(signal) {
  console.log(`Received ${signal}, closing server...`);
  expirationWorker.stop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
