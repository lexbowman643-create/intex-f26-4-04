import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

function isolatedAI(env = {}, fetch = () => { throw Error('Network prohibited'); }) {
  const box = { module: { exports: {} }, process: { env }, console: { warn() {} }, AbortController, setTimeout, clearTimeout, fetch,
    require: name => { assert.equal(name, './settings'); return { get: async () => 'on' }; } };
  vm.runInNewContext(fs.readFileSync(new URL('../srca-admin/lib/ai.js', import.meta.url), 'utf8'), box);
  return box.module.exports;
}

const edgeCases = JSON.parse(fs.readFileSync(new URL('./fixtures/ai-edge-cases.json', import.meta.url), 'utf8'));

test('independent triage edge cases preserve uncertainty and explicit selections', async () => {
  const ai = isolatedAI();
  for (const [name, type, message, pillarId, value, spam, givingRange = '', inferred] of edgeCases) {
    const result = await ai.triage({ type, message, givingRange });
    assert.deepEqual(JSON.parse(JSON.stringify({ type: result.type, pillarId: result.pillarId, value: result.value, spam: result.spam, source: result.source })),
      { type: inferred || (type === 'unexpected' ? 'other' : type), pillarId, value, spam, source: 'rules' }, name);
  }
});

test('provider schema failure is marked rules and only categorical facts leave the process', async () => {
  let sent;
  const ai = isolatedAI({ GEMINI_API_KEY: 'fictional-test-key' }, async (url, request) => {
    sent = request.body;
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"type":"donor","pillar":2,"value":"medium","spam":"false"}' }] } }] }) };
  });
  const result = await ai.triage({ type: 'donor', message: 'Private fictional name Example Person wants to help water access.' });
  assert.equal(result.source, 'rules');
  assert.doesNotMatch(sent, /Example Person|fictional-test-key/);
});

test('valid mocked provider responses retain provider attribution (not a live quality test)', async () => {
  const ai = isolatedAI({ GEMINI_API_KEY: 'fictional-test-key' }, async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"type":"donor","pillar":2,"value":"medium","spam":false,"reason":"Categorical review"}' }] } }] }) }));
  assert.equal((await ai.triage({ type: 'donor', message: 'Support water access.' })).source, 'gemini');
});

test('university proposals are recognized in fallback and retain their category in AI triage', async () => {
  const local = isolatedAI();
  for (const inquiry of [
    { type: 'other', message: 'Our capstone team proposes an offline water-point map.' },
    { type: 'other', message: 'Can we arrange a faculty-led research project together?' },
    { type: 'other', university: 'Pacific Studies Program', message: 'Could we schedule an introductory call?' },
    { type: 'university', message: 'We also plan to seek a grant.' },
  ]) assert.equal((await local.triage(inquiry)).type, 'university');
  assert.equal((await local.triage({ type: 'other', message: 'I attended university and would like to donate.' })).type, 'donor');
  assert.equal((await local.triage({ type: 'volunteer', message: 'I am part of a capstone team.' })).type, 'volunteer');

  let sent;
  const provider = isolatedAI({ GEMINI_API_KEY: 'fictional-test-key' }, async (_, request) => {
    sent = request.body;
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{
      text: '{"type":"other","pillar":2,"value":"medium","spam":false,"reason":"Categorical review"}',
    }] } }] }) };
  });
  const result = await provider.triage({ type: 'other', message: 'Our capstone team proposes an offline water-point map.' });
  assert.equal(result.source, 'gemini');
  assert.equal(result.type, 'university');
  assert.match(sent, /university/);
  assert.doesNotMatch(sent, /water-point map/);
});
