import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { openDatabase } from '../server/db.mjs';
import { features, getReviews } from '../server/features.mjs';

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
    async call(method, path, userId, body) {
      let reply;
      const url = new URL(`https://example.test/api${path}`);
      const user = userId ? pickUser.get(userId) : null;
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
