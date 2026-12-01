// AI helpers: inquiry triage, draft replies and donor-update drafts.
//
// Service: Anthropic's Claude API (Messages endpoint), called with fetch.
//   ANTHROPIC_API_KEY  enables it (store in Secrets Manager / Beanstalk env)
//   AI_MODEL           optional; defaults to a small, cheap model
// The "AI features" setting (Settings screen) can switch it off.
//
// Rules for every feature (client requirements):
//  - A person reviews and approves every output before it reaches anyone
//    outside SRCA. Nothing here sends anything.
//  - No beneficiary personal information and no photos are sent. Triage and
//    replies send only what the inquirer wrote about themselves (no email or
//    phone). Donor updates send only business names, months and numbers:
//    never field notes, people's names or photos.
//  - If the API is not configured, switched off, slow or failing, every feature
//    falls back to simple rules, marked "rules" so staff can tell.

const settings = require('./settings');

const API_URL = 'https://api.anthropic.com/v1/messages';
const MODEL = process.env.AI_MODEL || 'claude-haiku-5-5';
const TIMEOUT_MS = 15000;
const TYPES = ['donor', 'funder', 'university', 'business', 'volunteer', 'other'];

async function available() {
  return Boolean(process.env.ANTHROPIC_API_KEY) && (await settings.get('ai_enabled')) === 'on';
}

/** One call to Claude. Returns the text reply, or throws. */
async function ask(system, prompt, maxTokens = 700) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(API_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, system, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!response.ok) throw new Error(`Claude API ${response.status}`);
    const data = await response.json();
    return (data.content || []).filter(part => part.type === 'text').map(part => part.text).join('').trim();
  } finally {
    clearTimeout(timer);
  }
}

function firstJson(text) {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('No JSON in reply');
  return JSON.parse(match[0]);
}

// ── Inquiry triage ──────────────────────────────────────────────────────────

const SPAM_WORDS = /\b(crypto|bitcoin|casino|viagra|seo services|backlinks?|loan offer|forex|binary options|click here|guest post)\b/i;
const PILLAR_WORDS = [
  [1, /\b(school|education|teach|student|learn|scholarship|literacy|classroom)\b/i],
  [2, /\b(water|well|shelter|housing|sanitation|food|health|clinic|basic needs)\b/i],
  [3, /\b(business|job|employ|work|enterprise|micro|training|entrepreneur|livelihood)\b/i],
];

function triageRules(inquiry) {
  const text = `${inquiry.message} ${inquiry.interests || ''} ${inquiry.organization || ''}`;
  const links = (inquiry.message.match(/https?:\/\//g) || []).length;
  const spam = SPAM_WORDS.test(inquiry.message) || links >= 3 || inquiry.message.trim().length < 15;
  const pillar = (PILLAR_WORDS.find(([, re]) => re.test(text)) || [null])[0];
  const range = String(inquiry.givingRange || '');
  const big = /(\d[\d,]*)\s*\+|10,?000|25,?000|50,?000|100,?000/.test(range);
  const value = spam ? 'low' : big || inquiry.type === 'funder' ? 'high' : ['university', 'business', 'donor'].includes(inquiry.type) ? 'medium' : 'low';
  return {
    type: TYPES.includes(inquiry.type) ? inquiry.type : 'other',
    pillarId: pillar,
    value,
    spam,
    reason: spam ? 'Looks like spam (links or spam words).' : 'Classified by keyword rules.',
    source: 'rules',
  };
}

/**
 * Suggest type, pillar, likely value and spam flag for an inquiry.
 * `inquiry`: { type, message, organization, interests, givingRange, supportType }
 */
async function triage(inquiry) {
  if (!(await available())) return triageRules(inquiry);
  try {
    const reply = await ask(
      'You triage inquiries for Solomon Rise & Care Association (SRCA), a small charity in the Solomon Islands working on three pillars: 1 Education, 2 Basic human needs (clean water, shelter), 3 Job creation (small businesses). Reply with JSON only.',
      `Classify this inquiry.\n\nVisitor-chosen type: ${inquiry.type}\nOrganization: ${inquiry.organization || '(none)'}\nPillars ticked: ${inquiry.interests || '(none)'}\nSupport offered: ${inquiry.supportType || '(none)'}\nGiving range: ${inquiry.givingRange || '(none)'}\nMessage:\n"""${String(inquiry.message).slice(0, 3000)}"""\n\nReturn {"type": one of ${JSON.stringify(TYPES)}, "pillar": 1, 2, 3 or null, "value": "low"|"medium"|"high" (likely value of the relationship to SRCA), "spam": true|false, "reason": one short sentence}.`,
      300,
    );
    const out = firstJson(reply);
    return {
      type: TYPES.includes(out.type) ? out.type : triageRules(inquiry).type,
      pillarId: [1, 2, 3].includes(Number(out.pillar)) ? Number(out.pillar) : null,
      value: ['low', 'medium', 'high'].includes(out.value) ? out.value : 'medium',
      spam: out.spam === true,
      reason: String(out.reason || '').slice(0, 300),
      source: 'claude',
    };
  } catch (err) {
    console.warn(`[ai] triage fell back to rules: ${err.message}`);
    return triageRules(inquiry);
  }
}

// ── Draft replies ───────────────────────────────────────────────────────────

const OPENERS = {
  donor: 'Thank you so much for your interest in supporting SRCA.',
  funder: 'Thank you for your interest in funding SRCA’s work.',
  university: 'Thank you for your interest in partnering with SRCA on a student project.',
  business: 'Thank you for reaching out about a business partnership with SRCA.',
  volunteer: 'Thank you for offering your time and skills to SRCA.',
  other: 'Thank you for getting in touch with SRCA.',
};

function replyRules(contact, inquiry, staffName) {
  const first = String(contact.name || contact.fullName || '').split(' ')[0];
  return {
    subject: 'Re: your message to SRCA',
    body: `Hi ${first},\n\n${OPENERS[inquiry.type] || OPENERS.other} I’d love to learn more about what you have in mind. Would you have time for a short call in the next week or two?\n\nWarm regards,\n${staffName}\nSolomon Rise & Care Association`,
    source: 'rules',
  };
}

async function draftReply(contact, inquiry, staffName) {
  if (!(await available())) return replyRules(contact, inquiry, staffName);
  try {
    const body = await ask(
      'You draft warm, brief first replies to inquiries for Solomon Rise & Care Association (SRCA), a small charity in the Solomon Islands (education, clean water and shelter, job creation through small businesses). A staff member will edit and send your draft. Never promise money, dates or outcomes. Plain text only, no subject line, under 150 words.',
      `Write the reply body. Sign it from "${staffName}, Solomon Rise & Care Association".\n\nTheir first name: ${String(contact.name || contact.fullName || '').split(' ')[0]}\nThey describe themselves as: ${inquiry.type}${contact.organization ? ` at ${contact.organization}` : ''}\nTheir message:\n"""${String(inquiry.message).slice(0, 3000)}"""`,
      500,
    );
    return { subject: 'Re: your message to SRCA', body, source: 'claude' };
  } catch (err) {
    console.warn(`[ai] draft reply fell back to rules: ${err.message}`);
    return replyRules(contact, inquiry, staffName);
  }
}

// ── Donor updates from approved field entries ───────────────────────────────
// entries: [{ id, businessName, periodMonth, employees, hoursWorked, monthlyRevenue }]
// Every figure in the draft cites its entry as [entry 123]; the admin screen
// turns those into links to the entry.

const money = n => `SI$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

function updateRules(entries, periodLabel) {
  const byBusiness = new Map();
  for (const e of entries) {
    if (!byBusiness.has(e.businessName)) byBusiness.set(e.businessName, []);
    byBusiness.get(e.businessName).push(e);
  }
  const lines = [...byBusiness].map(([name, list]) => {
    const latest = list.sort((a, b) => (a.periodMonth < b.periodMonth ? 1 : -1))[0];
    const month = new Date(`${latest.periodMonth}-01T12:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    return `- ${name}: ${latest.employees} people employed and ${money(latest.monthlyRevenue)} in revenue in ${month} [entry ${latest.id}].`;
  });
  const employed = [...byBusiness.values()].reduce((sum, list) => sum + list[0].employees, 0);
  return {
    title: `SRCA update: ${periodLabel}`,
    body: `Thank you for standing with the people of the Solomon Islands.\n\nDuring ${periodLabel}, SRCA’s community businesses employed ${employed} local people across ${byBusiness.size} ${byBusiness.size === 1 ? 'business' : 'businesses'}:\n\n${lines.join('\n')}\n\nEvery number here comes from a visit report recorded by our field staff and approved by our team.\n\nWith gratitude,\nSolomon Rise & Care Association`,
    source: 'rules',
  };
}

async function donorUpdate(entries, periodLabel) {
  if (!entries.length) return null;
  if (!(await available())) return updateRules(entries, periodLabel);
  try {
    const data = entries
      .map(e => `entry ${e.id}: ${e.businessName}, ${e.periodMonth}, employees ${e.employees}, hours ${e.hoursWorked}, revenue SI$${e.monthlyRevenue}`)
      .join('\n');
    const body = await ask(
      'You draft short, warm donor updates for Solomon Rise & Care Association (SRCA), a small charity in the Solomon Islands that starts small businesses and hires local people. Use ONLY the figures provided. After every figure, cite its source exactly as [entry N]. Never invent numbers, names or stories. Plain text, under 250 words, no title line.',
      `Period: ${periodLabel}\nApproved business reports:\n${data}`,
      800,
    );
    // Safety check: every cited entry must be one we sent; otherwise use rules.
    const cited = [...body.matchAll(/\[entry (\d+)\]/g)].map(m => Number(m[1]));
    const known = new Set(entries.map(e => Number(e.id)));
    if (!cited.length || cited.some(id => !known.has(id))) throw new Error('draft cited unknown or no entries');
    return { title: `SRCA update: ${periodLabel}`, body, source: 'claude' };
  } catch (err) {
    console.warn(`[ai] donor update fell back to rules: ${err.message}`);
    return updateRules(entries, periodLabel);
  }
}

module.exports = { triage, triageRules, draftReply, donorUpdate, available, MODEL };
