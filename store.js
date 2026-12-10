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

  const insert = db.prepare('INSERT INTO reminders (id, nudge_at, status, payload) VALUES (?, ?, ?, ?)');
  const update = db.prepare('UPDATE reminders SET nudge_at = ?, status = ?, payload = ? WHERE id = ?');

  function get(id) {
    const row = db.prepare('SELECT payload FROM reminders WHERE id = ?').get(id);
    return row ? JSON.parse(row.payload) : null;
  }

  return {
    accounts: createAccounts(db),
    get,
    list(dueAt) {
      const rows = dueAt
        ? db.prepare("SELECT payload FROM reminders WHERE status IN ('upcoming', 'snoozed') AND nudge_at <= ? ORDER BY nudge_at, id").all(dueAt)
        : db.prepare('SELECT payload FROM reminders ORDER BY nudge_at, id').all();
      return rows.map(row => JSON.parse(row.payload));
    },
    insertAll(reminders) {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const reminder of reminders) {
          insert.run(reminder.id, reminder.nudgeAt, reminder.status, JSON.stringify(reminder));
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    update(reminder) {
      update.run(reminder.nudgeAt, reminder.status, JSON.stringify(reminder), reminder.id);
    },
    remove(id) {
      return db.prepare('DELETE FROM reminders WHERE id = ?').run(id).changes > 0;
    },
    audio(id) {
      return db.prepare('SELECT audio FROM reminders WHERE id = ?').get(id)?.audio;
    },
    saveAudio(id, audio) {
      return db.prepare('UPDATE reminders SET audio = ? WHERE id = ?').run(audio, id).changes > 0;
    },
    close() {
      db.close();
    },
  };
}
