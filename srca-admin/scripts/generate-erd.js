#!/usr/bin/env node
// Builds the database ERD from the live schema, so it always matches
// db/schema.sql. Writes Graphviz sources (docs/erd/*.dot), renders them to SVG
// when Graphviz is installed (`sudo apt install graphviz`), and writes
// docs/erd.md, which shows the diagrams and lists every relationship in words.
//   PGDATABASE=intex npm run db:erd
// It reads information_schema only; it never changes data.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Client } = require('pg');

// Tables grouped by area so each diagram stays readable. A table not listed
// lands in "Other", so new tables are never silently left out.
const AREAS = [
  ['Staff, roles and security', ['roles', 'pillars', 'staff_users', 'user_sessions', 'audit_log', 'app_settings']],
  ['Field reporting', ['businesses', 'projects', 'field_entries', 'entry_workers', 'time_shifts', 'entry_photos', 'photo_consents', 'entry_conflicts']],
  ['CRM and inquiries', ['contacts', 'contact_pillars', 'contact_people', 'contact_notes', 'inquiries', 'triage_overrides', 'email_outbox']],
  ['Site content', ['content_items', 'content_versions']],
  ['Donations', ['donations', 'donation_events', 'donation_payments', 'donation_charge_refunds', 'donation_referrals', 'referral_visits', 'share_actions']],
  ['Newsletter', ['newsletter_issues', 'newsletter_deliveries']],
];
const COLORS = ['#1f4b3b', '#2f6f8f', '#8a5a14', '#6b4c9a', '#9a3d3d', '#3d6e3d', '#55606e', '#55606e'];
const OUT = path.join(__dirname, '../../docs');
const SHARED = ['staff_users', 'pillars', 'roles'];

const shortType = c => ({
  'character varying': 'varchar', 'timestamp with time zone': 'timestamptz', 'timestamp without time zone': 'timestamp',
  'double precision': 'float8', 'USER-DEFINED': c.udt_name, ARRAY: (c.udt_name || '').replace(/^_/, '') + '[]',
}[c.data_type] || c.data_type);
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function main() {
  const db = new Client();
  await db.connect();
  const tables = (await db.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1")).rows.map(r => r.table_name);
  const columns = (await db.query(
    `SELECT table_name, column_name, data_type, udt_name, is_nullable FROM information_schema.columns
      WHERE table_schema='public' ORDER BY table_name, ordinal_position`)).rows;
  // pg_constraint gives each key's columns in order, including composite keys.
  const keys = (await db.query(
    `SELECT c.conname, c.contype, t.relname AS table_name, r.relname AS ref_table,
            ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n, i) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.i)::text[] AS cols
       FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace ns ON ns.oid = t.relnamespace
       LEFT JOIN pg_class r ON r.oid = c.confrelid
      WHERE ns.nspname = 'public' AND c.contype IN ('p', 'u', 'f') ORDER BY t.relname, c.conname`)).rows;
  await db.end();

  const flag = (t, c, type) => keys.some(k => k.contype === type && k.table_name === t && k.cols.includes(c));
  const soloUnique = (t, c) => keys.some(k => 'pu'.includes(k.contype) && k.table_name === t && k.cols.length === 1 && k.cols[0] === c);
  const nullable = (t, c) => columns.find(x => x.table_name === t && x.column_name === c)?.is_nullable === 'YES';

  // One relationship per foreign key. Parent end: exactly one when every FK
  // column is required, zero or one when it may be empty. Child end: zero or
  // one when the FK column is unique by itself, otherwise zero or many.
  const rels = keys.filter(k => k.contype === 'f').map(k => ({
    parent: k.ref_table, child: k.table_name, cols: k.cols,
    parentOpt: k.cols.some(c => nullable(k.table_name, c)),
    childOne: k.cols.length === 1 && soloUnique(k.table_name, k.cols[0]),
  }));

  const listed = new Set(AREAS.flatMap(([, ts]) => ts));
  const areas = AREAS.map(([n, ts]) => [n, ts.filter(t => tables.includes(t))]).filter(([, ts]) => ts.length);
  const other = tables.filter(t => !listed.has(t));
  if (other.length) areas.push(['Other', other]);
  const areaOf = t => areas.findIndex(([, ts]) => ts.includes(t));

  // Crow's foot ends: tee = one, odot = optional, crow = many.
  const parentEnd = r => (r.parentOpt ? 'teeodot' : 'teetee');
  const childEnd = r => (r.childOne ? 'teeodot' : 'crowodot');
  const edge = r => `  "${r.parent}" -> "${r.child}" [arrowtail=${parentEnd(r)}, arrowhead=${childEnd(r)}];`;
  const graphHead = (rankdir, extra = '') => [
    'digraph ERD {',
    `  graph [rankdir=${rankdir}, splines=ortho, nodesep=0.7, ranksep=1.2, pad=0.3, bgcolor="white", fontname="Helvetica"${extra}];`,
    '  node [shape=plain, fontname="Helvetica"];',
    '  edge [dir=both, color="#5b6670", penwidth=1.3, arrowsize=0.9];',
  ];

  const tableNode = (t, full) => {
    const color = COLORS[areaOf(t)] || '#55606e';
    const cols = columns.filter(c => c.table_name === t).filter(c => full || flag(t, c.column_name, 'p'));
    const rows = cols.map(c => {
      const k = [flag(t, c.column_name, 'p') && 'PK', flag(t, c.column_name, 'f') && 'FK', flag(t, c.column_name, 'u') && 'UK'].filter(Boolean).join(' ');
      const opt = c.is_nullable === 'YES';
      const name = opt ? `<FONT COLOR="#6b7280">${esc(c.column_name)}</FONT>` : `<B>${esc(c.column_name)}</B>`;
      return `<TR><TD ALIGN="LEFT">${name}</TD><TD ALIGN="LEFT"><FONT COLOR="#6b7280">${esc(shortType(c))}${opt ? ' · null' : ''}</FONT></TD><TD ALIGN="LEFT">${k ? `<FONT COLOR="${color}"><B>${k}</B></FONT>` : ' '}</TD></TR>`;
    }).join('');
    const border = full ? '#9aa5ae' : '#c8ced3';
    return `  "${t}" [label=<<TABLE BORDER="1" COLOR="${border}" CELLBORDER="0" CELLSPACING="0" CELLPADDING="5" BGCOLOR="white"${full ? '' : ' STYLE="dashed"'}>` +
      `<TR><TD COLSPAN="3" BGCOLOR="${full ? color : '#eef1f3'}" ALIGN="CENTER"><FONT COLOR="${full ? 'white' : '#55606e'}"><B>${esc(t)}</B>${full ? '' : ' (see its area)'}</FONT></TD></TR>${rows}</TABLE>>];`;
  };

  fs.mkdirSync(path.join(OUT, 'erd'), { recursive: true });
  const written = [];
  const write = (name, lines) => { const f = path.join(OUT, 'erd', name + '.dot'); fs.writeFileSync(f, lines.join('\n') + '\n'); written.push(f); };

  // Overview: table names only, boxed by area.
  const ov = graphHead('LR', ', newrank=true, compound=true');
  areas.forEach(([name, ts], i) => {
    ov.push(`  subgraph "cluster_${i}" { label=<<B>${esc(name)}</B>>; fontcolor="${COLORS[i]}"; color="${COLORS[i]}"; style="rounded"; margin=14;`);
    for (const t of ts) ov.push(`    "${t}" [shape=box, style="rounded,filled", fillcolor="white", color="${COLORS[i]}", fontsize=11, label="${t}"];`);
    ov.push('  }');
  });
  // staff_users and pillars are referenced by almost every table; drawing those
  // lines here only makes a tangle, so the overview leaves them to the area diagrams.
  for (const r of rels.filter(r => !SHARED.includes(r.parent) || areaOf(r.parent) === areaOf(r.child))) ov.push(edge(r));
  ov.push('}');
  write('0-overview', ov);

  areas.forEach(([name, ts], i) => {
    const mine = rels.filter(r => ts.includes(r.child) || ts.includes(r.parent));
    const stubs = [...new Set(mine.flatMap(r => [r.parent, r.child]).filter(t => !ts.includes(t)))];
    const g = graphHead('LR');
    for (const t of ts) g.push(tableNode(t, true));
    for (const t of stubs) g.push(tableNode(t, false));
    for (const r of mine) g.push(edge(r));
    g.push('}');
    write(`${i + 1}-${slug(name)}`, g);
  });

  let rendered = true;
  for (const f of written) {
    try { execFileSync('dot', ['-Tsvg', f, '-o', f.replace(/\.dot$/, '.svg')], { stdio: ['ignore', 'ignore', 'pipe'] }); }
    catch (err) { if (err.code === 'ENOENT') { rendered = false; break; } throw err; }
  }

  const words = r => `${r.parentOpt ? 'zero or one' : 'exactly one'} \`${r.parent}\` → ${r.childOne ? 'zero or one' : 'zero or many'} \`${r.child}\``;
  const md = ['# SRCA database ERD', '',
    `Generated from the live schema by \`srca-admin/scripts/generate-erd.js\` (${tables.length} tables, ${rels.length} relationships). Don't edit by hand: rerun \`npm run db:erd\` after changing \`srca-admin/db/schema.sql\`.`, '',
    '**How to read it.** Bold columns are required; grey columns allow NULL (also marked "· null"). PK = primary key, FK = foreign key, UK = unique. Line ends use crow\'s foot notation: a bar means one, a circle means optional (zero), and the three-pronged foot means many. Dashed tables belong to another area and are shown with their key only.', '',
    '## Overview', '', 'Every table, grouped by area. To keep it readable, this view leaves out the links to `staff_users` (who recorded, reviewed or owns a row) and `pillars`; nearly every table has them, and the area diagrams below show each one.', '', '![Overview of all tables by area](erd/0-overview.svg)', ''];
  areas.forEach(([name, ts], i) => {
    md.push(`## ${name}`, '', `![${name} ERD](erd/${i + 1}-${slug(name)}.svg)`, '', '| Foreign key | Relationship |', '| --- | --- |');
    for (const r of rels.filter(r => ts.includes(r.child))) md.push(`| \`${r.child}.${r.cols.join(', ')}\` | ${words(r)} |`);
    md.push('');
  });
  fs.writeFileSync(path.join(OUT, 'erd.md'), md.join('\n'));
  console.log(`Wrote docs/erd.md and ${written.length} diagrams (${tables.length} tables, ${rels.length} relationships).` +
    (rendered ? '' : ' Graphviz is not installed, so only the .dot sources were written; install it and rerun to refresh the SVGs.'));
}

main().catch(err => { console.error(err.message); process.exit(1); });
