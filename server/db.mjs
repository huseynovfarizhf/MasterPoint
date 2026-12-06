import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { initFeatures, seedFeatures } from './features.mjs';
import { initActivity, professionalAvailabilityColumn } from './activity.mjs';
import { initJobs } from './jobs.mjs';

const cities = [
  ['baku', 'Bakı', [['nasimi', 'Nəsimi'], ['yasamal', 'Yasamal'], ['narimanov', 'Nərimanov'], ['khatai', 'Xətai'], ['sabail', 'Səbail'], ['binagadi', 'Binəqədi'], ['sabunchu', 'Sabunçu'], ['surakhani', 'Suraxanı'], ['nizamibaku', 'Nizami'], ['qaradagh', 'Qaradağ'], ['khazar', 'Xəzər'], ['pirallahi', 'Pirallahı']]],
  ['sumgait', 'Sumqayıt', [['corat', 'Corat'], ['haci-zeynalabdin', 'Hacı Zeynalabdin']]],
  ['ganja', 'Gəncə', [['kapaz', 'Kəpəz'], ['nizamiganja', 'Nizami']]],
  ['lankaran', 'Lənkəran', [['liman', 'Liman'], ['sutamurdov', 'Sütəmurdov']]],
  ['mingachevir', 'Mingəçevir', []],
  ['shaki', 'Şəki', [['kish', 'Kiş'], ['oxud', 'Oxud']]],
  ['shirvan', 'Şirvan', []],
  ['khirdalan', 'Xırdalan', []],
];

const categories = [
  ['electrical', 'Elektrik', 'zap'],
  ['plumbing', 'Santexnik', 'droplets'],
  ['repair', 'Təmir və tikinti', 'hammer'],
  ['heating', 'Kombi və istilik', 'flame'],
  ['air', 'Kondisioner', 'wind'],
  ['furniture', 'Mebel', 'armchair'],
  ['painting', 'Rəngsaz', 'paint-roller'],
  ['cleaning', 'Təmizlik', 'sparkles'],
  ['locksmith', 'Çilingər', 'key-round'],
  ['other', 'Digər', 'ellipsis'],
];

const examples = [
  ['elvin', 'Elvin', 'Məmmədov', 'nasimi', 'electrical', 25, 'online', 12,
    'Mənzillərdə və ofislərdə elektrik xətlərinin çəkilməsi, işıqlandırma, elektrik lövhələri və nasazlıqların aradan qaldırılması.',
    'Mənzildə yeni işıqlandırma', 'Yaşayış otağında yeni elektrik xətləri və isti tonlu işıqlandırma quraşdırıldı.'],
  ['aysel', 'Aysel', 'Həsənova', 'yasamal', 'painting', 35, 'away', 9,
    'Mənzil və ofislərin rənglənməsi, divarların səth hazırlığı və dekorativ boya işləri.',
    'Divarların rənglənməsi', 'Mənzilin yaşayış sahələrində səthlər təmizlənib yeni rənglə işlənildi.'],
  ['rasim', 'Rasim', 'Əliyev', 'narimanov', 'plumbing', 20, 'busy', 14,
    'Santexnika təmiri, su sızmasının aradan qaldırılması, kran və hamam avadanlığının quraşdırılması.',
    'Hamamın su xətti', 'Köhnə su xətləri dəyişdirildi, kran və duş sistemi quraşdırıldı.'],
  ['kamran', 'Kamran', 'Quliyev', 'khatai', 'repair', null, 'online', 16,
    'Kiçik və böyük təmir işləri, döşəmə və divar örtüklərinin quraşdırılması.',
    'Mətbəxin yenilənməsi', 'Döşəmə, divar örtüyü və mətbəxin iş sahəsi yeniləndi.'],
  ['leyla', 'Leyla', 'İbrahimova', 'sabail', 'furniture', 60, 'away', 8,
    'Ölçüyə uyğun mebel, rəflər və saxlama sistemlərinin hazırlanması və quraşdırılması.',
    'Ölçüyə uyğun saxlama', 'Giriş hissəsinə yerə uyğun dolab və açıq saxlama rəfləri hazırlandı.'],
  ['murad', 'Murad', 'Rzayev', 'binagadi', 'air', 30, 'online', 11,
    'Kondisioner quraşdırılması, dərin təmizləmə və mövsümi texniki qulluq.',
    'Kondisioner quraşdırılması', 'Ofisdə split sistem quraşdırıldı və işlək vəziyyətdə təhvil verildi.'],
  ['orxan', 'Orxan', 'Sadıqov', 'sabunchu', 'heating', 40, 'busy', 13,
    'Kombi, radiator və isitmə sistemlərində təmir, quraşdırma və texniki qulluq.',
    'İsitmə sisteminin yenilənməsi', 'Kombi, radiatorlar və termostat yoxlanıldı, sazlandı və sınaqdan keçirildi.'],
];

function coreSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL CHECK (role IN ('customer', 'professional', 'admin')),
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      name TEXT GENERATED ALWAYS AS (first_name || ' ' || last_name) VIRTUAL,
      email TEXT UNIQUE,
      phone TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'blocked')),
      verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
      created_at TEXT NOT NULL,
      CHECK ((email IS NULL) != (phone IS NULL))
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      last_activity_at INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_by_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS auth_challenges (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL CHECK (purpose IN ('verify', 'recover', 'login')),
      digest TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      sent_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(user_id, purpose)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS cities (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS districts (
      id TEXT PRIMARY KEY,
      city_id TEXT NOT NULL REFERENCES cities(id),
      name TEXT NOT NULL,
      UNIQUE(city_id, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      icon TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
    ) STRICT;

    CREATE TABLE IF NOT EXISTS professionals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      city_id TEXT NOT NULL REFERENCES cities(id),
      district_id TEXT,
      category_id TEXT NOT NULL REFERENCES categories(id),
      bio TEXT NOT NULL,
      price_amount REAL CHECK (price_amount >= 0),
      phone TEXT,
      whatsapp TEXT,
      ${professionalAvailabilityColumn},
      avatar TEXT,
      cover TEXT,
      experience INTEGER CHECK (experience BETWEEN 0 AND 100),
      created_at TEXT NOT NULL,
      FOREIGN KEY (city_id, district_id) REFERENCES districts(city_id, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS professional_discovery ON professionals(city_id, district_id, category_id);

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      professional_id TEXT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (customer_id, professional_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS conversations_by_professional ON conversations(professional_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL CHECK (length(trim(body)) > 0 AND length(body) <= 3000),
      created_at TEXT NOT NULL,
      read_at TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages(conversation_id, created_at, id);

    CREATE TABLE IF NOT EXISTS conversation_blocks (
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY(conversation_id, user_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS demo_seed (
      version INTEGER PRIMARY KEY
    ) STRICT;
  `);
}

export function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const portraitNumbers = { elvin: 1, rasim: 2, kamran: 3, aysel: 4, murad: 5, orxan: 6 };
const extraProjectImages = { electrical: '/demo/lighting.jpg', plumbing: '/demo/pipes.jpg' };

function seedCatalog(db) {
  const insertCity = db.prepare('INSERT OR IGNORE INTO cities (id, name) VALUES (?, ?)');
  const insertDistrict = db.prepare('INSERT OR IGNORE INTO districts (id, city_id, name) VALUES (?, ?, ?)');
  const insertCategory = db.prepare('INSERT OR IGNORE INTO categories (id, name, icon) VALUES (?, ?, ?)');
  for (const [cityId, name, districts] of cities) {
    insertCity.run(cityId, name);
    for (const [id, districtName] of districts) insertDistrict.run(id, cityId, districtName);
  }
  for (const category of categories) insertCategory.run(...category);
}

export function openDatabase(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000');
  transaction(db, () => {
    coreSchema(db);
    initActivity(db);
    initFeatures(db);
    initJobs(db);
    seedCatalog(db);
  });
  return db;
}

export function seedDemo(db, passwordHash) {
  transaction(db, () => {
    if (db.prepare('SELECT 1 FROM demo_seed WHERE version = 1').get()) return;
    const insertUser = db.prepare(`
      INSERT INTO users (id, role, first_name, last_name, email, password_hash, status, verified, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'approved', 1, ?)
    `);
    const insertProfessional = db.prepare(`
      INSERT INTO professionals (id, user_id, city_id, district_id, category_id, bio, price_amount, phone, whatsapp,
        availability, avatar, cover, experience, created_at)
      VALUES (?, ?, 'baku', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertReview = db.prepare(`
      INSERT INTO reviews (id, project_id, first_name, last_name, city_id, district_id, rating, comment, created_at)
      VALUES (?, ?, ?, ?, 'baku', ?, ?, ?, ?)
    `);
    const now = '2026-11-01T10:00:00.000Z';
    insertUser.run('demo-customer', 'customer', 'Nigar', 'Kərimova', 'customer@ustatap.test', passwordHash, now);
    insertUser.run('demo-admin', 'admin', 'UstaTap', 'Admin', 'admin@ustatap.test', passwordHash, now);

    const sampleProjects = [];
    for (const example of examples) {
      const [id, firstName, lastName, district, category, price, availability, experience, bio, title, description] = example;
      const userId = 'demo-usta-' + id;
      const profileId = 'usta-' + id;
      const projectId = 'work-' + id;
      const cover = '/demo/' + category + '.jpg';
      const portrait = portraitNumbers[id];
      const avatar = portrait ? '/demo/avatar-' + portrait + '.jpg' : null;
      insertUser.run(userId, 'professional', firstName, lastName,
        (id === 'elvin' ? 'usta' : id) + '@ustatap.test', passwordHash, now);
      insertProfessional.run(profileId, userId, district, category, bio, price,
        null, null, availability, avatar, cover, experience, now);
      const images = extraProjectImages[category] ? [cover, extraProjectImages[category]] : [cover];
      sampleProjects.push({ id: projectId, professionalId: profileId, title, description, images, createdAt: now });
    }
    seedFeatures(db, sampleProjects);
    for (const [index, example] of examples.entries()) {
      if (index === examples.length - 1) continue;
      const [id, , , district] = example;
      const projectId = 'work-' + id;
      insertReview.run('review-' + id + '-1', projectId, 'Fidan', 'Nəsirova', district, 5,
        'İş vaxtında təhvil verildi. Nəticədən razı qaldım.', now);
      if (index > 0) {
        insertReview.run('review-' + id + '-2', projectId, 'Tural', 'Əhmədli', district, index % 2 ? 4 : 5,
          'Səliqəli iş və aydın ünsiyyət.', now);
      }
    }
    db.prepare('INSERT INTO demo_seed (version) VALUES (1)').run();
  });
}
