import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createAccounts } from './accounts.js';

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY,
      nudge_at TEXT NOT NULL,
      status TEXT NOT NULL,
      payload TEXT NOT NULL,
      audio BLOB
    );
    CREATE INDEX IF NOT EXISTS reminders_due ON reminders(status, nudge_at);
  `);

  const accounts = createAccounts(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('PRAGMA table_info(reminders)').all().some(column => column.name === 'account_id')) {
      db.exec('ALTER TABLE reminders ADD COLUMN account_id TEXT REFERENCES accounts(id)');
    }
    db.exec('CREATE INDEX IF NOT EXISTS reminders_account_due ON reminders(account_id, status, nudge_at)');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  const insert = db.prepare('INSERT INTO reminders (id, nudge_at, status, payload, account_id) VALUES (?, ?, ?, ?, ?)');
  const update = db.prepare('UPDATE reminders SET nudge_at = ?, status = ?, payload = ? WHERE id = ? AND account_id = ?');

  function get(accountId, id) {
    const row = db.prepare('SELECT payload FROM reminders WHERE id = ? AND account_id = ?').get(id, accountId);
    return row ? JSON.parse(row.payload) : null;
  }

  return {
    accounts,
    get,
    list(accountId, dueAt) {
      const rows = dueAt
        ? db.prepare("SELECT payload FROM reminders WHERE account_id = ? AND status IN ('upcoming', 'snoozed') AND nudge_at <= ? ORDER BY nudge_at, id").all(accountId, dueAt)
        : db.prepare('SELECT payload FROM reminders WHERE account_id = ? ORDER BY nudge_at, id').all(accountId);
      return rows.map(row => JSON.parse(row.payload));
    },
    insertAll(accountId, reminders) {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const reminder of reminders) {
          insert.run(reminder.id, reminder.nudgeAt, reminder.status, JSON.stringify(reminder), accountId);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    update(accountId, reminder) {
      update.run(reminder.nudgeAt, reminder.status, JSON.stringify(reminder), reminder.id, accountId);
    },
    remove(accountId, id) {
      return db.prepare('DELETE FROM reminders WHERE id = ? AND account_id = ?').run(id, accountId).changes > 0;
    },
    audio(accountId, id) {
      return db.prepare('SELECT audio FROM reminders WHERE id = ? AND account_id = ?').get(id, accountId)?.audio;
    },
    saveAudio(accountId, id, audio) {
      return db.prepare('UPDATE reminders SET audio = ? WHERE id = ? AND account_id = ?').run(audio, id, accountId).changes > 0;
    },
    close() {
      db.close();
    },
  };
}
