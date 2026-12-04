import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, draft, grant, node, registry } from '../examples/scenario.mjs';
import { loadRegistry } from '../rights/registry.mjs';
import { setup } from './setup.mjs';

test('registry checks independent review and collection scope before initialization', () => {
  const good = registry();
  assert.equal(loadRegistry(good).collections.readings.minimumSources, 1);
  const noReview = registry();
  noReview.people = noReview.people.filter(({ id }) => id !== 'reviewer');
  assert.throws(() => loadRegistry(noReview), { code: 'independence' });
  const broken = registry();
  broken.people[0].collections = ['no-collection'];
  assert.throws(() => loadRegistry(broken), { code: 'unknown_collection' });
  const noRecipient = registry();
  noRecipient.people = noRecipient.people.filter(({ id }) => id !== 'west');
  assert.throws(() => loadRegistry(noRecipient), { code: 'role_unfilled' });
});

test('lineage enforces type, source scope and absence of dangling claims', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  assert.throws(() => f.write('missing', 'curator', 1, node('bad', 'zh', ['unregistered'])), { code: 'unknown_node' });
  f.write('source-zh', 'curator', 1, node('zh', 'zh'));
  assert.throws(() => f.write('duplicate', 'curator', 1, node('zh', 'zh')), { code: 'duplicate_content' });
  assert.throws(() => f.write('bad-transcript', 'curator', 2,
    node('other', 'fr', ['source-zh'], { form: 'transcript' })), { code: 'language_scope' });
  f.write('another', 'curator', 2, node('another', 'zh'));
  assert.throws(() => f.write('same-language', 'curator', 3, node('wrong', 'zh', ['source-zh', 'another'])),
    { code: 'alignment_languages' });
  f.write('other', 'curator', 3, node('fr-other', 'fr', [], { collection: 'retellings' }));
  assert.throws(() => f.write('cross-group', 'curator', 4, node('bad', 'fr', ['source-zh', 'other'])),
    { code: 'parent_scope' });
  assert.equal(f.db.audit('audit').position, 4);
});

test('shared ancestors count once toward the language diversity guarantee', (t) => {
  const f = setup(':memory:', (raw) => { raw.collections[0].minimumSources = 2; });
  t.after(() => f.db.close());
  f.ingest();
  f.write('translation', 'curator', 3, node('derived', 'zh', ['source-zh'], { form: 'summary' }));
  f.authorize();
  const { kind, note, ...query } = draft({ items: ['aligned', 'translation'] });
  const preview = f.read('coverage', query, 5, 'curator');
  assert.deepEqual(preview.coverage, { fr: 1, zh: 1 });
  assert.deepEqual(preview.missingLanguages, ['fr', 'zh']);
  assert.equal(preview.independentSources, 2);
  const report = f.read('language-coverage', { node: 'aligned' }, 5);
  assert.equal(report.independentTotal, 2);
  assert.equal(report.languages.find((row) => row.language === 'zh').independentlyTraced, 2);
  assert.throws(() => f.propose('insufficient', 6, { items: ['aligned', 'translation'] }),
    { code: 'release_not_eligible' });
  assert.equal(f.read('releases', { collection: 'readings' }, 6).total, 0);
});

test('future coverage does not combine non-overlapping grants across different sources', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.ingest();
  f.write('zh', 'steward', 4, grant('source-zh', { starts: at(7), ends: at(13) }));
  f.write('fr', 'steward', 4, grant('source-fr', { starts: at(14), ends: at(30) }));
  const request = { node: 'aligned', purpose: 'comparison', recipients: ['east'], from: at(6) };
  const disjoint = f.read('next-window', request, 5, 'curator');
  assert.equal(disjoint.recipients[0].first, null);
  assert.deepEqual(disjoint.recipients[0].missingSources, []);
  f.write('later-zh', 'steward', 5, grant('source-zh', { starts: at(12), ends: at(18) }));
  const overlap = f.read('next-window', request, 6, 'curator');
  assert.deepEqual(overlap.recipients[0].first, { start: Date.parse(at(14)), end: Date.parse(at(18)) });
  assert.equal(f.db.audit('audit').position, 7);
});

test('original-only, expiry, recipient and purpose constraints remain distinct', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.ingest();
  f.write('zh-right', 'steward', 4, grant('source-zh', { derivatives: false }));
  f.write('fr-right', 'steward', 4, grant('source-fr', { recipients: ['east'] }));
  const { kind, note, ...proposal } = draft();
  const preview = f.read('coverage', proposal, 6, 'curator');
  assert.deepEqual(preview.missing.map(({ source, recipient }) => [source, recipient]),
    [['source-fr', 'west'], ['source-zh', 'east'], ['source-zh', 'west']]);
  const full = f.read('coverage', { ...proposal, purpose: 'teaching' }, 6, 'curator');
  assert.equal(full.missing.length, 4);
  assert.throws(() => f.propose('aligned-packet', 6), { code: 'release_not_eligible' });
  const approved = f.propose('source-packet', 6, { items: ['source-zh'], languages: ['zh'] });
  assert.equal(approved.sources, 1);
  assert.throws(() => f.propose('too-long', 6, { ends: at(120), items: ['source-zh'], languages: ['zh'] }),
    { code: 'release_not_eligible' });
});

test('successful recovery clears only the matching hold and does not revive the withdrawn release', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const first = f.basic();
  const hold = (node) => ({ kind: 'hold', node, reason: '范围受到质疑' });
  f.write('parent-hold', 'steward', 11, hold('source-fr'));
  f.write('child-hold', 'steward', 11, hold('aligned'));
  const recover = (node, evidence) => ({ kind: 'recover-node', node, evidence, reason: '独立复核' });
  assert.throws(() => f.write('child-first', 'reviewer', 12, recover('aligned', '1'.repeat(64))),
    { code: 'ancestor_held' });
  f.write('parent-clear', 'reviewer', 12, recover('source-fr', '1'.repeat(64)));
  assert.throws(() => f.write('child-same-proof', 'reviewer', 13, recover('aligned', '1'.repeat(64))),
    { code: 'proof_reused' });
  f.write('child-clear', 'reviewer', 13, recover('aligned', '2'.repeat(64)));
  const history = f.read('hold-history', { node: 'aligned' }, 13);
  assert.equal(history.total, 1);
  assert.equal(history.items[0].recovered.evidence, '2'.repeat(64));
  assert.equal(f.read('detail', { release: first.id }, 13).status, 'withdrawn');
  const replacement = f.propose('replacement', 14, { starts: at(15) });
  assert.equal(replacement.status, 'proposed');
});
