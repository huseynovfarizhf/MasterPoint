import { createHash, createHmac, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { parsePhoneNumberWithError } from 'libphonenumber-js/max';
import { createActivity, customerVisibilityStates } from './activity.mjs';
import { seedDemo, transaction } from './db.mjs';
import { staffIdentity } from './staff.mjs';
import { isMobileType } from '../shared/phonePolicy.ts';

const derive = promisify(scrypt);
const challengeLifetime = 10 * 60 * 1000;
const demoPassword = 'UstaTapDemo2026!';
const tokenPattern = /^[a-zA-Z0-9_-]{43}$/;
const dummyPasswordHash = '00000000000000000000000000000000:' + '0'.repeat(128);

export function normalizeIdentifier(input, method, mobileOnly = false) {
  if (typeof input !== 'string' || input.length > 254) return null;
  const value = input.trim();
  const kind = method ?? (value.includes('@') ? 'email' : 'phone');
  if (kind === 'email') {
    const email = value.toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
  }
  if (kind !== 'phone') return null;
  try {
    const phone = parsePhoneNumberWithError(value, { defaultCountry: 'AZ', extract: false });
    return phone.isValid() && !phone.ext && (!mobileOnly || isMobileType(phone.getType())) ? phone.number : null;
  } catch {
    return null;
  }
}

export function userDTO(user) {
  return {
    id: user.id,
    firstName: user.first_name,
    lastName: user.last_name,
    role: user.role,
    status: user.status,
    verified: Boolean(user.verified),
    method: user.email ? 'email' : 'phone',
    identifier: user.email ?? user.phone,
    ...(user.role === 'operator' ? { permissions: user.permissions } : {}),
  };
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await derive(password, salt, 64);
  return salt.toString('hex') + ':' + key.toString('hex');
}

export async function verifyPassword(user, password) {
  if (typeof password !== 'string' || password.length < 1 || password.length > 160) return false;
  const [salt, hash] = (user?.password_hash || dummyPasswordHash).split(':');
  const expected = Buffer.from(hash, 'hex');
  const key = await derive(password, Buffer.from(salt, 'hex'), expected.length);
  return timingSafeEqual(key, expected) && Boolean(user);
}

export function createRateLimiter() {
  const windows = new Map();
  return (ctx, key, limit, duration) => {
    const now = Date.now();
    const previous = windows.get(key);
    if (previous && previous.until > now) {
      if (previous.count >= limit) ctx.fail(429, 'rate_limited');
      previous.count++;
      return;
    }
    if (windows.size > 2_000) {
      for (const [entry, window] of windows) if (window.until <= now) windows.delete(entry);
    }
    if (windows.size >= 12_000) ctx.fail(429, 'rate_limited');
    windows.set(key, { count: 1, until: now + duration });
  };
}

function bearer(header) {
  const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
  return tokenPattern.test(token) ? token : null;
}

function sessionDigest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function findUser(db, identifier) {
  return identifier?.includes('@')
    ? db.prepare('SELECT * FROM users WHERE email = ?').get(identifier)
    : identifier && db.prepare('SELECT * FROM users WHERE phone = ?').get(identifier);
}

export async function setupAuth(db, activityOptions) {
  const activity = createActivity(db, activityOptions);

  function lookup(digest) {
    const entry = activity.lookup(digest);
    return { ...entry, user: staffIdentity(db, entry.user) };
  }

  function accountDTO(user, info) {
    const identified = staffIdentity(db, user);
    return {
      ...userDTO(identified),
      ...info,
      ...(identified.role === 'customer' ? { visibility: activity.read(identified.id).visibility } : {}),
    };
  }

  function startSession(user) {
    const token = randomBytes(32).toString('base64url');
    const info = activity.addSession(sessionDigest(token), user.id);
    return { token, user: accountDTO(user, info) };
  }

  function requireSession(ctx) {
    const entry = lookup(ctx.digest);
    if (!entry.user) ctx.fail(401, entry.idleExpired ? 'session_expired' : 'auth_required');
    return entry;
  }

  const production = process.env.NODE_ENV === 'production';
  const demo = !production && process.env.USTATAP_DEMO_MODE !== '0';
  if (!demo && db.prepare('SELECT 1 FROM demo_seed').get()) {
    throw new Error('A database seeded with demo accounts cannot run with demo mode disabled. Use a separate USTATAP_DB_PATH.');
  }
  const webhookInput = process.env.USTATAP_VERIFICATION_WEBHOOK_URL?.trim();
  const verificationWebhook = webhookInput ? URL.parse(webhookInput) : null;
  const configuredOtpSecret = process.env.USTATAP_OTP_SECRET;
  if (webhookInput && (verificationWebhook?.protocol !== 'https:' || verificationWebhook.username ||
      verificationWebhook.password || (configuredOtpSecret?.length ?? 0) < 32)) {
    throw new Error('Verification requires an HTTPS USTATAP_VERIFICATION_WEBHOOK_URL without user info and a USTATAP_OTP_SECRET of 32 or more characters.');
  }
  const otpSecret = configuredOtpSecret || randomBytes(32);
  if (demo) await seedPassword(db);
  await bootstrapAdmin(db);

  const rate = createRateLimiter();
  const challengeDigest = (user, purpose, code) => createHmac('sha256', otpSecret)
    .update(user.id + ':' + purpose + ':' + code).digest('hex');

  async function issueChallenge(ctx, user, purpose, { idempotent = false } = {}) {
    if (!demo && !verificationWebhook) ctx.fail(503, 'verification_unavailable');
    const now = Date.now();
    const previous = db.prepare('SELECT * FROM auth_challenges WHERE user_id = ? AND purpose = ?')
      .get(user.id, purpose);
    if (previous && previous.sent_at + (demo ? 1_000 : 30_000) > now) {
      if (idempotent) return {};
      ctx.fail(429, 'rate_limited');
    }
    const code = String(randomInt(100_000, 1_000_000));
    const digest = challengeDigest(user, purpose, code);
    db.prepare(`
      INSERT INTO auth_challenges(user_id, purpose, digest, expires_at, sent_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, purpose) DO UPDATE SET digest = excluded.digest, expires_at = excluded.expires_at,
        sent_at = excluded.sent_at, attempts = 0
    `).run(user.id, purpose, digest, now + challengeLifetime, now);

    if (demo) return { demoCode: code };
    try {
      const delivery = await fetch(verificationWebhook, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': 'application/json',
          ...(process.env.USTATAP_VERIFICATION_WEBHOOK_TOKEN
            ? { authorization: 'Bearer ' + process.env.USTATAP_VERIFICATION_WEBHOOK_TOKEN } : {}),
        },
        body: JSON.stringify({ method: user.email ? 'email' : 'phone', recipient: user.email ?? user.phone, purpose, code }),
        signal: AbortSignal.timeout(12_000),
      });
      if (!delivery.ok) throw new Error('Delivery rejected');
    } catch {
      db.prepare('DELETE FROM auth_challenges WHERE user_id = ? AND purpose = ? AND digest = ?')
        .run(user.id, purpose, digest);
      ctx.fail(503, 'verification_unavailable');
    }
    return {};
  }

  function consumeChallenge(user, purpose, input) {
    if (!user || typeof input !== 'string' || !/^\d{6}$/.test(input)) return false;
    const row = db.prepare('SELECT * FROM auth_challenges WHERE user_id = ? AND purpose = ?')
      .get(user.id, purpose);
    if (!row || row.expires_at <= Date.now() || row.attempts >= 5) return false;
    const expected = Buffer.from(row.digest, 'hex');
    const supplied = Buffer.from(challengeDigest(user, purpose, input), 'hex');
    if (!timingSafeEqual(expected, supplied)) {
      db.prepare('UPDATE auth_challenges SET attempts = attempts + 1 WHERE user_id = ? AND purpose = ?')
        .run(user.id, purpose);
      return false;
    }
    db.prepare('DELETE FROM auth_challenges WHERE user_id = ? AND purpose = ?').run(user.id, purpose);
    return true;
  }

  async function register(ctx, input) {
    if (ctx.user?.role === 'operator') ctx.fail(403, 'forbidden');
    const identifier = normalizeIdentifier(input.identifier, input.method, true);
    if (!identifier || !['email', 'phone'].includes(input.method)) ctx.fail(400, 'invalid_identifier');
    if (!['customer', 'professional'].includes(input.role)) ctx.fail(400, 'invalid_role');
    const firstName = name(ctx, input.firstName, 'firstName');
    const lastName = name(ctx, input.lastName, 'lastName');
    const password = validateNewPassword(ctx, input.password);
    if (!demo && !verificationWebhook) ctx.fail(503, 'verification_unavailable');
    if (findUser(db, identifier)) ctx.fail(409, 'identifier_in_use');
    const hashed = await hashPassword(password);
    const id = randomUUID();
    transaction(db, () => {
      if (findUser(db, identifier)) ctx.fail(409, 'identifier_in_use');
      db.prepare(`
        INSERT INTO users(id, role, first_name, last_name, email, phone, password_hash, created_at)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, input.role, firstName, lastName, input.method === 'email' ? identifier : null,
        input.method === 'phone' ? identifier : null, hashed, new Date().toISOString());
    });
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const verification = await issueChallenge(ctx, user, 'verify');
    ctx.send(201, { token: null, user: userDTO(user), verificationRequired: true, ...verification });
  }

  async function login(ctx, input, resend) {
    const identifier = normalizeIdentifier(input.identifier);
    rate(ctx, 'login:' + (identifier || 'invalid'), 15, 10 * 60_000);
    const user = findUser(db, identifier);
    if (!await verifyPassword(user, input.password)) ctx.fail(401, 'invalid_credentials');
    const current = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    if (!current || current.password_hash !== user.password_hash) ctx.fail(401, 'invalid_credentials');
    const purpose = !current.verified ? 'verify' : current.role === 'admin' && !demo ? 'login' : null;
    if (purpose) {
      const verification = await issueChallenge(ctx, current, purpose, { idempotent: !resend });
      ctx.send(200, { token: null, user: userDTO(staffIdentity(db, current)), verificationRequired: true, ...verification });
      return;
    }
    if (resend) ctx.fail(409, 'already_verified');
    const result = transaction(db, () => startSession(current));
    ctx.activityChanged?.(current.id);
    ctx.send(200, result);
  }

  function verify(ctx, input) {
    const identifier = normalizeIdentifier(input.identifier);
    rate(ctx, 'verify:' + (identifier || 'invalid'), 15, 10 * 60_000);
    const result = transaction(db, () => {
      const user = findUser(db, identifier);
      const purpose = user?.verified ? 'login' : 'verify';
      if (!consumeChallenge(user, purpose, input.code)) return null;
      if (!user.verified) db.prepare('UPDATE users SET verified = 1 WHERE id = ?').run(user.id);
      return { session: startSession({ ...user, verified: 1 }), firstVerification: !user.verified };
    });
    if (!result) ctx.fail(400, 'invalid_code');
    if (result.firstVerification) ctx.registrationChanged?.('new');
    ctx.activityChanged?.(result.session.user.id);
    ctx.send(200, result.session);
  }

  async function recover(ctx, input) {
    const identifier = normalizeIdentifier(input.identifier);
    rate(ctx, 'recover:' + (identifier || 'invalid'), 5, 10 * 60_000);
    const user = findUser(db, identifier);
    if (!user?.verified) return ctx.send(200, { ok: true });
    const verification = await issueChallenge(ctx, user, 'recover', { idempotent: true });
    ctx.send(200, { ok: true, ...verification });
  }

  async function reset(ctx, input) {
    const identifier = normalizeIdentifier(input.identifier);
    rate(ctx, 'reset:' + (identifier || 'invalid'), 12, 10 * 60_000);
    const password = validateNewPassword(ctx, input.password);
    const user = findUser(db, identifier);
    if (user?.role === 'admin' && !demo && password.length < 14) ctx.fail(400, 'weak_password', { min: 14 });
    const hashed = await hashPassword(password);
    const changed = transaction(db, () => {
      const current = findUser(db, identifier);
      if (!consumeChallenge(current, 'recover', input.code)) return false;
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashed, current.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(current.id);
      db.prepare('DELETE FROM auth_challenges WHERE user_id = ?').run(current.id);
      return true;
    });
    if (!changed) ctx.fail(400, 'invalid_code');
    ctx.revalidateStreams();
    ctx.send(200, { ok: true });
  }

  const actions = {
    register,
    login: (ctx, input) => login(ctx, input, false),
    resend: (ctx, input) => login(ctx, input, true),
    verify,
    recover,
    reset,
  };
  return {
    demo,
    activity,
    authenticate(header) {
      const token = bearer(header);
      const digest = token && sessionDigest(token);
      const { user, idleExpired } = lookup(digest);
      return { user, digest, idleExpired };
    },
    findSession: digest => lookup(digest).user,
    lookupSession: lookup,
    async route(ctx) {
      const { pathname } = ctx.url;
      const { method } = ctx.request;
      if (pathname === '/api/me' && method === 'GET') {
        const { user, info } = requireSession(ctx);
        ctx.send(200, { ...accountDTO(user, info), ...ctx.selfPresence?.(user.id) });
        return true;
      }
      if (pathname === '/api/activity' && method === 'POST') {
        const { user } = requireSession(ctx);
        rate(ctx, 'activity:' + ctx.digest, 120, 60_000);
        const updated = activity.record(ctx.digest);
        if (!updated) requireSession(ctx);
        ctx.activityChanged?.(user.id);
        ctx.send(200, updated);
        return true;
      }
      if (pathname === '/api/me/presence' && method === 'PATCH') {
        const { user } = requireSession(ctx);
        if (user.role !== 'customer' || user.status !== 'approved' || !user.verified) ctx.fail(403, 'forbidden');
        const { visibility } = await ctx.readJson();
        const current = requireSession(ctx).user;
        if (current.role !== 'customer' || current.status !== 'approved' || !current.verified) ctx.fail(403, 'forbidden');
        if (!customerVisibilityStates.includes(visibility)) ctx.fail(400, 'invalid_availability');
        const updated = activity.setCustomerVisibility(ctx.digest, visibility);
        if (!updated) requireSession(ctx);
        ctx.activityChanged?.(user.id);
        ctx.send(200, { visibility, ...updated, ...ctx.selfPresence?.(user.id) });
        return true;
      }
      if (ctx.request.method !== 'POST') return false;
      if (ctx.url.pathname === '/api/auth/logout') {
        if (ctx.digest) db.prepare('DELETE FROM sessions WHERE digest = ?').run(ctx.digest);
        ctx.revalidateStreams();
        ctx.send(200, { ok: true });
        return true;
      }
      const match = /^\/api\/auth\/(register|login|resend|verify|recover|reset)$/.exec(ctx.url.pathname);
      if (!match) return false;
      const address = ctx.request.socket.remoteAddress ?? 'unknown';
      rate(ctx, 'auth:' + address, 120, 10 * 60_000);
      await actions[match[1]](ctx, await ctx.readJson());
      return true;
    },
  };
}

function name(ctx, input, field) {
  const value = typeof input === 'string' ? input.trim().normalize('NFC') : '';
  if (!value || value.length > 70 || /[\u0000-\u001f\u007f]/.test(value)) ctx.fail(400, 'invalid_input', { field });
  return value;
}

function validateNewPassword(ctx, password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 160) {
    ctx.fail(400, 'weak_password', { min: 8 });
  }
  return password;
}

async function seedPassword(db) {
  if (!db.prepare('SELECT 1 FROM demo_seed WHERE version = 1').get()) {
    seedDemo(db, await hashPassword(demoPassword));
  }
}

async function bootstrapAdmin(db) {
  const input = process.env.USTATAP_ADMIN_EMAIL;
  if (!input) return;
  const email = normalizeIdentifier(input, 'email');
  if (!email) throw new Error('USTATAP_ADMIN_EMAIL must be a valid address.');
  const existing = findUser(db, email);
  if (staffIdentity(db, existing)?.role === 'admin') return;
  if (existing) throw new Error('USTATAP_ADMIN_EMAIL is already assigned to a non-admin user.');
  const password = process.env.USTATAP_ADMIN_PASSWORD;
  if (typeof password !== 'string' || password.length < 14 || password.length > 160) {
    throw new Error('Admin bootstrap requires a USTATAP_ADMIN_PASSWORD between 14 and 160 characters.');
  }
  const hashed = await hashPassword(password);
  transaction(db, () => {
    if (staffIdentity(db, findUser(db, email))?.role === 'admin') return;
    db.prepare(`
      INSERT INTO users (id, role, first_name, last_name, email, password_hash, status, verified, created_at)
      VALUES (?, 'admin', 'UstaTap', 'Admin', ?, ?, 'approved', 1, ?)
    `).run(randomUUID(), email, hashed, new Date().toISOString());
  });
}
