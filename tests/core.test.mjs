import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { communityRulesHeader, communityRulesVersion } from '../shared/community.ts';

const serverPath = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
const demoPassword = 'UstaTapDemo2026!';
let processHandle;
let base;

before(async () => {
  processHandle = spawn(process.execPath, [serverPath], {
    env: { ...process.env, USTATAP_PORT: '0', USTATAP_HOST: '127.0.0.1', USTATAP_DB_PATH: ':memory:',
      NODE_ENV: 'test', USTATAP_DEMO_MODE: '1', USTATAP_ADMIN_EMAIL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  processHandle.stderr.on('data', chunk => { errors += chunk; });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('API startup timed out')), 8_000);
    processHandle.once('error', error => { clearTimeout(timer); reject(error); });
    processHandle.once('exit', code => { clearTimeout(timer); reject(new Error('API exited ' + code + ': ' + errors)); });
    processHandle.stdout.on('data', chunk => {
      output += chunk;
      const match = /listening on port (\d+)/.exec(output);
      if (!match) return;
      clearTimeout(timer);
      resolve(match[1]);
    });
  });
  base = 'http://127.0.0.1:' + port + '/api';
});

after(async () => {
  if (processHandle && processHandle.exitCode === null && processHandle.signalCode === null) {
    processHandle.kill();
    await once(processHandle, 'exit');
  }
});

async function api(path, { method = 'GET', token, body, status = 200, acceptRules = true } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { ...(acceptRules ? { [communityRulesHeader]: communityRulesVersion } : {}),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5_000),
  });
  const result = await response.json();
  assert.equal(response.status, status, path + ' ' + JSON.stringify(result));
  return result;
}

function login(identifier) {
  return api('/auth/login', { method: 'POST', body: { identifier, password: demoPassword } });
}

async function eventStream(token) {
  const controller = new AbortController();
  const response = await fetch(base + '/events', {
    headers: token ? { authorization: 'Bearer ' + token } : {},
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7_000)]),
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  return {
    close: () => controller.abort(),
    async receive(name, onOther = () => {}) {
      while (true) {
        const split = buffered.indexOf('\n\n');
        if (split !== -1) {
          const frame = buffered.slice(0, split);
          buffered = buffered.slice(split + 2);
          const parts = frame.split('\n');
          if (parts[0] === 'event: ' + name) return JSON.parse(parts[1].slice(6));
          if (parts[0].startsWith('event: ')) onOther(parts[0].slice(7));
        } else {
          const chunk = await reader.read();
          if (chunk.done) throw new Error('Event stream ended before ' + name);
          buffered += decoder.decode(chunk.value, { stream: true });
        }
      }
    },
  };
}

test('guest discovery covers nested geography, sorting, ratings, and private contacts', async () => {
  const catalogs = await api('/catalog');
  assert.ok(catalogs.cities.find(city => city.id === 'baku').localities.some(area => area.id === 'nasimi'));
  assert.ok(catalogs.categories.some(category => category.id === 'electrical'));

  const filtered = await api('/professionals?city=baku&locality=nasimi&category=electrical&q=MƏMMƏDOV');
  assert.deepEqual(filtered.items.map(item => item.id), ['usta-elvin']);
  for (const keyword of ['plumber', 'САНТЕХНИК', 'tesisatçı', '水管工']) {
    const matched = await api('/professionals?q=' + encodeURIComponent(keyword));
    assert.deepEqual(matched.items.map(item => item.id), ['usta-rasim']);
  }
  assert.equal((await api('/professionals?city=ganja&locality=nasimi')).items.length, 0);
  const increasing = (await api('/professionals?sort=priceAsc')).items;
  assert.deepEqual(increasing.map(profile => profile.price), [20, 25, 30, 35, 40, 60, null]);
  const decreasing = (await api('/professionals?sort=priceDesc')).items;
  assert.deepEqual(decreasing.map(profile => profile.price), [60, 40, 35, 30, 25, 20, null]);
  const ranked = (await api('/professionals?sort=rating')).items;
  assert.equal(ranked[0].rating, 5);
  assert.equal(ranked[0].reviewCount, 2);
  assert.equal(ranked.at(-1).rating, null);
  assert.equal(ranked.at(-1).reviewCount, 0);
  assert.ok(ranked.every(profile => !profile.online));

  const profile = await api('/professionals/usta-elvin');
  assert.equal(profile.projects[0].reviews[0].guest, true);
  assert.equal(profile.projects[0].images.length, 2);
  assert.equal('phone' in profile, false);
  assert.equal('whatsapp' in profile, false);
  assert.equal('identifier' in profile, false);
  assert.equal((await api('/professionals/usta-elvin/contact', { status: 401 })).code, 'auth_required');
});

test('phone-only registration verifies before approval and enables approved contact access', async () => {
  const password = 'LocalTestOnly!2026';
  const input = { firstName: 'Ayan', lastName: 'Əli', role: 'customer', method: 'phone', identifier: '050 000 00 00', password };
  const registration = await api('/auth/register', { method: 'POST', body: input, status: 201 });
  assert.equal(registration.token, null);
  assert.equal(registration.user.identifier, '+994500000000');
  assert.equal(registration.verificationRequired, true);
  assert.equal(registration.user.status, 'pending');

  const bad = registration.demoCode === '123456' ? '123457' : '123456';
  assert.equal((await api('/auth/verify', {
    method: 'POST', body: { identifier: input.identifier, code: bad }, status: 400,
  })).code, 'invalid_code');
  const verified = await api('/auth/verify', {
    method: 'POST', body: { identifier: input.identifier, code: registration.demoCode },
  });
  assert.equal(verified.user.verified, true);
  assert.equal(verified.user.status, 'pending');
  await api('/professionals/usta-elvin/contact', { token: verified.token, status: 403 });
  await api('/auth/verify', { method: 'POST', body: { identifier: input.identifier, code: registration.demoCode }, status: 400 });

  const admin = await login('admin@ustatap.test');
  await api('/admin/users/' + verified.user.id, { token: admin.token, method: 'PATCH', body: { status: 'approved' } });
  assert.equal((await api('/me', { token: verified.token })).status, 'approved');
  assert.deepEqual(await api('/professionals/usta-elvin/contact', { token: verified.token }), { phone: null, whatsapp: null });
  await api('/auth/logout', { token: verified.token, method: 'POST' });
  await api('/me', { token: verified.token, status: 401 });
});

test('presence, private events, chat history, reports and member blocking use approved sessions', async () => {
  const customer = await login('customer@ustatap.test');
  const usta = await login('usta@ustatap.test');
  const admin = await login('admin@ustatap.test');
  const viewer = await eventStream();
  const feed = await eventStream(customer.token);
  const ustaFeed = await eventStream(usta.token);
  try {
    await viewer.receive('ready');
    await feed.receive('ready');
    await ustaFeed.receive('ready');
    assert.deepEqual(await viewer.receive('presence'), { professionalId: 'usta-elvin', online: true });
    assert.equal((await api('/professionals/usta-elvin')).online, true);

    const { id } = await api('/chat', { token: customer.token, method: 'POST', body: { professionalId: 'usta-elvin' } });
    assert.equal((await feed.receive('chat')).conversationId, id);
    assert.equal((await ustaFeed.receive('chat')).conversationId, id);
    assert.equal((await api('/chat/' + id, { token: admin.token, status: 403 })).code, 'forbidden');
    const other = await login('aysel@ustatap.test');
    assert.equal((await api('/chat/' + id, { token: other.token, status: 404 })).code, 'not_found');

    const sent = await api('/chat/' + id, { method: 'POST', token: customer.token, body: { body: 'Salam, xidmət qiyməti nə qədərdir?' }, status: 201 });
    assert.deepEqual(await ustaFeed.receive('chat'), { conversationId: id, reason: 'message', unreadTotal: 1, incoming: true });
    assert.equal((await api('/chat/unread', { token: usta.token })).total, 1);
    const thread = await api('/chat/' + id + '?markRead=0', { token: usta.token });
    assert.equal(thread.messages[0].id, sent.id);
    assert.equal(thread.messages[0].body, sent.body);
    assert.equal(thread.messages[0].readAt, null);
    await api('/chat/' + id + '/read', { method: 'POST', token: usta.token, body: { messageIds: [sent.id] } });
    assert.deepEqual(await ustaFeed.receive('chat'), { conversationId: id, reason: 'read', unreadTotal: 0 });
    assert.equal((await api('/chat/unread', { token: usta.token })).total, 0);
    const privateAvailability = await api('/me/presence', { method: 'PATCH', token: customer.token, body: { visibility: 'offline' } });
    assert.equal(privateAvailability.online, true);
    const counterpart = await api('/chat/' + id + '?markRead=0', { token: usta.token });
    assert.equal(counterpart.online, false);
    assert.equal(counterpart.effectiveAvailability, 'offline');
    assert.equal('activityAt' in counterpart, false);
    const report = await api('/chat/' + id + '/report', { method: 'POST', token: usta.token, status: 201,
      body: { reason: 'Review this conversation', messageId: sent.id } });
    const queue = await api('/admin/dashboard', { token: admin.token });
    assert.equal(queue.complaints.find(complaint => complaint.id === report.id).reportedUserId, customer.user.id);

    assert.deepEqual(await api('/chat/' + id + '/block', { method: 'POST', token: usta.token }),
      { blocked: true, blockedByMe: true });
    const blocked = await api('/chat/' + id, { token: customer.token });
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.blockedByMe, false);
    assert.equal(blocked.messages[0].id, sent.id);
    for (const token of [usta.token, customer.token]) {
      assert.equal((await api('/chat/' + id, { method: 'POST', token, body: { body: 'blocked' }, status: 409 })).code, 'conversation_blocked');
    }
    await api('/chat/' + id + '/block', { method: 'DELETE', token: usta.token });
    await api('/chat/' + id, { method: 'POST', token: usta.token, body: { body: 'Salam!' }, status: 201 });

    await api('/admin/users/' + usta.user.id, {
      method: 'PATCH', token: admin.token, body: { status: 'blocked', reason: 'Core authorization test' },
    });
    assert.deepEqual(await viewer.receive('presence'), { professionalId: 'usta-elvin', online: false });
    await api('/professionals/usta-elvin', { status: 404 });
    await api('/chat/' + id, { token: usta.token, status: 403 });
    await api('/chat/' + id, { token: customer.token, status: 404 });
  } finally {
    viewer.close();
    feed.close();
    ustaFeed.close();
  }
});

test('community terms acceptance is required before public contributions', async () => {
  const review = {
    firstName: 'Guest', lastName: 'Reviewer', cityId: 'baku', localityId: 'nasimi',
    comment: 'Shared after accepting the community rules.',
  };
  const rejected = await api('/projects/work-aysel/reviews', {
    method: 'POST', body: review, status: 400, acceptRules: false,
  });
  assert.equal(rejected.code, 'community_rules_required');
  const accepted = await api('/projects/work-aysel/reviews', {
    method: 'POST', body: review, status: 201,
  });
  assert.ok(accepted.review?.id ?? accepted.id);
});

test('both complaint entry points notify only staff with complaint access', async () => {
  const admin = await login('admin@ustatap.test');
  const addOperator = async (email, permissions) => {
    await api('/admin/operators', {
      method: 'POST', token: admin.token, status: 201,
      body: { firstName: 'Queue', lastName: 'Operator', email, password: demoPassword, permissions },
    });
    return login(email);
  };

  const complaintOperator = await addOperator('complaints-sse@example.test', ['complaints.view']);
  const registrationOperator = await addOperator('registration-sse@example.test', ['registration.view']);
  const dashboard = await api('/admin/dashboard', { token: admin.token });
  const previousCount = dashboard.counts.openComplaints;
  const feeds = await Promise.all([admin, complaintOperator, registrationOperator].map(({ token }) => eventStream(token)));
  const [adminEvents, complaintEvents, registrationEvents] = feeds;
  try {
    await Promise.all(feeds.map(feed => feed.receive('ready')));
    const report = await api('/reports', {
      method: 'POST', status: 201,
      body: { targetType: 'professional', targetId: 'usta-aysel', reason: 'Please review the public profile in this test.' },
    });
    const count = { reason: 'new', openCount: previousCount + 1, complaintId: report.id };
    assert.deepEqual(await adminEvents.receive('complaints'), count);
    assert.deepEqual(await complaintEvents.receive('complaints'), count);

    const customer = await login('customer@ustatap.test');
    const { id: chatId } = await api('/chat', {
      token: customer.token, method: 'POST', body: { professionalId: 'usta-aysel' },
    });
    const chatReport = await api('/chat/' + chatId + '/report', {
      token: customer.token, method: 'POST', body: { reason: 'Please review this test conversation.' }, status: 201,
    });
    const addedChat = { reason: 'new', openCount: previousCount + 2, complaintId: chatReport.id };
    assert.deepEqual(await adminEvents.receive('complaints'), addedChat);
    assert.deepEqual(await complaintEvents.receive('complaints'), addedChat);

    await api('/admin/complaints/' + report.id, {
      token: admin.token, method: 'PATCH', body: { status: 'resolved', reason: 'This is a closed test report.' },
    });
    assert.deepEqual(await adminEvents.receive('complaints'), { reason: 'changed', openCount: previousCount + 1 });

    const applicant = 'registration-barrier@example.test';
    const registration = await api('/auth/register', { method: 'POST', status: 201,
      body: { role: 'customer', firstName: 'Test', lastName: 'Applicant', identifier: applicant, method: 'email', password: demoPassword },
    });
    await api('/auth/verify', { method: 'POST', body: { identifier: applicant, code: registration.demoCode } });
    const eventsBeforeRegistration = [];
    await registrationEvents.receive('registrations', event => eventsBeforeRegistration.push(event));
    assert.equal(eventsBeforeRegistration.includes('complaints'), false);
    const restricted = await api('/admin/dashboard', { token: registrationOperator.token });
    assert.deepEqual(restricted.complaints, []);
  } finally {
    feeds.forEach(feed => feed.close());
  }
});
