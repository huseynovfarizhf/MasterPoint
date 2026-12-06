import { randomUUID } from 'node:crypto';
import { textValue } from './features.mjs';
import { decodeUploadedImage } from './images.mjs';

const accountRoles = ['customer', 'professional'];
const timings = ['asap', 'this_week', 'flexible'];
const maxPhotos = 3;
const maxPhotoBytes = 3 * 1024 * 1024;
const maxJobBody = maxPhotos * Math.ceil(maxPhotoBytes / 3) * 4 + 16 * 1024;
const idPattern = /^[a-zA-Z0-9_-]{1,80}$/;

export function initJobs(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS job_requests (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      client_request_id TEXT,
      category_id TEXT NOT NULL REFERENCES categories(id),
      city_id TEXT NOT NULL REFERENCES cities(id),
      district_id TEXT,
      description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 1200),
      timing TEXT NOT NULL CHECK (timing IN ('asap', 'this_week', 'flexible')),
      budget_min REAL CHECK (budget_min > 0),
      budget_max REAL CHECK (budget_max > 0),
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
      created_at TEXT NOT NULL,
      UNIQUE (customer_id, client_request_id),
      FOREIGN KEY (city_id, district_id) REFERENCES districts(city_id, id),
      CHECK (budget_min <= budget_max)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS jobs_by_customer ON job_requests(customer_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS open_jobs_by_service ON job_requests(city_id, category_id, created_at DESC)
      WHERE status = 'open';

    CREATE TABLE IF NOT EXISTS job_photos (
      job_id TEXT NOT NULL REFERENCES job_requests(id) ON DELETE CASCADE,
      position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 2),
      bytes BLOB NOT NULL,
      PRIMARY KEY (job_id, position)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS job_quotes (
      job_id TEXT NOT NULL REFERENCES job_requests(id) ON DELETE CASCADE,
      professional_id TEXT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
      price REAL NOT NULL CHECK (price > 0),
      availability TEXT NOT NULL CHECK (length(availability) BETWEEN 1 AND 120),
      scope TEXT NOT NULL CHECK (length(scope) BETWEEN 1 AND 500),
      created_at TEXT NOT NULL,
      PRIMARY KEY (job_id, professional_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS quotes_by_professional ON job_quotes(professional_id);
  `);
}

// Match within the city and trade. A professional may serve multiple districts in their city.
const matchProfessional = `
  JOIN professionals p ON p.city_id = j.city_id AND p.category_id = j.category_id
  JOIN categories category ON category.id = j.category_id AND category.active = 1
  JOIN users customer ON customer.id = j.customer_id AND customer.status = 'approved' AND customer.verified = 1
`;

const canContactCustomer = `NOT EXISTS (
  SELECT 1 FROM conversations c JOIN conversation_blocks b ON b.conversation_id = c.id
  WHERE c.customer_id = j.customer_id AND c.professional_id = p.id
)`;

const visibleQuoteJoins = `
  JOIN professionals p ON p.id = q.professional_id
  JOIN users quoter ON quoter.id = p.user_id AND quoter.status = 'approved' AND quoter.verified = 1
  JOIN categories category ON category.id = p.category_id AND category.active = 1
`;

const photoCount = '(SELECT COUNT(*) FROM job_photos photo WHERE photo.job_id = j.id) AS photo_count';
const customerJobSelect = `
  SELECT j.*, ${photoCount}, (SELECT COUNT(*) FROM job_quotes q ${visibleQuoteJoins}
    WHERE q.job_id = j.id AND ${canContactCustomer}) AS quote_count
  FROM job_requests j
`;
const professionalJobSelect = `
  SELECT j.*, p.id AS viewer_profile_id, ${photoCount}, (SELECT COUNT(*) FROM job_quotes q
    WHERE q.job_id = j.id AND q.professional_id = p.id) AS quote_count
  FROM job_requests j ${matchProfessional} WHERE p.user_id = ? AND ${canContactCustomer}
`;

function jobDto(row) {
  return {
    id: row.id,
    categoryId: row.category_id,
    cityId: row.city_id,
    localityId: row.district_id,
    description: row.description,
    timing: row.timing,
    budgetMin: row.budget_min,
    budgetMax: row.budget_max,
    status: row.status,
    createdAt: row.created_at,
    photoCount: row.photo_count,
    quoteCount: row.quote_count,
  };
}

function quoteDto(row, professional) {
  return {
    professionalId: row.professional_id,
    ...professional,
    price: row.price,
    availability: row.availability,
    scope: row.scope,
    createdAt: row.created_at,
  };
}

function customerJob(db, userId, id) {
  return db.prepare(customerJobSelect + ' WHERE j.customer_id = ? AND j.id = ?').get(userId, id);
}

function matchedJob(db, userId, id) {
  return db.prepare(professionalJobSelect + ' AND j.id = ?').get(userId, id);
}

function jobList(db, user) {
  const query = user.role === 'customer'
    ? customerJobSelect + ' WHERE j.customer_id = ?'
    : professionalJobSelect + " AND j.status = 'open'";
  return db.prepare(query + ' ORDER BY j.created_at DESC, j.id').all(user.id).map(jobDto);
}

function jobDetails(ctx, user, id, publicProfessionalSummary) {
  const job = user.role === 'customer' ? customerJob(ctx.db, user.id, id) : matchedJob(ctx.db, user.id, id);
  if (!job || (user.role === 'professional' && job.status === 'closed' && !job.quote_count)) {
    ctx.fail(404, 'not_found');
  }
  const photos = ctx.db.prepare('SELECT bytes FROM job_photos WHERE job_id = ? ORDER BY position').all(id)
    .map(({ bytes }) => 'data:image/webp;base64,' + Buffer.from(bytes).toString('base64'));
  const quotes = user.role === 'customer'
    ? ctx.db.prepare(`
      SELECT q.* FROM job_requests j JOIN job_quotes q ON q.job_id = j.id ${visibleQuoteJoins}
      WHERE j.id = ? AND ${canContactCustomer}
      ORDER BY q.price, q.created_at, q.professional_id
    `).all(id)
    : ctx.db.prepare('SELECT * FROM job_quotes WHERE job_id = ? AND professional_id = ?').all(id, job.viewer_profile_id);
  const visibleQuotes = quotes.flatMap(quote => {
    const profile = publicProfessionalSummary(quote.professional_id);
    return profile ? [quoteDto(quote, profile)] : [];
  });
  return { ...jobDto(job), photos, quotes: visibleQuotes };
}

function money(ctx, value, field, required = false) {
  if (value == null && !required) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.01 || value > 1_000_000
      || Math.abs(value * 100 - Math.round(value * 100)) > 0.000001) {
    ctx.fail(400, 'invalid_input', { field });
  }
  return Math.round(value * 100) / 100;
}

function replayedJob(db, userId, clientRequestId) {
  return clientRequestId && db.prepare(customerJobSelect + ' WHERE j.customer_id = ? AND j.client_request_id = ?')
    .get(userId, clientRequestId);
}

async function createJob(ctx, { requireApproved, rate, transaction }) {
  const { id: userId } = requireApproved(ctx, ['customer']);
  rate(ctx, 'job-create:' + userId, 12, 60_000);
  const body = await ctx.readJson(maxJobBody);
  requireApproved(ctx, ['customer']);
  const { categoryId, cityId, timing, photos = [], clientRequestId = null } = body;
  const localityId = body.localityId ?? null;
  if (clientRequestId !== null && (typeof clientRequestId !== 'string' || !idPattern.test(clientRequestId))) {
    ctx.fail(400, 'invalid_input', { field: 'clientRequestId' });
  }

  const replay = replayedJob(ctx.db, userId, clientRequestId);
  if (replay) {
    ctx.send(200, jobDto(replay));
    return;
  }

  const description = textValue(ctx, body.description, 1200, { required: true, name: 'description' });
  if (!timings.includes(timing)) ctx.fail(400, 'invalid_input', { field: 'timing' });
  const budgetMin = money(ctx, body.budgetMin, 'budgetMin');
  const budgetMax = money(ctx, body.budgetMax, 'budgetMax');
  if (budgetMin !== null && budgetMax !== null && budgetMin > budgetMax) {
    ctx.fail(400, 'invalid_input', { field: 'budgetMax' });
  }
  if (!Array.isArray(photos) || photos.length > maxPhotos) ctx.fail(400, 'invalid_input', { field: 'photos' });
  if (typeof cityId !== 'string' || !ctx.db.prepare('SELECT 1 FROM cities WHERE id = ?').get(cityId)) {
    ctx.fail(400, 'invalid_input', { field: 'cityId' });
  }
  if (localityId !== null && (typeof localityId !== 'string'
      || !ctx.db.prepare('SELECT 1 FROM districts WHERE id = ? AND city_id = ?').get(localityId, cityId))) {
    ctx.fail(400, 'invalid_input', { field: 'localityId' });
  }
  if (typeof categoryId !== 'string') ctx.fail(400, 'invalid_input', { field: 'categoryId' });

  const normalizedPhotos = [];
  for (const photo of photos) {
    normalizedPhotos.push(await decodeUploadedImage(ctx, photo, {
      maxBytes: maxPhotoBytes, maxPixels: 20_000_000, size: 1000,
    }));
  }

  const { job, created } = transaction(ctx.db, () => {
    requireApproved(ctx, ['customer']);
    const existing = replayedJob(ctx.db, userId, clientRequestId);
    if (existing) return { job: existing, created: false };
    if (!ctx.db.prepare('SELECT 1 FROM categories WHERE id = ? AND active = 1').get(categoryId)) {
      ctx.fail(400, 'invalid_input', { field: 'categoryId' });
    }
    const id = randomUUID();
    ctx.db.prepare(`
      INSERT INTO job_requests (id, customer_id, client_request_id, category_id, city_id, district_id,
        description, timing, budget_min, budget_max, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, userId, clientRequestId, categoryId, cityId, localityId, description, timing,
      budgetMin, budgetMax, new Date().toISOString());
    const insertPhoto = ctx.db.prepare('INSERT INTO job_photos (job_id, position, bytes) VALUES (?, ?, ?)');
    normalizedPhotos.forEach((bytes, position) => insertPhoto.run(id, position, bytes));
    return { job: customerJob(ctx.db, userId, id), created: true };
  });
  if (created) ctx.noteActivity();
  ctx.send(created ? 201 : 200, jobDto(job));
}

async function saveQuote(ctx, id, { requireApproved, rate, transaction, publicProfessionalSummary }) {
  const user = requireApproved(ctx, ['professional']);
  rate(ctx, 'job-quote:' + user.id, 40, 60_000);
  const body = await ctx.readJson(8 * 1024);
  const price = money(ctx, body.price, 'price', true);
  const availability = textValue(ctx, body.availability, 120, { required: true, name: 'availability' });
  const scope = textValue(ctx, body.scope, 500, { required: true, name: 'scope' });
  const quote = transaction(ctx.db, () => {
    requireApproved(ctx, ['professional']);
    const job = matchedJob(ctx.db, user.id, id);
    if (!job) ctx.fail(404, 'not_found');
    if (job.status === 'closed') ctx.fail(409, 'job_closed');
    const row = ctx.db.prepare(`
      INSERT INTO job_quotes (job_id, professional_id, price, availability, scope, created_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(job_id, professional_id) DO UPDATE
        SET price = excluded.price, availability = excluded.availability, scope = excluded.scope
      RETURNING *
    `).get(id, job.viewer_profile_id, price, availability, scope, new Date().toISOString());
    return quoteDto(row, publicProfessionalSummary(job.viewer_profile_id));
  });
  ctx.noteActivity();
  ctx.send(200, quote);
}

async function closeJob(ctx, id, requireApproved) {
  requireApproved(ctx, ['customer']);
  const body = await ctx.readJson();
  const user = requireApproved(ctx, ['customer']);
  if (body.status !== 'closed') ctx.fail(400, 'invalid_input', { field: 'status' });
  const update = ctx.db.prepare("UPDATE job_requests SET status = 'closed' WHERE id = ? AND customer_id = ?")
    .run(id, user.id);
  if (!update.changes) ctx.fail(404, 'not_found');
  ctx.noteActivity();
  ctx.send(200, jobDto(customerJob(ctx.db, user.id, id)));
}

export async function jobsRoutes(ctx, dependencies) {
  const { pathname } = ctx.url;
  const { method } = ctx.request;
  const { requireApproved, publicProfessionalSummary } = dependencies;
  if (pathname === '/api/jobs' && method === 'GET') {
    const user = requireApproved(ctx, accountRoles);
    ctx.send(200, { items: jobList(ctx.db, user) });
    return true;
  }
  if (pathname === '/api/jobs' && method === 'POST') {
    await createJob(ctx, dependencies);
    return true;
  }
  const match = /^\/api\/jobs\/([a-zA-Z0-9_-]{1,80})(\/quote)?$/.exec(pathname);
  if (!match) return false;
  const [, id, quote] = match;
  if (quote && method === 'PUT') await saveQuote(ctx, id, dependencies);
  else if (!quote && method === 'GET') {
    const user = requireApproved(ctx, accountRoles);
    ctx.send(200, jobDetails(ctx, user, id, publicProfessionalSummary));
  } else if (!quote && method === 'PATCH') await closeJob(ctx, id, requireApproved);
  else return false;
  return true;
}
