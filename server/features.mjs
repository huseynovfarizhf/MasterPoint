import { createHash, randomUUID } from 'node:crypto';
import { parsePhoneNumberWithError } from 'libphonenumber-js/max';
import { professionalAvailabilityStates } from './activity.mjs';
import { initAvatars } from './avatars.mjs';
import { decodeUploadedImage, sendUploadedImage } from './images.mjs';
import { canStaff, initStaff, recordStaffView, requireStaff, staffRoutes, writeAudit } from './staff.mjs';

const freeSlots = 5;
const maxImages = 5;
const moderationLimit = 250;
const maxUploadBytes = configuredInteger('USTATAP_IMAGE_BYTES', 3 * 1024 * 1024, 8 * 1024 * 1024);
const maxImagePixels = configuredInteger('USTATAP_IMAGE_PIXELS', 20_000_000, 40_000_000);
const maxProjectBody = maxImages * Math.ceil(maxUploadBytes / 3) * 4 + 24 * 1024;
const currentTime = () => new Date().toISOString();

function configuredInteger(name, fallback, ceiling) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 && value <= ceiling ? value : fallback;
}

export function initFeatures(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      professional_id TEXT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      images TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(images) AND json_type(images) = 'array' AND json_array_length(images) <= 5
      ),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE INDEX IF NOT EXISTS projects_by_professional ON projects(professional_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS project_media (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      bytes BLOB NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS media_by_project ON project_media(project_id);

    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      city_id TEXT NOT NULL REFERENCES cities(id),
      district_id TEXT REFERENCES districts(id),
      rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
      comment TEXT,
      guest_fingerprint TEXT,
      status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published','hidden')),
      created_at TEXT NOT NULL,
      CHECK (rating IS NOT NULL OR COALESCE(length(trim(comment)), 0) > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS reviews_by_project ON reviews(project_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS reviews_by_author ON reviews(user_id);
    CREATE INDEX IF NOT EXISTS guest_reviews_by_content ON reviews(project_id, guest_fingerprint, created_at DESC)
      WHERE user_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS one_customer_review_per_project
      ON reviews(project_id, user_id) WHERE user_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS packages (
      id TEXT PRIMARY KEY,
      extra_slots INTEGER NOT NULL UNIQUE CHECK (extra_slots IN (0,2,5,7)),
      price REAL CHECK (price IS NULL OR price >= 0)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS package_requests (
      id TEXT PRIMARY KEY,
      professional_id TEXT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
      package_id TEXT NOT NULL REFERENCES packages(id),
      reference TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
      review_note TEXT,
      reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (professional_id, package_id, reference)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_pending_package_request
      ON package_requests(professional_id) WHERE status = 'pending';
    CREATE UNIQUE INDEX IF NOT EXISTS one_approved_payment_reference
      ON package_requests(reference) WHERE status = 'approved';
    CREATE TABLE IF NOT EXISTS entitlements (
      professional_id TEXT PRIMARY KEY REFERENCES professionals(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL REFERENCES package_requests(id) ON DELETE CASCADE UNIQUE
    ) STRICT;

    CREATE TABLE IF NOT EXISTS complaints (
      id TEXT PRIMARY KEY,
      target_type TEXT NOT NULL CHECK (target_type IN ('professional','project','review','conversation','message')),
      target_id TEXT NOT NULL,
      professional_id TEXT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
      submitter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      reported_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
      resolution TEXT,
      resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      resolved_at TEXT,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS complaints_by_target ON complaints(target_type, target_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      reason TEXT,
      previous_status TEXT,
      complaint_id TEXT,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS audit_by_target ON audit_log(target_type, target_id, action, created_at DESC);
  `);
  if (!db.prepare('PRAGMA table_info(audit_log)').all().some(column => column.name === 'complaint_id')) {
    db.exec('ALTER TABLE audit_log ADD COLUMN complaint_id TEXT');
  }
  initStaff(db);
  initAvatars(db);
  const insertPackage = db.prepare('INSERT OR IGNORE INTO packages (id, extra_slots, price) VALUES (?, ?, ?)');
  const updatePrice = db.prepare('UPDATE packages SET price = ? WHERE id = ?');
  insertPackage.run('free', 0, 0);
  for (const [index, extraSlots] of [2, 5, 7].entries()) {
    const id = `package-${index + 1}`;
    const rawPrice = process.env[`USTATAP_PACKAGE_${index + 1}_PRICE`];
    const price = rawPrice?.trim() ? Number(rawPrice) : null;
    const configured = Number.isFinite(price) && price >= 0 ? price : null;
    insertPackage.run(id, extraSlots, configured);
    if (rawPrice !== undefined) updatePrice.run(configured, id);
  }
}

export function seedFeatures(db, examples = []) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO projects (id, professional_id, title, description, images, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const example of examples) {
    const stamped = example.createdAt ?? '2026-11-01T10:00:00.000Z';
    insert.run(example.id, example.professionalId, example.title, example.description,
      JSON.stringify(example.images ?? []), stamped, stamped);
  }
}

function projectDTO(row) {
  return {
    id: row.id,
    professionalId: row.professional_id,
    title: row.title,
    description: row.description,
    images: JSON.parse(row.images),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function reviewDTO(row, admin = false) {
  return {
    id: row.id,
    projectId: row.project_id,
    projectTitle: row.project_title,
    firstName: row.first_name,
    lastName: row.last_name,
    cityId: row.city_id,
    localityId: row.district_id,
    rating: row.rating,
    comment: row.comment,
    guest: row.user_id == null,
    createdAt: row.created_at,
    ...(admin ? { authorUserId: row.user_id, status: row.status } : {}),
  };
}

export function getProjects(db, professionalId) {
  return db.prepare(`
    SELECT * FROM projects WHERE professional_id = ?
    ORDER BY created_at DESC, id
  `).all(professionalId).map(projectDTO);
}

export function getReviews(db, professionalId) {
  return db.prepare(`
    SELECT r.*, p.title AS project_title FROM reviews r JOIN projects p ON p.id = r.project_id
    WHERE p.professional_id = ? AND r.status = 'published' ORDER BY r.created_at DESC, r.id
  `).all(professionalId).map(row => reviewDTO(row));
}

function approvedUser(ctx, role) {
  const user = ctx.user?.id
    ? ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id)
    : null;
  if (!user) ctx.fail(401, 'auth_required');
  if (user.status !== 'approved' || (role && user.role !== role)) ctx.fail(403, 'forbidden');
  return user;
}

function ownProfessional(ctx) {
  const user = approvedUser(ctx, 'professional');
  const profile = ctx.db.prepare('SELECT * FROM professionals WHERE user_id = ?').get(user.id);
  if (!profile) ctx.fail(409, 'profile_required');
  return profile;
}

export function textValue(ctx, input, maxLength, { required = false, name = 'text' } = {}) {
  if (input == null && !required) return null;
  if (typeof input !== 'string') ctx.fail(400, 'invalid_input', { field: name });
  const text = input.normalize('NFC').trim();
  const hasControlCharacter = [...text].some(char => {
    const point = char.codePointAt(0);
    return (point < 32 && !['\n', '\r', '\t'].includes(char)) || (point >= 127 && point <= 159);
  });
  if ((required && !text) || text.length > maxLength || hasControlCharacter) {
    ctx.fail(400, 'invalid_input', { field: name });
  }
  return text || null;
}

function contactNumber(ctx, value, field) {
  const result = textValue(ctx, value, 50, { name: field });
  if (!result) return null;
  let phone;
  try {
    phone = parsePhoneNumberWithError(result, { defaultCountry: 'AZ', extract: false });
  } catch {
    ctx.fail(400, 'invalid_phone', { field });
  }
  if (!phone.isValid() || phone.ext) ctx.fail(400, 'invalid_phone', { field });
  return phone.number;
}

function location(ctx, cityInput, localityInput, requireLocalityIfPresent = false) {
  const cityId = textValue(ctx, cityInput, 100, { required: true, name: 'cityId' });
  const localityId = textValue(ctx, localityInput, 100, { name: 'localityId' });
  if (!ctx.db.prepare('SELECT 1 FROM cities WHERE id = ?').get(cityId) ||
      (!localityId && requireLocalityIfPresent && ctx.db.prepare('SELECT 1 FROM districts WHERE city_id = ?').get(cityId)) ||
      (localityId && !ctx.db.prepare('SELECT 1 FROM districts WHERE id = ? AND city_id = ?').get(localityId, cityId))) {
    ctx.fail(400, 'invalid_location');
  }
  return { cityId, localityId };
}

function availability(ctx, value) {
  if (!professionalAvailabilityStates.includes(value)) ctx.fail(400, 'invalid_availability');
  return value;
}

function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function packageDTO(row) {
  return { id: row.id, extraSlots: row.extra_slots, price: row.price, currency: 'AZN' };
}

function paymentDTO(row) {
  return {
    id: row.id,
    professionalId: row.professional_id,
    professionalName: row.professional_name ?? null,
    packageId: row.package_id,
    extraSlots: row.extra_slots,
    reference: row.reference,
    status: row.status,
    reviewNote: row.review_note,
    createdAt: row.created_at,
  };
}

function readCapacity(db, professionalId) {
  if (!professionalId) return { usedSlots: 0, maxSlots: freeSlots, activePackageId: 'free' };
  const entitlement = db.prepare(`
    SELECT p.id, p.extra_slots FROM entitlements e
    JOIN package_requests r ON r.id = e.request_id JOIN packages p ON p.id = r.package_id
    WHERE e.professional_id = ?
  `).get(professionalId);
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM projects WHERE professional_id = ?').get(professionalId);
  return { usedSlots: count, maxSlots: freeSlots + (entitlement?.extra_slots ?? 0), activePackageId: entitlement?.id ?? 'free' };
}

function professionalDashboard(ctx) {
  const user = approvedUser(ctx, 'professional');
  const professional = ctx.db.prepare('SELECT id FROM professionals WHERE user_id = ?').get(user.id);
  const id = professional?.id;
  const packages = ctx.db.prepare('SELECT * FROM packages ORDER BY extra_slots').all().map(packageDTO);
  const paymentRequests = id ? ctx.db.prepare(`
    SELECT r.*, p.extra_slots FROM package_requests r JOIN packages p ON p.id = r.package_id
    WHERE r.professional_id = ? ORDER BY r.created_at DESC, r.id
  `).all(id).map(paymentDTO) : [];
  return {
    profile: id ? ctx.professional(id, { includePrivate: true }) : null,
    projects: id ? getProjects(ctx.db, id) : [],
    packages,
    paymentRequests,
    ...readCapacity(ctx.db, id),
  };
}

async function editProfessional(ctx) {
  approvedUser(ctx, 'professional');
  const body = await ctx.readJson();
  const user = approvedUser(ctx, 'professional');
  const { cityId, localityId } = location(ctx, body.cityId, body.localityId, true);
  const categoryId = textValue(ctx, body.categoryId, 100, { required: true, name: 'categoryId' });
  if (!ctx.db.prepare('SELECT 1 FROM categories WHERE id = ? AND active = 1').get(categoryId)) {
    ctx.fail(400, 'invalid_category');
  }
  const bio = textValue(ctx, body.bio, 2500, { required: true, name: 'bio' });
  const price = body.price ?? null;
  if (price != null && (typeof price !== 'number' || !Number.isFinite(price) ||
    price < 0 || price > 10_000_000 || Math.abs(price * 100 - Math.round(price * 100)) > 0.000001)) {
    ctx.fail(400, 'invalid_price');
  }
  const phone = contactNumber(ctx, body.phone, 'phone');
  const whatsapp = contactNumber(ctx, body.whatsapp, 'whatsapp');
  const experience = body.experience ?? null;
  if (experience != null && (!Number.isInteger(experience) || experience < 0 || experience > 100)) {
    ctx.fail(400, 'invalid_input', { field: 'experience' });
  }
  const existing = ctx.db.prepare('SELECT * FROM professionals WHERE user_id = ?').get(user.id);
  const selectedAvailability = body.availability == null
    ? existing?.availability ?? 'away'
    : availability(ctx, body.availability);
  const id = existing?.id ?? randomUUID();
  ctx.db.prepare(`
    INSERT INTO professionals (id, user_id, city_id, district_id, category_id, bio, price_amount, phone, whatsapp,
      experience, availability, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET city_id = excluded.city_id, district_id = excluded.district_id,
      category_id = excluded.category_id, bio = excluded.bio, price_amount = excluded.price_amount,
      phone = excluded.phone, whatsapp = excluded.whatsapp, experience = excluded.experience, availability = excluded.availability
  `).run(id, user.id, cityId, localityId, categoryId, bio, price, phone, whatsapp, experience, selectedAvailability, currentTime());
  if (existing?.availability !== selectedAvailability) ctx.noteActivity?.();
  ctx.profileChanged?.(id);
  ctx.send(200, professionalDashboard(ctx));
}

function visibleProject(db, id) {
  return db.prepare(`
    SELECT p.* FROM projects p
    JOIN professionals pro ON pro.id = p.professional_id JOIN users u ON u.id = pro.user_id
    WHERE p.id = ? AND u.status = 'approved'
  `).get(id);
}

function findOwnProject(ctx, id, professionalId) {
  const project = ctx.db.prepare('SELECT * FROM projects WHERE id = ? AND professional_id = ?').get(id, professionalId);
  if (!project) ctx.fail(404, 'not_found');
  return project;
}

const rateWindows = new Map();
function consumeLimit(ctx, namespace, key, count, duration) {
  const now = Date.now();
  if (rateWindows.size >= 1000) {
    for (const [storedKey, entry] of rateWindows) {
      if (entry.expiresAt <= now) rateWindows.delete(storedKey);
    }
  }
  const bucket = `${namespace}:${key}`;
  const existing = rateWindows.get(bucket);
  if (existing && existing.expiresAt > now) {
    if (existing.count >= count) ctx.fail(429, 'rate_limited');
    existing.count++;
  } else {
    if (rateWindows.size >= 10_000) ctx.fail(429, 'rate_limited');
    rateWindows.set(bucket, { count: 1, expiresAt: now + duration });
  }
}

function actorKey(ctx) {
  return ctx.user?.id ?? ctx.request.socket.remoteAddress ?? 'unknown';
}

async function saveProject(ctx, existingId) {
  const professional = ownProfessional(ctx);
  const existing = existingId ? findOwnProject(ctx, existingId, professional.id) : null;
  if (!existing) {
    const { usedSlots, maxSlots } = readCapacity(ctx.db, professional.id);
    if (usedSlots >= maxSlots) ctx.fail(409, 'slot_limit');
  }
  consumeLimit(ctx, 'project', professional.id, 25, 60_000);
  const body = await ctx.readJson(maxProjectBody);
  const title = textValue(ctx, body.title, 120, { required: true, name: 'title' });
  const description = textValue(ctx, body.description, 3500, { required: true, name: 'description' });
  const images = body.images ?? [];
  if (!Array.isArray(images) || images.length > maxImages) ctx.fail(400, 'image_limit');
  const originalImages = existing ? JSON.parse(existing.images) : [];
  const retainedImages = new Set();
  const processedImages = [];
  for (const image of images) {
    if (typeof image !== 'string') ctx.fail(400, 'invalid_image');
    if (originalImages.includes(image)) {
      if (retainedImages.has(image)) ctx.fail(400, 'invalid_image');
      retainedImages.add(image);
      processedImages.push({ url: image });
    } else {
      const id = randomUUID();
      const bytes = await decodeUploadedImage(ctx, image, { maxBytes: maxUploadBytes, maxPixels: maxImagePixels, size: 1600 });
      processedImages.push({ id, url: `/api/media/${id}`, bytes });
    }
  }
  const projectId = existingId ?? randomUUID();
  const project = transaction(ctx.db, () => {
    const activeProfessional = ownProfessional(ctx);
    const current = existingId ? findOwnProject(ctx, existingId, activeProfessional.id) : null;
    if (current && current.revision !== existing.revision) ctx.fail(409, 'stale_project');
    if (!current) {
      const { usedSlots, maxSlots } = readCapacity(ctx.db, activeProfessional.id);
      if (usedSlots >= maxSlots) ctx.fail(409, 'slot_limit');
    }
    const now = currentTime();
    const imageJson = JSON.stringify(processedImages.map(image => image.url));
    if (current) {
      ctx.db.prepare(`
        UPDATE projects SET title = ?, description = ?, images = ?, updated_at = ?, revision = revision + 1 WHERE id = ?
      `)
        .run(title, description, imageJson, now, projectId);
    } else {
      ctx.db.prepare(`
        INSERT INTO projects (id, professional_id, title, description, images, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(projectId, activeProfessional.id, title, description, imageJson, now, now);
    }
    const insertMedia = ctx.db.prepare('INSERT INTO project_media (id, project_id, bytes) VALUES (?, ?, ?)');
    for (const image of processedImages) {
      if (image.bytes) insertMedia.run(image.id, projectId, image.bytes);
    }
    if (current) {
      const removeMedia = ctx.db.prepare('DELETE FROM project_media WHERE id = ? AND project_id = ?');
      for (const oldUrl of JSON.parse(current.images)) {
        if (!retainedImages.has(oldUrl) && oldUrl.startsWith('/api/media/')) {
          removeMedia.run(oldUrl.slice('/api/media/'.length), projectId);
        }
      }
    }
    return projectDTO(ctx.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId));
  });
  ctx.profileChanged?.(professional.id);
  ctx.send(existingId ? 200 : 201, { project });
}

function sendMedia(ctx, id) {
  const media = ctx.db.prepare(`
    SELECT m.bytes FROM project_media m JOIN projects p ON p.id = m.project_id
    JOIN professionals pro ON pro.id = p.professional_id JOIN users u ON u.id = pro.user_id
    WHERE m.id = ? AND u.status = 'approved'
  `).get(id);
  if (!media) ctx.fail(404, 'not_found');
  sendUploadedImage(ctx, media.bytes);
}

function showProject(ctx, id) {
  const project = visibleProject(ctx.db, id);
  if (!project) ctx.fail(404, 'not_found');
  const reviews = ctx.db.prepare(`
    SELECT r.*, p.title AS project_title FROM reviews r JOIN projects p ON p.id = r.project_id
    WHERE r.project_id = ? AND r.status = 'published' ORDER BY r.created_at DESC, r.id
  `).all(id).map(row => reviewDTO(row));
  ctx.send(200, { project: projectDTO(project), reviews });
}

async function submitReview(ctx, projectId) {
  consumeLimit(ctx, 'review', actorKey(ctx), 10, 600_000);
  const body = await ctx.readJson();
  const user = ctx.user ? approvedUser(ctx, 'customer') : null;
  const project = visibleProject(ctx.db, projectId);
  if (!project) ctx.fail(404, 'not_found');
  const firstName = textValue(ctx, body.firstName, 60, { required: true, name: 'firstName' });
  const lastName = textValue(ctx, body.lastName, 60, { required: true, name: 'lastName' });
  const { cityId, localityId } = location(ctx, body.cityId, body.localityId);
  const rating = body.rating ?? null;
  const comment = textValue(ctx, body.comment, 1500, { name: 'comment' });
  if ((rating == null && comment == null) || (rating != null && (!Number.isInteger(rating) || rating < 1 || rating > 5))) {
    ctx.fail(400, 'invalid_review');
  }
  const canonicalName = name => name.normalize('NFKC').toLocaleLowerCase('az').replace(/\s+/g, ' ');
  const fingerprint = user ? null : createHash('sha256').update(JSON.stringify([
    canonicalName(firstName), canonicalName(lastName), cityId, localityId, rating, comment,
  ])).digest('hex');
  const duplicate = user ? ctx.db.prepare('SELECT 1 FROM reviews WHERE project_id = ? AND user_id = ?')
    .get(projectId, user.id) : ctx.db.prepare(`
      SELECT 1 FROM reviews WHERE project_id = ? AND user_id IS NULL AND guest_fingerprint = ? AND created_at >= ?
    `).get(projectId, fingerprint, new Date(Date.now() - 86_400_000).toISOString());
  if (duplicate) ctx.fail(409, 'duplicate_review');
  const id = randomUUID();
  ctx.db.prepare(`
    INSERT INTO reviews (id, project_id, user_id, first_name, last_name, city_id, district_id, rating, comment,
      guest_fingerprint, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, projectId, user?.id ?? null, firstName, lastName, cityId, localityId, rating, comment, fingerprint, currentTime());
  const row = ctx.db.prepare('SELECT * FROM reviews WHERE id = ?').get(id);
  ctx.profileChanged?.(project.professional_id);
  ctx.send(201, { review: reviewDTO({ ...row, project_title: project.title }) });
}

function reportTarget(db, type, id) {
  const scopes = {
    professional: { select: 'pro.user_id', join: '', target: 'pro.id = ?' },
    project: {
      select: 'pro.user_id',
      join: 'JOIN projects p ON p.professional_id = pro.id',
      target: 'p.id = ?',
    },
    review: {
      select: 'r.user_id',
      join: 'JOIN projects p ON p.professional_id = pro.id JOIN reviews r ON r.project_id = p.id',
      target: "r.id = ? AND r.status = 'published'",
    },
  };
  const scope = scopes[type];
  return db.prepare(`
    SELECT pro.id AS professional_id, ${scope.select} AS reported_user_id
    FROM professionals pro JOIN users u ON u.id = pro.user_id ${scope.join}
    WHERE ${scope.target} AND u.status = 'approved'
  `).get(id);
}

async function submitReport(ctx) {
  consumeLimit(ctx, 'report', actorKey(ctx), 8, 600_000);
  const body = await ctx.readJson();
  const user = ctx.user ? approvedUser(ctx) : null;
  const targetType = body.targetType;
  if (!['professional', 'project', 'review'].includes(targetType)) ctx.fail(400, 'invalid_input', { field: 'targetType' });
  const targetId = textValue(ctx, body.targetId, 100, { required: true, name: 'targetId' });
  const reason = textValue(ctx, body.reason, 1500, { required: true, name: 'reason' });
  const target = reportTarget(ctx.db, targetType, targetId);
  if (!target) ctx.fail(404, 'not_found');
  const id = randomUUID();
  ctx.db.prepare(`
    INSERT INTO complaints (id, target_type, target_id, professional_id, submitter_id, reported_user_id, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, targetType, targetId, target.professional_id, user?.id ?? null, target.reported_user_id, reason, currentTime());
  ctx.complaintsChanged?.('new', id);
  ctx.send(201, { id });
}

async function requestPackage(ctx) {
  const professional = ownProfessional(ctx);
  consumeLimit(ctx, 'package', professional.id, 12, 600_000);
  const body = await ctx.readJson();
  const id = textValue(ctx, body.packageId, 100, { required: true, name: 'packageId' });
  const reference = textValue(ctx, body.reference, 160, { required: true, name: 'reference' });
  const request = transaction(ctx.db, () => {
    const { id: professionalId } = ownProfessional(ctx);
    const packageRow = ctx.db.prepare('SELECT * FROM packages WHERE id = ? AND extra_slots > 0').get(id);
    if (!packageRow) ctx.fail(400, 'invalid_package');
    const duplicate = ctx.db.prepare(`
      SELECT r.*, p.extra_slots FROM package_requests r JOIN packages p ON p.id = r.package_id
      WHERE r.professional_id = ? AND r.package_id = ? AND r.reference = ?
    `).get(professionalId, id, reference);
    if (duplicate) return duplicate;
    if (ctx.db.prepare("SELECT 1 FROM package_requests WHERE professional_id = ? AND status = 'pending'").get(professionalId)) {
      ctx.fail(409, 'package_pending');
    }
    const capacity = readCapacity(ctx.db, professionalId);
    if (packageRow.extra_slots + freeSlots <= capacity.maxSlots) ctx.fail(409, 'invalid_package');
    const requestId = randomUUID();
    ctx.db.prepare(`
      INSERT INTO package_requests (id, professional_id, package_id, reference, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(requestId, professionalId, id, reference, currentTime());
    return {
      ...ctx.db.prepare('SELECT * FROM package_requests WHERE id = ?').get(requestId),
      extra_slots: packageRow.extra_slots,
    };
  });
  ctx.send(201, { paymentRequest: paymentDTO(request) });
}

const complaintDetails = `
  SELECT c.*, owner.name AS professional_name, reporter.name AS reporter_name,
    CASE WHEN project.professional_id = p.id THEN project.title END AS project_title,
    CASE WHEN review_project.id IS NOT NULL THEN review.first_name || ' ' || review.last_name END AS review_name,
    reported.id AS reported_account_id, reported.name AS reported_name,
    reported.role AS reported_role, reported.status AS reported_status, reported.verified AS reported_verified
  FROM complaints c
  JOIN professionals p ON p.id = c.professional_id
  JOIN users owner ON owner.id = p.user_id
  LEFT JOIN users reporter ON reporter.id = c.submitter_id
  LEFT JOIN projects project ON c.target_type = 'project' AND project.id = c.target_id
  LEFT JOIN reviews review ON c.target_type = 'review' AND review.id = c.target_id
  LEFT JOIN projects review_project ON review_project.id = review.project_id AND review_project.professional_id = p.id
  LEFT JOIN users reported ON reported.id = CASE
    WHEN c.target_type = 'professional' AND c.target_id = p.id
      AND (c.reported_user_id IS NULL OR c.reported_user_id = p.user_id) THEN p.user_id
    WHEN c.target_type = 'project'
      AND (project.professional_id = p.id OR (project.id IS NULL AND c.reported_user_id = p.user_id))
      AND (c.reported_user_id IS NULL OR c.reported_user_id = p.user_id) THEN p.user_id
    WHEN c.target_type = 'review' AND review.id IS NOT NULL THEN CASE
      WHEN review_project.id IS NOT NULL AND (c.reported_user_id IS NULL OR c.reported_user_id = review.user_id)
        THEN review.user_id
    END
    WHEN c.target_type IN ('review', 'conversation', 'message') THEN c.reported_user_id
  END
`;

function hasBlockableAccount(report) {
  return !!report.reported_account_id && ['customer', 'professional'].includes(report.reported_role) &&
    report.reported_status === 'approved' && !!report.reported_verified;
}

function complaintDTO(row, fullAdmin, mayBlock) {
  const mayShowTarget = fullAdmin || !['conversation', 'message'].includes(row.target_type);
  const canBlockReportedAccount = mayBlock && row.status === 'open' && hasBlockableAccount(row);
  return {
    id: row.id,
    targetType: row.target_type,
    targetId: mayShowTarget ? row.target_id : '',
    targetProfessionalId: mayShowTarget ? row.professional_id : null,
    targetLabel: row.project_title ?? row.review_name ?? (fullAdmin ? row.reported_name : null) ??
      (mayShowTarget ? row.professional_name : null),
    reportedUserId: fullAdmin ? row.reported_account_id : null,
    reporterName: fullAdmin ? row.reporter_name : null,
    canBlockReportedAccount,
    ...(canBlockReportedAccount ? { blockTargetName: row.reported_name } : {}),
    status: row.status,
    reason: row.reason,
    resolution: row.resolution,
    createdAt: row.created_at,
  };
}

function getAdminDashboard(ctx) {
  const staff = requireStaff(ctx, ['registration.view', 'complaints.view']);
  const fullAdmin = staff.role === 'admin';
  const mayViewRegistrations = canStaff(staff, 'registration.view');
  const mayViewComplaints = canStaff(staff, 'complaints.view');
  const mayBlock = canStaff(staff, 'complaints.block');
  if (mayViewRegistrations) recordStaffView(ctx.db, staff, 'registration.view');
  if (mayViewComplaints) recordStaffView(ctx.db, staff, 'complaints.view');
  const users = mayViewRegistrations ? ctx.db.prepare(`
    SELECT u.*, p.id AS professional_id,
      (SELECT COUNT(*) FROM reviews r WHERE r.user_id = u.id) AS review_count
    FROM users u LEFT JOIN professionals p ON p.user_id = u.id
    WHERE NOT EXISTS (SELECT 1 FROM staff_accounts s WHERE s.user_id = u.id)
    ${fullAdmin ? '' : "AND u.role IN ('customer','professional') AND u.status = 'pending' AND u.verified = 1"}
    ORDER BY (u.status = 'pending') DESC, u.created_at DESC, u.id LIMIT ?
  `).all(moderationLimit).map(row => ({
    id: row.id,
    name: row.name ?? `${row.first_name} ${row.last_name}`,
    firstName: row.first_name,
    lastName: row.last_name,
    email: fullAdmin ? row.email : null,
    phone: fullAdmin ? row.phone : null,
    role: row.role,
    status: row.status,
    verified: Boolean(row.verified),
    createdAt: row.created_at,
    reviewCount: fullAdmin ? row.review_count : 0,
    professionalId: fullAdmin ? row.professional_id : null,
  })) : [];
  const complaints = mayViewComplaints ? ctx.db.prepare(complaintDetails + `
    ORDER BY (c.status = 'open') DESC, c.created_at DESC, c.id LIMIT ?
  `).all(moderationLimit).map(row => complaintDTO(row, fullAdmin, mayBlock)) : [];
  const payments = fullAdmin ? ctx.db.prepare(`
    SELECT r.*, package.extra_slots, u.first_name || ' ' || u.last_name AS professional_name
    FROM package_requests r JOIN packages package ON package.id = r.package_id
    JOIN professionals p ON p.id = r.professional_id JOIN users u ON u.id = p.user_id
    ORDER BY (r.status = 'pending') DESC, r.created_at DESC, r.id LIMIT ?
  `).all(moderationLimit).map(paymentDTO) : [];
  const reviews = fullAdmin ? ctx.db.prepare(`
    SELECT r.*, p.title AS project_title FROM reviews r JOIN projects p ON p.id = r.project_id
    ORDER BY r.created_at DESC, r.id LIMIT ?
  `).all(moderationLimit).map(row => reviewDTO(row, true)) : [];
  const audit = fullAdmin ? ctx.db.prepare(`
    SELECT a.*, u.first_name || ' ' || u.last_name AS actor_name FROM audit_log a
    LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.created_at DESC, a.id LIMIT ?
  `).all(moderationLimit).map(row => ({
    id: row.id,
    actorId: row.actor_id,
    actorName: row.actor_name,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    reason: row.reason,
    ...(row.complaint_id ? { complaintId: row.complaint_id } : {}),
    createdAt: row.created_at,
  })) : [];
  const counts = {
    pendingRegistrations: mayViewRegistrations ? ctx.db.prepare(`
      SELECT COUNT(*) AS count FROM users WHERE status = 'pending' AND verified = 1 AND role IN ('customer','professional')
    `).get().count : 0,
    openComplaints: mayViewComplaints ? ctx.db.prepare("SELECT COUNT(*) AS count FROM complaints WHERE status = 'open'").get().count : 0,
    pendingUpgrades: fullAdmin ? ctx.db.prepare("SELECT COUNT(*) AS count FROM package_requests WHERE status = 'pending'").get().count : 0,
  };
  ctx.send(200, { users, complaints, payments, reviews, audit, counts });
}

function moderateUser(ctx, admin, id, status, reason) {
  const target = ctx.db.prepare('SELECT id, role, status, verified FROM users WHERE id = ?').get(id);
  if (!target) ctx.fail(404, 'not_found');
  if (target.role === 'admin') ctx.fail(403, 'forbidden');
  if (!['approved', 'rejected', 'blocked'].includes(status)) ctx.fail(400, 'invalid_input', { field: 'status' });
  if (admin.role === 'operator' && (status !== 'approved' || target.status !== 'pending' || !target.verified ||
    !['customer', 'professional'].includes(target.role))) {
    ctx.fail(403, 'forbidden');
  }
  if (target.status === status) return;
  let nextStatus = status;
  let action = `account.${status}`;
  if (target.status === 'blocked' && status === 'approved') {
    const prior = ctx.db.prepare(`
      SELECT previous_status FROM audit_log WHERE target_type = 'user' AND target_id = ? AND action = 'account.blocked'
      ORDER BY rowid DESC LIMIT 1
    `).get(id)?.previous_status;
    nextStatus = prior ?? 'pending';
    action = 'account.unblocked';
  } else if (status !== 'blocked' && target.status !== 'pending') {
    ctx.fail(409, 'invalid_transition');
  }
  if (nextStatus === 'approved' && !target.verified) ctx.fail(409, 'account_unverified');
  setModeratedUserStatus(ctx.db, admin, id, target.status, nextStatus, action, reason);
}

function setModeratedUserStatus(db, actor, id, previousStatus, status, action, reason, complaintId = null) {
  db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, id);
  writeAudit(db, actor.id, action, 'user', id, reason, previousStatus, complaintId);
}

function setComplaintResolution(db, actor, id, status, reason, reportedUserId = null) {
  db.prepare(`
    UPDATE complaints
    SET status = ?, resolution = ?, resolved_by = ?, resolved_at = ?, reported_user_id = COALESCE(reported_user_id, ?)
    WHERE id = ?
  `).run(status, reason, actor.id, currentTime(), reportedUserId, id);
}

function moderateComplaint(ctx, admin, id, status, reason) {
  if (!['resolved', 'dismissed'].includes(status)) ctx.fail(400, 'invalid_input', { field: 'status' });
  const target = ctx.db.prepare('SELECT id, status FROM complaints WHERE id = ?').get(id);
  if (!target) ctx.fail(404, 'not_found');
  if (target.status === status) return;
  if (target.status !== 'open') ctx.fail(409, 'invalid_transition');
  setComplaintResolution(ctx.db, admin, id, status, reason);
  writeAudit(ctx.db, admin.id, `report.${status}`, 'complaint', id, reason, target.status);
}

function moderatedUserChanged(ctx, id) {
  const professional = ctx.db.prepare('SELECT id FROM professionals WHERE user_id = ?').get(id);
  ctx.revalidateStreams?.();
  ctx.userChanged?.(id);
  ctx.registrationChanged?.();
  if (professional) ctx.profileChanged?.(professional.id);
}

async function blockComplaintAccount(ctx, id) {
  requireStaff(ctx, 'complaints.block');
  const body = await ctx.readJson();
  if (Object.keys(body).some(key => key !== 'reason')) ctx.fail(400, 'invalid_input');
  const reason = textValue(ctx, body.reason, 1500, { required: true, name: 'reason' });
  const userId = transaction(ctx.db, () => {
    const actor = requireStaff(ctx, 'complaints.block');
    const report = ctx.db.prepare(complaintDetails + ' WHERE c.id = ?').get(id);
    if (!report) ctx.fail(404, 'not_found');
    if (report.status !== 'open') ctx.fail(409, 'invalid_transition');
    if (!hasBlockableAccount(report)) ctx.fail(409, 'complaint_target_unavailable');
    const userId = report.reported_account_id;
    setModeratedUserStatus(ctx.db, actor, userId, report.reported_status, 'blocked', 'account.blocked', reason, id);
    setComplaintResolution(ctx.db, actor, id, 'resolved', reason, userId);
    writeAudit(ctx.db, actor.id, 'report.blocked', 'complaint', id, reason, report.status, id);
    return userId;
  });
  moderatedUserChanged(ctx, userId);
  ctx.complaintsChanged?.('changed', id);
  ctx.send(200, { ok: true });
}

function moderatePackage(ctx, admin, id, status, reason) {
  if (!['approved', 'rejected'].includes(status)) ctx.fail(400, 'invalid_input', { field: 'status' });
  const target = ctx.db.prepare(`
    SELECT r.*, package.extra_slots, u.status AS professional_status FROM package_requests r
    JOIN packages package ON package.id = r.package_id JOIN professionals p ON p.id = r.professional_id
    JOIN users u ON u.id = p.user_id WHERE r.id = ?
  `).get(id);
  if (!target) ctx.fail(404, 'not_found');
  if (target.status === status) return;
  if (target.status !== 'pending') ctx.fail(409, 'invalid_transition');
  if (status === 'approved') {
    if (target.professional_status !== 'approved') ctx.fail(409, 'invalid_transition');
    if (ctx.db.prepare("SELECT 1 FROM package_requests WHERE status = 'approved' AND reference = ?").get(target.reference)) {
      ctx.fail(409, 'payment_reference_used');
    }
    const current = readCapacity(ctx.db, target.professional_id);
    if (current.maxSlots >= freeSlots + target.extra_slots) ctx.fail(409, 'invalid_package');
    ctx.db.prepare(`
      INSERT INTO entitlements (professional_id, request_id) VALUES (?, ?)
      ON CONFLICT(professional_id) DO UPDATE SET request_id = excluded.request_id
    `).run(target.professional_id, id);
  }
  ctx.db.prepare('UPDATE package_requests SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?')
    .run(status, reason, admin.id, currentTime(), id);
  writeAudit(ctx.db, admin.id, `package.${status}`, 'payment', id, reason, target.status);
}

function moderateReview(ctx, admin, id, status, reason) {
  if (!['published', 'hidden'].includes(status)) ctx.fail(400, 'invalid_input', { field: 'status' });
  const target = ctx.db.prepare('SELECT status FROM reviews WHERE id = ?').get(id);
  if (!target) ctx.fail(404, 'not_found');
  if (target.status === status) return;
  ctx.db.prepare('UPDATE reviews SET status = ? WHERE id = ?').run(status, id);
  writeAudit(ctx.db, admin.id, `review.${status}`, 'review', id, reason, target.status);
}

const adminActions = {
  users: moderateUser,
  complaints: moderateComplaint,
  payments: moderatePackage,
  reviews: moderateReview,
};

async function adminAction(ctx, section, id) {
  const permission = section === 'users' ? 'registration.approve' : undefined;
  const actor = requireStaff(ctx, permission);
  const body = await ctx.readJson();
  const requestedStatus = textValue(ctx, body.status, 30, { required: true, name: 'status' });
  if (actor.role === 'operator' && requestedStatus !== 'approved') ctx.fail(403, 'forbidden');
  const complaintOutcomes = { approved: 'resolved', rejected: 'dismissed' };
  const status = section === 'complaints' && Object.hasOwn(complaintOutcomes, requestedStatus)
    ? complaintOutcomes[requestedStatus] : requestedStatus;
  const reason = textValue(ctx, body.reason, 1500, {
    required: ['rejected', 'blocked', 'resolved', 'dismissed'].includes(status),
    name: 'reason',
  });
  transaction(ctx.db, () => adminActions[section](ctx, requireStaff(ctx, permission), id, status, reason));
  if (section === 'users') moderatedUserChanged(ctx, id);
  else if (section === 'complaints') {
    ctx.complaintsChanged?.();
  } else if (section === 'reviews') {
    const project = ctx.db.prepare(`
      SELECT p.professional_id FROM reviews r JOIN projects p ON p.id = r.project_id WHERE r.id = ?
    `).get(id);
    if (project) ctx.profileChanged?.(project.professional_id);
  }
  ctx.send(200, { ok: true });
}

async function deleteAccount(ctx) {
  if (!ctx.user) ctx.fail(401, 'auth_required');
  if (['admin', 'operator'].includes(ctx.user.role)) ctx.fail(403, 'forbidden');
  consumeLimit(ctx, 'deletion', ctx.user.id, 5, 600_000);
  const body = await ctx.readJson();
  const user = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
  if (!user) ctx.fail(401, 'auth_required');
  if (typeof body.password !== 'string' || body.password.length > 160 ||
      !await ctx.verifyPassword(user, body.password)) {
    ctx.fail(403, 'invalid_credentials');
  }
  const professional = ctx.db.prepare('SELECT id FROM professionals WHERE user_id = ?').get(user.id);
  const reviewedProfessionals = ctx.db.prepare(`
    SELECT DISTINCT p.professional_id FROM reviews r JOIN projects p ON p.id = r.project_id WHERE r.user_id = ?
  `).all(user.id);
  const deleted = ctx.db.prepare('DELETE FROM users WHERE id = ? AND password_hash = ?').run(user.id, user.password_hash);
  if (!deleted.changes) ctx.fail(409, 'invalid_credentials');
  ctx.revalidateStreams?.();
  ctx.registrationChanged?.();
  ctx.complaintsChanged?.();
  if (professional) ctx.profileChanged?.(professional.id);
  for (const reviewed of reviewedProfessionals) ctx.profileChanged?.(reviewed.professional_id);
  ctx.send(200, { ok: true });
}

export async function features(ctx) {
  const pathname = ctx.url.pathname;
  const method = ctx.request.method;
  if (pathname === '/api/me/professional' && method === 'GET') ctx.send(200, professionalDashboard(ctx));
  else if (pathname === '/api/me/professional' && method === 'PUT') await editProfessional(ctx);
  else if (pathname === '/api/me/professional/availability' && method === 'PATCH') {
    ownProfessional(ctx);
    const body = await ctx.readJson();
    const profile = ownProfessional(ctx);
    const selected = availability(ctx, body.availability);
    if (profile.availability !== selected) {
      ctx.db.prepare('UPDATE professionals SET availability = ? WHERE id = ?').run(selected, profile.id);
      ctx.noteActivity?.();
      ctx.profileChanged?.(profile.id);
    }
    ctx.send(200, professionalDashboard(ctx));
  } else if (pathname === '/api/me/projects' && method === 'POST') await saveProject(ctx);
  else if (pathname === '/api/me/packages' && method === 'POST') await requestPackage(ctx);
  else if (pathname === '/api/packages' && method === 'GET') {
    ctx.send(200, { packages: ctx.db.prepare('SELECT * FROM packages ORDER BY extra_slots').all().map(packageDTO) });
  } else if (pathname === '/api/reports' && method === 'POST') await submitReport(ctx);
  else if (pathname === '/api/admin/dashboard' && method === 'GET') getAdminDashboard(ctx);
  else if (pathname === '/api/me' && method === 'DELETE') await deleteAccount(ctx);
  else if (await staffRoutes(ctx, transaction)) return true;
  else {
    const ownProject = /^\/api\/me\/projects\/([a-zA-Z0-9_-]+)$/.exec(pathname)?.[1];
    const publicProject = /^\/api\/projects\/([a-zA-Z0-9_-]+)$/.exec(pathname)?.[1];
    const projectReview = /^\/api\/projects\/([a-zA-Z0-9_-]+)\/reviews$/.exec(pathname)?.[1];
    const media = /^\/api\/media\/([a-zA-Z0-9_-]+)$/.exec(pathname)?.[1];
    const admin = /^\/api\/admin\/(users|complaints|payments|reviews)\/([a-zA-Z0-9_-]+)$/.exec(pathname);
    const complaintBlock = /^\/api\/admin\/complaints\/([a-zA-Z0-9_-]+)\/block$/.exec(pathname)?.[1];
    if (ownProject && method === 'PUT') await saveProject(ctx, ownProject);
    else if (ownProject && method === 'DELETE') {
      const { id } = ownProfessional(ctx);
      const result = ctx.db.prepare('DELETE FROM projects WHERE id = ? AND professional_id = ?').run(ownProject, id);
      if (!result.changes) ctx.fail(404, 'not_found');
      ctx.profileChanged?.(id);
      ctx.send(200, { ok: true });
    } else if (publicProject && method === 'GET') showProject(ctx, publicProject);
    else if (projectReview && method === 'POST') await submitReview(ctx, projectReview);
    else if (media && ['GET', 'HEAD'].includes(method)) sendMedia(ctx, media);
    else if (admin && method === 'PATCH') await adminAction(ctx, admin[1], admin[2]);
    else if (complaintBlock && method === 'POST') await blockComplaintAccount(ctx, complaintBlock);
    else return false;
  }
  return true;
}
