import { randomUUID } from 'node:crypto';
import { hashPassword, normalizeIdentifier } from './auth.mjs';
import { idleTimeoutMs } from './activity.mjs';
import { operatorPermissionPairs, operatorPermissions } from '../shared/staffPermissions.ts';

const permissionValues = operatorPermissions.map(permission => "'" + permission + "'").join(',');
const grantsTable = `CREATE TABLE IF NOT EXISTS staff_grants (
  user_id TEXT NOT NULL REFERENCES staff_accounts(user_id) ON DELETE CASCADE,
  permission TEXT NOT NULL CHECK (permission IN (${permissionValues})),
  PRIMARY KEY(user_id, permission)
) STRICT`;

export function initStaff(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_accounts (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      removed_at TEXT
    ) STRICT;
    ${grantsTable};
    CREATE INDEX IF NOT EXISTS audit_by_actor_action ON audit_log(actor_id, action, created_at DESC);
  `);
  const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'staff_grants'").get().sql;
  if (schema.includes("'registration.approve'") && schema.includes("'complaints.block'")) return;

  db.exec(`
    ALTER TABLE staff_grants RENAME TO previous_staff_grants;
    ${grantsTable};
    INSERT OR IGNORE INTO staff_grants (user_id, permission)
      SELECT user_id, CASE permission
        WHEN 'registration.decide' THEN 'registration.approve'
        WHEN 'complaints.decide' THEN 'complaints.view'
        ELSE permission
      END
      FROM previous_staff_grants
      WHERE permission IN (${permissionValues}, 'registration.decide', 'complaints.decide');
    INSERT OR IGNORE INTO staff_grants (user_id, permission)
      SELECT user_id, 'registration.view' FROM previous_staff_grants WHERE permission = 'registration.decide';
    DROP TABLE previous_staff_grants;
  `);
}

function grants(db, id) {
  const rows = db.prepare('SELECT permission FROM staff_grants WHERE user_id = ?').all(id);
  const assigned = new Set(rows.map(row => row.permission));
  return operatorPermissions.filter(permission => assigned.has(permission));
}

export function staffIdentity(db, user) {
  if (user?.role !== 'admin') return user ?? null;
  const staff = db.prepare('SELECT removed_at FROM staff_accounts WHERE user_id = ?').get(user.id);
  if (!staff) return user;
  const active = !staff.removed_at && user.status === 'approved';
  return { ...user, role: 'operator', permissions: active ? grants(db, user.id) : [] };
}

export function canStaff(user, permission) {
  return user?.status === 'approved' &&
    (user.role === 'admin' || (user.role === 'operator' && user.permissions?.includes(permission)));
}

export function requireStaff(ctx, permission) {
  const user = ctx.user?.id ? staffIdentity(ctx.db, ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id)) : null;
  if (!user) ctx.fail(401, 'auth_required');
  if (ctx.digest) {
    const now = Date.now();
    const active = ctx.db.prepare(`
      SELECT 1 FROM sessions WHERE digest = ? AND user_id = ? AND expires_at > ? AND last_activity_at > ?
    `).get(ctx.digest, user.id, now, now - idleTimeoutMs);
    if (!active) ctx.fail(401, 'auth_required');
  }
  const required = Array.isArray(permission) ? permission : [permission];
  if (!required.some(scope => canStaff(user, scope))) ctx.fail(403, 'forbidden');
  return user;
}

export function recordStaffView(db, user, permission) {
  if (user.role !== 'operator') return;
  const recent = new Date(Date.now() - 60_000).toISOString();
  if (db.prepare('SELECT 1 FROM audit_log WHERE actor_id = ? AND action = ? AND created_at >= ?')
    .get(user.id, permission, recent)) return;
  writeAudit(db, user.id, permission, permission.split('.')[0], 'queue', null, null);
}

export function writeAudit(db, actorId, action, targetType, targetId, reason, previousStatus, complaintId = null) {
  db.prepare(`
    INSERT INTO audit_log (id, actor_id, action, target_type, target_id, reason, previous_status, complaint_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), actorId, action, targetType, targetId, reason, previousStatus, complaintId, new Date().toISOString());
}

function selection(ctx, input) {
  if (!Array.isArray(input) || input.length > operatorPermissions.length ||
    input.some(permission => !operatorPermissions.includes(permission)) || new Set(input).size !== input.length) {
    ctx.fail(400, 'invalid_permissions');
  }
  const result = operatorPermissions.filter(permission => input.includes(permission));
  for (const [view, action] of operatorPermissionPairs) {
    if (result.includes(action) && !result.includes(view)) ctx.fail(400, 'invalid_permissions');
  }
  return result;
}

function displayName(ctx, value, field) {
  const cleaned = typeof value === 'string' ? value.normalize('NFC').trim() : '';
  if (!cleaned || cleaned.length > 70 || /[\u0000-\u001f\u007f]/.test(cleaned)) {
    ctx.fail(400, 'invalid_input', { field });
  }
  return cleaned;
}

function operatorRow(db, id) {
  return db.prepare(`
    SELECT u.*, s.removed_at FROM staff_accounts s JOIN users u ON u.id = s.user_id
    WHERE u.id = ? AND s.removed_at IS NULL
  `).get(id);
}

function operatorDTO(db, row) {
  return {
    id: row.id,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    status: row.status,
    permissions: grants(db, row.id),
    createdAt: row.created_at,
  };
}

function replaceGrants(db, id, permissions) {
  db.prepare('DELETE FROM staff_grants WHERE user_id = ?').run(id);
  const insert = db.prepare('INSERT INTO staff_grants (user_id, permission) VALUES (?, ?)');
  for (const permission of permissions) insert.run(id, permission);
}

function listOperators(ctx) {
  requireStaff(ctx);
  const operators = ctx.db.prepare(`
    SELECT u.* FROM staff_accounts s JOIN users u ON u.id = s.user_id
    WHERE s.removed_at IS NULL ORDER BY u.created_at DESC, u.id
  `).all().map(row => operatorDTO(ctx.db, row));
  ctx.send(200, { operators });
}

async function addOperator(ctx, transaction) {
  requireStaff(ctx);
  const body = await ctx.readJson();
  const email = normalizeIdentifier(body.email, 'email');
  if (!email) ctx.fail(400, 'invalid_identifier');
  const firstName = displayName(ctx, body.firstName, 'firstName');
  const lastName = displayName(ctx, body.lastName, 'lastName');
  const permissions = selection(ctx, body.permissions);
  if (!permissions.length) ctx.fail(400, 'invalid_permissions');
  const password = body.password;
  if (typeof password !== 'string' || password.trim().length < 14 || password.length > 160) {
    ctx.fail(400, 'weak_password', { min: 14 });
  }
  const hash = await hashPassword(password);
  const operator = transaction(ctx.db, () => {
    const admin = requireStaff(ctx);
    if (ctx.db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) ctx.fail(409, 'identifier_in_use');
    const id = randomUUID();
    const now = new Date().toISOString();
    ctx.db.prepare(`
      INSERT INTO users (id, role, first_name, last_name, email, password_hash, status, verified, created_at)
      VALUES (?, 'admin', ?, ?, ?, ?, 'approved', 1, ?)
    `).run(id, firstName, lastName, email, hash, now);
    ctx.db.prepare('INSERT INTO staff_accounts (user_id, created_by) VALUES (?, ?)').run(id, admin.id);
    replaceGrants(ctx.db, id, permissions);
    writeAudit(ctx.db, admin.id, 'operator.created', 'operator', id, permissions.join(', '), null);
    return operatorDTO(ctx.db, operatorRow(ctx.db, id));
  });
  ctx.send(201, { operator });
}

async function changeOperator(ctx, transaction, id) {
  requireStaff(ctx);
  const removing = ctx.request.method === 'DELETE';
  const body = removing ? {} : await ctx.readJson();
  const requestedStatus = removing ? 'blocked' : body.status;
  if (requestedStatus !== undefined && !['approved', 'blocked'].includes(requestedStatus)) {
    ctx.fail(400, 'invalid_input', { field: 'status' });
  }
  const requestedPermissions = removing ? [] :
    body.permissions === undefined ? undefined : selection(ctx, body.permissions);
  const operator = transaction(ctx.db, () => {
    const admin = requireStaff(ctx);
    const row = operatorRow(ctx.db, id);
    if (!row) ctx.fail(404, 'not_found');
    const status = requestedStatus ?? row.status;
    const previousPermissions = grants(ctx.db, id);
    const permissions = requestedPermissions ?? previousPermissions;
    if (status === 'approved' && !permissions.length) ctx.fail(400, 'invalid_permissions');
    if (permissions.join() !== previousPermissions.join()) {
      replaceGrants(ctx.db, id, permissions);
      if (!removing) writeAudit(ctx.db, admin.id, 'operator.permissions_changed', 'operator', id, permissions.join(', '), null);
    }
    if (row.status !== status) {
      ctx.db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, id);
      if (!removing) writeAudit(ctx.db, admin.id, status === 'approved' ? 'operator.enabled' : 'operator.disabled', 'operator', id, null, row.status);
    }
    if (status === 'blocked' || row.status !== status) {
      ctx.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    }
    if (removing) {
      ctx.db.prepare('UPDATE staff_accounts SET removed_at = ? WHERE user_id = ?').run(new Date().toISOString(), id);
      writeAudit(ctx.db, admin.id, 'operator.removed', 'operator', id, null, row.status);
      return null;
    }
    return operatorDTO(ctx.db, operatorRow(ctx.db, id));
  });
  ctx.revalidateStreams?.();
  ctx.userChanged?.(id);
  ctx.send(200, removing ? { ok: true } : { operator });
}

export async function staffRoutes(ctx, transaction) {
  const { pathname } = ctx.url;
  const { method } = ctx.request;
  if (pathname === '/api/admin/operators' && method === 'GET') listOperators(ctx);
  else if (pathname === '/api/admin/operators' && method === 'POST') await addOperator(ctx, transaction);
  else {
    const id = /^\/api\/admin\/operators\/([a-zA-Z0-9_-]+)$/.exec(pathname)?.[1];
    if (!id || !['PATCH', 'DELETE'].includes(method)) return false;
    await changeOperator(ctx, transaction, id);
  }
  return true;
}
