import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openDatabase } from '../server/db.mjs';
import { staffIdentity } from '../server/staff.mjs';

test('older operator grants migrate without giving operators new blocking authority', t => {
  const directory = mkdtempSync(join(tmpdir(), 'ustatap-operators-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'app.sqlite');
  let db = openDatabase(file);
  try {
    db.exec(`
      INSERT INTO users (id, first_name, last_name, role, status, verified, email, password_hash, created_at)
      VALUES ('old-operator', 'Example', 'Operator', 'admin', 'approved', 1,
        'old-operator@example.test', 'test-only', '2026-11-01');
      INSERT INTO staff_accounts (user_id) VALUES ('old-operator');
      DROP TABLE staff_grants;
      CREATE TABLE staff_grants (
        user_id TEXT NOT NULL REFERENCES staff_accounts(user_id) ON DELETE CASCADE,
        permission TEXT NOT NULL CHECK (permission IN ('registration.view','registration.decide','complaints.view','complaints.decide')),
        PRIMARY KEY(user_id, permission)
      ) STRICT;
      INSERT INTO staff_grants (user_id, permission) VALUES
        ('old-operator', 'registration.decide'), ('old-operator', 'complaints.decide');
    `);
    db.close();
    db = openDatabase(file);
    const identity = () => staffIdentity(db, db.prepare("SELECT * FROM users WHERE id = 'old-operator'").get());
    assert.equal(identity().role, 'operator');
    assert.deepEqual(identity().permissions, ['registration.view', 'registration.approve', 'complaints.view']);
    assert.throws(() => db.exec("INSERT INTO staff_grants VALUES ('old-operator', 'complaints.decide')"));
    db.exec("INSERT INTO staff_grants VALUES ('old-operator', 'complaints.block')");
    assert.ok(identity().permissions.includes('complaints.block'));
    db.close();
    db = openDatabase(file);
    assert.ok(identity().permissions.includes('complaints.block'));
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});
