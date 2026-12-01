// Site content: pages, pillar pages, business profiles and stories, edited by
// staff without a developer. Every save creates a new version (a draft);
// editors and admins publish a version. Older versions stay for history and
// can be restored as a new draft. Also: public results from approved entries.

const { query, transaction } = require('./db');

const TYPES = { page: 'Page', pillar: 'Pillar page', business: 'Business profile', story: 'Story' };
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);

/** Every item with its newest version and its live (published) version. */
async function listItems({ type, onlyStories } = {}) {
  await ensureInitialContent();
  const result = await query(
    `SELECT i.item_id, i.item_type, i.slug, i.withdrawn_at, p.pillar_name, b.business_name,
            latest.title AS latest_title, latest.created_at AS latest_at, latest.published_at AS latest_published, lu.full_name AS latest_by,
            live.title AS live_title, live.published_at AS live_at
     FROM content_items i
     LEFT JOIN pillars p ON p.pillar_id = i.pillar_id
     LEFT JOIN businesses b ON b.business_id = i.business_id
     LEFT JOIN LATERAL (SELECT version_id, title, created_at, created_by, published_at FROM content_versions v WHERE v.item_id = i.item_id ORDER BY v.created_at DESC, v.version_id DESC LIMIT 1) latest ON TRUE
     LEFT JOIN staff_users lu ON lu.user_id = latest.created_by
     LEFT JOIN LATERAL (SELECT version_id, title, created_at, created_by, published_at FROM content_versions v WHERE v.item_id = i.item_id AND v.published_at IS NOT NULL ORDER BY v.published_at DESC, v.version_id DESC LIMIT 1) live ON TRUE
     WHERE ($1::text IS NULL OR i.item_type = $1) AND (NOT $2 OR i.item_type = 'story')
     ORDER BY CASE i.item_type WHEN 'page' THEN 1 WHEN 'pillar' THEN 2 WHEN 'business' THEN 3 ELSE 4 END, COALESCE(latest.created_at, i.created_at) DESC`,
    [type || null, Boolean(onlyStories)],
  );
  return result.rows.map(r => ({
    id: r.item_id, type: r.item_type, slug: r.slug, withdrawn: Boolean(r.withdrawn_at), pillarName: r.pillar_name, businessName: r.business_name,
    title: r.latest_title || r.live_title || r.slug, latestAt: r.latest_at, latestBy: r.latest_by,
    live: Boolean(r.live_at), liveAt: r.live_at, draftPending: Boolean(r.latest_at) && !r.latest_published,
  }));
}

async function getItem(id) {
  const item = await query(
    `SELECT i.*, p.pillar_name, b.business_name, w.full_name AS withdrawn_by_name FROM content_items i
     LEFT JOIN pillars p ON p.pillar_id = i.pillar_id LEFT JOIN businesses b ON b.business_id = i.business_id
     LEFT JOIN staff_users w ON w.user_id = i.withdrawn_by WHERE i.item_id = $1`,
    [id],
  );
  const row = item.rows[0];
  if (!row) return null;
  const versions = await query(
    `SELECT v.version_id, v.title, v.summary, v.body, v.story_photo_type, v.created_at, v.published_at, c.full_name AS created_by_name, pb.full_name AS published_by_name FROM content_versions v
     JOIN staff_users c ON c.user_id = v.created_by LEFT JOIN staff_users pb ON pb.user_id = v.published_by
     WHERE v.item_id = $1 ORDER BY v.created_at DESC, v.version_id DESC`,
    [id],
  );
  const live = versions.rows.filter(v => v.published_at).sort((a, b) => b.published_at - a.published_at || b.version_id - a.version_id)[0] || null;
  return { ...row, versions: versions.rows, latest: versions.rows[0] || null, live };
}

/** Problems with a new item, in plain words; empty list when fine. */
function itemProblems(input, isStory) {
  const problems = [];
  if (!SLUG.test(input.slug)) problems.push('The web address may only use lowercase letters, numbers and single hyphens (e.g. “auki-poultry”).');
  if (!input.title) problems.push('Enter a title.');
  if (!input.body) problems.push('Enter the text.');
  if (isStory) {
    if (!input.consentPerson) problems.push('Stories need the name of the person who agreed to share their story.');
    if (!input.consentDate) problems.push('Enter the date they gave consent.');
    if (input.isChild && !input.consentGuardian) problems.push('A child’s story needs a parent or guardian’s consent.');
  }
  return problems;
}

async function createItem(input, user) {
  return transaction(async client => {
    const created = await client.query(
      `INSERT INTO content_items (item_type, slug, pillar_id, business_id, consent_person, consent_guardian, consent_given_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING item_id`,
      [input.type, input.slug, input.pillarId || null, input.businessId || null, input.consentPerson || null, input.isChild ? input.consentGuardian : null, input.consentDate || null],
    );
    const id = created.rows[0].item_id;
    await saveDraft(id, input, user, client.query.bind(client));
    return id;
  });
}

async function saveDraft(itemId, input, user, run = query) {
  const photo = input.photo;
  const result = await run(
    `INSERT INTO content_versions (item_id, title, summary, body, created_by, story_photo, story_photo_type)
     SELECT $1, $2, $3, $4, $5, COALESCE($6, previous.story_photo), COALESCE($7, previous.story_photo_type)
     FROM (SELECT 1) AS seed
     LEFT JOIN LATERAL (
       SELECT story_photo, story_photo_type FROM content_versions WHERE item_id = $1
       ORDER BY created_at DESC, version_id DESC LIMIT 1
     ) AS previous ON $8::boolean RETURNING version_id`,
    [itemId, text(input.title, 160), text(input.summary, 400) || null, text(input.body, 50000), user.id,
      photo?.data || null, photo?.type || null, !input.restoring],
  );
  return result.rows[0].version_id;
}

/** Publish one version (it becomes what the public site shows). */
async function publish(itemId, versionId, user) {
  const result = await query(
    `UPDATE content_versions SET published_at = NOW(), published_by = $3 WHERE item_id = $1 AND version_id = $2 RETURNING version_id`,
    [itemId, versionId, user.id],
  );
  return result.rows.length > 0;
}

/** Take the item off the public site by un-publishing every version. */
async function unpublish(itemId) {
  await query('UPDATE content_versions SET published_at = NULL, published_by = NULL WHERE item_id = $1', [itemId]);
}

/** Copy an old version into a new draft (history is never rewritten). */
async function restore(itemId, versionId, user) {
  const old = await query('SELECT * FROM content_versions WHERE item_id = $1 AND version_id = $2', [itemId, versionId]);
  if (!old.rows[0]) return null;
  const version = old.rows[0];
  return saveDraft(itemId, {
    ...version, restoring: true,
    photo: version.story_photo ? { data: version.story_photo, type: version.story_photo_type } : null,
  }, user);
}

async function updateConsent(itemId, input) {
  await query(
    'UPDATE content_items SET consent_person = $2, consent_guardian = $3, consent_given_at = $4 WHERE item_id = $1',
    [itemId, input.consentPerson || null, input.isChild ? input.consentGuardian : null, input.consentDate || null],
  );
}

/** Consent withdrawn: the story leaves the public site immediately. */
async function setWithdrawn(itemId, withdrawn, user) {
  await query(
    `UPDATE content_items SET withdrawn_at = CASE WHEN $2 THEN NOW() ELSE NULL END, withdrawn_by = CASE WHEN $2 THEN $3::int ELSE NULL END WHERE item_id = $1`,
    [itemId, withdrawn, user.id],
  );
}

/** What the public site may show for a web address, or null. */
async function published(slug) {
  const result = await query(
    `SELECT i.item_type, i.slug, v.title, v.summary, v.body, v.published_at
     FROM content_items i JOIN content_versions v ON v.item_id = i.item_id AND v.published_at IS NOT NULL
     WHERE i.slug = $1 AND i.withdrawn_at IS NULL
       AND (i.item_type <> 'story' OR (i.consent_person IS NOT NULL AND i.consent_given_at IS NOT NULL) OR i.slug = ANY($2::text[]))
     ORDER BY v.published_at DESC, v.version_id DESC LIMIT 1`,
    [slug, await originalStorySlugs()],
  );
  const row = result.rows[0];
  return row ? { type: row.item_type, slug: row.slug, title: row.title, summary: row.summary, body: row.body, publishedAt: row.published_at } : null;
}

let initialContentImport;

function ensureInitialContent() {
  if (!initialContentImport) {
    initialContentImport = import('../../srca-website/content.mjs').then(({ articles, managedSections }) => transaction(async client => {
      const { rows } = await client.query(
        "SELECT user_id FROM staff_users WHERE role_code = 'admin' AND is_active ORDER BY user_id LIMIT 1",
      );
      if (!rows.length) return false;
      const author = rows[0].user_id;
      const initialItems = [...[...articles].reverse().map(article => ({ ...article, type: 'story', body: article.paragraphs.join('\n\n') })),
        ...managedSections.map(section => ({ ...section, type: 'page' }))];
      for (const article of initialItems) {
        const item = await client.query(
          "INSERT INTO content_items (item_type, slug) VALUES ($2, $1) ON CONFLICT (slug) DO NOTHING RETURNING item_id",
          [article.slug, article.type],
        );
        if (!item.rowCount) continue;
        await client.query(
          `INSERT INTO content_versions (item_id, title, summary, body, created_by, published_by, published_at)
           VALUES ($1, $2, $3, $4, $5, $5, NOW())`,
          [item.rows[0].item_id, article.title, article.summary, article.body, author],
        );
      }
      return true;
    })).then(imported => {
      if (!imported) initialContentImport = undefined;
      return imported;
    }).catch(error => {
      initialContentImport = undefined;
      throw error;
    });
  }
  return initialContentImport;
}

async function managedSection(slug) {
  const { managedSections } = await import('../../srca-website/content.mjs');
  return managedSections.find(section => section.slug === slug);
}

async function getManagedSection(slug) {
  await ensureInitialContent();
  const { rows } = await query(
    `SELECT v.title, v.summary, v.body, v.version_id AS "versionId", v.story_photo_type IS NOT NULL AS "hasPhoto"
     FROM content_items i JOIN content_versions v USING (item_id)
     WHERE i.slug = $1 AND i.item_type = 'page' AND v.published_at IS NOT NULL
     ORDER BY v.published_at DESC, v.version_id DESC LIMIT 1`,
    [slug],
  );
  return rows[0];
}

async function getManagedPhoto(slug, versionId) {
  const { rows } = await query(
    `SELECT photo.story_photo AS data, photo.story_photo_type AS type FROM (
       SELECT v.story_photo, v.story_photo_type, v.version_id
       FROM content_items i JOIN content_versions v USING (item_id)
       WHERE i.slug = $1 AND i.item_type = 'page' AND v.published_at IS NOT NULL
       ORDER BY v.published_at DESC, v.version_id DESC LIMIT 1
     ) photo WHERE photo.version_id::text = $2 AND photo.story_photo IS NOT NULL`,
    [slug, versionId],
  );
  return rows[0];
}

async function isOriginalStory(slug) {
  const { articles } = await import('../../srca-website/content.mjs');
  return articles.some(article => article.slug === slug);
}

async function originalStorySlugs() {
  const { articles } = await import('../../srca-website/content.mjs');
  return articles.map(article => article.slug);
}

async function canShowStory(item) {
  return !item.withdrawn_at && ((item.consent_person && item.consent_given_at) || await isOriginalStory(item.slug));
}

const liveStories = `
  FROM content_items i
  JOIN LATERAL (
    SELECT * FROM content_versions WHERE item_id = i.item_id AND published_at IS NOT NULL
    ORDER BY published_at DESC, version_id DESC LIMIT 1
  ) v ON TRUE
  WHERE i.item_type = 'story' AND i.withdrawn_at IS NULL
    AND ((i.consent_person IS NOT NULL AND i.consent_given_at IS NOT NULL) OR i.slug = ANY($1::text[]))`;

async function listNewsStories() {
  await ensureInitialContent();
  const result = await query(
    `SELECT i.slug, v.title, v.summary, left(v.body, 180) AS excerpt,
            v.version_id AS "versionId", v.story_photo_type IS NOT NULL AS "hasPhoto"
     ${liveStories} ORDER BY v.published_at DESC, v.version_id DESC`,
    [await originalStorySlugs()],
  );
  return result.rows;
}

async function getNewsStory(slug) {
  const result = await query(
    `SELECT i.slug, v.title, v.summary, v.body, v.version_id AS "versionId",
            v.story_photo_type IS NOT NULL AS "hasPhoto" ${liveStories} AND i.slug = $2`,
    [await originalStorySlugs(), slug],
  );
  return result.rows[0];
}

async function getNewsPhoto(slug, versionId) {
  const result = await query(
    `SELECT v.story_photo AS data, v.story_photo_type AS type
     ${liveStories} AND i.slug = $2 AND v.version_id::text = $3 AND v.story_photo IS NOT NULL`,
    [await originalStorySlugs(), slug, versionId],
  );
  return result.rows[0];
}

/**
 * Headline results for the public site, calculated only from APPROVED field
 * entries, with the date they're current to.
 */
async function publicResults() {
  const businesses = await query(
    `SELECT b.business_id, b.business_name, b.province, b.start_date, b.latitude, b.longitude, p.pillar_name,
            latest.employees, latest.monthly_revenue_sbd, latest.period_month, latest.reviewed_at
     FROM businesses b JOIN pillars p ON p.pillar_id = b.pillar_id
     LEFT JOIN LATERAL (
       SELECT e.employees, e.monthly_revenue_sbd, to_char(e.period_month, 'YYYY-MM') AS period_month, e.reviewed_at
       FROM field_entries e WHERE e.business_id = b.business_id AND e.review_status = 'approved'
       ORDER BY e.period_month DESC, e.entry_date DESC LIMIT 1) latest ON TRUE
     WHERE b.is_active ORDER BY b.business_name`,
  );
  // Active projects (e.g. WASH stations, school-fee support) with their map location.
  const projects = await query(
    `SELECT pj.project_id, pj.project_name, pj.province, pj.latitude, pj.longitude, pl.pillar_name
     FROM projects pj JOIN pillars pl ON pl.pillar_id = pj.pillar_id
     WHERE pj.is_active ORDER BY pj.project_name`,
  );
  const rows = businesses.rows;
  const reported = rows.filter(r => r.employees != null);
  const asOf = reported.map(r => r.reviewed_at).sort((a, b) => b - a)[0] || null;
  return {
    asOf,
    peopleEmployed: reported.reduce((sum, r) => sum + r.employees, 0),
    activeBusinesses: rows.length,
    businessesReporting: reported.length,
    businesses: rows.map(r => ({
      name: r.business_name, province: r.province, pillar: r.pillar_name, startDate: r.start_date,
      latitude: r.latitude == null ? null : Number(r.latitude), longitude: r.longitude == null ? null : Number(r.longitude),
      employees: r.employees, monthlyRevenueSbd: r.monthly_revenue_sbd == null ? null : Number(r.monthly_revenue_sbd), month: r.period_month,
    })),
    projects: projects.rows.map(r => ({
      name: r.project_name, province: r.province, pillar: r.pillar_name,
      latitude: r.latitude == null ? null : Number(r.latitude), longitude: r.longitude == null ? null : Number(r.longitude),
    })),
  };
}

module.exports = { TYPES, SLUG, listItems, getItem, itemProblems, createItem, saveDraft, publish, unpublish, restore, updateConsent, setWithdrawn, published, publicResults, listNewsStories, getNewsStory, getNewsPhoto, ensureInitialContent, canShowStory, isOriginalStory, managedSection, getManagedSection, getManagedPhoto };
