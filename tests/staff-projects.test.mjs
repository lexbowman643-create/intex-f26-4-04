import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const require = createRequire(import.meta.url);

test('pillar grants fail closed and legacy flags do not split field reporting', async t => {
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
  const inactive = await id('Inactive shop', 3, true);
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
  assert.equal((await metrics.workQueue(admin)).pendingEntries, 1);
  assert.equal((await content.publicResults()).activeBusinesses, 0);
  const movingReport = record(water);
  assert.equal((await entries.saveFromDevice(manager, movingReport)).result, 'saved');
  assert.equal((await entries.saveFromDevice(manager, { ...movingReport, businessId: school, changeId: randomUUID(), baseVersion: 1 })).result, 'saved');
  assert.equal((await entries.review(admin, demoReport.clientId, 'approved')).reviewStatus, 'approved');
  assert.deepEqual(await metrics.totals(admin), { peopleServed: 0, activeBusinesses: 7, employees: 2, approvedEntries: 1 });
  const realReport = record(school);
  assert.equal((await entries.saveFromDevice(all, realReport)).result, 'saved');
  assert.equal((await entries.review(manager, realReport.clientId, 'approved')).reviewStatus, 'approved');
  assert.equal((await metrics.totals(admin)).approvedEntries, 2);
  const publicResults = await content.publicResults();
  assert.equal(publicResults.activeBusinesses, 2);
  assert.equal(publicResults.peopleEmployed, 6);
  // Public snapshots exclude pending and rejected reports and inactive businesses.
  const inactiveReport = { ...record(inactive), employees: 99 };
  await entries.saveFromDevice(all, inactiveReport);
  await entries.review(admin, inactiveReport.clientId, 'approved');
  await pg.query('UPDATE businesses SET is_active=FALSE WHERE business_id=$1', [inactive]);
  const pending = { ...record(school), periodMonth: '2026-12', employees: 99 };
  await entries.saveFromDevice(all, pending);
  const rejected = { ...record(school), periodMonth: '2026-12', employees: 88 };
  await entries.saveFromDevice(all, rejected);
  await entries.review(manager, rejected.clientId, 'rejected');
  const unreported = await id('No approved reports', 1, false);
  let live = await content.publicResults();
  assert.equal(live.peopleEmployed, 6);
  assert.equal(live.activeBusinesses, 2);
  assert.deepEqual(live.locations, []);
  const newer = { ...record(school), periodMonth: '2026-12', employees: 5 };
  await entries.saveFromDevice(all, newer);
  await entries.review(manager, newer.clientId, 'approved');
  await pg.query('UPDATE businesses SET province=\'Guadalcanal\', latitude=-9.435678, longitude=160.123456 WHERE business_id=$1', [school]);
  live = await content.publicResults();
  assert.equal(live.peopleEmployed, 8, 'latest snapshot replaces prior counts');
  assert.equal((await metrics.totals(admin)).employees, 2);
  assert.deepEqual(live.locations, [{ province: 'Guadalcanal', businesses: 1, businessDetails: [
    { businessName: 'Real school', province: 'Guadalcanal', pillar: 'Education' },
  ] }]);
  assert.doesNotMatch(JSON.stringify(live), /village water station|2026-12|latitude|longitude|business_id|recorded_by/);
  await pg.query('DELETE FROM businesses WHERE business_id=$1', [unreported]);
  const shift = { clientId: randomUUID(), businessId: water, clockIn: '2026-11-30T01:00:00Z', clockOut: '2026-11-30T02:00:00Z' };
  const visibleProjects = await entries.listBusinesses(manager);
  assert.equal((await timeclock.syncFromDevice(restricted, [shift], visibleProjects))[0].result, 'invalid');
  assert.equal((await timeclock.syncFromDevice(manager, [shift], visibleProjects))[0].result, 'saved');
  assert.equal((await timeclock.listMine(manager)).length, 1);
  assert.equal((await entries.findByClientId(demoReport.clientId)).reviewStatus, 'approved');

  const service = { ...record(null), entryType: 'people_served', peopleServed: 6 };
  assert.equal((await entries.saveFromDevice(restricted, { ...service, pillarId: 2 })).result, 'invalid');
  assert.equal((await entries.saveFromDevice(restricted, { ...service, pillarId: 1, peopleServed: '' })).result, 'invalid');
  for (const pillarId of [1, 2, 3]) {
    const report = { ...service, clientId: randomUUID(), pillarId };
    assert.equal((await entries.saveFromDevice(all, report)).result, 'saved');
    assert.equal((await entries.review(admin, report.clientId, 'approved')).peopleServed, 6);
  }
  assert.equal((await metrics.totals(admin)).peopleServed, 18);
  assert.equal((await metrics.totals(restricted)).peopleServed, 6);
  assert.equal((await entries.pageForAdmin(admin, { status: 'approved', serviceOnly: true })).total, 3);
  assert.equal((await entries.pageForAdmin(restricted, { status: 'approved' })).total, (await metrics.totals(restricted)).approvedEntries);
  assert.equal((await content.publicResults()).serviceEncounters, 18);

  // Load Calvin’s existing populate script only into the disposable test database.
  const before = await metrics.totals(admin);
  await pg.exec(readFileSync('srca-admin/db/sample-data.sql', 'utf8'));
  const after = await metrics.totals(admin);
  assert.ok(after.approvedEntries > before.approvedEntries);
  assert.equal(after.activeBusinesses - before.activeBusinesses, 6);
  assert.equal(after.employees - before.employees, 6);
  assert.equal(after.approvedEntries, (await entries.pageForAdmin(admin, { status: 'approved' })).total);

  // The map detail panel uses the same active businesses with approved metric reports.
  const westOne = await id('Western catalog business', 3, false);
  const westTwo = await id('Western second business', 3, false);
  const demoWest = await id('Demo: Western business', 3, true);
  const unreportedWest = await id('Unreported Western business', 3, false);
  for (const businessId of [westOne, westTwo, demoWest, unreportedWest]) {
    await pg.query('UPDATE businesses SET province=$2, latitude=-8.31, longitude=157.4 WHERE business_id=$1', [businessId, 'Western']);
  }
  const catalog = require('../srca-admin/lib/catalog');
  await catalog.saveBusiness(westOne, {
    name: 'Western catalog business', pillarId: '3', province: 'Western', latitude: '-8.31', longitude: '157.4',
    startDate: '', description: 'Description maintained through the staff catalog.', isActive: 'on',
  });
  await catalog.saveBusiness(westTwo, {
    name: 'Western second business', pillarId: '3', province: 'Western', latitude: '-8.31', longitude: '157.4',
    startDate: '', description: '', isActive: 'on',
  });
  for (const businessId of [westOne, westTwo, demoWest]) {
    const entry = record(businessId);
    assert.equal((await entries.saveFromDevice(all, entry)).result, 'saved');
    assert.equal((await entries.review(admin, entry.clientId, 'approved')).reviewStatus, 'approved');
  }
  const mapResults = await content.publicResults();
  assert.deepEqual(mapResults.locations.find(area => area.province === 'Western'), {
    province: 'Western', businesses: 3, businessDetails: [
      { businessName: 'Demo: Western business', province: 'Western', pillar: 'Job creation' },
      { businessName: 'Western catalog business', province: 'Western', pillar: 'Job creation', description: 'Description maintained through the staff catalog.' },
      { businessName: 'Western second business', province: 'Western', pillar: 'Job creation' },
    ],
  });
  assert.doesNotMatch(JSON.stringify(mapResults.locations), /Unreported Western business/);
  await catalog.saveBusiness(westOne, {
    name: 'Western catalog business', pillarId: '3', province: 'Western', latitude: '-8.31', longitude: '157.4',
    startDate: '', description: 'A freshly saved staff description.', isActive: 'on',
  });
  assert.equal((await content.publicResults()).locations.find(area => area.province === 'Western')
    .businessDetails.find(business => business.businessName === 'Western catalog business').description,
  'A freshly saved staff description.');

});
