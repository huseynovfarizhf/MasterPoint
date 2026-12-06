import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { openDatabase, transaction } from './db.mjs';
import { createRateLimiter, setupAuth, verifyPassword } from './auth.mjs';
import { avatarRoutes, professionalAvatar } from './avatars.mjs';
import { features, getProjects, getReviews } from './features.mjs';
import { jobsRoutes } from './jobs.mjs';
import { createNotifications } from './notifications.mjs';
import { canStaff } from './staff.mjs';
import { serveStatic } from './static.mjs';
import { communityRulesHeader, communityRulesVersion, isCommunitySubmission } from '../shared/community.ts';

const port = Number(process.env.USTATAP_PORT ?? process.env.PORT ?? 8787);
const host = process.env.USTATAP_HOST ?? '0.0.0.0';
const production = process.env.NODE_ENV === 'production';
const dataDir = resolve(process.env.USTATAP_DATA_DIR ?? 'data');
const file = process.env.USTATAP_DB_PATH ?? resolve(dataDir, production ? 'ustatap.sqlite' : 'development.sqlite');
const db = openDatabase(file);
const auth = await setupAuth(db);
const notifications = createNotifications(db);
const rate = createRateLimiter();
const allowedOrigins = new Set((process.env.USTATAP_CORS_ORIGINS ?? '').split(',').map(origin => origin.trim()).filter(Boolean));
const pageSize = 12;
const configuredPresenceLifetime = Number(process.env.USTATAP_PRESENCE_TTL_MS);
const presenceLifetime = Number.isSafeInteger(configuredPresenceLifetime) &&
  configuredPresenceLifetime >= 20_000 && configuredPresenceLifetime <= 300_000
  ? configuredPresenceLifetime : 45_000;
const streams = new Set();
const connections = new Map();
const publishedPresence = new Map();

class ApiError extends Error {
  constructor(status, code, params) {
    super(code);
    this.status = status;
    this.params = params;
  }
}

function fail(status, code, params) {
  throw new ApiError(status, code, params);
}

function readJson(request, limit = 64 * 1024) {
  return new Promise((resolveBody, reject) => {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
      request.resume();
      reject(new ApiError(415, 'json_required'));
      return;
    }
    if (Number(request.headers['content-length']) > limit) {
      request.resume();
      reject(new ApiError(413, 'body_too_large'));
      return;
    }
    let length = 0;
    const chunks = [];
    const onData = chunk => {
      length += chunk.length;
      if (length > limit) {
        request.removeListener('data', onData);
        reject(new ApiError(413, 'body_too_large'));
        return;
      }
      chunks.push(chunk);
    };
    request.on('data', onData);
    request.once('aborted', () => reject(new ApiError(400, 'invalid_json')));
    request.once('error', reject);
    request.once('end', () => {
      if (length > limit) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error('Expected an object');
        resolveBody(body);
      } catch {
        reject(new ApiError(400, 'invalid_json'));
      }
    });
  });
}

function send(response, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...headers,
  });
  response.end(body);
}

function setCors(request, response) {
  const origin = request.headers.origin;
  const localExpo = !production && /^https?:\/\/(localhost|127\.0\.0\.1):(8081|19006)$/.test(origin ?? '');
  if (!origin || (!localExpo && !allowedOrigins.has(origin))) return;
  response.setHeader('Access-Control-Allow-Origin', origin);
  response.setHeader('Vary', 'Origin');
  response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, ' + communityRulesHeader);
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD');
}

function requireApproved(ctx, roles) {
  const user = ctx.authenticated ? auth.findSession(ctx.digest) : null;
  if (!user) fail(401, 'auth_required');
  if (user.status !== 'approved' || !user.verified || (roles && !roles.includes(user.role))) fail(403, 'forbidden');
  return user;
}

function connected(userId) {
  const now = Date.now();
  return [...connections.values()].some(connection => {
    if (connection.userId !== userId || connection.expiresAt <= now) return false;
    const user = auth.findSession(connection.digest);
    return user?.status === 'approved' && user.verified;
  });
}

function selfPresence(userId, manual) {
  const online = connected(userId);
  const availability = manual ?? db.prepare('SELECT availability FROM professionals WHERE user_id = ?').get(userId)?.availability;
  const state = auth.activity.status(userId, online);
  const effectiveAvailability = availability === 'offline' ? 'offline' : state === 'online' ? availability || 'online' : state;
  return { online, effectiveAvailability };
}

function getPublicProfessionalId(userId) {
  return db.prepare(`
    SELECT p.id FROM professionals p JOIN users u ON u.id = p.user_id JOIN categories c ON c.id = p.category_id
    WHERE p.user_id = ? AND u.status = 'approved' AND u.verified = 1 AND c.active = 1
  `).get(userId)?.id;
}

function sendEvent(stream, event, payload) {
  if (stream.response.writableEnded || stream.response.destroyed) return;
  if (stream.response.writableLength > 65_536) {
    stream.response.destroy();
    return;
  }
  stream.response.write('event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n');
}

function emitPublic(event, payload) {
  for (const stream of streams) sendEvent(stream, event, payload);
}

function activityChanged(userId) {
  const previous = publishedPresence.get(userId);
  const { online, effectiveAvailability } = selfPresence(userId);
  const professionalId = online ? getPublicProfessionalId(userId) : undefined;
  if (!previous && !online) return;
  if (online) publishedPresence.set(userId, { professionalId, online, effectiveAvailability });
  else publishedPresence.delete(userId);
  if (previous?.online === online && previous.effectiveAvailability === effectiveAvailability &&
      previous.professionalId === professionalId) return;

  const publicId = professionalId ?? previous?.professionalId;
  // Keep the public event limited to discovery data. The updated profile provides the effective state.
  if (publicId) emitPublic('presence', { professionalId: publicId, online: Boolean(professionalId) && effectiveAvailability !== 'offline' });
  else if ((previous?.effectiveAvailability ?? 'offline') === effectiveAvailability) return;
  const audience = new Set([...streams].map(stream => stream.userId).filter(id => id && id !== userId));
  if (!audience.size) return;
  for (const row of participantChats(userId)) {
    const other = row.customer_id === userId ? row.professional_user_id : row.customer_id;
    if (audience.has(other)) emitChat(row, 'presence', { only: other });
  }
}

function removeConnection(key) {
  const removed = connections.get(key);
  if (!removed) return;
  connections.delete(key);
  activityChanged(removed.userId);
}

function touchConnection(key, userId, digest, expiresAt) {
  connections.set(key, { userId, digest, expiresAt });
  activityChanged(userId);
}

function revalidateStreams() {
  for (const stream of streams) {
    if (!stream.digest) continue;
    const { user, idleExpired } = auth.lookupSession(stream.digest);
    if (user?.status === 'approved' && user.verified) continue;
    sendEvent(stream, 'session', {
      reason: idleExpired ? 'expired' : user ? 'changed' : 'revoked',
      ...(idleExpired ? { code: 'session_expired' } : {}),
    });
    streams.delete(stream);
    removeConnection(stream.connectionId);
    stream.response.end();
  }
  for (const [key, connection] of connections) {
    const user = auth.findSession(connection.digest);
    if (connection.expiresAt <= Date.now() || user?.status !== 'approved' || !user.verified) removeConnection(key);
  }
  for (const userId of publishedPresence.keys()) activityChanged(userId);
}

function startEvents(ctx) {
  if (ctx.request.headers.authorization && !ctx.authenticated) fail(401, 'auth_required');
  const user = ctx.authenticated ? requireApproved(ctx) : null;
  const { response } = ctx;
  if (streams.size >= 500 || [...streams].filter(stream => stream.address === ctx.address).length >= 75) fail(429, 'rate_limited');
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    'x-accel-buffering': 'no',
  });
  const connectionId = randomUUID();
  const stream = { response, address: ctx.address, connectionId, userId: user?.id, digest: ctx.digest };
  streams.add(stream);
  response.on('close', () => {
    streams.delete(stream);
    removeConnection(connectionId);
  });
  sendEvent(stream, 'ready', { connectionId });
  if (user && ['customer', 'professional'].includes(user.role)) touchConnection(connectionId, user.id, ctx.digest, Infinity);
}

setInterval(() => {
  revalidateStreams();
  for (const stream of streams) {
    if (stream.response.writableLength > 65_536) stream.response.destroy();
    else stream.response.write(': keepalive\n\n');
  }
}, 10_000).unref();

function profileChanged(id) {
  const row = db.prepare('SELECT user_id FROM professionals WHERE id = ?').get(id);
  if (row) activityChanged(row.user_id);
  emitPublic('profile', { professionalId: id });
}

function catalog() {
  const localities = db.prepare('SELECT id, name, city_id FROM districts ORDER BY rowid').all();
  return {
    cities: db.prepare('SELECT id, name FROM cities ORDER BY rowid').all()
      .map(city => ({
        ...city,
        localities: localities.filter(locality => locality.city_id === city.id).map(({ id, name }) => ({ id, name })),
      })),
    categories: db.prepare('SELECT id, name, icon FROM categories WHERE active = 1 ORDER BY rowid').all(),
    packages: db.prepare('SELECT id, extra_slots AS extraSlots, price FROM packages ORDER BY extra_slots').all(),
  };
}

const serviceKeywords = new Map([
  ['electrical', 'elektrikçi elektrik ustası electrical electrician электрика электрик elektrikçi 电工 电路'],
  ['plumbing', 'santexnik su ustası plumbing plumber сантехника сантехник tesisat tesisatçı 水管工 管道维修'],
  ['repair', 'təmir tikinti construction contractor renovation repair ремонт строительство onarım tamir inşaat 维修 施工 装修'],
  ['heating', 'kombi istilik heating boiler radiator отопление котёл котел радиатор ısıtma kalorifer 锅炉 供暖 暖气'],
  ['air', 'kondisioner air conditioning air conditioner hvac кондиционер климат klima havalandırma 空调 暖通'],
  ['furniture', 'mebel dülgər furniture carpenter cabinet мебель столяр mobilya marangoz 家具 木工'],
  ['painting', 'boyaq rəngsaz painting painter маляр краска boya boyacı 油漆 涂装 油漆工'],
  ['cleaning', 'təmizlik cleaning cleaner уборка уборщик temizlik temizleyici 清洁 保洁'],
  ['locksmith', 'çilingər açar locksmith key lock замки ключи слесарь çilingir anahtar 开锁 锁匠 换锁'],
  ['other', 'digər other другое diğer 其他'],
]);

db.function('search_fold', { deterministic: true }, value =>
  (value ?? '').normalize('NFKC').toLocaleLowerCase('az').replaceAll('ı', 'i'));
db.function('service_keywords', { deterministic: true }, id => serviceKeywords.get(id) ?? '');

const profileSelect = `
  SELECT p.*, u.first_name, u.last_name, a.id AS uploaded_avatar_id, a.user_id AS avatar_owner_id,
    (SELECT AVG(r.rating) FROM reviews r JOIN projects w ON w.id = r.project_id
      WHERE w.professional_id = p.id AND r.status = 'published' AND r.rating IS NOT NULL) AS rating,
    (SELECT COUNT(r.rating) FROM reviews r JOIN projects w ON w.id = r.project_id
      WHERE w.professional_id = p.id AND r.status = 'published' AND r.rating IS NOT NULL) AS review_count
  FROM professionals p JOIN users u ON u.id = p.user_id JOIN categories c ON c.id = p.category_id
  LEFT JOIN user_avatars a ON a.user_id = u.id
`;
const publicProfile = "u.status = 'approved' AND u.verified = 1 AND c.active = 1";

function profileSummary(row) {
  return {
    firstName: row.first_name,
    lastName: row.last_name,
    rating: row.rating,
    reviewCount: row.review_count,
    avatar: professionalAvatar(row),
  };
}

function profileDTO(row, { includePrivate = false, detail = false } = {}) {
  const projects = detail ? getProjects(db, row.id) : getProjects(db, row.id).slice(0, 3);
  const reviews = detail ? getReviews(db, row.id) : undefined;
  return {
    id: row.id,
    ...profileSummary(row),
    cityId: row.city_id,
    localityId: row.district_id,
    categoryId: row.category_id,
    bio: row.bio,
    price: row.price_amount,
    availability: row.availability,
    ...selfPresence(row.user_id, row.availability),
    ...(!includePrivate && row.availability === 'offline' ? { online: false } : {}),
    cover: row.cover,
    experience: row.experience,
    projects: detail ? projects.map(project => ({ ...project, reviews: reviews.filter(review => review.projectId === project.id) })) : projects,
    ...(reviews ? { reviews } : {}),
    ...(includePrivate ? { phone: row.phone, whatsapp: row.whatsapp } : {}),
  };
}

function professional(id, { includePrivate = false } = {}) {
  const restriction = includePrivate ? '' : ' AND ' + publicProfile;
  const row = db.prepare(profileSelect + ' WHERE p.id = ?' + restriction).get(id);
  return row ? profileDTO(row, { includePrivate, detail: true }) : null;
}

function publicProfessionalSummary(id) {
  const row = db.prepare(profileSelect + ' WHERE p.id = ? AND ' + publicProfile).get(id);
  return row ? profileSummary(row) : null;
}

function discover(params) {
  const q = (params.get('q') ?? '').trim().slice(0, 120);
  const sort = params.get('sort') ?? 'rating';
  const orders = {
    rating: 'rating IS NULL, rating DESC, review_count DESC, p.id',
    priceAsc: 'p.price_amount IS NULL, p.price_amount ASC, p.id',
    priceDesc: 'p.price_amount IS NULL, p.price_amount DESC, p.id',
  };
  if (!Object.hasOwn(orders, sort)) fail(400, 'invalid_sort');
  const page = Number(params.get('page') ?? '1');
  if (!Number.isSafeInteger(page) || page < 1 || page > 10_000) fail(400, 'invalid_input', { field: 'page' });
  const conditions = [publicProfile];
  const values = [];
  for (const [param, column] of [['city', 'p.city_id'], ['locality', 'p.district_id'], ['category', 'p.category_id']]) {
    const value = params.get(param);
    if (!value) continue;
    conditions.push(column + ' = ?');
    values.push(value);
  }
  if (q) {
    conditions.push("instr(search_fold(u.name || ' ' || p.bio || ' ' || c.name || ' ' || c.id || ' ' || service_keywords(c.id)), search_fold(?)) > 0");
    values.push(q);
  }
  const rows = db.prepare(profileSelect + ' WHERE ' + conditions.join(' AND ') + ' ORDER BY ' + orders[sort]
    + ' LIMIT ? OFFSET ?').all(...values, pageSize + 1, (page - 1) * pageSize);
  return { items: rows.slice(0, pageSize).map(row => profileDTO(row)), hasMore: rows.length > pageSize };
}

const chatSelect = `
  SELECT c.*, p.user_id AS professional_user_id, p.availability AS professional_availability,
    u.name AS customer_name, v.name AS professional_name
  FROM conversations c JOIN professionals p ON p.id = c.professional_id
  JOIN users u ON u.id = c.customer_id JOIN users v ON v.id = p.user_id
`;
const approvedParticipants = "u.status = 'approved' AND u.verified = 1 AND v.status = 'approved' AND v.verified = 1";
const membership = '(c.customer_id = ? OR p.user_id = ?)';
const pendingRegistrations = db.prepare(`
  SELECT COUNT(*) AS count FROM users WHERE role IN ('customer', 'professional') AND status = 'pending' AND verified = 1
`);
const openComplaints = db.prepare("SELECT COUNT(*) AS count FROM complaints WHERE status = 'open'");
let previousRegistrationCount = pendingRegistrations.get().count;
let previousComplaintCount = openComplaints.get().count;
db.exec('CREATE INDEX IF NOT EXISTS unread_messages_by_conversation ON messages(conversation_id) WHERE read_at IS NULL');
const unreadCount = db.prepare(`
  SELECT COUNT(*) AS count FROM conversations c JOIN professionals p ON p.id = c.professional_id
  JOIN users u ON u.id = c.customer_id JOIN users v ON v.id = p.user_id
  JOIN messages m ON m.conversation_id = c.id
  WHERE ${membership} AND ${approvedParticipants} AND m.sender_id != ? AND m.read_at IS NULL
`);

function getChat(id, userId) {
  return db.prepare(chatSelect + ' WHERE c.id = ? AND ' + membership + ' AND ' + approvedParticipants).get(id, userId, userId);
}

function participantChats(userId, approvedOnly = true) {
  const condition = approvedOnly ? ' AND ' + approvedParticipants : '';
  return db.prepare(chatSelect + ' WHERE ' + membership + condition).all(userId, userId);
}

function unreadTotal(userId) {
  return unreadCount.get(userId, userId, userId).count;
}

function chatParticipants(row, userId) {
  const customer = row.customer_id === userId;
  const other = customer ? row.professional_user_id : row.customer_id;
  const availability = customer ? row.professional_availability : null;
  const presence = selfPresence(other, availability);
  return {
    id: row.id,
    name: customer ? row.professional_name : row.customer_name,
    participantId: other,
    professionalId: row.professional_id,
    availability,
    ...presence,
    online: presence.online && presence.effectiveAvailability !== 'offline',
    updatedAt: row.updated_at,
  };
}

function blockStatus(row, userId) {
  const blocks = db.prepare('SELECT user_id FROM conversation_blocks WHERE conversation_id = ?').all(row.id);
  return { blocked: blocks.length > 0, blockedByMe: blocks.some(block => block.user_id === userId) };
}

function messageDTO(row) {
  return { id: row.id, senderId: row.sender_id, body: row.body, createdAt: row.created_at, readAt: row.read_at };
}

function emitChat(row, reason, { senderId, only } = {}) {
  if (!row) return;
  const totals = new Map();
  for (const stream of streams) {
    if (!stream.userId || (only && only !== stream.userId)) continue;
    if (stream.userId !== row.professional_user_id && stream.userId !== row.customer_id) continue;
    const user = auth.findSession(stream.digest);
    if (user?.status !== 'approved' || !user.verified || !['customer', 'professional'].includes(user.role)) continue;
    if (!totals.has(user.id)) totals.set(user.id, unreadTotal(user.id));
    sendEvent(stream, 'chat', {
      conversationId: row.id, reason, unreadTotal: totals.get(user.id),
      ...(reason === 'message' && senderId !== user.id ? { incoming: true } : {}),
    });
  }
}

function emitStaff(permission, event, payload) {
  for (const stream of streams) {
    if (!stream.digest) continue;
    const user = auth.findSession(stream.digest);
    if (user?.verified && canStaff(user, permission)) sendEvent(stream, event, payload);
  }
}

function registrationChanged(reason = 'changed') {
  const pendingCount = pendingRegistrations.get().count;
  if (pendingCount === previousRegistrationCount) return;
  previousRegistrationCount = pendingCount;
  emitStaff('registration.view', 'registrations', { reason, pendingCount });
}

function complaintsChanged(reason = 'changed', complaintId) {
  const openCount = openComplaints.get().count;
  if (openCount === previousComplaintCount) return;
  previousComplaintCount = openCount;
  emitStaff('complaints.view', 'complaints', { reason, openCount, ...(complaintId ? { complaintId } : {}) });
}

function userChanged(userId) {
  for (const stream of streams) {
    if (stream.userId === userId) sendEvent(stream, 'session', { reason: 'changed' });
  }
  revalidateStreams();
  for (const row of participantChats(userId, false)) emitChat(row, 'membership');
}

function markRead(id, userId, messageIds) {
  const mark = db.prepare(`
    UPDATE messages SET read_at = ? WHERE id = ? AND conversation_id = ? AND sender_id != ? AND read_at IS NULL
  `);
  const readAt = new Date().toISOString();
  const updated = transaction(db, () => messageIds.filter(messageId => mark.run(readAt, messageId, id, userId).changes));
  return { readAt, updated: new Set(updated) };
}

function listChats(userId) {
  const rows = db.prepare(chatSelect + ' WHERE ' + membership + ' AND ' + approvedParticipants
    + ' ORDER BY c.updated_at DESC, c.id LIMIT 100').all(userId, userId);
  const latest = db.prepare('SELECT body FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1');
  const unread = db.prepare('SELECT COUNT(*) AS count FROM messages WHERE conversation_id = ? AND sender_id != ? AND read_at IS NULL');
  return {
    items: rows.map(row => ({
      ...chatParticipants(row, userId),
      ...blockStatus(row, userId),
      lastMessage: latest.get(row.id)?.body ?? '',
      unreadCount: unread.get(row.id, userId).count,
    })),
  };
}

function idValue(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
}

async function createChat(ctx) {
  requireApproved(ctx, ['customer']);
  const { professionalId } = await ctx.readJson();
  const user = requireApproved(ctx, ['customer']);
  if (!idValue(professionalId)) fail(400, 'invalid_input', { field: 'professionalId' });
  const id = transaction(db, () => {
    if (!db.prepare(profileSelect + ' WHERE p.id = ? AND ' + publicProfile).get(professionalId)) fail(404, 'not_found');
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO conversations (id, customer_id, professional_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(customer_id, professional_id) DO NOTHING
    `).run(randomUUID(), user.id, professionalId, now, now);
    return db.prepare('SELECT id FROM conversations WHERE customer_id = ? AND professional_id = ?')
      .get(user.id, professionalId).id;
  });
  emitChat(getChat(id, user.id), 'created');
  ctx.send(200, { id });
}

async function chatRoute(ctx, id, action) {
  const user = requireApproved(ctx, ['customer', 'professional']);
  const row = getChat(id, user.id);
  if (!row) fail(404, 'not_found');
  const method = ctx.request.method;
  if (!action && method === 'GET') {
    const before = ctx.url.searchParams.get('before');
    const cursor = before ? db.prepare('SELECT rowid, created_at FROM messages WHERE id = ? AND conversation_id = ?').get(before, id) : null;
    if (before && !cursor) fail(400, 'invalid_input', { field: 'before' });
    const messages = db.prepare(`
      SELECT * FROM messages WHERE conversation_id = ? ${cursor ? 'AND (created_at, rowid) < (?, ?)' : ''}
      ORDER BY created_at DESC, rowid DESC LIMIT 201
    `).all(id, ...(cursor ? [cursor.created_at, cursor.rowid] : []));
    const visible = messages.slice(0, 200);
    if (ctx.url.searchParams.get('markRead') !== '0') {
      const { readAt, updated } = markRead(id, user.id, visible.map(msg => msg.id));
      for (const msg of visible) if (updated.has(msg.id)) msg.read_at = readAt;
      if (updated.size) emitChat(row, 'read');
    }
    ctx.send(200, { ...chatParticipants(row, user.id), ...blockStatus(row, user.id),
      messages: visible.reverse().map(messageDTO), hasMore: messages.length > 200 });
  } else if (!action && method === 'POST') {
    rate(ctx, 'message:' + user.id, 75, 60_000);
    const { body } = await ctx.readJson();
    if (typeof body !== 'string' || !body.trim() || body.trim().length > 3_000) fail(400, 'invalid_message');
    requireApproved(ctx, ['customer', 'professional']);
    const message = transaction(db, () => {
      if (!getChat(id, user.id)) fail(404, 'not_found');
      if (blockStatus(row, user.id).blocked) fail(409, 'conversation_blocked');
      const messageId = randomUUID();
      const now = new Date().toISOString();
      db.prepare('INSERT INTO messages(id, conversation_id, sender_id, body, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(messageId, id, user.id, body.trim(), now);
      db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, id);
      return db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
    });
    emitChat(row, 'message', { senderId: user.id });
    const recipientId = row.customer_id === user.id ? row.professional_user_id : row.customer_id;
    notifications.message(recipientId, id, () => {
      const current = getChat(id, recipientId);
      return current && !blockStatus(current, recipientId).blocked;
    });
    ctx.send(201, messageDTO(message));
  } else if (action === 'read' && method === 'POST') {
    rate(ctx, 'read:' + user.id, 120, 60_000);
    const { messageIds } = await ctx.readJson();
    requireApproved(ctx, ['customer', 'professional']);
    if (!getChat(id, user.id)) fail(404, 'not_found');
    if (!Array.isArray(messageIds) || messageIds.length > 200 || !messageIds.every(idValue)) {
      fail(400, 'invalid_input', { field: 'messageIds' });
    }
    const { updated } = markRead(id, user.id, messageIds);
    if (updated.size) emitChat(row, 'read');
    ctx.send(200, { total: unreadTotal(user.id) });
  } else if (action === 'block' && ['POST', 'DELETE'].includes(method)) {
    if (method === 'POST') {
      db.prepare('INSERT OR IGNORE INTO conversation_blocks (conversation_id, user_id, created_at) VALUES (?, ?, ?)')
        .run(id, user.id, new Date().toISOString());
    } else db.prepare('DELETE FROM conversation_blocks WHERE conversation_id = ? AND user_id = ?').run(id, user.id);
    emitChat(row, 'block');
    ctx.send(200, blockStatus(row, user.id));
  } else if (action === 'report' && method === 'POST') {
    rate(ctx, 'chat-report:' + user.id, 8, 600_000);
    const { reason, messageId } = await ctx.readJson();
    if (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 1000) {
      fail(400, 'invalid_input', { field: 'reason' });
    }
    requireApproved(ctx, ['customer', 'professional']);
    if (!getChat(id, user.id)) fail(404, 'not_found');
    const counterpartyId = chatParticipants(row, user.id).participantId;
    if (messageId != null && (!idValue(messageId) || !db.prepare(`
      SELECT 1 FROM messages WHERE id = ? AND conversation_id = ? AND sender_id = ?
    `).get(messageId, id, counterpartyId))) fail(404, 'not_found');
    const reportId = randomUUID();
    db.prepare(`
      INSERT INTO complaints (id, target_type, target_id, professional_id, submitter_id, reported_user_id, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(reportId, messageId ? 'message' : 'conversation', messageId ?? id, row.professional_id, user.id,
      counterpartyId, reason.trim(), new Date().toISOString());
    complaintsChanged('new', reportId);
    ctx.send(201, { id: reportId });
  } else return false;
  return true;
}

async function api(ctx) {
  const path = ctx.url.pathname;
  const method = ctx.request.method;
  if (isCommunitySubmission(method, path.slice('/api'.length)) &&
      ctx.request.headers[communityRulesHeader] !== communityRulesVersion) {
    ctx.request.resume();
    fail(400, 'community_rules_required');
  }
  if (path === '/api/health' && method === 'GET') ctx.send(200, { ok: true, demo: auth.demo });
  else if (path === '/api/me/packages' && method === 'POST' && !auth.demo) {
    requireApproved(ctx, ['professional']);
    fail(403, 'manual_upgrades_disabled');
  }
  else if (path === '/api/catalog' && method === 'GET') ctx.send(200, catalog());
  else if (path === '/api/professionals' && method === 'GET') ctx.send(200, discover(ctx.url.searchParams));
  else if (path === '/api/events' && method === 'GET') startEvents(ctx);
  else if (path === '/api/presence' && ['POST', 'DELETE'].includes(method)) {
    const user = requireApproved(ctx, ['customer', 'professional']);
    rate(ctx, 'presence:' + user.id, 60, 60_000);
    const { connectionId = 'default' } = await ctx.readJson();
    requireApproved(ctx, ['customer', 'professional']);
    if (!idValue(connectionId)) fail(400, 'invalid_input', { field: 'connectionId' });
    const key = ctx.digest + ':' + connectionId;
    if (method === 'POST') {
      if (!connections.has(key) &&
          [...connections.values()].filter(connection => connection.userId === user.id).length >= 24) {
        fail(429, 'rate_limited');
      }
      touchConnection(key, user.id, ctx.digest, Date.now() + presenceLifetime);
    } else removeConnection(key);
    ctx.send(200, selfPresence(user.id));
  } else if (path === '/api/push/status' && method === 'GET') {
    requireApproved(ctx, ['customer', 'professional']);
    ctx.send(200, { enabled: notifications.enabled });
  } else if (path === '/api/chat/unread' && method === 'GET') {
    const user = requireApproved(ctx, ['customer', 'professional']);
    ctx.send(200, { total: unreadTotal(user.id) });
  } else if (path === '/api/chat' && method === 'GET') {
    const user = requireApproved(ctx, ['customer', 'professional']);
    ctx.send(200, listChats(user.id));
  } else if (path === '/api/chat' && method === 'POST') await createChat(ctx);
  else {
    const profile = /^\/api\/professionals\/([a-zA-Z0-9_-]{1,80})(\/contact)?$/.exec(path);
    const chat = /^\/api\/chat\/([a-zA-Z0-9_-]{1,80})(?:\/(block|report|read))?$/.exec(path);
    const device = /^\/api\/push\/devices\/([a-zA-Z0-9_-]{16,80})$/.exec(path);
    if (device && ['PUT', 'DELETE'].includes(method)) {
      const user = requireApproved(ctx, ['customer', 'professional']);
      rate(ctx, 'push-device:' + user.id, 30, 60_000);
      if (method === 'PUT') {
        const options = await ctx.readJson(4096);
        notifications.register(ctx, device[1], requireApproved(ctx, ['customer', 'professional']), options);
      } else notifications.unregister(user.id, device[1]);
      ctx.send(200, { ok: true });
    } else if (profile && method === 'GET') {
      const user = profile[2] ? requireApproved(ctx, ['customer', 'professional']) : null;
      const own = user?.role === 'professional'
        && db.prepare('SELECT 1 FROM professionals WHERE id = ? AND user_id = ?').get(profile[1], user.id);
      if (user?.role === 'professional' && !own) fail(403, 'forbidden');
      if (profile[2]) {
        const contact = db.prepare('SELECT p.phone, p.whatsapp FROM professionals p JOIN users u ON u.id = p.user_id '
          + 'JOIN categories c ON c.id = p.category_id WHERE p.id = ? AND ' + publicProfile).get(profile[1]);
        if (!contact) fail(404, 'not_found');
        ctx.send(200, contact);
      } else {
        const item = professional(profile[1]);
        if (!item) fail(404, 'not_found');
        ctx.send(200, item);
      }
    } else if (chat && await chatRoute(ctx, chat[1], chat[2])) return;
    else if (await auth.route(ctx) || await avatarRoutes(ctx, requireApproved, rate)
      || await jobsRoutes(ctx, { requireApproved, rate, transaction, publicProfessionalSummary }) || await features(ctx)) return;
    else fail(404, 'not_found');
  }
}

const server = createServer({ requestTimeout: 60_000, headersTimeout: 30_000 }, async (request, response) => {
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('referrer-policy', 'no-referrer');
  try {
    const url = new URL(request.url, 'http://localhost');
    setCors(request, response);
    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const { user, digest, idleExpired } = auth.authenticate(request.headers.authorization);
      if (idleExpired) fail(401, 'session_expired');
      await api({
        request, response, url, user, digest, db, dataDir, fail, professional, profileChanged, revalidateStreams,
        selfPresence, activityChanged, registrationChanged, complaintsChanged, userChanged,
        noteActivity: () => auth.activity.record(digest),
        authenticated: !!user,
        address: request.socket.remoteAddress ?? 'unknown',
        readJson: limit => readJson(request, limit),
        send: (status, payload, headers) => send(response, status, payload, headers),
        verifyPassword,
      });
    } else if (!['GET', 'HEAD'].includes(request.method) || !await serveStatic(request, response, url)) {
      fail(404, 'not_found');
    }
  } catch (error) {
    if (!(error instanceof ApiError)) console.error('Request failed:', error?.code ?? error?.name ?? 'Error');
    if (response.headersSent) {
      response.destroy();
      return;
    }
    send(response, error instanceof ApiError ? error.status : 500, {
      code: error instanceof ApiError ? error.message : 'server_error',
      ...(error instanceof ApiError && error.params ? { params: error.params } : {}),
    });
  }
});

server.listen(port, host, () => console.log('UstaTap API listening on port ' + server.address().port));
