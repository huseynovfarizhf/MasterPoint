import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { openDatabase } from '../server/db.mjs';
import { features, getReviews } from '../server/features.mjs';
import { staffIdentity } from '../server/staff.mjs';

function fixture(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const insert = db.prepare(`
    INSERT INTO users (id, first_name, last_name, role, status, verified, email, password_hash, created_at)
    VALUES (?, 'Test', 'Account', ?, ?, 1, ?, 'test-hash', '2026-11-01T00:00:00Z')
  `);
  for (const [id, role, status] of [
    ['professional', 'professional', 'approved'],
    ['another-pro', 'professional', 'approved'],
    ['customer', 'customer', 'approved'],
    ['pending', 'customer', 'pending'],
    ['admin', 'admin', 'approved'],
  ]) insert.run(id, role, status, `${id}@example.test`);
  db.exec(`
    INSERT INTO professionals (id, user_id, city_id, district_id, category_id, bio, availability, created_at)
      VALUES ('pro', 'professional', 'baku', 'yasamal', 'plumbing', 'Service description', 'online', '2026-11-01T00:00:00Z'),
             ('pro-other', 'another-pro', 'baku', 'yasamal', 'plumbing', 'Service description', 'busy', '2026-11-01T00:00:00Z');
  `);
  const pickUser = db.prepare('SELECT * FROM users WHERE id = ?');
  return {
    db,
    async call(method, path, userId, body, digest) {
      let reply;
      const url = new URL(`https://example.test/api${path}`);
      const user = userId ? staffIdentity(db, pickUser.get(userId)) : null;
      const request = { method, socket: { remoteAddress: path } };
      const response = {
        writeHead(status, headers) { reply = { status, headers }; },
        end(value) { reply.body = value; },
      };
      try {
        const handled = await features({
          url,
          user,
          request,
          response,
          db,
          digest,
          readJson: async () => body,
          send(status, value) { reply = { status, body: value }; },
          fail(status, code) { throw Object.assign(new Error(code), { status }); },
          professional(id) { return db.prepare('SELECT * FROM professionals WHERE id = ?').get(id); },
          verifyPassword: async (_, password) => password === 'test-password',
        });
        assert.equal(handled, true);
        return reply;
      } catch (error) {
        if (!error.status) throw error;
        return { status: error.status, code: error.message };
      }
    },
  };
}

const work = (title, images = []) => ({ title, description: 'Detailed project description.', images });

test('project quota is atomic, edits stay within capacity, and payment activation is idempotent', async t => {
  const { call } = fixture(t);
  const requests = Array.from({ length: 6 }, (_, index) => call('POST', '/me/projects', 'professional', work(`Job ${index}`)));
  const results = await Promise.all(requests);
  assert.equal(results.filter(result => result.status === 201).length, 5);
  assert.equal(results.filter(result => result.code === 'slot_limit').length, 1);
  const first = results.find(result => result.status === 201).body.project;
  assert.equal((await call('PUT', `/me/projects/${first.id}`, 'professional', work('Edited project'))).status, 200);
  assert.equal((await call('DELETE', `/me/projects/${first.id}`, 'another-pro')).status, 404);

  const order = { packageId: 'package-1', reference: 'receipt-001' };
  const request = (await call('POST', '/me/packages', 'professional', order)).body.paymentRequest;
  assert.equal(request.status, 'pending');
  assert.equal((await call('POST', '/me/packages', 'professional', order)).body.paymentRequest.id, request.id);
  assert.equal((await call('GET', '/me/professional', 'professional')).body.maxSlots, 5);
  assert.equal((await call('PATCH', `/admin/payments/${request.id}`, 'customer', { status: 'approved' })).status, 403);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await call('PATCH', `/admin/payments/${request.id}`, 'admin', { status: 'approved' })).status, 200);
    assert.equal((await call('GET', '/me/professional', 'professional')).body.maxSlots, 7);
  }
  assert.equal((await call('POST', '/me/projects', 'professional', work('Sixth project'))).status, 201);

  for (const [packageId, reference, capacity] of [['package-2', 'receipt-002', 10], ['package-3', 'receipt-003', 12]]) {
    const response = await call('POST', '/me/packages', 'professional', { packageId, reference });
    assert.equal(response.status, 201);
    assert.equal((await call('PATCH', `/admin/payments/${response.body.paymentRequest.id}`, 'admin', { status: 'approved' })).status, 200);
    assert.equal((await call('GET', '/me/professional', 'professional')).body.maxSlots, capacity);
  }
  const admin = (await call('GET', '/admin/dashboard', 'admin')).body;
  assert.equal(admin.audit.filter(event => event.action === 'package.approved').length, 3);
});

test('image uploads are decoded and stripped of metadata, limited per project, and removed with their references', async t => {
  const { call } = fixture(t);
  const pixels = await sharp({
    create: { width: 40, height: 40, channels: 3, background: '#1166cc' },
  }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const image = `data:image/jpeg;base64,${pixels.toString('base64')}`;
  assert.equal((await call('POST', '/me/projects', 'professional', work('Too many', Array(6).fill(image)))).code, 'image_limit');
  const fakeImage = 'data:image/jpeg;base64,' + Buffer.from('text file').toString('base64');
  assert.equal((await call('POST', '/me/projects', 'professional', work('Corrupted', [fakeImage]))).code, 'invalid_image');
  const result = await call('POST', '/me/projects', 'professional', work('Images', [image]));
  assert.equal(result.status, 201);
  const project = result.body.project;
  const mediaRoute = project.images[0].replace(/^\/api/, '');
  const uploaded = await call('GET', mediaRoute);
  assert.equal(uploaded.headers['Content-Type'], 'image/webp');
  assert.equal((await sharp(uploaded.body).metadata()).exif, undefined);

  assert.equal((await call('POST', '/me/projects', 'another-pro', work('Reuse', [project.images[0]]))).code, 'invalid_image');
  const withRetained = await call('PUT', `/me/projects/${project.id}`, 'professional', work('Retained', project.images));
  assert.deepEqual(withRetained.body.project.images, project.images);
  const withoutImages = await call('PUT', `/me/projects/${project.id}`, 'professional', work('No photos'));
  assert.equal(withoutImages.status, 200);
  assert.equal((await call('GET', mediaRoute)).status, 404);
});

test('guest reviews and reports support moderation, and blocked professionals disappear from project access', async t => {
  const { call, db } = fixture(t);
  const { project } = (await call('POST', '/me/projects', 'professional', work('Featured work'))).body;
  const reviewRoute = `/projects/${project.id}/reviews`;
  const feedback = { firstName: 'Zəhra', lastName: 'Əliyeva', cityId: 'baku', localityId: 'yasamal', rating: 5 };
  assert.equal((await call('POST', reviewRoute, 'professional', feedback)).status, 403);
  assert.equal((await call('POST', reviewRoute, 'pending', feedback)).status, 403);
  assert.equal((await call('POST', reviewRoute, null, { ...feedback, localityId: 'kapaz' })).code, 'invalid_location');
  const submission = await call('POST', reviewRoute, null, feedback);
  assert.equal(submission.status, 201);
  assert.equal(submission.body.review.guest, true);
  assert.equal((await call('POST', reviewRoute, null, { ...feedback, firstName: 'ZƏHRA' })).code, 'duplicate_review');
  assert.equal((await call('POST', reviewRoute, 'customer', { ...feedback, rating: null, comment: 'Prompt and professional.' })).status, 201);
  assert.equal(getReviews(db, 'pro').length, 2);

  const review = submission.body.review;
  assert.equal((await call('PATCH', `/admin/reviews/${review.id}`, 'admin', { status: 'hidden' })).status, 200);
  const profileReviews = getReviews(db, 'pro');
  assert.equal(profileReviews.length, 1);
  assert.equal(profileReviews[0].rating, null);
  const report = await call('POST', '/reports', null, {
    targetType: 'project', targetId: project.id, reason: 'Image rights concern.',
  });
  assert.equal(report.status, 201);
  const complaint = (await call('GET', '/admin/dashboard', 'admin')).body.complaints[0];
  assert.equal(complaint.targetProfessionalId, 'pro');
  assert.equal((await call('PATCH', `/admin/complaints/${report.body.id}`, 'admin', {
    status: 'resolved', reason: 'Reviewed details.',
  })).status, 200);

  assert.equal((await call('PATCH', '/admin/users/pending', 'admin', { status: 'approved' })).status, 200);
  assert.equal((await call('PATCH', '/admin/users/professional', 'admin', { status: 'blocked', reason: 'Policy violation.' })).status, 200);
  assert.equal((await call('GET', `/projects/${project.id}`)).status, 404);
  assert.equal((await call('GET', '/me/professional', 'professional')).status, 403);
  assert.equal((await call('PATCH', '/admin/users/professional', 'admin', { status: 'approved' })).status, 200);
  assert.equal((await call('GET', `/projects/${project.id}`)).status, 200);
});

test('account deletion confirms the password and removes the professional, portfolio and reviews', async t => {
  const { call, db } = fixture(t);
  const { project } = (await call('POST', '/me/projects', 'professional', work('Work to remove'))).body;
  const feedback = { firstName: 'Test', lastName: 'Review', cityId: 'baku', rating: 3 };
  assert.equal((await call('POST', `/projects/${project.id}/reviews`, null, feedback)).status, 201);
  assert.equal((await call('DELETE', '/me', 'professional', { password: 'wrong' })).code, 'invalid_credentials');
  assert.equal((await call('GET', `/projects/${project.id}`)).status, 200);
  assert.equal((await call('DELETE', '/me', 'professional', { password: 'test-password' })).status, 200);
  assert.equal((await call('GET', `/projects/${project.id}`)).status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM reviews').get().count, 0);
});

test('profile location is consistent while cities without listed localities remain usable', async t => {
  const { call } = fixture(t);
  const profile = { categoryId: 'plumbing', bio: 'Fixture installations.', price: 0, availability: 'busy' };
  const mismatch = await call('PUT', '/me/professional', 'professional', {
    ...profile, cityId: 'ganja', localityId: 'yasamal',
  });
  assert.equal(mismatch.code, 'invalid_location');
  const missing = await call('PUT', '/me/professional', 'professional', { ...profile, cityId: 'baku' });
  assert.equal(missing.code, 'invalid_location');
  const cityOnly = await call('PUT', '/me/professional', 'professional', { ...profile, cityId: 'mingachevir' });
  assert.equal(cityOnly.status, 200);
  assert.equal(cityOnly.body.profile.district_id, null);
  assert.equal(cityOnly.body.profile.price_amount, 0);
});

test('professional contact numbers are validated and stored in international format', async t => {
  const { call } = fixture(t);
  const profile = { cityId: 'baku', localityId: 'yasamal', categoryId: 'plumbing', bio: 'Fixture installations.' };
  const invalid = await call('PUT', '/me/professional', 'professional', { ...profile, phone: 'Call +994 50 123 45 67' });
  assert.equal(invalid.code, 'invalid_phone');
  const wrongPrefix = await call('PUT', '/me/professional', 'professional', { ...profile, phone: '+994 11 123 45 67' });
  assert.equal(wrongPrefix.code, 'invalid_phone');
  const valid = await call('PUT', '/me/professional', 'professional', {
    ...profile, phone: '050 123 45 67', whatsapp: '+1 (202) 555-0123',
  });
  assert.equal(valid.status, 200);
  assert.equal(valid.body.profile.phone, '+994501234567');
  assert.equal(valid.body.profile.whatsapp, '+12025550123');
});

test('operator grants limit each queue, redact private references, and audit access and decisions', async t => {
  const { call, db } = fixture(t);
  const operatorDraft = { firstName: 'Scoped', lastName: 'Operator', email: 'operator@example.test', password: 'ExamplePassword!Offline' };
  const create = permissions => call('POST', '/admin/operators', 'admin', { ...operatorDraft, permissions });
  assert.equal((await create(['registration.approve'])).code, 'invalid_permissions');
  assert.equal((await create(['registration.view', 'admin'])).code, 'invalid_permissions');
  assert.equal((await call('POST', '/admin/operators', 'customer', operatorDraft)).status, 403);
  const created = await create(['registration.view']);
  assert.equal(created.status, 201);
  const { id } = created.body.operator;
  const load = () => call('GET', '/admin/dashboard', id);
  const mutate = permissions => call('PATCH', `/admin/operators/${id}`, 'admin', { permissions });

  const report = await call('POST', '/reports', 'customer', { targetType: 'professional', targetId: 'pro', reason: 'Review sample report.' });
  const chatReportId = 'private-chat-report';
  db.prepare(`
    INSERT INTO complaints (id, target_type, target_id, professional_id, submitter_id, reported_user_id, reason, created_at)
    VALUES (?, 'message', 'private-message-id', 'pro', 'professional', 'customer', 'Reported content.', '2026-11-01T00:00:00Z')
  `).run(chatReportId);

  const registrationDashboard = await load();
  assert.deepEqual(registrationDashboard.body.users.map(user => user.id), ['pending']);
  assert.equal(registrationDashboard.body.users[0].email, null);
  assert.deepEqual(registrationDashboard.body.counts, { pendingRegistrations: 1, openComplaints: 0, pendingUpgrades: 0 });
  for (const section of ['complaints', 'payments', 'reviews', 'audit']) assert.deepEqual(registrationDashboard.body[section], []);
  assert.equal((await call('GET', '/admin/operators', id)).status, 403);
  assert.equal((await call('PATCH', '/admin/users/pending', id, { status: 'approved' })).status, 403);
  assert.equal((await call('PATCH', `/admin/complaints/${report.body.id}`, id, { status: 'approved', reason: 'Checked' })).status, 403);
  await load();

  await mutate(['registration.view', 'registration.approve']);
  assert.equal((await call('PATCH', '/admin/users/pending', id, { status: 'blocked', reason: 'Over scope' })).status, 403);
  assert.equal((await call('PATCH', '/admin/users/pending', id, { status: 'rejected', reason: 'Over scope' })).status, 403);
  assert.equal((await call('PATCH', '/admin/users/customer', id, { status: 'rejected', reason: 'Over scope' })).status, 403);
  assert.equal((await call('PATCH', '/admin/users/pending', id, { status: 'approved' })).status, 200);

  await mutate(['complaints.view', 'complaints.block']);
  const complaintsDashboard = await load();
  assert.deepEqual(complaintsDashboard.body.users, []);
  assert.deepEqual(complaintsDashboard.body.counts, { pendingRegistrations: 0, openComplaints: 2, pendingUpgrades: 0 });
  const privateReport = complaintsDashboard.body.complaints.find(complaint => complaint.id === chatReportId);
  assert.equal(privateReport.targetId, '');
  assert.equal(privateReport.targetProfessionalId, null);
  assert.equal(privateReport.reportedUserId, null);
  assert.equal(privateReport.reporterName, null);
  assert.equal(privateReport.targetLabel, null);
  assert.equal((await call('PATCH', '/admin/payments/missing', id, { status: 'approved' })).status, 403);
  assert.equal((await call('PATCH', '/admin/reviews/missing', id, { status: 'hidden' })).status, 403);
  assert.equal((await call('PATCH', `/admin/complaints/${chatReportId}`, id, {
    status: 'rejected', reason: 'Insufficient information.',
  })).status, 403);
  assert.equal((await call('POST', `/admin/complaints/${chatReportId}/block`, id, {
    reason: 'Confirmed complaint from this conversation.',
  })).status, 200);
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get('customer').status, 'blocked');
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get('professional').status, 'approved');

  const history = (await call('GET', '/admin/dashboard', 'admin')).body.audit;
  const activities = history.filter(entry => entry.actorId === id);
  assert.deepEqual(activities.map(entry => entry.action).sort(), [
    'account.approved', 'account.blocked', 'complaints.view', 'registration.view', 'report.blocked',
  ]);
  for (const activity of activities.filter(entry => ['account.blocked', 'report.blocked'].includes(entry.action))) {
    assert.equal(activity.reason, 'Confirmed complaint from this conversation.');
    assert.equal(activity.complaintId, chatReportId);
  }

  const digest = 'test-operator-digest';
  db.prepare('INSERT INTO sessions (digest, user_id, expires_at) VALUES (?, ?, ?)').run(digest, id, Date.now() + 60_000);
  assert.equal((await call('PATCH', `/admin/operators/${id}`, 'admin', { status: 'blocked' })).status, 200);
  assert.equal((await load()).status, 403);
  assert.equal(db.prepare('SELECT 1 FROM sessions WHERE digest = ?').get(digest), undefined);
  const blockedDigest = 'test-operator-digest-while-blocked';
  db.prepare('INSERT INTO sessions (digest, user_id, expires_at) VALUES (?, ?, ?)').run(blockedDigest, id, Date.now() + 60_000);
  assert.equal((await call('PATCH', `/admin/operators/${id}`, 'admin', { status: 'approved' })).status, 200);
  assert.equal(db.prepare('SELECT 1 FROM sessions WHERE digest = ?').get(blockedDigest), undefined);
  assert.equal((await call('GET', '/admin/dashboard', id, undefined, digest)).status, 401);
  assert.equal((await call('GET', '/admin/operators', id)).status, 403);
  assert.equal((await call('DELETE', `/admin/operators/${id}`, 'admin')).status, 200);
  assert.equal((await call('GET', '/admin/operators', 'admin')).body.operators.length, 0);
  const removed = staffIdentity(db, db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  assert.equal(removed.role, 'operator');
  assert.equal(removed.status, 'blocked');
  assert.deepEqual(removed.permissions, []);
});
