// Isolated evaluation: no database, application server, email, or production records.
// External mode is intentionally opt-in and requires separate human approval.
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

const live = process.argv.includes('--provider');
if (live && !process.argv.includes('--approved-external')) throw Error('Obtain explicit API approval, then pass --approved-external.');
const output = process.argv.find(arg => arg.startsWith('--output='))?.slice(9) || 'triage-evaluation-results.json';
const cases = JSON.parse(fs.readFileSync(new URL('../tests/fixtures/triage-evaluation.json', import.meta.url))).cases;
const source = fs.readFileSync(new URL('../srca-admin/lib/ai.js', import.meta.url), 'utf8');
const env = live ? Object.fromEntries(['GEMINI_API_KEY', 'GEMINI_MODEL', 'ANTHROPIC_API_KEY', 'AI_MODEL'].filter(k => process.env[k]).map(k => [k, process.env[k]])) : {};
if (live && !env.GEMINI_API_KEY && !env.ANTHROPIC_API_KEY) throw Error('Provide the approved provider credential through the process environment; never through command arguments or committed files.');
let attempts = 0;
const usage = [];
const box = { module: { exports: {} }, process: { env }, AbortController, setTimeout, clearTimeout,
  console: { warn: () => {} }, require: name => { if (name !== './settings') throw Error('Unexpected dependency'); return { get: async () => 'on' }; },
  fetch: async (url, options) => {
    if (!live || ++attempts > cases.length) throw Error('External call limit reached');
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !['generativelanguage.googleapis.com', 'api.anthropic.com'].includes(parsed.hostname)) throw Error('Unapproved provider destination');
    const response = await fetch(url, options);
    const json = await response.json();
    // Capture counts, not keys, headers, prompts, or raw error bodies.
    const values = json.usageMetadata || json.usage || {};
    usage.push({ status: response.status, counts: Object.fromEntries(Object.entries(values).filter(([, v]) => typeof v === 'number')) });
    return { ok: response.ok, status: response.status, json: async () => json };
  },
};
vm.runInNewContext(source, box);
const ai = box.module.exports;
const results = [];
for (const c of cases) {
  const actual = await ai.triage(c.input);
  results.push({ ...c, actual, mismatches: Object.keys(c.expected).filter(k => actual[k] !== c.expected[k]) });
  // Stop rather than spending the rest of the budget after a provider/configuration failure.
  if (live && actual.source === 'rules') break;
}
const summarize = rows => ({ total: rows.length, exact: rows.filter(r => !r.mismatches.length).length,
  fields: Object.fromEntries(['type', 'pillarId', 'value', 'spam'].map(k => [k, rows.filter(r => r.actual[k] === r.expected[k]).length])) });
const report = { at: new Date().toISOString(), mode: live ? 'approved-provider' : 'offline-rules', model: live ? ai.MODEL : null,
  sourceHash: createHash('sha256').update(source).digest('hex'), attempts, usage,
  fallback: summarize(results.filter(r => r.actual.source === 'rules')),
  provider: summarize(results.filter(r => r.actual.source !== 'rules')),
  groups: Object.fromEntries(['original', 'independent'].map(group => [group, summarize(results.filter(r => r.group === group))])), results };
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ mode: report.mode, attempts, fallback: report.fallback, provider: report.provider, groups: report.groups }, null, 2));
