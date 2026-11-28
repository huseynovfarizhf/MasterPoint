import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase, seedDemo } from '../server/db.mjs';
import { features } from '../server/features.mjs';
import { staffIdentity } from '../server/staff.mjs';

const admin = 'demo-admin';
const customer = 'demo-customer';
const professional = 'demo-usta-elvin';
const stamp = '2026-11-01T00:00:00Z';
const reason = 'Confirmed violation of the marketplace rules.';

function fixture(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  seedDemo(db, 'unused-test-hash');
  const lookup = db.prepare('SELECT * FROM users WHERE id = ?');
  const insertUser = db.prepare(`
    INSERT INTO users(id, role, first_name, last_name, email, password_hash, status, verified, created_at)
    VALUES(?, 'customer', 'Test', 'Account', ?, 'unused-test-hash', ?, ?, ?)
  `);
  for (const [id, status, verified] of [
    ['verified-pending', 'pending', 1], ['unverified-pending', 'pending', 0],
    ['approved-customer', 'approved', 1], ['blocked-customer', 'blocked', 1], ['rejected-customer', 'rejected', 1],
  ]) {
    insertUser.run(id, id + '@example.test', status, verified, stamp);
  }

  async function call(method, path, actor, body) {
    const request = { method, socket: { remoteAddress: 'loopback-fixture' } };
    const user = actor ? staffIdentity(db, lookup.get(actor)) : null;
    let reply;
    try {
      const handled = await features({
        db, request, user, url: new URL('https://example.test/api' + path),
        readJson: async () => body,
        send(status, value) { reply = { status, body: value }; },
        fail(status, code) { throw Object.assign(new Error(code), { status, code }); },
      });
      return handled ? reply : { status: 404, code: 'not_found' };
    } catch (error) {
      if (!error.status) throw error;
      return { status: error.status, code: error.code };
    }
  }

  async function operator(name, permissions) {
    const response = await call('POST', '/admin/operators', admin, {
      firstName: name, lastName: 'Operator', email: name.toLowerCase() + '@example.test',
      password: 'TestOnlyPassword2026!', permissions,
    });
    assert.equal(response.status, 201, JSON.stringify(response));
    return response.body.operator.id;
  }

  async function report(targetType, targetId, actor = customer) {
    const response = await call('POST', '/reports', actor, { targetType, targetId, reason: 'Check this submission.' });
    assert.equal(response.status, 201, JSON.stringify(response));
    return response.body.id;
  }

  return {
    db, call, operator, report,
    userStatus: id => lookup.get(id).status,
    complaint: id => db.prepare('SELECT * FROM complaints WHERE id = ?').get(id),
  };
}

test('registration operators can only approve verified pending accounts', async t => {
  const { db, call, operator, userStatus } = fixture(t);
  for (const permission of ['registration.approve', 'complaints.block']) {
    const missingView = await call('POST', '/admin/operators', admin, {
      firstName: 'Invalid', lastName: 'Operator', email: 'invalid@example.test',
      password: 'TestOnlyPassword2026!', permissions: [permission],
    });
    assert.equal(missingView.status, 400);
    assert.equal(missingView.code, 'invalid_permissions');
  }

  const viewOnly = await operator('Reader', ['registration.view']);
  const actor = await operator('Approver', ['registration.view', 'registration.approve', 'complaints.view', 'complaints.block']);
  const update = (id, status, user = actor) => call('PATCH', '/admin/users/' + id, user, { status, reason });
  assert.equal((await update('verified-pending', 'approved', viewOnly)).status, 403);

  for (const [id, previous, requested] of [
    ['verified-pending', 'pending', 'rejected'],
    ['verified-pending', 'pending', 'blocked'],
    ['unverified-pending', 'pending', 'approved'],
    ['approved-customer', 'approved', 'blocked'],
    ['blocked-customer', 'blocked', 'approved'],
    ['rejected-customer', 'rejected', 'approved'],
  ]) {
    const response = await update(id, requested);
    assert.equal(response.status, 403, id + ' to ' + requested);
    assert.equal(userStatus(id), previous);
  }
  assert.equal((await call('POST', '/admin/operators', actor, {})).status, 403);
  assert.equal((await call('DELETE', '/admin/operators/' + viewOnly, actor)).status, 403);
  assert.ok([403, 404, 405].includes((await call('POST', '/admin/users', actor, {})).status));
  assert.ok([403, 404, 405].includes((await call('DELETE', '/admin/users/verified-pending', actor)).status));

  assert.equal((await update('verified-pending', 'approved')).status, 200);
  assert.equal(userStatus('verified-pending'), 'approved');
  assert.equal((await update('verified-pending', 'approved')).status, 403);
  assert.deepEqual(db.prepare('SELECT action, target_id, previous_status FROM audit_log WHERE actor_id = ?')
    .all(actor).map(row => [row.action, row.target_id, row.previous_status]),
  [['account.approved', 'verified-pending', 'pending']]);
});

test('complaint operators can block the reported account through an open complaint only', async t => {
  const { db, call, operator, report, userStatus, complaint } = fixture(t);
  const observer = await operator('Observer', ['complaints.view']);
  const moderator = await operator('Moderator', ['complaints.view', 'complaints.block']);
  const profileReport = await report('professional', 'usta-elvin');
  assert.equal(complaint(profileReport).reported_user_id, professional);
  db.prepare('UPDATE complaints SET reported_user_id = NULL WHERE id = ?').run(profileReport);
  const path = '/admin/complaints/' + profileReport;
  const block = (id, actor, body = { reason }) => call('POST', '/admin/complaints/' + id + '/block', actor, body);

  assert.equal((await block(profileReport, observer)).status, 403);
  for (const status of ['resolved', 'dismissed', 'approved', 'rejected']) {
    assert.equal((await call('PATCH', path, moderator, { status, reason })).status, 403);
  }
  assert.equal((await call('PATCH', '/admin/users/' + professional, moderator, { status: 'blocked', reason })).status, 403);
  assert.equal((await block(profileReport, moderator, { reason, userId: 'approved-customer' })).status, 400);
  assert.equal(userStatus(professional), 'approved');
  assert.equal(userStatus('approved-customer'), 'approved');
  assert.equal(complaint(profileReport).status, 'open');

  db.exec(`
    CREATE TRIGGER rollback_complaint_audit BEFORE INSERT ON audit_log
    WHEN NEW.action = 'report.blocked'
    BEGIN SELECT RAISE(ABORT, 'test complaint audit write failed'); END;
  `);
  await assert.rejects(block(profileReport, moderator), /test complaint audit write failed/);
  assert.equal(userStatus(professional), 'approved');
  assert.equal(complaint(profileReport).status, 'open');
  assert.equal(db.prepare('SELECT count(*) AS count FROM audit_log WHERE actor_id = ?').get(moderator).count, 0);
  db.exec('DROP TRIGGER rollback_complaint_audit');

  assert.equal((await block(profileReport, moderator)).status, 200);
  assert.equal(userStatus(professional), 'blocked');
  assert.equal(userStatus(customer), 'approved');
  assert.equal(userStatus('approved-customer'), 'approved');
  assert.equal(complaint(profileReport).status, 'resolved');
  assert.equal(complaint(profileReport).resolved_by, moderator);
  assert.equal(complaint(profileReport).resolution, reason);
  assert.deepEqual(db.prepare(`
    SELECT action, target_type, target_id, reason, complaint_id FROM audit_log WHERE actor_id = ? ORDER BY action
  `).all(moderator).map(row => [row.action, row.target_type, row.target_id, row.reason, row.complaint_id]), [
    ['account.blocked', 'user', professional, reason, profileReport],
    ['report.blocked', 'complaint', profileReport, reason, profileReport],
  ]);

  assert.equal((await block(profileReport, moderator)).status, 409);
  assert.equal(db.prepare('SELECT count(*) AS count FROM audit_log WHERE actor_id = ?').get(moderator).count, 2);
  assert.equal((await call('PATCH', '/admin/users/' + professional, moderator, { status: 'approved', reason })).status, 403);
});

test('complaint blocks distinguish guest reviews, chat targets and prohibited accounts', async t => {
  const { db, call, operator, report, userStatus, complaint } = fixture(t);
  const moderator = await operator('Scoped', ['complaints.view', 'complaints.block']);
  const block = id => call('POST', '/admin/complaints/' + id + '/block', moderator, { reason });
  const guestReview = await report('review', 'review-elvin-1');
  assert.equal((await block(guestReview)).code, 'complaint_target_unavailable');
  assert.equal(userStatus(professional), 'approved');
  assert.equal(complaint(guestReview).status, 'open');

  db.prepare(`
    INSERT INTO reviews(id, project_id, user_id, first_name, last_name, city_id, rating, comment, created_at)
    VALUES ('registered-review', 'work-elvin', 'approved-customer', 'Test', 'Reviewer', 'baku', 2, 'Review text', ?)
  `).run(stamp);
  const registeredReview = await report('review', 'registered-review');
  assert.equal(complaint(registeredReview).reported_user_id, 'approved-customer');
  assert.equal((await block(registeredReview)).status, 200);
  assert.equal(userStatus('approved-customer'), 'blocked');
  assert.equal(userStatus(professional), 'approved');

  db.prepare(`
    INSERT INTO conversations(id, customer_id, professional_id, created_at, updated_at)
    VALUES ('chat-1', ?, 'usta-elvin', ?, ?)
  `).run(customer, stamp, stamp);
  const insert = db.prepare(`
    INSERT INTO complaints(id, target_type, target_id, professional_id, submitter_id, reported_user_id, reason, created_at)
    VALUES (?, 'conversation', 'chat-1', 'usta-elvin', ?, ?, 'Chat report', ?)
  `);
  insert.run('missing-chat-target', professional, null, stamp);
  insert.run('admin-chat-target', professional, admin, stamp);
  insert.run('pending-chat-target', professional, 'verified-pending', stamp);
  insert.run('chat-target', professional, customer, stamp);

  for (const [id, user, previous] of [
    ['missing-chat-target', professional, 'approved'],
    ['admin-chat-target', admin, 'approved'],
    ['pending-chat-target', 'verified-pending', 'pending'],
  ]) {
    assert.equal((await block(id)).code, 'complaint_target_unavailable');
    assert.equal(complaint(id).status, 'open');
    assert.equal(userStatus(user), previous);
  }

  assert.equal((await block('chat-target')).status, 200);
  assert.equal(userStatus(customer), 'blocked');
  assert.equal(userStatus(professional), 'approved');
  assert.equal(complaint('chat-target').status, 'resolved');
});
