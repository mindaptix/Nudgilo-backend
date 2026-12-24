import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError } from './reminders.js';

const deriveKey = promisify(scrypt);
const hashToken = (token) => createHash('sha256').update(token).digest('hex');
const sessionLifetime = 30 * 24 * 60 * 60 * 1000;
const invalidCredentials = () => new HttpError(401, 'Email or password is incorrect.');

export function createAccounts(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      salt TEXT NOT NULL, password_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_sessions (
      token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS account_sessions_expiry ON account_sessions(expires_at);
  `);

  const findSession = db.prepare(
    'SELECT account_id FROM account_sessions WHERE token_hash = ? AND expires_at > ?',
  );

  let activeDerivations = 0;
  const attempts = new Map();
  const dummySalt = randomBytes(16).toString('hex');

  async function passwordKey(password, salt, email) {
    const now = Date.now();
    if (activeDerivations >= 4) throw new HttpError(429, 'Please try again shortly.');
    for (const [key, limit] of attempts) {
      if (limit.until <= now) attempts.delete(key);
    }
    const limit = attempts.get(email) ?? { count: 0, until: now + 60_000 };
    if (limit.count >= 6 || (!attempts.has(email) && attempts.size >= 2000)) {
      throw new HttpError(429, 'Please try again shortly.');
    }
    limit.count++;
    attempts.set(email, limit);
    activeDerivations++;
    try {
      return await deriveKey(password, salt, 64);
    } finally {
      activeDerivations--;
    }
  }

  function session(account) {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    db.prepare('DELETE FROM account_sessions WHERE expires_at <= ?').run(now);
    db.prepare('INSERT INTO account_sessions VALUES (?, ?, ?)').run(
      hashToken(token), account.id, now + sessionLifetime,
    );
    const { id, name, email } = account;
    return { account: { id, name, email }, token };
  }

  function credentials(input, create) {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const password = typeof input.password === 'string' ? input.password : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        password.length > 128 || password.length < (create ? 8 : 1)) {
      if (!create) throw invalidCredentials();
      throw new HttpError(422, 'Enter a valid email and a password of 8 to 128 characters.');
    }
    return { email, password };
  }

  // Checks the password and returns the account, or throws the same error for
  // an unknown email and a wrong password.
  async function verify(input) {
    const { email, password } = credentials(input, false);
    const account = db.prepare('SELECT * FROM accounts WHERE email = ?').get(email);
    const key = await passwordKey(password, account?.salt ?? dummySalt, email);
    const expected = account ? Buffer.from(account.password_hash, 'hex') : Buffer.alloc(64);
    if (!timingSafeEqual(key, expected) || !account) throw invalidCredentials();
    return account;
  }

  return {
    async register(input) {
      const { email, password } = credentials(input, true);
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name || name.length > 100) throw new HttpError(422, 'Enter a name up to 100 characters.');
      const id = randomUUID();
      const salt = randomBytes(16).toString('hex');
      const key = await passwordKey(password, salt, email);
      const inserted = db.prepare(`
        INSERT INTO accounts VALUES (?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING
      `).run(id, name, email, salt, key.toString('hex'));
      if (!inserted.changes) throw new HttpError(409, 'An account with this email already exists.');
      return session({ id, name, email });
    },

    async signIn(input) {
      return session(await verify(input));
    },

    // Permanently removes the account with its sessions, reminders, and audio.
    async remove(input) {
      const { id } = await verify(input);
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM reminders WHERE account_id = ?').run(id);
        db.prepare('DELETE FROM account_sessions WHERE account_id = ?').run(id);
        db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    accountIdForToken(token) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
      return findSession.get(hashToken(token), Date.now())?.account_id ?? null;
    },

    signOut(token) {
      db.prepare('DELETE FROM account_sessions WHERE token_hash = ?').run(hashToken(token));
    },
  };
}
