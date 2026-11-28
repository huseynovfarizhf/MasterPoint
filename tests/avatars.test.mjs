import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { avatarRoutes, professionalAvatar } from '../server/avatars.mjs';
import { openDatabase } from '../server/db.mjs';

function seed(db) {
  const insert = db.prepare(`
    INSERT INTO users (id, first_name, last_name, role, status, verified, email, password_hash, created_at)
    VALUES (?, 'Test', 'Account', ?, ?, 1, ?, 'test-hash', '2026-11-01T00:00:00Z')
  `);
  for (const [id, role, status] of [
    ['provider', 'professional', 'approved'],
    ['buyer', 'customer', 'approved'],
    ['pending', 'customer', 'pending'],
    ['admin', 'admin', 'approved'],
  ]) insert.run(id, role, status, id + '@example.test');
  db.exec(`
    INSERT INTO professionals (id, user_id, city_id, district_id, category_id, bio, availability, avatar, created_at)
    VALUES ('pro', 'provider', 'baku', 'yasamal', 'plumbing', 'Example', 'online', '/demo/avatar-1.jpg', '2026-11-01T00:00:00Z')
  `);
}

async function call(db, method, path, userId, body) {
  let reply;
  const changedProfiles = [];
  const ctx = {
    db,
    url: new URL('https://example.test/api' + path),
    request: { method },
    response: {
      writeHead(status, headers) { reply = { status, headers }; },
      end(value) { reply.body = value; },
    },
    readJson: async () => body,
    send(status, value) { reply = { status, body: value }; },
    fail(status, code) { throw Object.assign(new Error(code), { status }); },
    profileChanged(id) { changedProfiles.push(id); },
  };
  const requireApproved = (ctx, roles) => {
    const user = userId ? db.prepare('SELECT * FROM users WHERE id = ?').get(userId) : null;
    if (!user) ctx.fail(401, 'auth_required');
    if (user.status !== 'approved' || !user.verified || !roles.includes(user.role)) ctx.fail(403, 'forbidden');
    return user;
  };
  try {
    assert.equal(await avatarRoutes(ctx, requireApproved, () => {}), true);
    return { ...reply, changedProfiles };
  } catch (error) {
    if (!error.status) throw error;
    return { status: error.status, code: error.message };
  }
}

function providerImage(db) {
  const profile = db.prepare(`
    SELECT p.avatar, a.id AS uploaded_avatar_id, a.user_id AS avatar_owner_id FROM professionals p
    LEFT JOIN user_avatars a ON a.user_id = p.user_id WHERE p.id = 'pro'
  `).get();
  return professionalAvatar(profile);
}

async function photo() {
  const bytes = await sharp({ create: { width: 700, height: 900, channels: 3, background: '#3355cc' } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  return 'data:image/jpeg;base64,' + bytes.toString('base64');
}

test('professional photos are normalized, persist across restart, and invalidate older public versions', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ustatap-avatar-test-'));
  const database = join(directory, 'app.sqlite');
  let db = openDatabase(database);
  try {
    seed(db);
    assert.equal(providerImage(db), '/demo/avatar-1.jpg');
    assert.deepEqual((await call(db, 'GET', '/me/avatar', 'provider')).body, { avatar: '/demo/avatar-1.jpg' });
    const image = await photo();
    const result = await call(db, 'PUT', '/me/avatar', 'provider', { image });
    assert.equal(result.status, 200);
    assert.deepEqual(result.changedProfiles, ['pro']);
    assert.match(result.body.avatar, /^data:image\/webp;base64,/);
    const first = providerImage(db);
    const firstPath = first.slice('/api'.length);
    assert.match(first, /^\/api\/avatars\//);
    db.close();
    db = openDatabase(database);
    assert.deepEqual((await call(db, 'GET', '/me/avatar', 'provider')).body, result.body);

    const original = await call(db, 'GET', firstPath);
    assert.equal(original.status, 200);
    assert.equal(original.headers['Cache-Control'], 'no-store');
    const metadata = await sharp(original.body).metadata();
    assert.equal(metadata.width, 512);
    assert.equal(metadata.height, 512);
    assert.equal(metadata.format, 'webp');
    assert.equal(metadata.exif, undefined);
    assert.equal((await call(db, 'HEAD', firstPath)).body, undefined);

    assert.equal((await call(db, 'PUT', '/me/avatar', 'provider', { image })).status, 200);
    const replacement = providerImage(db);
    assert.notEqual(replacement, first);
    assert.equal((await call(db, 'GET', firstPath)).status, 404);
    const replacementPath = replacement.slice('/api'.length);
    db.prepare("UPDATE users SET status = 'blocked' WHERE id = 'provider'").run();
    assert.equal((await call(db, 'GET', replacementPath)).status, 404);
    db.prepare("UPDATE users SET status = 'approved' WHERE id = 'provider'").run();

    assert.deepEqual((await call(db, 'DELETE', '/me/avatar', 'provider')).body, { avatar: null });
    assert.equal(providerImage(db), null);
    assert.equal((await call(db, 'GET', replacementPath)).status, 404);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('customer photos stay private and upload rejects unauthorized accounts and invalid files', async t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  seed(db);
  assert.equal((await call(db, 'GET', '/me/avatar')).status, 401);
  assert.equal((await call(db, 'PUT', '/me/avatar', 'pending')).status, 403);
  assert.equal((await call(db, 'DELETE', '/me/avatar', 'admin')).status, 403);
  const image = await photo();
  assert.equal((await call(db, 'PUT', '/me/avatar', 'buyer', { image: image.replace('jpeg', 'png') })).code, 'invalid_image');
  assert.equal((await call(db, 'PUT', '/me/avatar', 'buyer', { image: '/demo/avatar-1.jpg' })).code, 'invalid_image');
  assert.equal((await call(db, 'PUT', '/me/avatar', 'buyer', { image: 'data:image/jpeg;base64,' + 'A'.repeat(4_194_308) })).code, 'invalid_image');
  const result = await call(db, 'PUT', '/me/avatar', 'buyer', { image });
  assert.equal(result.status, 200);
  assert.deepEqual(result.changedProfiles, []);
  const { id } = db.prepare('SELECT id FROM user_avatars WHERE user_id = ?').get('buyer');
  assert.equal((await call(db, 'GET', '/avatars/' + id)).status, 404);
  assert.deepEqual((await call(db, 'GET', '/me/avatar', 'buyer')).body, result.body);
  assert.deepEqual((await call(db, 'DELETE', '/me/avatar', 'buyer')).body, { avatar: null });
  assert.equal(db.prepare('SELECT id FROM user_avatars WHERE user_id = ?').get('buyer'), undefined);
});
