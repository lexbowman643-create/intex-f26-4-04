import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const require = createRequire(import.meta.url);

test('pillar grants fail closed and demo field results stay out of live metrics', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readFileSync('srca-admin/db/schema.sql', 'utf8'));
  const migration = readFileSync('srca-admin/db/staff-project-upgrade.sql', 'utf8');
  await pg.exec(migration);
  await pg.exec(migration);

  const db = { configured: true, query: pg.query.bind(pg), optionalQuery: pg.query.bind(pg), transaction: pg.transaction.bind(pg) };
  require.cache[require.resolve('../srca-admin/lib/db')] = { exports: db };
  const users = require('../srca-admin/lib/users');
  const entries = require('../srca-admin/lib/entries');
  const metrics = require('../srca-admin/lib/metrics');
  const content = require('../srca-admin/lib/content');
  const timeclock = require('../srca-admin/lib/timeclock');
  const { pillarScope } = require('../srca-admin/lib/permissions');
  const create = async (role, email, pillarId, allPillars = false) => users.findById(await users.create({
    role, email, name: email, pillarId, allPillars, passwordHash: 'test-hash',
  }));
  const all = await create('field', 'general@test.invalid', null, true);
  const restricted = await create('field', 'education@test.invalid', 1);
  const manager = await create('editor', 'manager@test.invalid', null);
  const admin = await create('admin', 'admin@test.invalid', null);
  await assert.rejects(create('field', 'missing@test.invalid', null), /staff_pillar_assignment/);
  assert.equal(all.mustChangePassword, true);
  assert.equal(all.allPillars, true);
  assert.equal(pillarScope({ ...all, allPillars: false }), 0);
  assert.equal((await entries.listBusinesses({ ...all, allPillars: false })).length, 0);
  assert.equal((await entries.listWorkers({ ...all, allPillars: false })).length, 0);

  const id = async (name, pillar, demo) => (await pg.query(
    'INSERT INTO businesses (business_name,pillar_id,is_demo) VALUES ($1,$2,$3) RETURNING business_id',
    [name, pillar, demo],
  )).rows[0].business_id;
  const school = await id('Real school', 1, false);
  const water = await id('Demo: village water station', 2, true);
  assert.deepEqual([...new Set((await entries.listBusinesses(all)).map(p => p.pillarId))].sort(), [1, 2, 3]);
  assert.deepEqual((await entries.listBusinesses(restricted)).map(p => p.id), [school]);
  const record = businessId => ({
    clientId: randomUUID(), changeId: randomUUID(), baseVersion: 0, businessId, entryType: 'business_metrics',
    entryDate: '2026-11-30', periodMonth: '2026-11', employees: 3, hoursWorked: 20, photos: [],
  });
  assert.equal((await entries.saveFromDevice(restricted, record(water))).result, 'invalid');
  const demoReport = record(water);
  assert.equal((await entries.saveFromDevice(manager, demoReport)).result, 'saved');
  assert.equal(await entries.review(manager, demoReport.clientId, 'approved'), null);
  assert.equal((await entries.saveFromDevice(manager, { ...demoReport, businessId: school, changeId: randomUUID(), baseVersion: 1 })).result, 'invalid');
  assert.equal((await entries.review(admin, demoReport.clientId, 'approved')).reviewStatus, 'approved');
  assert.deepEqual(await metrics.totals(admin), { peopleServed: 0, activeBusinesses: 1, employees: 0, approvedEntries: 0 });
  const realReport = record(school);
  assert.equal((await entries.saveFromDevice(all, realReport)).result, 'saved');
  assert.equal((await entries.review(manager, realReport.clientId, 'approved')).reviewStatus, 'approved');
  assert.equal((await metrics.totals(admin)).approvedEntries, 1);
  const publicResults = await content.publicResults();
  assert.equal(publicResults.activeBusinesses, 1);
  assert.equal(publicResults.peopleEmployed, 3);
  // Public snapshots must ignore newer pending/rejected and demo reports.
  const pending = { ...record(school), periodMonth: '2026-12', employees: 99 };
  await entries.saveFromDevice(all, pending);
  const rejected = { ...record(school), periodMonth: '2026-12', employees: 88 };
  await entries.saveFromDevice(all, rejected);
  await entries.review(manager, rejected.clientId, 'rejected');
  const unreported = await id('No approved reports', 1, false);
  let live = await content.publicResults();
  assert.equal(live.peopleEmployed, 3);
  assert.equal(live.activeBusinesses, 1);
  assert.equal(live.projects.length, 0);
  assert.ok(live.asOf);
  const newer = { ...record(school), periodMonth: '2026-12', employees: 5 };
  await entries.saveFromDevice(all, newer);
  await entries.review(manager, newer.clientId, 'approved');
  await pg.query('UPDATE businesses SET latitude=-9.435678, longitude=160.123456 WHERE business_id=$1', [school]);
  live = await content.publicResults();
  assert.equal(live.peopleEmployed, 5, 'latest snapshot replaces prior counts');
  assert.equal(live.businesses[0].latitude, -9.4);
  assert.equal(live.businesses[0].longitude, 160.1);
  assert.equal(live.businesses[0].note, undefined);
  assert.equal(live.businesses[0].month, '2026-12');
  await pg.query('DELETE FROM businesses WHERE business_id=$1', [unreported]);
  const shift = { clientId: randomUUID(), businessId: water, clockIn: '2026-11-30T01:00:00Z', clockOut: '2026-11-30T02:00:00Z' };
  const visibleProjects = await entries.listBusinesses(manager);
  assert.equal((await timeclock.syncFromDevice(restricted, [shift], visibleProjects))[0].result, 'invalid');
  assert.equal((await timeclock.syncFromDevice(manager, [shift], visibleProjects))[0].result, 'saved');
  assert.equal((await timeclock.listMine(manager)).length, 1);
  const { seedDemoProjects } = require('../srca-admin/scripts/seed-demo-projects');
  await assert.rejects(seedDemoProjects(pg), /end in _demo/);
  const demoDb = { query: (sql, params) => sql.includes('current_database()')
    ? Promise.resolve({ rows: [{ allowed: true }] }) : pg.query(sql, params) };
  await seedDemoProjects(demoDb);
  await seedDemoProjects(demoDb);
  const samples = await pg.query("SELECT COUNT(*)::int AS count FROM businesses WHERE business_name LIKE 'Demo: %'");
  assert.equal(samples.rows[0].count, 14);
  await seedDemoProjects(demoDb, true);
  const catalog = await entries.listBusinesses(all);
  assert.deepEqual(catalog.map(project => project.id), [school]);
  assert.equal((await entries.findByClientId(demoReport.clientId)).reviewStatus, 'approved');
});
