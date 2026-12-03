// University project board: open problems, team applications scored against
// a rubric, and approved teams funded in milestones (money is released only
// after a progress report, by an admin).

const { query } = require('./db');

const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);

async function listProblems() {
  const result = await query(
    `SELECT pr.*, p.pillar_name,
            (SELECT COUNT(*) FROM university_applications a WHERE a.problem_id = pr.problem_id)::int AS applications
     FROM university_problems pr LEFT JOIN pillars p ON p.pillar_id = pr.pillar_id
     ORDER BY pr.status, pr.created_at DESC`,
  );
  return result.rows;
}

async function openProblems() {
  const result = await query(
    `SELECT pr.problem_id AS id, pr.title, pr.description, p.pillar_name AS pillar, pr.budget_usd AS "budgetUsd"
     FROM university_problems pr LEFT JOIN pillars p ON p.pillar_id = pr.pillar_id WHERE pr.status = 'open' ORDER BY pr.created_at DESC`,
  );
  return result.rows;
}

async function openProblem(id) {
  if (!Number.isInteger(id)) return false;
  const result = await query(`SELECT 1 FROM university_problems WHERE problem_id = $1 AND status = 'open'`, [id]);
  return result.rows.length > 0;
}

async function saveProblem(id, input) {
  const values = [text(input.title, 160), text(input.description, 8000), input.pillarId ? Number(input.pillarId) : null,
    input.budgetUsd === '' || input.budgetUsd == null ? null : Number(input.budgetUsd), input.status === 'closed' ? 'closed' : 'open'];
  if (id) {
    await query('UPDATE university_problems SET title = $2, description = $3, pillar_id = $4, budget_usd = $5, status = $6 WHERE problem_id = $1', [id, ...values]);
    return id;
  }
  const result = await query(
    'INSERT INTO university_problems (title, description, pillar_id, budget_usd, status) VALUES ($1, $2, $3, $4, $5) RETURNING problem_id',
    values,
  );
  return result.rows[0].problem_id;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Trimmed, length-limited application fields from a form or JSON body. */
function cleanApplication(body) {
  const money = body.requestedUsd === '' || body.requestedUsd == null ? null : Number(body.requestedUsd);
  return {
    problemId: Number(body.problemId),
    teamName: text(body.teamName, 120),
    university: text(body.university, 160),
    contactName: text(body.contactName, 120),
    contactEmail: text(body.contactEmail, 254).toLowerCase(),
    proposal: text(body.proposal, 8000),
    requestedUsd: money,
    inquiryId: Number.isInteger(Number(body.inquiryId)) && Number(body.inquiryId) > 0 ? Number(body.inquiryId) : null,
  };
}

function applicationProblems(app, { minProposal = 50 } = {}) {
  const errors = [];
  if (!app.teamName) errors.push('Enter the team name.');
  if (!app.university) errors.push('Enter the university.');
  if (!app.contactName) errors.push('Enter a contact name.');
  if (!EMAIL.test(app.contactEmail)) errors.push('Enter a valid email address.');
  if (app.proposal.length < minProposal) errors.push('Describe the proposal (at least a few sentences).');
  if (app.requestedUsd != null && !(app.requestedUsd >= 0)) errors.push('Requested funding must be a number of 0 or more.');
  return errors;
}

async function createApplication(app) {
  const result = await query(
    `INSERT INTO university_applications (problem_id, team_name, university, contact_name, contact_email, proposal, requested_usd, inquiry_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING application_id`,
    [app.problemId, app.teamName, app.university, app.contactName, app.contactEmail, app.proposal, app.requestedUsd, app.inquiryId || null],
  );
  return result.rows[0].application_id;
}

/** Details from an inquiry, to start an application from it (staff side). */
async function inquiryForApplication(inquiryId) {
  const result = await query(
    `SELECT i.inquiry_id, i.message, i.university_program, c.full_name, c.email, c.organization,
            (SELECT a.application_id FROM university_applications a WHERE a.inquiry_id = i.inquiry_id LIMIT 1) AS application_id
     FROM inquiries i JOIN contacts c ON c.contact_id = i.contact_id WHERE i.inquiry_id = $1`,
    [inquiryId],
  );
  return result.rows[0] || null;
}

async function criteria() {
  return (await query('SELECT * FROM rubric_criteria ORDER BY sort_order, criterion_id')).rows;
}

/** Applications with their average rubric score (out of the rubric's maximum). */
async function listApplications() {
  const result = await query(
    `SELECT a.*, pr.title AS problem_title,
            (SELECT SUM(max_points) FROM rubric_criteria)::int AS max_total,
            (SELECT ROUND(AVG(t.total), 1) FROM (SELECT SUM(s.points) AS total FROM application_scores s WHERE s.application_id = a.application_id GROUP BY s.reviewer_user_id) t) AS avg_score,
            (SELECT COUNT(DISTINCT s.reviewer_user_id) FROM application_scores s WHERE s.application_id = a.application_id)::int AS reviewers,
            (SELECT COALESCE(SUM(m.amount_usd), 0) FROM milestones m WHERE m.application_id = a.application_id AND m.status = 'released') AS released_usd
     FROM university_applications a JOIN university_problems pr ON pr.problem_id = a.problem_id
     ORDER BY CASE a.status WHEN 'submitted' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END, a.created_at DESC`,
  );
  return result.rows;
}

async function getApplication(id) {
  const app = await query(
    `SELECT a.*, pr.title AS problem_title, pr.description AS problem_description, pr.budget_usd, d.full_name AS decided_by_name
     FROM university_applications a JOIN university_problems pr ON pr.problem_id = a.problem_id
     LEFT JOIN staff_users d ON d.user_id = a.decided_by WHERE a.application_id = $1`,
    [id],
  );
  if (!app.rows[0]) return null;
  const [scores, milestones] = await Promise.all([
    query(
      `SELECT s.*, u.full_name AS reviewer_name FROM application_scores s JOIN staff_users u ON u.user_id = s.reviewer_user_id
       WHERE s.application_id = $1 ORDER BY u.full_name, s.criterion_id`,
      [id],
    ),
    query(
      `SELECT m.*, m.due_date::text AS due_date, u.full_name AS released_by_name FROM milestones m LEFT JOIN staff_users u ON u.user_id = m.released_by
       WHERE m.application_id = $1 ORDER BY m.due_date NULLS LAST, m.milestone_id`,
      [id],
    ),
  ]);
  return { ...app.rows[0], scores: scores.rows, milestones: milestones.rows };
}

/** One reviewer's scores for every criterion (replaces their earlier scores). */
async function saveScores(applicationId, reviewerId, scores) {
  const rubric = await criteria();
  for (const c of rubric) {
    const raw = scores[`points_${c.criterion_id}`];
    if (raw === '' || raw == null) continue;
    const points = Math.max(0, Math.min(c.max_points, Math.round(Number(raw))));
    if (!Number.isFinite(points)) continue;
    await query(
      `INSERT INTO application_scores (application_id, criterion_id, reviewer_user_id, points, comment) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (application_id, criterion_id, reviewer_user_id) DO UPDATE SET points = EXCLUDED.points, comment = EXCLUDED.comment, scored_at = NOW()`,
      [applicationId, c.criterion_id, reviewerId, points, text(scores[`comment_${c.criterion_id}`], 500) || null],
    );
  }
}

async function decide(applicationId, status, userId) {
  await query('UPDATE university_applications SET status = $2, decided_by = $3, decided_at = NOW() WHERE application_id = $1', [applicationId, status, userId]);
}

async function addMilestone(applicationId, input) {
  await query(
    'INSERT INTO milestones (application_id, title, due_date, amount_usd) VALUES ($1, $2, $3, $4)',
    [applicationId, text(input.title, 160), input.dueDate || null, Number(input.amountUsd)],
  );
}

async function recordReport(applicationId, milestoneId, report) {
  const result = await query(
    `UPDATE milestones SET report_text = $3, report_at = NOW(), status = 'report_received'
     WHERE application_id = $1 AND milestone_id = $2 AND status = 'pending' RETURNING milestone_id`,
    [applicationId, milestoneId, text(report, 10000)],
  );
  return result.rows.length > 0;
}

/** Release a milestone's funding. Only after its progress report is in. */
async function release(applicationId, milestoneId, userId) {
  const result = await query(
    `UPDATE milestones SET status = 'released', released_by = $3, released_at = NOW()
     WHERE application_id = $1 AND milestone_id = $2 AND status = 'report_received' RETURNING amount_usd`,
    [applicationId, milestoneId, userId],
  );
  return result.rows[0] || null;
}

module.exports = { listProblems, openProblems, openProblem, saveProblem, cleanApplication, applicationProblems, createApplication, inquiryForApplication, criteria, listApplications, getApplication, saveScores, decide, addMilestone, recordReport, release };
