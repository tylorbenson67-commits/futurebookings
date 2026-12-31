'use strict';

const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');

const transactionClient = new AsyncLocalStorage();

const sqliteSchema = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'customer',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY,
    reference TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    item_id TEXT NOT NULL,
    item_name TEXT NOT NULL,
    room_index INTEGER,
    checkin TEXT NOT NULL,
    checkout TEXT NOT NULL,
    adults INTEGER NOT NULL,
    children INTEGER NOT NULL,
    rooms INTEGER NOT NULL,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL,
    requests TEXT NOT NULL DEFAULT '',
    total INTEGER NOT NULL,
    total_minor INTEGER,
    currency TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'confirmed',
    payment_status TEXT NOT NULL DEFAULT 'pay_at_property',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS email_outbox (
    id TEXT PRIMARY KEY,
    booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    to_email TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS subscribers (
    email TEXT PRIMARY KEY COLLATE NOCASE,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS places (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    city TEXT NOT NULL,
    country TEXT NOT NULL,
    location TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    image TEXT NOT NULL,
    rooms TEXT NOT NULL,
    amenities TEXT NOT NULL DEFAULT '[]',
    free_cancellation INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS places_business_idx ON places(business_id);
  CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    booking_id TEXT REFERENCES bookings(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL CHECK (amount > 0),
    currency TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    card_brand TEXT,
    card_last4 TEXT,
    failure_code TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    succeeded_at TEXT,
    refunded_at TEXT
  );
  CREATE INDEX IF NOT EXISTS payments_user_idx ON payments(user_id, created_at);
  CREATE TABLE IF NOT EXISTS payment_refunds (
    id TEXT PRIMARY KEY,
    payment_id TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL CHECK (amount > 0),
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS phone_calls (
    call_sid TEXT PRIMARY KEY,
    from_number TEXT NOT NULL,
    to_number TEXT NOT NULL,
    status TEXT NOT NULL,
    booking_reference TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS phone_messages (
    id TEXT PRIMARY KEY,
    call_sid TEXT NOT NULL REFERENCES phone_calls(call_sid) ON DELETE CASCADE,
    booking_id TEXT REFERENCES bookings(id) ON DELETE SET NULL,
    business_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    caller_number TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    recording_sid TEXT,
    recording_url TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS phone_messages_created_idx ON phone_messages(created_at);
  CREATE INDEX IF NOT EXISTS phone_messages_call_idx ON phone_messages(call_sid);
`;

const postgresSchema = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'customer',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY,
    reference TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    item_id TEXT NOT NULL,
    item_name TEXT NOT NULL,
    room_index INTEGER,
    checkin TEXT NOT NULL,
    checkout TEXT NOT NULL,
    adults INTEGER NOT NULL,
    children INTEGER NOT NULL,
    rooms INTEGER NOT NULL,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL,
    requests TEXT NOT NULL DEFAULT '',
    total DOUBLE PRECISION NOT NULL,
    total_minor INTEGER,
    currency TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'confirmed',
    payment_status TEXT NOT NULL DEFAULT 'pay_at_property',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS email_outbox (
    id TEXT PRIMARY KEY,
    booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    to_email TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS subscribers (
    email TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS places (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    city TEXT NOT NULL,
    country TEXT NOT NULL,
    location TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    image TEXT NOT NULL,
    rooms TEXT NOT NULL,
    amenities TEXT NOT NULL DEFAULT '[]',
    free_cancellation INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS places_business_idx ON places(business_id);
  CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    booking_id TEXT REFERENCES bookings(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL CHECK (amount > 0),
    currency TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    card_brand TEXT,
    card_last4 TEXT,
    failure_code TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    succeeded_at TEXT,
    refunded_at TEXT
  );
  CREATE INDEX IF NOT EXISTS payments_user_idx ON payments(user_id, created_at);
  CREATE TABLE IF NOT EXISTS payment_refunds (
    id TEXT PRIMARY KEY,
    payment_id TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL CHECK (amount > 0),
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS phone_calls (
    call_sid TEXT PRIMARY KEY,
    from_number TEXT NOT NULL,
    to_number TEXT NOT NULL,
    status TEXT NOT NULL,
    booking_reference TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS phone_messages (
    id TEXT PRIMARY KEY,
    call_sid TEXT NOT NULL REFERENCES phone_calls(call_sid) ON DELETE CASCADE,
    booking_id TEXT REFERENCES bookings(id) ON DELETE SET NULL,
    business_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    caller_number TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    recording_sid TEXT,
    recording_url TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS phone_messages_created_idx ON phone_messages(created_at);
  CREATE INDEX IF NOT EXISTS phone_messages_call_idx ON phone_messages(call_sid);
  ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'customer';
  ALTER TABLE bookings ADD COLUMN IF NOT EXISTS total_minor INTEGER;
  ALTER TABLE phone_messages ADD COLUMN IF NOT EXISTS business_id TEXT REFERENCES users(id) ON DELETE CASCADE;
  ALTER TABLE places ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '';
`;

function sqliteParams(params) {
  return params.map(value => {
    if (value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    return value;
  });
}

class DatabaseAdapter {
  constructor() {
    this.postgres = Boolean(process.env.DATABASE_URL);
    this.transactionQueue = Promise.resolve();
    if (this.postgres) {
      const { Pool } = require('pg');
      this.pool = new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: process.env.PGSSL === 'false' ? false : { rejectUnauthorized: false }
      });
      this.sqlite = null;
    } else {
      const Database = require('better-sqlite3');
      const dataDirectory = process.env.FUTURE_DATA_DIR
        ? path.resolve(process.env.FUTURE_DATA_DIR)
        : path.join(__dirname, 'data');
      fs.mkdirSync(dataDirectory, { recursive: true });
      this.sqlite = new Database(path.join(dataDirectory, 'future.db'));
      this.sqlite.pragma('journal_mode = WAL');
      this.sqlite.pragma('foreign_keys = ON');
      this.sqlite.pragma('busy_timeout = 5000');
      this.pool = null;
    }
  }

  normalize(sql) {
    if (!this.postgres) return sql;
    let index = 0;
    return sql.replace(/\?/g, () => `$${++index}`);
  }

  async init() {
    if (this.postgres) {
      await this.pool.query(postgresSchema);
      return;
    }
    this.sqlite.exec(sqliteSchema);
    if (!this.sqlite.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'role')) {
      this.sqlite.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'customer'");
    }
    if (!this.sqlite.prepare('PRAGMA table_info(bookings)').all().some(column => column.name === 'total_minor')) {
      this.sqlite.exec('ALTER TABLE bookings ADD COLUMN total_minor INTEGER');
    }
    if (!this.sqlite.prepare('PRAGMA table_info(phone_messages)').all().some(column => column.name === 'business_id')) {
      this.sqlite.exec('ALTER TABLE phone_messages ADD COLUMN business_id TEXT REFERENCES users(id) ON DELETE CASCADE');
    }
    if (!this.sqlite.prepare('PRAGMA table_info(places)').all().some(column => column.name === 'phone')) {
      this.sqlite.exec("ALTER TABLE places ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
    }
  }

  async all(sql, params = []) {
    if (this.postgres) {
      const client = transactionClient.getStore() || this.pool;
      const result = await client.query(this.normalize(sql), params);
      return result.rows;
    }
    return this.sqlite.prepare(sql).all(...sqliteParams(params));
  }

  async get(sql, params = []) {
    const rows = await this.all(sql, params);
    return rows[0] || null;
  }

  async run(sql, params = []) {
    if (this.postgres) {
      let statement = this.normalize(sql);
      if (/^\s*INSERT\s+OR\s+IGNORE/i.test(sql)) {
        statement = statement.replace(/^\s*INSERT\s+OR\s+IGNORE\s+INTO/i, 'INSERT INTO');
        statement = `${statement.replace(/;\s*$/, '')} ON CONFLICT DO NOTHING`;
      }
      const client = transactionClient.getStore() || this.pool;
      const result = await client.query(statement, params);
      return { changes: result.rowCount, rowCount: result.rowCount };
    }
    const result = this.sqlite.prepare(sql).run(...sqliteParams(params));
    return { changes: result.changes };
  }

  async transaction(callback) {
    if (this.postgres) {
      const client = await this.pool.connect();
      return transactionClient.run(client, async () => {
        await client.query('BEGIN');
        try {
          const result = await callback(this);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      });
    }

    const execute = async () => {
      this.sqlite.exec('BEGIN');
      try {
        const result = await callback(this);
        this.sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        this.sqlite.exec('ROLLBACK');
        throw error;
      }
    };
    const result = this.transactionQueue.then(execute, execute);
    this.transactionQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  async close() {
    if (this.postgres) {
      if (this.pool) await this.pool.end();
      return;
    }
    if (this.sqlite) this.sqlite.close();
  }
}

module.exports = new DatabaseAdapter();
module.exports.DatabaseAdapter = DatabaseAdapter;
