import { config } from './config.js';
import { createAppServer } from './http/app.js';

const server = createAppServer({ dbPath: config.dbPath });

server.listen(config.port, config.host, () => {
  const address = server.address();
  const activePort = typeof address === 'object' && address ? address.port : config.port;
  console.log(`iivent server listening on http://${config.host}:${activePort} (db: ${config.dbPath})`);
});

function shutdown(signal) {
  console.log(`Received ${signal}, closing server...`);
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
