// AI helpers: inquiry triage, draft replies and newsletter drafts.
//
// Services (called with fetch; the first key that is set is used):
//   GEMINI_API_KEY     Google's Gemini API (generateContent endpoint)
//   GEMINI_MODEL       optional; defaults to a fast, cheap Flash model
//   ANTHROPIC_API_KEY  Anthropic's Claude API, if no Gemini key is set
//   AI_MODEL           optional Claude model override
// Keep keys in Beanstalk environment properties / Secrets Manager, never in git.
// The "AI features" setting (Settings screen) can switch AI off.
//
// Rules for every feature (client requirements):
//  - A person reviews and approves every output. Triage suggestions change
//    nothing until a staff member approves them, and draft replies are only
//    sent when a staff member clicks "Approve and send". Nothing here sends.
//  - Only allowlisted categories and numeric source records leave the server.
//  - If the API is not configured, switched off, slow or failing, every feature
//    falls back to simple rules, marked "rules" so staff can tell.

const settings = require('./settings');

const GEMINI_URL = process.env.GEMINI_API_URL || 'https://generativelanguage.googleapis.com/v1beta/models'; // override only for tests
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const CLAUDE_URL = 'https://api.anthropic.com/v1/messages';
const CLAUDE_MODEL = process.env.AI_MODEL || 'claude-haiku-5-5';
const TIMEOUT_MS = 20000;
const TYPES = ['donor', 'funder', 'university', 'business', 'volunteer', 'other'];

/** 'gemini', 'claude' or null, from which key is set. */
function provider() {
  if (process.env.GEMINI_API_KEY) return 'gemini';
  if (process.env.ANTHROPIC_API_KEY) return 'claude';
  return null;
}
const PROVIDER_LABELS = { gemini: 'Gemini', claude: 'Claude', rules: 'Rules' };
const MODEL = provider() === 'claude' ? CLAUDE_MODEL : GEMINI_MODEL;

async function available() {
  return Boolean(provider()) && (await settings.get('ai_enabled')) === 'on';
}

async function post(url, headers, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, { method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    if (!response.ok) {
      throw new Error(`${provider()} API ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/** One call to the configured AI. Returns the text reply, or throws. */
async function ask(system, prompt, { maxTokens = 700, json = false } = {}) {
  if (provider() === 'gemini') {
    const data = await post(`${GEMINI_URL}/${encodeURIComponent(GEMINI_MODEL)}:generateContent`, { 'x-goog-api-key': process.env.GEMINI_API_KEY }, {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      // Room for the model's own reasoning as well as the answer.
      generationConfig: { maxOutputTokens: maxTokens + 2048, temperature: json ? 0.1 : 0.6, ...(json ? { responseMimeType: 'application/json' } : {}) },
    });
    const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
    const text = parts.filter(part => typeof part.text === 'string' && !part.thought).map(part => part.text).join('').trim();
    if (!text) throw new Error(`Gemini returned no text (${((data.candidates || [])[0] || {}).finishReason || 'no candidates'})`);
    return text;
  }
  const data = await post(CLAUDE_URL, { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' }, {
    model: CLAUDE_MODEL, max_tokens: maxTokens, system, messages: [{ role: 'user', content: prompt }],
  });
  return (data.content || []).filter(part => part.type === 'text').map(part => part.text).join('').trim();
}

function firstJson(text) {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('No JSON in reply');
  return JSON.parse(match[0]);
}

// ── Inquiry triage ──────────────────────────────────────────────────────────

const SPAM_WORDS = /\b(crypto|bitcoin|casino|viagra|seo services|backlinks?|loan offer|forex|binary options|guest post)\b/i;
const PROMOTION = /\b(buy|sale|discount|bonus|guaranteed|offer|promot\w*|click here|earn money|sign up|sell\w*)\b/i;
const PILLAR_WORDS = [
  [1, /\b(schools?|education|teach\w*|students?|learn\w*|scholarships?|literacy|classrooms?|textbooks?|tuition|books?|school fees)\b/gi],
  [2, /\b(water|wells?|shelter|housing|sanitation|food|health\w*|clinics?|basic needs|latrines?|toilets?|drinking supplies|hygiene|nutrition|meals?)\b/gi],
  [3, /\b(business(?:es)?|jobs?|employ\w*|work|enterprises?|microloans?|training|entrepreneurs?|livelihoods?|apprenticeships?|internships?|vocational)\b/gi],
];

// Ignore explicitly rejected interests, not statements of need such as "no clean water".
function affirmativeText(text) {
  return String(text || '').split(/[;.!?\n]|\bbut\b/i).filter(clause =>
    !/\b(?:not (?:seeking|interested|looking|requesting)|no interest|(?:do not|don't) (?:want|need)|not (?:about|for))\b/i.test(clause) &&
    !/^\s*not\s+(?:education|school|water|business|jobs?)\b/i.test(clause)
  ).join(' ');
}

function triageRules(inquiry) {
  const message = String(inquiry.message || '');
  const text = affirmativeText(`${message}; ${inquiry.interests || ''}`);
  // A short acknowledgement, research links or a scam report alone are not evidence of spam.
  const spam = SPAM_WORDS.test(message) && PROMOTION.test(message);
  const scores = PILLAR_WORDS.map(([id, re]) => [id, (text.match(re) || []).length]);
  const matches = scores.filter(([, score]) => score > 0);
  const pillar = matches.length === 1 ? matches[0][0] : null;
  let type = TYPES.includes(inquiry.type) ? inquiry.type : 'other';
  // Preserve an explicit form selection. Infer only an unambiguous intent when it is unspecified.
  if (type === 'other') {
    const intents = [
      ['donor', /\b(?:donat(?:e|ion|ing)|give (?:money|a gift)|contribute (?:money|funds))\b/i],
      ['funder', /\b(?:our foundation|offer (?:a )?grant|funding proposal)\b/i],
      ['university', /\b(?:our university|our faculty|university (?:partnerships?|collaboration|project)|student projects?|academic (?:partnerships?|collaboration)|(?:senior )?capstone(?: team| project| course)?|service[- ]learning|faculty[- ]led (?:research|project)|research partnership with (?:a |your )?university)\b/i],
      ['business', /\b(?:our company|business partnership)\b/i],
      ['volunteer', /\b(?:volunteer|offer my time|help as a mentor)\b/i],
    ].filter(([, re]) => re.test(text));
    if (!intents.length && String(inquiry.university || '').trim()) type = 'university';
    if (intents.length === 1) type = intents[0][0];
  }
  const amount = String(inquiry.givingRange || '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*(k)?/i);
  const big = amount && Number(amount[1]) * (amount[2] ? 1000 : 1) >= 10000;
  const value = spam ? 'low' : big || type === 'funder' ? 'high' : ['university', 'business', 'donor'].includes(type) ? 'medium' : 'low';
  return {
    type,
    pillarId: pillar,
    value,
    spam,
    reason: spam ? 'Promotional language and unsolicited-topic indicators; staff review required.' : matches.length > 1 ? 'Multiple possible pillars; staff review required.' : 'Classified by local keyword rules; staff review required.',
    source: 'rules',
  };
}

/**
 * Suggest type, pillar, likely value and spam flag for an inquiry.
 * `inquiry`: { type, message, organization, interests, givingRange, supportType }
 */
// Raw inquiry text is analyzed locally, never interpolated into an AI request.
function inquiryFacts(inquiry) {
  const rules = triageRules(inquiry);
  return { type: rules.type, pillarId: rules.pillarId, value: rules.value, spam: rules.spam };
}
function safeEntries(entries) {
  const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  return entries.filter(e => Number.isSafeInteger(e.id) && e.id > 0).map(e => ({
    id: e.id, employees: number(e.employees), hoursWorked: number(e.hoursWorked),
    peopleServed: number(e.peopleServed), entryType: e.entryType === 'people_served' ? 'people_served' : 'business_metrics',
  }));
}

async function triage(inquiry) {
  const rules = triageRules(inquiry);
  if (!(await available())) return rules;
  try {
    const reply = await ask(
      'You triage inquiries for Solomon Rise & Care Association (SRCA), a small charity in the Solomon Islands working on three pillars: 1 Education, 2 Basic human needs (clean water, shelter), 3 Job creation (small businesses). Use university for academic partnerships, student projects and university research proposals when the supplied category is university. Reply with JSON only.',
      `Classify these locally derived categories: ${JSON.stringify(inquiryFacts(inquiry))}. Return JSON with type, pillar (1,2,3 or null), value (low,medium,high), spam (boolean), reason. Do not invent personal details.`,
      { maxTokens: 300, json: true },
    );
    const out = firstJson(reply);
    if (!TYPES.includes(out.type) || ![null, 1, 2, 3].includes(out.pillar) || !['low', 'medium', 'high'].includes(out.value) || typeof out.spam !== 'boolean') throw new Error('Invalid classification schema');
    return {
      type: rules.type === 'university' ? 'university' : out.type,
      pillarId: [1, 2, 3].includes(Number(out.pillar)) ? Number(out.pillar) : null,
      value: ['low', 'medium', 'high'].includes(out.value) ? out.value : 'medium',
      spam: out.spam === true,
      reason: String(out.reason || '').slice(0, 300),
      source: provider(),
    };
  } catch (err) {
    console.warn('[ai] triage fell back to rules (provider unavailable or invalid response)');
    return rules;
  }
}

// ── Draft replies ───────────────────────────────────────────────────────────

const OPENERS = {
  donor: 'Thank you so much for your interest in supporting SRCA.',
  funder: 'Thank you for your interest in funding SRCA’s work.',
  university: 'Thank you for contacting SRCA about a university partnership or student project.',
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
      `Write a generic reply without names, contact details or a signature, using only these categories: ${JSON.stringify(inquiryFacts(inquiry))}. Ask staff to discuss specifics; do not invent inquiry details.`,
      { maxTokens: 500 },
    );
    return { subject: 'Re: your message to SRCA', body: body.replace(/^subject:.*\n+/i, '') + '\n\n' + staffName + '\nSolomon Rise & Care Association', source: provider() };
  } catch (err) {
    console.warn('[ai] draft reply fell back to rules (provider unavailable or invalid response)');
    return replyRules(contact, inquiry, staffName);
  }
}

// ── Newsletter drafts ───────────────────────────────────────────────────────
// Only numeric source records and safe identifiers are sent to the model.

function newsletterRules({ periodLabel, entries }) {
  const lines = safeEntries(entries).map(e => {
    const figures = e.entryType === 'people_served' ? [] : [
      (e.employees ?? 'not reported') + ' report workers',
      (e.hoursWorked ?? 'not reported') + ' hours worked',
    ];
    if (e.peopleServed != null) figures.push(e.peopleServed + ' service encounters');
    return '- Field report: ' + figures.join('; ') + ' [entry ' + e.id + ']';
  });
  return { title: 'SRCA update: ' + periodLabel, body: ['Dear friends,',
    'Approved field reporting for ' + periodLabel + '. Figures below describe separate reports, not unique beneficiaries or an aggregated total.',
    ...lines, 'Thank you for your support.', 'Solomon Rise & Care Association'].join('\n\n'), source: 'rules' };
}

async function newsletterDraft(input) {
  const entries = safeEntries(input.entries);
  if (!(await available())) return newsletterRules({ ...input, entries });
  try {
    const out = firstJson(await ask(
      'Select source records for an SRCA donor newsletter. Return only JSON {"entryIds":[integers]}. Use each supplied ID at most once. Do not generate prose or statistics.',
      JSON.stringify({ entries }), { maxTokens: 1200, json: true }));
    if (!Array.isArray(out.entryIds) || !out.entryIds.length || new Set(out.entryIds).size !== out.entryIds.length || out.entryIds.some(id => !entries.some(e => e.id === id))) throw new Error('Invalid source selection');
    // Ignore any model prose: every numeric statement is rendered from its cited record.
    const draft = newsletterRules({ ...input, entries: out.entryIds.map(id => entries.find(e => e.id === id)) });
    return { ...draft, source: provider() };
  } catch (err) {
    console.warn('[ai] newsletter draft fell back to the template');
    return newsletterRules({ ...input, entries });
  }
}

module.exports = { triage, triageRules, draftReply, newsletterDraft, newsletterRules, available, provider, PROVIDER_LABELS, MODEL };
