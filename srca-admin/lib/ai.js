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
//  - No beneficiary personal information and no photos are sent. Triage and
//    replies send only what the inquirer wrote about themselves (no email or
//    phone).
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
      const detail = await response.text().catch(() => '');
      throw new Error(`${provider()} API ${response.status} ${detail.slice(0, 200)}`);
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
      { maxTokens: 300, json: true },
    );
    const out = firstJson(reply);
    return {
      type: TYPES.includes(out.type) ? out.type : triageRules(inquiry).type,
      pillarId: [1, 2, 3].includes(Number(out.pillar)) ? Number(out.pillar) : null,
      value: ['low', 'medium', 'high'].includes(out.value) ? out.value : 'medium',
      spam: out.spam === true,
      reason: String(out.reason || '').slice(0, 300),
      source: provider(),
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
      { maxTokens: 500 },
    );
    return { subject: 'Re: your message to SRCA', body: body.replace(/^subject:.*\n+/i, ''), source: provider() };
  } catch (err) {
    console.warn(`[ai] draft reply fell back to rules: ${err.message}`);
    return replyRules(contact, inquiry, staffName);
  }
}

// ── Newsletter drafts ───────────────────────────────────────────────────────
// Input is already-public material only: approved business reports (business
// name, date, employee count, hours) and published stories. No staff or
// beneficiary names, contacts or photos.

function newsletterRules({ periodLabel, entries, stories }) {
  const hours = entries.reduce((sum, e) => sum + (Number(e.hoursWorked) || 0), 0);
  const lines = entries.map(e => `- ${e.businessName}: ${e.employees ?? 'some'} ${Number(e.employees) === 1 ? 'person' : 'people'} working, ${Number(e.hoursWorked || 0).toLocaleString('en-US')} hours [entry ${e.id}]`);
  const storyLines = stories.map(st => `- ${st.title}${st.summary ? `: ${st.summary}` : ''}`);
  return {
    title: `SRCA update: ${periodLabel}`,
    body: [
      'Dear friends,',
      `Here is what happened across SRCA's work in the Solomon Islands in ${periodLabel}.`,
      entries.length ? `Local businesses reported ${hours.toLocaleString('en-US')} hours of paid work:\n${lines.join('\n')}` : '',
      storyLines.length ? `New stories on our website:\n${storyLines.join('\n')}` : '',
      'Thank you for standing with these families and businesses. Every gift and every hour of support helps opportunity reach the people who are ready for it.',
      'With gratitude,\nSolomon Rise & Care Association',
    ].filter(Boolean).join('\n\n'),
    source: 'rules',
  };
}

async function newsletterDraft(input) {
  if (!(await available())) return newsletterRules(input);
  const facts = input.entries.map(e => `[entry ${e.id}] ${e.businessName} (${e.pillar || 'job creation'}), report dated ${e.entryDate}: ${e.employees ?? 'unknown'} employees, ${e.hoursWorked ?? 'unknown'} hours worked${e.note ? `. Note: ${String(e.note).slice(0, 300)}` : ''}`).join('\n');
  const stories = input.stories.map(st => `- "${st.title}"${st.summary ? `: ${st.summary}` : ''}\n  ${String(st.body || '').replace(/\s+/g, ' ').slice(0, 600)}`).join('\n');
  try {
    const text = await ask(
      'You write the email newsletter for Solomon Rise & Care Association (SRCA), a small charity in the Solomon Islands working on education, clean water and shelter, and job creation through small businesses. Readers are donors and supporters. Warm, specific, hopeful, never exaggerated. Use ONLY the facts given. After every sentence that uses a number or a fact from a report, cite it exactly like [entry 12]. Never invent numbers, names, quotes or outcomes. Plain text, short paragraphs, 200 to 350 words, ending with a thank-you signed "Solomon Rise & Care Association". Reply as JSON: {"title": "...", "body": "..."}.',
      `Period: ${input.periodLabel}\n\nApproved field reports:\n${facts || '(none)'}\n\nStories published on the website:\n${stories || '(none)'}`,
      { maxTokens: 1200, json: true },
    );
    const out = firstJson(text);
    const title = String(out.title || '').trim().slice(0, 160);
    const body = String(out.body || '').trim();
    if (!title || body.length < 80) throw new Error('Draft too short');
    return { title, body, source: provider() };
  } catch (err) {
    console.warn(`[ai] newsletter draft fell back to the template: ${err.message}`);
    return newsletterRules(input);
  }
}

module.exports = { triage, triageRules, draftReply, newsletterDraft, newsletterRules, available, provider, PROVIDER_LABELS, MODEL };
