// Photos & consent: every photo and story with who gave consent and when.
// Withdrawing consent takes the item off the public site immediately (the
// public endpoints check withdrawn_at on every request; nothing is cached
// beyond five minutes).

const { query } = require('./db');

async function listPhotos({ view } = {}) {
  const result = await query(
    `SELECT p.photo_id, p.people_shown, p.upload_complete, p.withdrawn_at, w.full_name AS withdrawn_by_name, p.created_at,
            e.client_id, e.entry_id, e.review_status, b.business_name, to_char(e.period_month, 'YYYY-MM') AS period_month, u.full_name AS recorded_by_name,
            COALESCE(json_agg(json_build_object('name', c.person_name, 'isChild', c.is_child, 'guardian', c.guardian_name, 'at', c.recorded_at))
              FILTER (WHERE c.consent_id IS NOT NULL), '[]') AS consents
     FROM entry_photos p JOIN field_entries e ON e.entry_id = p.entry_id
     LEFT JOIN businesses b ON b.business_id = e.business_id
     LEFT JOIN staff_users u ON u.user_id = e.recorded_by
     LEFT JOIN staff_users w ON w.user_id = p.withdrawn_by
     LEFT JOIN photo_consents c ON c.photo_id = p.photo_id
     GROUP BY p.photo_id, w.full_name, e.entry_id, b.business_name, u.full_name
     ORDER BY p.created_at DESC LIMIT 300`,
  );
  return result.rows.filter(p =>
    view === 'withdrawn' ? p.withdrawn_at : view === 'children' ? p.consents.some(c => c.isChild) && !p.withdrawn_at : !p.withdrawn_at,
  );
}

async function listStories({ view } = {}) {
  const result = await query(
    `SELECT i.item_id, i.slug, i.consent_person, i.consent_guardian, i.consent_given_at, i.withdrawn_at, w.full_name AS withdrawn_by_name,
            (SELECT v.title FROM content_versions v WHERE v.item_id = i.item_id ORDER BY v.created_at DESC LIMIT 1) AS title,
            EXISTS (SELECT 1 FROM content_versions v WHERE v.item_id = i.item_id AND v.published_at IS NOT NULL) AS live
     FROM content_items i LEFT JOIN staff_users w ON w.user_id = i.withdrawn_by
     WHERE i.item_type = 'story' ORDER BY i.created_at DESC`,
  );
  return result.rows.filter(s =>
    view === 'withdrawn' ? s.withdrawn_at : view === 'children' ? s.consent_guardian && !s.withdrawn_at : !s.withdrawn_at,
  );
}

async function setPhotoWithdrawn(photoId, withdrawn, userId) {
  const result = await query(
    `UPDATE entry_photos SET withdrawn_at = CASE WHEN $2 THEN NOW() ELSE NULL END, withdrawn_by = CASE WHEN $2 THEN $3::int ELSE NULL END
     WHERE photo_id = $1 RETURNING photo_id`,
    [photoId, withdrawn, userId],
  );
  return result.rows.length > 0;
}

/** May the public site show this photo? Approved entry, fully uploaded, consent intact. */
async function publicPhoto(photoId) {
  const result = await query(
    `SELECT p.photo_id FROM entry_photos p JOIN field_entries e ON e.entry_id = p.entry_id
     WHERE p.photo_id = $1 AND p.upload_complete AND p.withdrawn_at IS NULL AND e.review_status = 'approved'
       AND (NOT p.people_shown OR EXISTS (SELECT 1 FROM photo_consents c WHERE c.photo_id = p.photo_id))
       AND NOT EXISTS (SELECT 1 FROM photo_consents c WHERE c.photo_id = p.photo_id AND c.is_child AND c.guardian_name IS NULL)`,
    [photoId],
  );
  return result.rows.length > 0;
}

module.exports = { listPhotos, listStories, setPhotoWithdrawn, publicPhoto };
