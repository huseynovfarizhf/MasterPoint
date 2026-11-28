import assert from 'node:assert/strict';
import test from 'node:test';
import { idleTimeoutMs } from '../server/activity.mjs';
import { openDatabase } from '../server/db.mjs';
import { createNotifications } from '../server/notifications.mjs';

test('mobile push is scoped to opted-in devices with active sessions and uses generic text', async () => {
  const db = openDatabase(':memory:');
  const now = Date.now();
  let delivery;
  const sent = new Promise(resolve => { delivery = resolve; });
  try {
    db.prepare(`
      INSERT INTO users (id, role, first_name, last_name, email, password_hash, status, verified, created_at)
      VALUES ('recipient', 'customer', 'Test', 'Recipient', 'recipient@example.test', 'test-only', 'approved', 1, ?)
    `).run(new Date(now).toISOString());
    const session = db.prepare('INSERT INTO sessions (digest, user_id, expires_at, last_activity_at) VALUES (?, ?, ?, ?)');
    session.run('active', 'recipient', now + 86400_000, now);
    session.run('idle', 'recipient', now + 86400_000, now - idleTimeoutMs - 1000);

    const notifications = createNotifications(db, {
      enabled: true,
      fetchRequest: async (url, { body }) => {
        delivery({ url, messages: JSON.parse(body) });
        return Response.json({ data: [{ status: 'ok' }] });
      },
    });
    const user = { id: 'recipient', role: 'customer' };
    const register = (digest, id, token) => notifications.register({
      digest,
      fail(status, code) { throw new Error(status + ' ' + code); },
    }, id, user, { token, locale: 'en' });
    register('active', 'install-one-active', 'ExpoPushToken[activeTOKEN123]');
    register('idle', 'install-two-expired', 'ExpoPushToken[expiredTOKEN123]');

    notifications.message('recipient', 'conversation-id', () => true);
    const result = await sent;
    assert.match(result.url, /^https:\/\/exp\.host\//);
    assert.equal(result.messages.length, 1);
    assert.equal(result.messages[0].to, 'ExpoPushToken[activeTOKEN123]');
    assert.equal(result.messages[0].body, 'You have a new message.');
    assert.deepEqual(result.messages[0].data, { type: 'chat', conversationId: 'conversation-id' });
  } finally {
    db.close();
  }
});
