import { randomUUID } from 'node:crypto';
import { decodeUploadedImage, sendUploadedImage } from './images.mjs';

const avatarPath = '/api/me/avatar';
const imagePath = '/api/avatars/';
const size = 512;
const maxBytes = 3 * 1024 * 1024;
const maxAvatarBody = Math.ceil(maxBytes / 3) * 4 + 1024;
const maxPixels = 20_000_000;
const ownerRoles = ['customer', 'professional'];

export function initAvatars(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_avatars (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      id TEXT UNIQUE,
      bytes BLOB,
      CHECK ((id IS NULL) = (bytes IS NULL))
    ) STRICT;
  `);
}

export function professionalAvatar(row) {
  if (row.uploaded_avatar_id) return imagePath + row.uploaded_avatar_id;
  return row.avatar_owner_id ? null : row.avatar ?? null;
}

function legacyAvatar(db, user) {
  if (user.role !== 'professional') return null;
  return db.prepare('SELECT avatar FROM professionals WHERE user_id = ?').get(user.id)?.avatar ?? null;
}

function avatarData(bytes) {
  return 'data:image/webp;base64,' + Buffer.from(bytes).toString('base64');
}

function ownerAvatar(db, user) {
  const entry = db.prepare('SELECT bytes FROM user_avatars WHERE user_id = ?').get(user.id);
  if (entry) return entry.bytes ? avatarData(entry.bytes) : null;
  return legacyAvatar(db, user);
}

function setAvatar(db, userId, id, bytes) {
  db.prepare(`
    INSERT INTO user_avatars (user_id, id, bytes) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET id = excluded.id, bytes = excluded.bytes
  `).run(userId, id, bytes);
}

function profileChanged(ctx, user) {
  if (user.role !== 'professional') return;
  const profile = ctx.db.prepare('SELECT id FROM professionals WHERE user_id = ?').get(user.id);
  if (profile) ctx.profileChanged?.(profile.id);
}

function publicAvatar(ctx, id) {
  const entry = ctx.db.prepare(`
    SELECT a.bytes FROM user_avatars a
    JOIN users u ON u.id = a.user_id
    JOIN professionals p ON p.user_id = u.id
    JOIN categories c ON c.id = p.category_id
    WHERE a.id = ? AND u.role = 'professional' AND u.status = 'approved' AND u.verified = 1 AND c.active = 1
  `).get(id);
  if (!entry) ctx.fail(404, 'not_found');
  sendUploadedImage(ctx, entry.bytes);
}

export async function avatarRoutes(ctx, requireApproved, rate) {
  const { pathname } = ctx.url;
  const { method } = ctx.request;
  if (pathname === avatarPath && ['GET', 'PUT', 'DELETE'].includes(method)) {
    const user = requireApproved(ctx, ownerRoles);
    if (method === 'GET') {
      ctx.send(200, { avatar: ownerAvatar(ctx.db, user) });
      return true;
    }
    rate(ctx, 'avatar:' + user.id, 8, 60_000);
    if (method === 'PUT') {
      const { image } = await ctx.readJson(maxAvatarBody);
      const bytes = await decodeUploadedImage(ctx, image, { maxBytes, maxPixels, size, fit: 'cover' });
      const current = requireApproved(ctx, ownerRoles);
      setAvatar(ctx.db, current.id, randomUUID(), bytes);
      profileChanged(ctx, current);
      ctx.send(200, { avatar: avatarData(bytes) });
    } else {
      if (user.role === 'professional') setAvatar(ctx.db, user.id, null, null);
      else ctx.db.prepare('DELETE FROM user_avatars WHERE user_id = ?').run(user.id);
      profileChanged(ctx, user);
      ctx.send(200, { avatar: null });
    }
    return true;
  }
  if (!['GET', 'HEAD'].includes(method) || !pathname.startsWith(imagePath)) return false;
  const id = pathname.slice(imagePath.length);
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) ctx.fail(404, 'not_found');
  publicAvatar(ctx, id);
  return true;
}
