import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { awayTimeoutMs, createActivity, idleTimeoutMs, sessionLifetimeMs } from '../server/activity.mjs';
import { hashPassword, normalizeIdentifier, setupAuth } from '../server/auth.mjs';
import { openDatabase, seedDemo } from '../server/db.mjs';

const start = Date.UTC(2026, 0, 1);
const minute = 60 * 1000;
const customer = { id: 'activity-customer', email: 'activity-test@ustatap.test', password: 'ActivityOnlyLocal2026!' };

function insertCustomer(db, passwordHash) {
  db.prepare(`
    INSERT INTO users (id, role, first_name, last_name, email, password_hash, status, verified, created_at)
    VALUES (?, 'customer', 'Ayan', 'Əli', ?, ?, 'approved', 1, ?)
  `).run(customer.id, customer.email, passwordHash, new Date(start).toISOString());
}

async function route(auth, pathname, { method = 'GET', token, body } = {}) {
  const identity = auth.authenticate(token ? 'Bearer ' + token : null);
  let result;
  const ctx = {
    ...identity,
    url: new URL(pathname, 'http://localhost'),
    request: { method, socket: {} },
    readJson: async () => body,
    revalidateStreams() {},
    fail(status, code) { throw Object.assign(new Error(code), { status, code }); },
    send(status, payload) { result = { status, payload }; },
  };
  assert.equal(await auth.route(ctx), true);
  return result.payload;
}

test('only meaningful activity renews a session, and active devices remain independent', async () => {
  const db = openDatabase(':memory:');
  try {
    insertCustomer(db, await hashPassword(customer.password));
    let now = start;
    const auth = await setupAuth(db, { clock: () => now });
    const login = () => route(auth, '/api/auth/login', {
      method: 'POST', body: { identifier: customer.email, password: customer.password },
    });
    const first = await login();
    assert.equal(first.user.idleExpiresAt, start + idleTimeoutMs);
    assert.equal(auth.activity.status(customer.id, true), 'online');
    assert.equal(auth.activity.status(customer.id, false), 'offline');

    now += awayTimeoutMs;
    assert.equal((await route(auth, '/api/me', { token: first.token })).activityAt, start);
    assert.equal(auth.activity.status(customer.id, true), 'away');

    const second = await login();
    assert.notEqual(first.token, second.token);
    assert.equal(auth.activity.status(customer.id, true), 'online');
    now = start + idleTimeoutMs - minute;
    const secondInteraction = await route(auth, '/api/activity', { method: 'POST', token: second.token });
    assert.equal(secondInteraction.activityAt, now);
    assert.equal(secondInteraction.idleExpiresAt, now + idleTimeoutMs);
    assert.equal(auth.activity.status(customer.id, true), 'online');
    assert.equal((await route(auth, '/api/me', { token: first.token })).activityAt, start);
    assert.equal((await route(auth, '/api/me', { token: second.token })).activityAt, now);

    now = start + idleTimeoutMs;
    assert.equal(auth.authenticate('Bearer ' + first.token).idleExpired, true);
    await assert.rejects(route(auth, '/api/activity', { method: 'POST', token: first.token }),
      { status: 401, code: 'session_expired' });
    await assert.rejects(route(auth, '/api/me', { token: first.token }), { status: 401, code: 'session_expired' });
    assert.equal((await route(auth, '/api/me', { token: second.token })).id, customer.id);
    assert.equal(auth.activity.status(customer.id, true), 'online');

    await route(auth, '/api/auth/logout', { method: 'POST', token: second.token });
    await assert.rejects(route(auth, '/api/me', { token: second.token }), { status: 401, code: 'auth_required' });
  } finally {
    db.close();
  }
});

test('manual customer visibility survives reconnects and database restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ustatap-activity-'));
  const path = join(directory, 'market.sqlite');
  let db = openDatabase(path);
  try {
    insertCustomer(db, await hashPassword(customer.password));
    let now = start;
    let auth = await setupAuth(db, { clock: () => now });
    const { token } = await route(auth, '/api/auth/login', {
      method: 'POST', body: { identifier: customer.email, password: customer.password },
    });
    const select = visibility => route(auth, '/api/me/presence', {
      method: 'PATCH', token, body: { visibility },
    });

    assert.equal((await select('offline')).visibility, 'offline');
    now += minute;
    await route(auth, '/api/activity', { method: 'POST', token });
    assert.deepEqual(auth.activity.read(customer.id), { visibility: 'offline', activityAt: now });
    assert.equal(auth.activity.status(customer.id, true), 'offline');

    db.close();
    db = openDatabase(path);
    auth = await setupAuth(db, { clock: () => now });
    assert.equal((await route(auth, '/api/me', { token })).visibility, 'offline');
    assert.equal(auth.activity.status(customer.id, true), 'offline');
    await assert.rejects(select('busy'), { status: 400, code: 'invalid_availability' });
    assert.equal((await select('away')).visibility, 'away');
    await route(auth, '/api/activity', { method: 'POST', token });
    assert.equal(auth.activity.status(customer.id, true), 'away');
    assert.equal(auth.activity.status(customer.id, false), 'offline');
    assert.equal((await route(auth, '/api/me', { token })).visibility, 'away');
    assert.equal((await select('online')).visibility, 'online');
    assert.equal(auth.activity.status(customer.id, false), 'offline');
    assert.equal(auth.activity.status(customer.id, true), 'online');
    now += awayTimeoutMs;
    assert.equal(auth.activity.status(customer.id, true), 'away');
  } finally {
    db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('legacy sessions migrate to the original issuance time without changing account data', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ustatap-legacy-'));
  const path = join(directory, 'market.sqlite');
  let db = openDatabase(path);
  try {
    insertCustomer(db, await hashPassword(customer.password));
    db.exec('DROP TABLE user_activity; ALTER TABLE sessions DROP COLUMN last_activity_at');
    const token = 'a'.repeat(43);
    const digest = createHash('sha256').update(token).digest('hex');
    db.prepare('INSERT INTO sessions (digest, user_id, expires_at) VALUES (?, ?, ?)')
      .run(digest, customer.id, start + sessionLifetimeMs);
    db.close();

    db = openDatabase(path);
    let now = start + minute;
    const activity = createActivity(db, {
      clock: () => now,
      awayAfterMs: 2 * minute,
      idleAfterMs: 3 * minute,
    });
    assert.deepEqual(activity.read(customer.id), { activityAt: start, visibility: 'online' });
    assert.equal(activity.lookup(digest).user.email, customer.email);
    now = start + 2 * minute;
    assert.equal(activity.status(customer.id, true), 'away');
    now = start + 3 * minute;
    assert.equal(activity.lookup(digest).idleExpired, true);
    assert.equal(activity.record(digest), null);
    assert.equal(activity.read(customer.id).activityAt, start);
  } finally {
    db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('availability migration keeps manual states, profiles and dependent rows', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ustatap-availability-'));
  const path = join(directory, 'market.sqlite');
  let db = openDatabase(path);
  try {
    seedDemo(db, 'unused-test-hash');
    db.prepare(`
      INSERT INTO user_activity (user_id, last_activity_at, customer_visibility)
      VALUES ('demo-customer', ?, 'offline')
    `).run(start);
    db.exec(`
      INSERT INTO conversations (id, customer_id, professional_id, created_at, updated_at)
      VALUES ('legacy-chat', 'demo-customer', 'usta-rasim', '2026-01-01', '2026-01-01');

      ALTER TABLE user_activity RENAME COLUMN customer_visibility TO new_visibility;
      ALTER TABLE user_activity ADD COLUMN customer_visibility TEXT NOT NULL DEFAULT 'online'
        CHECK (customer_visibility IN ('online', 'offline'));
      UPDATE user_activity SET customer_visibility = new_visibility;
      ALTER TABLE user_activity DROP COLUMN new_visibility;

      ALTER TABLE professionals RENAME COLUMN availability TO new_availability;
      ALTER TABLE professionals ADD COLUMN availability TEXT NOT NULL DEFAULT 'away'
        CHECK (availability IN ('online', 'away', 'busy'));
      UPDATE professionals SET availability = new_availability;
      ALTER TABLE professionals DROP COLUMN new_availability;
    `);
    db.close();

    db = openDatabase(path);
    assert.equal(db.prepare("SELECT availability FROM professionals WHERE id = 'usta-rasim'").get().availability, 'busy');
    assert.equal(db.prepare("SELECT professional_id FROM conversations WHERE id = 'legacy-chat'").get().professional_id,
      'usta-rasim');
    assert.equal(db.prepare("SELECT professional_id FROM projects WHERE id = 'work-rasim'").get().professional_id,
      'usta-rasim');
    assert.deepEqual(createActivity(db).read('demo-customer'), { activityAt: start, visibility: 'offline' });
    db.exec(`
      UPDATE professionals SET availability = 'offline' WHERE id = 'usta-rasim';
      UPDATE user_activity SET customer_visibility = 'away' WHERE user_id = 'demo-customer';
    `);
    db.close();

    db = openDatabase(path);
    assert.equal(db.prepare("SELECT availability FROM professionals WHERE id = 'usta-rasim'").get().availability,
      'offline');
    assert.equal(createActivity(db).read('demo-customer').visibility, 'away');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('authoritative phone normalization accepts valid local and international formats', () => {
  assert.equal(normalizeIdentifier('050 000 00 00', 'phone'), '+994500000000');
  assert.equal(normalizeIdentifier('994 50 000 00 00', 'phone'), '+994500000000');
  assert.equal(normalizeIdentifier(' +1 (202) 555-0107 '), '+12025550107');
  assert.equal(normalizeIdentifier('+44 20 7946 0958'), '+442079460958');
  assert.equal(normalizeIdentifier('+12345678'), null);
  assert.equal(normalizeIdentifier('Call 050 000 00 00'), null);
  assert.equal(normalizeIdentifier('+1 (202) 555-0107 ext. 7'), null);
});
