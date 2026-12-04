import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, grant } from '../examples/scenario.mjs';
import { hash } from '../rights/values.mjs';
import { inspectState } from '../audit/invariants.mjs';
import { setup } from './setup.mjs';

const withdraw = (grant) => ({ kind: 'withdraw-grant', grant, reason: '停止继续使用' });
const collection = { collection: 'readings' };
const proposal = (release) => ({ release: release.id });

test('only the independent bound review may publish during its approved interval', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.ingest();
  f.authorize();
  const release = f.propose();
  assert.throws(() => f.publish(release, 6), { code: 'publish_not_ready' });
  assert.throws(() => f.approve(release, 7, 'curator'), { code: 'independent_review' });
  assert.throws(() => f.approve(release, 7, 'reviewer', { seal: 'f'.repeat(64) }), { code: 'review_seal' });
  f.approve(release, 7);
  assert.throws(() => f.publish(release, 9), { code: 'release_not_started' });
  f.publish(release);
  assert.throws(() => f.read('packet', proposal(release), 10, 'east'), { code: 'not_collected' });
  assert.throws(() => f.collect(release, 'local-audit', 10), { code: 'actor_scope' });
  const issued = f.collect(release);
  const contents = f.read('packet', proposal(release), 11, 'east');
  assert.equal(contents.digest, issued.digest);
  assert.deepEqual(Object.keys(contents.items[0]).sort(), ['content', 'form', 'id', 'language']);
  assert.equal(contents.items[0].id, 'aligned');
  assert.throws(() => f.read('packet', proposal(release), 30, 'east'), { code: 'no_current_access' });
  assert.equal(f.check(contents, 30).issued, true);
  assert.equal(f.check(contents, 30).current, false);
});

test('frozen authorization selection stays withdrawn even when another grant is eligible', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const original = f.basic();
  f.collect(original);
  const olderPacket = f.read('packet', proposal(original), 11, 'east');
  f.write('alternative', 'steward', 12, grant('source-fr', { starts: at(12), ends: at(120) }));
  const preview = f.read('preview-stop', { kind: 'grant', id: 'fr-right' }, 12, 'steward');
  assert.equal(preview.totals.copies, 1);
  assert.equal(preview.totals.avoided, 1);
  assert.equal(f.read('detail', proposal(original), 12).status, 'published');
  f.write('stop', 'steward', 13, withdraw('fr-right'));
  const why = f.read('release-evidence', { ...proposal(original), recipient: 'east' }, 13);
  assert.equal(why.items.find((item) => item.id === 'source-fr').recipients[0].result, 'withdrawn');
  assert.equal(why.items.find((item) => item.id === 'source-zh').recipients[0].result, 'accepted');
  assert.throws(() => f.collect(original, 'west', 13), { code: 'no_current_access' });
  const other = f.propose('replacement', 14, { starts: at(15) });
  const impact = f.read('compare-releases', { earlier: original.id, later: other.id }, 14);
  assert.equal(impact.grantsChanged, 2);
  assert.equal(impact.items[0].state, 'shared');
  assert.equal(f.check(olderPacket, 14).current, false);
});

test('withdrawal touches only releases pinned to the named grant and notices only actual collectors', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.ingest();
  f.authorize();
  f.write('separate-purpose', 'steward', 4, grant('source-zh', { purpose: 'teaching' }));
  const comparison = f.propose('comparison');
  const teaching = f.propose('teaching', 6, { purpose: 'teaching', items: ['source-zh'], languages: ['zh'] });
  f.approve(comparison, 7);
  f.approve(teaching, 7);
  f.publish(comparison);
  f.publish(teaching);
  f.collect(comparison);
  f.collect(teaching, 'west', 11);
  const changed = f.write('stop', 'steward', 12, withdraw('fr-right'));
  assert.deepEqual(changed.stopped, ['comparison']);
  assert.equal(f.read('detail', proposal(teaching), 12).status, 'published');
  assert.deepEqual(f.read('pending-stops', collection, 12).items[0].outstanding, [{ id: 'east', status: 'waiting' }]);
  assert.equal(f.read('notice-inbox', collection, 12, 'east').total, 1);
  assert.equal(f.read('notice-inbox', collection, 12, 'west').total, 0);
  const matrix = f.read('receipt-matrix', proposal(comparison), 12);
  assert.deepEqual(matrix.counts, { stop_notice: 1, no_collection: 1 });
  assert.equal(f.read('influence', { kind: 'node', id: 'source-fr' }, 12).descendants, 1);
});

test('independent stop review handles rejection and a later real proof without losing the first response', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const edition = f.basic();
  const copy = f.collect(edition);
  f.write('withdraw', 'steward', 12, withdraw('fr-right'));
  const response = { kind: 'ack-stop', release: edition.id, digest: copy.digest,
    mode: 'sealed', reference: 'receipt-one', observed: at(13) };
  const approve = { kind: 'review-stop', release: edition.id, recipient: 'east',
    reference: 'receipt-one', note: '需要复取证', decision: 'reject' };
  assert.throws(() => f.write('wrong-scope', 'west', 13, response), { code: 'stop_proof' });
  assert.throws(() => f.write('prior-time', 'east', 13, { ...response, observed: at(11) }), { code: 'stop_time' });
  f.write('response', 'east', 13, response);
  f.write('rejected', 'reviewer', 14, approve);
  const outstanding = f.read('pending-stops', collection, 14);
  assert.equal(outstanding.items[0].outstanding[0].status, 'needs_evidence');
  const amended = { ...response, kind: 'resubmit-stop', reference: 'receipt-two', observed: at(15) };
  assert.throws(() => f.write('invalid', 'east', 15, { ...amended, observed: at(13) }),
    { code: 'stop_amendment_time' });
  f.write('amend', 'east', 15, amended);
  f.write('accepted', 'reviewer', 16, { ...approve, reference: 'receipt-two', decision: 'accept' });
  const history = f.read('resolution-history', { ...proposal(edition), recipient: 'east' }, 16, 'east');
  assert.deepEqual(history.history.map((row) => row.review.decision), ['reject', 'accept']);
  assert.equal(history.status, 'accepted');
  assert.equal(f.read('pending-stops', collection, 16).total, 0);
});

test('same-time amendments keep evidence order and never reuse a reference for the same copy', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const edition = f.basic();
  const east = f.collect(edition);
  const west = f.collect(edition, 'west');
  f.write('recall', 'steward', 12, withdraw('fr-right'));
  const response = { kind: 'ack-stop', release: edition.id, digest: east.digest, mode: 'sealed',
    reference: 'z-first', observed: at(13) };
  const review = { kind: 'review-stop', release: edition.id, recipient: 'east',
    reference: response.reference, note: '需再次核实', decision: 'reject' };
  f.write('first', 'east', 13, response);
  f.write('reject-first', 'reviewer', 13, review);
  const amendment = { ...response, kind: 'resubmit-stop', reference: 'a-second' };
  f.write('second', 'east', 13, amendment);
  f.write('reject-second', 'reviewer', 13, { ...review, reference: amendment.reference });
  assert.throws(() => f.write('repeat', 'east', 13, { ...amendment, reference: response.reference }),
    { code: 'stop_amendment' });
  assert.throws(() => f.write('invalid', 'east', 13, { ...amendment, reference: ' Z-first ' }),
    { code: 'bad_id' });
  f.write('west-first', 'west', 13, { ...response, digest: west.digest });
  const history = f.read('resolution-history', { ...proposal(edition), recipient: 'east' }, 13, 'east');
  assert.deepEqual(history.history.map((attempt) => attempt.reference), ['z-first', 'a-second']);
  assert.equal(history.status, 'rejected');
  const state = f.db.transact('read', () => f.db.state());
  assert.equal(inspectState(state, 'audit').status, 'consistent');
  const stop = state.releases[edition.id].deliveries.east.stop;
  stop.response.reference = stop.previous[0].reference;
  stop.response.observed = Date.parse(at(11));
  stop.previous[0].review = null;
  const audit = inspectState(state, 'audit');
  assert.deepEqual(audit.issues.map((issue) => issue.field).sort(),
    ['stop_reference', 'stop_review', 'stop_timeline']);
});

test('receipt of historical delivery may be recorded after withdrawal without enabling new access', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const batch = f.basic();
  const copy = f.collect(batch);
  f.write('stop', 'steward', 14, withdraw('zh-right'));
  const receipt = { kind: 'confirm-collection', release: batch.id, digest: copy.digest,
    observed: at(12), reference: 'proof-of-collection' };
  assert.throws(() => f.write('after-stop', 'east', 15, { ...receipt, observed: at(14) }), { code: 'collection_time' });
  const confirmation = f.write('correct', 'east', 15, receipt);
  assert.equal(confirmation.status, 'historical_confirmation');
  assert.throws(() => f.read('packet', proposal(batch), 15, 'east'), { code: 'no_current_access' });
  assert.equal(f.read('my-deliveries', collection, 15, 'east').items[0].delivery.verified.reference, 'proof-of-collection');
  assert.equal(f.read('receipt-matrix', proposal(batch), 15).items[0].status, 'stop_notice');
});

test('tampered packet with a new checksum still lacks an actual issued receipt', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const batch = f.basic();
  f.collect(batch);
  const packet = f.read('packet', proposal(batch), 11, 'east');
  const modified = structuredClone(packet);
  modified.items[0].content = '8'.repeat(64);
  assert.throws(() => f.check(modified, 11), { code: 'packet_hash' });
  const { digest, ...body } = modified;
  assert.equal(digest, packet.digest);
  assert.throws(() => f.check({ ...body, digest: hash(body) }, 11), { code: 'packet_origin' });
  assert.throws(() => f.check(packet, 11, 'west'), { code: 'actor_scope' });
  assert.equal(f.check(packet, 11, 'east').current, true);
});

test('expiry processing is scoped and audit metrics distinguish undelivered copies', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.ingest();
  f.authorize();
  const left = f.propose('left', 6, { ends: at(22) });
  const right = f.propose('right', 6, { ends: at(22) });
  const never = f.propose('unused', 6, { ends: at(22) });
  for (const release of [left, right, never]) {
    f.approve(release, 7);
  }
  for (const release of [left, right, never]) f.publish(release, 10);
  f.collect(left);
  f.collect(right, 'west', 11);
  assert.equal(f.read('releases', collection, 22).statusCounts.expired, 3);
  const first = f.write('expiry-one', 'steward', 22, {
    kind: 'process-expired', collection: 'readings', limit: 1, note: '处理到期领取物',
  });
  assert.equal(first.next, left.id);
  assert.deepEqual(first.started[0].recipients, ['east']);
  const second = f.write('expiry-two', 'steward', 22, {
    kind: 'process-expired', collection: 'readings', after: first.next, note: '继续处理',
  });
  assert.deepEqual(second.started, [{ release: right.id, recipients: ['west'] }]);
  assert.equal(second.next, null);
  assert.equal(f.read('detail', proposal(never), 22).status, 'expired');
});
