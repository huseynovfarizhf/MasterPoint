export const sessionLifetimeMs = 7 * 24 * 60 * 60 * 1000;
export const idleTimeoutMs = 2 * 60 * 60 * 1000;
export const awayTimeoutMs = 15 * 60 * 1000;
export const customerVisibilityStates = ['online', 'offline', 'away'];
export const professionalAvailabilityStates = [...customerVisibilityStates, 'busy'];

const availabilityConstraint = 'manual_availability_states';

function availabilityColumn(column, defaultValue, choices) {
  const allowed = choices.map(choice => "'" + choice + "'").join(', ');
  return `${column} TEXT NOT NULL DEFAULT '${defaultValue}' CONSTRAINT ${availabilityConstraint}
    CHECK (${column} IN (${allowed}))`;
}

const customerVisibilityColumn = availabilityColumn('customer_visibility', 'online', customerVisibilityStates);
export const professionalAvailabilityColumn = availabilityColumn('availability', 'away', professionalAvailabilityStates);

function migrateAvailabilityColumn(db, table, column, definition) {
  const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table);
  if (schema.sql.includes('CONSTRAINT ' + availabilityConstraint)) return;
  // Replace only the constrained column so foreign keys continue to reference the same table.
  db.exec(`
    ALTER TABLE ${table} RENAME COLUMN ${column} TO previous_availability;
    ALTER TABLE ${table} ADD COLUMN ${definition};
    UPDATE ${table} SET ${column} = previous_availability;
    ALTER TABLE ${table} DROP COLUMN previous_availability;
  `);
}

export function initActivity(db) {
  const columns = db.prepare('PRAGMA table_info(sessions)').all();
  if (!columns.some(column => column.name === 'last_activity_at')) {
    db.exec('ALTER TABLE sessions ADD COLUMN last_activity_at INTEGER NOT NULL DEFAULT 0');
    // Legacy sessions store their original issue time as a fixed seven-day expiry.
    db.prepare('UPDATE sessions SET last_activity_at = max(0, expires_at - ?)').run(sessionLifetimeMs);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_activity (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      last_activity_at INTEGER NOT NULL DEFAULT 0,
      ${customerVisibilityColumn}
    ) STRICT;
    INSERT OR IGNORE INTO user_activity (user_id, last_activity_at)
      SELECT user_id, max(last_activity_at) FROM sessions GROUP BY user_id;
  `);
  migrateAvailabilityColumn(db, 'user_activity', 'customer_visibility', customerVisibilityColumn);
  migrateAvailabilityColumn(db, 'professionals', 'availability', professionalAvailabilityColumn);
}

export function createActivity(db, {
  clock = Date.now, awayAfterMs = awayTimeoutMs, idleAfterMs = idleTimeoutMs,
} = {}) {
  const accountActivity = db.prepare('SELECT * FROM user_activity WHERE user_id = ?');
  const session = db.prepare(`
    SELECT u.*, s.last_activity_at AS session_activity_at, s.expires_at AS session_expires_at
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.digest = ?
  `);
  const add = db.prepare('INSERT INTO sessions (digest, user_id, expires_at, last_activity_at) VALUES (?, ?, ?, ?)');
  const prune = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  const touch = db.prepare(`
    UPDATE sessions SET last_activity_at = max(last_activity_at, ?)
    WHERE digest = ? AND expires_at > ? AND last_activity_at > ?
    RETURNING user_id, last_activity_at, expires_at
  `);
  const remember = db.prepare(`
    INSERT INTO user_activity (user_id, last_activity_at) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET last_activity_at = max(last_activity_at, excluded.last_activity_at)
  `);
  const changeVisibility = db.prepare('UPDATE user_activity SET customer_visibility = ? WHERE user_id = ?');
  const invalid = { user: null, info: null, idleExpired: false };

  function info(activityAt, expiresAt) {
    return { activityAt, idleExpiresAt: Math.min(expiresAt, activityAt + idleAfterMs) };
  }

  function read(userId) {
    const stored = accountActivity.get(userId);
    return {
      activityAt: stored?.last_activity_at || null,
      visibility: stored?.customer_visibility ?? 'online',
    };
  }

  function lookup(digest) {
    if (!digest) return invalid;
    const row = session.get(digest);
    if (!row) return invalid;
    const { session_activity_at: activityAt, session_expires_at: expiresAt, ...user } = row;
    const now = clock();
    if (expiresAt <= now) return invalid;
    if (activityAt + idleAfterMs <= now) return { ...invalid, idleExpired: true };
    return { user, info: info(activityAt, expiresAt), idleExpired: false };
  }

  function updateSession(digest, onUpdate) {
    if (!digest) return null;
    db.exec('BEGIN IMMEDIATE');
    try {
      const now = clock();
      const row = touch.get(now, digest, now, now - idleAfterMs);
      if (row) {
        remember.run(row.user_id, row.last_activity_at);
        onUpdate?.(row.user_id);
      }
      db.exec('COMMIT');
      return row ? info(row.last_activity_at, row.expires_at) : null;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    read,
    lookup,
    status(userId, connected) {
      if (!connected) return 'offline';
      const { activityAt, visibility } = read(userId);
      if (visibility !== 'online') return visibility;
      return activityAt !== null && clock() - activityAt < awayAfterMs ? 'online' : 'away';
    },
    addSession(digest, userId) {
      const now = clock();
      const expiresAt = now + sessionLifetimeMs;
      prune.run(now);
      add.run(digest, userId, expiresAt, now);
      remember.run(userId, now);
      return info(now, expiresAt);
    },
    record: digest => updateSession(digest),
    setCustomerVisibility(digest, visibility) {
      return updateSession(digest, userId => changeVisibility.run(visibility, userId));
    },
  };
}
