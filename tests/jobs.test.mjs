import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { communityRulesHeader, communityRulesVersion } from '../shared/community.ts';

const serverPath = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
const demoPassword = 'UstaTapDemo2026!';
const request = {
  categoryId: 'plumbing', cityId: 'baku', localityId: 'yasamal',
  description: 'The pipe under the kitchen sink is leaking.',
  timing: 'asap', budgetMin: 50, budgetMax: 100,
};
const quote = { price: 60, availability: 'Today, 16:00', scope: 'Labor and inspection.' };
let server;
let base;
let customer;
let plumber;
let electrician;
let admin;

before(async () => {
  server = spawn(process.execPath, [serverPath], {
    env: { ...process.env, USTATAP_PORT: '0', USTATAP_HOST: '127.0.0.1', USTATAP_DB_PATH: ':memory:',
      NODE_ENV: 'test', USTATAP_DEMO_MODE: '1', USTATAP_ADMIN_EMAIL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  server.stderr.on('data', chunk => { errors += chunk; });
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`API startup timed out: ${errors}`)), 8_000);
    server.once('error', error => { clearTimeout(timeout); reject(error); });
    server.once('exit', code => { clearTimeout(timeout); reject(new Error(`API exited ${code}: ${errors}`)); });
    server.stdout.on('data', chunk => {
      output += chunk;
      const match = /listening on port (\d+)/.exec(output);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  base = `http://127.0.0.1:${port}/api`;
  [customer, plumber, electrician, admin] = await Promise.all([
    login('customer'), login('rasim'), login('usta'), login('admin'),
  ]);
});

after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill();
    await once(server, 'exit');
  }
});

async function api(path, { method = 'GET', token, body, status = 200, acceptRules = true } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(acceptRules ? { [communityRulesHeader]: communityRulesVersion } : {}),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5_000),
  });
  const result = await response.json();
  assert.equal(response.status, status, `${method} ${path}: ${result.code ?? 'unexpected status'}`);
  return result;
}

function login(name) {
  return api('/auth/login', {
    method: 'POST', body: { identifier: `${name}@ustatap.test`, password: demoPassword },
  });
}

async function register(role) {
  const identifier = `jobs-${role}@example.test`;
  const registration = await api('/auth/register', {
    method: 'POST', status: 201,
    body: { identifier, password: demoPassword, method: 'email', role, firstName: 'Job', lastName: 'Tester' },
  });
  return api('/auth/verify', { method: 'POST', body: { identifier, code: registration.demoCode } });
}

async function approve(account) {
  await api(`/admin/users/${account.user.id}`, {
    method: 'PATCH', token: admin.token, body: { status: 'approved' },
  });
}

test('job details and normalized photos are visible only to the owner and matching professionals', async () => {
  const otherCustomer = await register('customer');
  await api('/jobs', { status: 401 });
  await api('/jobs', { token: admin.token, status: 403 });
  await api('/jobs', { method: 'POST', token: otherCustomer.token, body: request, status: 403 });
  await api('/jobs', { method: 'POST', token: plumber.token, body: request, status: 403 });
  await approve(otherCustomer);

  const create = { method: 'POST', token: customer.token };
  assert.equal((await api('/jobs', { ...create, body: request, status: 400, acceptRules: false })).code,
    'community_rules_required');
  await api('/jobs', { ...create, body: { ...request, cityId: 'ganja' }, status: 400 });
  await api('/jobs', { ...create, body: { ...request, budgetMax: 30 }, status: 400 });
  await api('/jobs', { ...create, body: { ...request, budgetMin: 1e-10 }, status: 400 });
  const jpeg = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#2854ef' } })
    .jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const photo = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  await api('/jobs', { ...create, body: { ...request, photos: [photo, photo, photo, photo] }, status: 400 });
  const invalid = await api('/jobs', {
    ...create, body: { ...request, photos: [photo, 'data:image/jpeg;base64,dGV4dA=='] }, status: 400,
  });
  assert.equal(invalid.code, 'invalid_image');
  assert.deepEqual((await api('/jobs', { token: customer.token })).items, []);

  const body = { ...request, photos: [photo], clientRequestId: 'job-image-test' };
  const created = await api('/jobs', { ...create, body, status: 201 });
  assert.equal((await api('/jobs', { ...create, body })).id, created.id);
  const path = `/jobs/${created.id}`;
  const mine = (await api('/jobs', { token: customer.token })).items;
  assert.deepEqual(mine.map(job => job.id), [created.id]);
  assert.equal(mine[0].photoCount, 1);
  assert.equal('photos' in mine[0], false);
  assert.deepEqual((await api('/jobs', { token: otherCustomer.token })).items, []);
  assert.deepEqual((await api('/jobs', { token: electrician.token })).items, []);
  assert.deepEqual((await api('/jobs', { token: plumber.token })).items.map(job => job.id), [created.id]);
  await api(path, { status: 401 });
  await api(path, { token: otherCustomer.token, status: 404 });
  await api(path, { token: electrician.token, status: 404 });

  const detail = await api(path, { token: plumber.token });
  assert.equal(detail.description, request.description);
  assert.equal(detail.localityId, 'yasamal');
  assert.equal(detail.photos.length, 1);
  assert.match(detail.photos[0], /^data:image\/webp;base64,/);
  const metadata = await sharp(Buffer.from(detail.photos[0].split(',')[1], 'base64')).metadata();
  assert.equal(metadata.format, 'webp');
  assert.equal(metadata.exif, undefined);
  assert.equal(metadata.width, 80);
  assert.equal(metadata.height, 120);
  assert.equal((await api(path, { token: customer.token })).photos[0], detail.photos[0]);
  for (const field of ['customerId', 'firstName', 'lastName', 'phone', 'identifier', 'email', 'address']) {
    assert.equal(Object.hasOwn(detail, field), false, `Unexpected private field ${field}`);
  }
});

test('customers compare independent quotes and keep the existing chat when closing a job', async () => {
  const secondPlumber = await register('professional');
  await approve(secondPlumber);
  await api('/me/professional', {
    method: 'PUT', token: secondPlumber.token,
    body: { cityId: 'baku', localityId: 'nasimi', categoryId: 'plumbing', bio: 'Test fixture installations.' },
  });
  const job = await api('/jobs', {
    method: 'POST', token: customer.token, body: { ...request, description: 'Replace a bathroom faucet.' }, status: 201,
  });
  const path = `/jobs/${job.id}`;
  const quotePath = `${path}/quote`;
  const submit = { method: 'PUT', body: quote };
  await api(quotePath, { ...submit, token: customer.token, status: 403 });
  await api(quotePath, { ...submit, token: electrician.token, status: 404 });
  assert.equal((await api(quotePath, {
    ...submit, token: plumber.token, acceptRules: false, status: 400,
  })).code, 'community_rules_required');
  await api(quotePath, { ...submit, token: plumber.token, body: { ...quote, price: -1 }, status: 400 });
  await api(quotePath, { ...submit, token: plumber.token, body: { ...quote, price: 1e-10 }, status: 400 });

  const first = await api(quotePath, { ...submit, token: plumber.token });
  const second = await api(quotePath, {
    ...submit, token: secondPlumber.token, body: { price: 75, availability: 'Tomorrow, 10:00', scope: 'Labor and parts.' },
  });
  assert.equal(first.professionalId, 'usta-rasim');
  assert.deepEqual((await api(path, { token: plumber.token })).quotes.map(item => item.professionalId), [first.professionalId]);
  assert.deepEqual((await api(path, { token: secondPlumber.token })).quotes.map(item => item.professionalId), [second.professionalId]);
  await api(quotePath, { ...submit, token: plumber.token, body: { ...quote, price: 65 } });
  const comparison = await api(path, { token: customer.token });
  assert.equal(comparison.quoteCount, 2);
  assert.deepEqual(Object.fromEntries(comparison.quotes.map(item => [item.professionalId, item.price])), {
    [first.professionalId]: 65, [second.professionalId]: 75,
  });

  const chat = await api('/chat', { method: 'POST', token: customer.token, body: { professionalId: first.professionalId } });
  assert.ok(chat.id);
  await api(`/chat/${chat.id}/block`, { method: 'POST', token: customer.token });
  assert.ok(!(await api('/jobs', { token: plumber.token })).items.some(item => item.id === job.id));
  await api(path, { token: plumber.token, status: 404 });
  const blocked = await api(path, { token: customer.token });
  assert.equal(blocked.quoteCount, 1);
  assert.deepEqual(blocked.quotes.map(item => item.professionalId), [second.professionalId]);
  await api(`/chat/${chat.id}/block`, { method: 'DELETE', token: customer.token });

  const close = { method: 'PATCH', body: { status: 'closed' } };
  await api(path, { ...close, token: plumber.token, status: 403 });
  assert.equal((await api(path, { ...close, token: customer.token })).status, 'closed');
  assert.equal((await api(quotePath, { ...submit, token: plumber.token, status: 409 })).code, 'job_closed');
  assert.ok(!(await api('/jobs', { token: plumber.token })).items.some(item => item.id === job.id));
  assert.equal((await api(path, { token: plumber.token })).status, 'closed');
  assert.equal((await api(path, { token: customer.token })).quotes.length, 2);
  assert.equal((await api(`/chat/${chat.id}`, { token: plumber.token })).id, chat.id);
});
