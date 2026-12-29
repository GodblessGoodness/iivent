import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const SCHEMA_PATH = fileURLToPath(new URL('./schema.sql', import.meta.url));
const SCHEMA_SQL = readFileSync(SCHEMA_PATH, 'utf8');

function ensureColumn(db, tableName, columnName, columnDef) {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all();
  if (!columns.some((col) => col.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnDef};`);
  }
}

function migrateSchema(db) {
  ensureColumn(db, 'bookings', 'expires_at', 'expires_at TEXT');
  ensureColumn(
    db,
    'waitlist',
    'status',
    "status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'offered', 'claimed', 'expired', 'cancelled'))",
  );
  ensureColumn(db, 'waitlist', 'offer_expires_at', 'offer_expires_at TEXT');
  ensureColumn(db, 'waitlist', 'offered_booking_id', 'offered_booking_id TEXT');
}

export function openDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec(SCHEMA_SQL);
  migrateSchema(db);
  return db;
}
