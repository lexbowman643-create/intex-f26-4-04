// University project board (Managers and Admins): problems, applications
// scored against the rubric, decisions, milestones and reports. Releasing
// milestone money is Admin only.

const express = require('express');
const university = require('../lib/university');
const audit = require('../lib/audit');
const users = require('../lib/users');
const { requirePermission } = require('../lib/middleware');
const { requireDatabase, flash, takeFlash, field } = require('../lib/web');

const router = express.Router();
router.use(requirePermission('university.review'), requireDatabase, takeFlash);

router.get('/', async (req, res, next) => {
  try {
    const [problems, applications, pillars] = await Promise.all([university.listProblems(), university.listApplications(), users.listPillars()]);
    // "Add to the university project board" from an inquiry fills the form in.
    const from = /^\d+$/.test(req.query.inquiry || '') ? await university.inquiryForApplication(Number(req.query.inquiry)) : null;
    const draft = req.session.applicationDraft || (from ? {
      inquiryId: from.inquiry_id, contactName: from.full_name, contactEmail: from.email,
      university: from.university_program || from.organization || '', proposal: from.message, teamName: '',
    } : null);
    delete req.session.applicationDraft;
    res.render('university/index', { title: 'University projects', problems, applications, pillars, draft, existing: from && from.application_id });
  } catch (err) {
    next(err);
  }
});

router.post('/problems/:id(\\d+|new)', async (req, res, next) => {
  try {
    const title = field(req.body.title, 160);
    const description = field(req.body.description, 8000);
    const budget = req.body.budgetUsd === '' ? null : Number(req.body.budgetUsd);
    if (!title || !description || (budget != null && !(budget >= 0))) {
      flash(req, 'error', 'A problem needs a title, a description and (optionally) a budget of 0 or more.');
      return res.redirect('/admin/university');
    }
    const id = await university.saveProblem(req.params.id === 'new' ? null : Number(req.params.id), { ...req.body, title, description, budgetUsd: budget });
    await audit.record(req, req.params.id === 'new' ? 'university.problemCreate' : 'university.problemUpdate', { type: 'university_problem', id }, { status: req.body.status });
    flash(req, 'success', req.params.id === 'new' ? 'Problem posted. Student teams can apply while it’s open.' : 'Problem saved.');
    res.redirect('/admin/university');
  } catch (err) {
    next(err);
  }
});

// Staff add an application themselves (usually from a university inquiry).
router.post('/applications/new', async (req, res, next) => {
  try {
    const app = university.cleanApplication(req.body);
    const errors = university.applicationProblems(app, { minProposal: 1 });
    if (!(await university.openProblem(app.problemId))) errors.push('Choose an open problem for this application.');
    if (errors.length) {
      req.session.applicationDraft = app;
      flash(req, 'error', errors.join(' '));
      return res.redirect('/admin/university#add-application');
    }
    const id = await university.createApplication(app);
    await audit.record(req, 'university.applicationAdd', { type: 'university_application', id }, { inquiryId: app.inquiryId });
    flash(req, 'success', 'Application added. Score it against the rubric below.');
    res.redirect(`/admin/university/applications/${id}`);
  } catch (err) {
    next(err);
  }
});

async function load(req, res, next) {
  try {
    req.app2 = await university.getApplication(Number(req.params.id));
    if (!req.app2) return res.status(404).render('error', { title: 'Not found', message: 'That application doesn’t exist.' });
    next();
  } catch (err) {
    next(err);
  }
}
const back = (req, res, hash = '') => res.redirect(`/admin/university/applications/${req.app2.application_id}${hash}`);

router.get('/applications/:id(\\d+)', load, async (req, res, next) => {
  try {
    res.render('university/application', { title: req.app2.team_name, app: req.app2, criteria: await university.criteria() });
  } catch (err) {
    next(err);
  }
});

router.post('/applications/:id(\\d+)/scores', load, async (req, res, next) => {
  try {
    await university.saveScores(req.app2.application_id, req.user.id, req.body);
    await audit.record(req, 'university.score', { type: 'university_application', id: req.app2.application_id });
    flash(req, 'success', 'Your scores were saved.');
    back(req, res, '#scores');
  } catch (err) {
    next(err);
  }
});

router.post('/applications/:id(\\d+)/decision', load, async (req, res, next) => {
  try {
    const status = ['approved', 'rejected', 'submitted'].includes(req.body.status) ? req.body.status : null;
    if (!status) return back(req, res);
    await university.decide(req.app2.application_id, status, req.user.id);
    await audit.record(req, `university.${status === 'submitted' ? 'reopen' : status === 'approved' ? 'approve' : 'reject'}`, { type: 'university_application', id: req.app2.application_id });
    flash(req, 'success', status === 'approved' ? 'Approved. Add milestones to plan the funding.' : status === 'rejected' ? 'Rejected.' : 'Reopened for review.');
    back(req, res);
  } catch (err) {
    next(err);
  }
});

router.post('/applications/:id(\\d+)/milestones', load, async (req, res, next) => {
  try {
    const amount = Number(req.body.amountUsd);
    if (req.app2.status !== 'approved' || !field(req.body.title) || !(amount >= 0)) {
      flash(req, 'error', 'Milestones need an approved application, a title and an amount.');
      return back(req, res, '#milestones');
    }
    await university.addMilestone(req.app2.application_id, { title: field(req.body.title, 160), dueDate: /^\d{4}-\d{2}-\d{2}$/.test(req.body.dueDate || '') ? req.body.dueDate : null, amountUsd: amount });
    await audit.record(req, 'university.milestoneAdd', { type: 'university_application', id: req.app2.application_id }, { amountUsd: amount });
    back(req, res, '#milestones');
  } catch (err) {
    next(err);
  }
});

router.post('/applications/:id(\\d+)/milestones/:mid(\\d+)/report', load, async (req, res, next) => {
  try {
    const report = field(req.body.report, 10000);
    if (!report) {
      flash(req, 'error', 'Paste or summarize the team’s progress report.');
      return back(req, res, '#milestones');
    }
    const ok = await university.recordReport(req.app2.application_id, Number(req.params.mid), report);
    if (ok) await audit.record(req, 'university.report', { type: 'milestone', id: req.params.mid });
    flash(req, ok ? 'success' : 'error', ok ? 'Progress report recorded. The milestone can now be released.' : 'That milestone isn’t waiting for a report.');
    back(req, res, '#milestones');
  } catch (err) {
    next(err);
  }
});

// Money leaves SRCA here: admin only, after the report, and always audited.
router.post('/applications/:id(\\d+)/milestones/:mid(\\d+)/release', requirePermission('university.releaseFunds'), load, async (req, res, next) => {
  try {
    const released = await university.release(req.app2.application_id, Number(req.params.mid), req.user.id);
    if (released) await audit.record(req, 'university.releaseFunds', { type: 'milestone', id: req.params.mid }, { amountUsd: Number(released.amount_usd), team: req.app2.team_name });
    flash(req, released ? 'success' : 'error', released ? `Released US$${Number(released.amount_usd).toLocaleString('en-US')}.` : 'Only milestones with a progress report can be released.');
    back(req, res, '#milestones');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
