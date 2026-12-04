import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, node, grant, draft } from '../examples/scenario.mjs';
import { hash } from '../rights/values.mjs';
import { inspectState } from '../audit/invariants.mjs';
import { setup } from './setup.mjs';

// 修订稿：同语种新节点，复用同一原始来源，因此授权与独立来源沿用原约定。
function revised(tick, predecessor, options = {}) {
  return {
    kind: 'propose-revision', predecessor: predecessor.id,
    purpose: 'comparison', recipients: ['east', 'west'],
    starts: at(tick + 1), ends: at(29),
    replacement: [{ from: 'aligned', to: 'aligned-v2' }],
    revisionNote: '修订法语译文措辞', note: '换版办理', ...options,
  };
}

function revisionWorld(f) {
  f.ingest();
  f.authorize();
  f.write('aligned-v2', 'curator', 5,
    node('alignment-v2', 'zh', ['source-fr', 'source-zh'], { name: '合成片段 修订' }));
  const original = f.basic();
  return original;
}

test('authorized revision replaces only the named language and keeps the original packet digest', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const original = revisionWorld(f);
  const oldCopy = f.collect(original, 'east', 11);
  const oldPacket = f.read('packet', { release: original.id }, 11, 'east');
  const proposal = f.write('revision', 'curator', 12, revised(12, original));
  assert.equal(proposal.supersedes, original.id);
  assert.equal(proposal.replaced, 1);
  assert.throws(() => f.write('again', 'curator', 12, revised(12, original)), { code: 'revision_pending' });
  // 审核员可分别核对原清单凭据与实际修订凭据，原包摘要不变。
  const evidence = f.read('revision-evidence', { release: proposal.id }, 12);
  assert.equal(evidence.predecessor.seal, original.seal);
  assert.notEqual(evidence.revision.seal, original.seal);
  assert.deepEqual(evidence.revision.replacement, [{ from: 'aligned', to: 'aligned-v2' }]);
  assert.throws(() => f.write('bad-seal', 'reviewer', 13, {
    kind: 'approve-revision', release: proposal.id, seal: 'f'.repeat(64),
    decision: 'approve', note: '摘要不符',
  }), { code: 'review_seal' });
  assert.throws(() => f.write('self', 'curator', 13, {
    kind: 'approve-revision', release: proposal.id, seal: proposal.seal,
    decision: 'approve', note: '需独立审核',
  }), { code: 'independent_review' });
  f.write('review-rev', 'reviewer', 13, {
    kind: 'approve-revision', release: proposal.id, seal: proposal.seal,
    decision: 'approve', note: '核对语种对应与授权依据',
  });
  f.write('publish-rev', 'curator', 13, { kind: 'publish-revision', release: proposal.id });
  // 原包摘要保持不变，历史凭据仍可核验。
  const stillOld = f.read('packet', { release: original.id }, 13, 'east');
  assert.equal(stillOld.digest, oldPacket.digest);
  assert.equal(oldCopy.digest, oldPacket.digest);
  const successor = f.db.state().releases[proposal.id];
  assert.equal(successor.supersedes, original.id);
  assert.equal(f.db.state().releases[original.id].supersededBy, proposal.id);
});

test('recipients who never collected receive only the current edition; old collectors transition then switch', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const original = revisionWorld(f);
  const oldCopy = f.collect(original, 'east', 11);
  const proposal = f.write('revision', 'curator', 12, revised(12, original));
  f.write('review-rev', 'reviewer', 13, {
    kind: 'approve-revision', release: proposal.id, seal: proposal.seal,
    decision: 'approve', note: '批准换版',
  });
  f.write('publish-rev', 'curator', 13, { kind: 'publish-revision', release: proposal.id });
  // 未领用旧版的 west 只能取得当时有效的后继版。
  assert.throws(() => f.collect(original, 'west', 14), { code: 'superseded_release' });
  const westNew = f.collect(proposal, 'west', 14);
  // east 已领用旧版：换版窗口内老版仍可取用，直到确认切换。
  const duringTransition = f.read('packet', { release: original.id }, 14, 'east');
  assert.equal(duringTransition.digest, oldCopy.digest);
  const eastNew = f.collect(proposal, 'east', 14);
  f.write('west-confirm', 'west', 15, {
    kind: 'confirm-collection', release: proposal.id, digest: westNew.digest,
    observed: at(15), reference: 'west-collection-proof',
  });
  f.write('east-collection-proof', 'east', 15, {
    kind: 'confirm-collection', release: proposal.id, digest: eastNew.digest,
    observed: at(15), reference: 'east-collection-proof',
  });
  // west 没有旧版，无需也不能办理切换。
  assert.throws(() => f.write('west-switch', 'west', 16, {
    kind: 'confirm-switch', release: proposal.id, digest: westNew.digest,
    observed: at(16), reference: 'west-switch-proof',
  }), { code: 'switch_without_old' });
  // 切换证据早于换版领取时点的，不接受。
  assert.throws(() => f.write('east-early', 'east', 16, {
    kind: 'confirm-switch', release: proposal.id, digest: eastNew.digest,
    observed: at(13), reference: 'east-switch-proof',
  }), { code: 'switch_time' });
  f.write('east-switch', 'east', 16, {
    kind: 'confirm-switch', release: proposal.id, digest: eastNew.digest,
    observed: at(16), reference: 'east-switch-proof',
  });
  // 复核完成前不算正式切换。
  let matrix = f.read('revision-matrix', { release: proposal.id }, 16);
  assert.deepEqual(matrix.counts, { awaiting_review: 1, revised_collected: 1 });
  assert.equal(matrix.items.find((row) => row.id === 'east').retired.cause, 'switch');
  assert.throws(() => f.read('packet', { release: original.id }, 16, 'east'), { code: 'switched_release' });
  f.write('east-switch-review', 'reviewer', 17, {
    kind: 'review-switch', release: proposal.id, recipient: 'east',
    reference: 'east-switch-proof', note: '确认停用旧内容', decision: 'accept',
  });
  matrix = f.read('revision-matrix', { release: proposal.id }, 17);
  assert.deepEqual(matrix.counts, { switched: 1, revised_collected: 1 });
  const inbox = f.read('revision-inbox', { collection: 'readings' }, 17, 'east');
  assert.equal(inbox.total, 0);
  // west 只领取并确认了新内容，没有旧版可切换，不产生切换待办。
  const westInbox = f.read('revision-inbox', { collection: 'readings' }, 17, 'west');
  assert.equal(westInbox.total, 0);
  assert.equal(inspectState(f.db.state(), 'audit').status, 'consistent');
});

test('scope and rights basis beyond the original agreement are refused and routed to a fresh release', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const original = revisionWorld(f);
  f.write('french-only', 'curator', 11, node('french-only', 'fr', ['source-fr'], { form: 'summary' }));
  assert.throws(() => f.write('purpose-change', 'curator', 12,
    revised(12, original, { purpose: 'teaching' })), { code: 'revision_scope' });
  assert.throws(() => f.write('recipient-change', 'curator', 12,
    revised(12, original, { recipients: ['east'] })), { code: 'revision_scope' });
  assert.throws(() => f.write('window-change', 'curator', 12,
    revised(12, original, { ends: at(40) })), { code: 'revision_scope' });
  assert.throws(() => f.write('unknown-item', 'curator', 12,
    revised(12, original, { replacement: [{ from: 'source-zh', to: 'aligned-v2' }] })),
    { code: 'revision_scope' });
  assert.throws(() => f.write('language-mismatch', 'curator', 12, {
    kind: 'propose-revision', predecessor: original.id, purpose: 'comparison',
    recipients: ['east', 'west'], starts: at(13), ends: at(29),
    replacement: [{ from: 'aligned', to: 'french-only' }],
    revisionNote: '语种不对应', note: 'x',
  }), { code: 'revision_language' });
  // 修订资料在隔离或授权缺失时不能固定换版范围。
  f.write('quarantine', 'steward', 12, { kind: 'hold', node: 'aligned-v2', reason: '修订稿待查' });
  assert.throws(() => f.write('held-revision', 'curator', 12, revised(12, original)),
    { code: 'release_not_eligible' });
  // 同样的修订内容仍可走完整的新发布审核流程。
  f.write('clear', 'reviewer', 13, {
    kind: 'recover-node', node: 'aligned-v2', evidence: '3'.repeat(64), reason: '复核解除',
  });
  const fresh = f.propose('fresh-release', 14, {
    items: ['aligned-v2'], languages: ['zh', 'fr'], starts: at(15), ends: at(25),
  });
  assert.equal(fresh.status, 'proposed');
});

test('a successor blocked by an independent source restriction is judged on its own eligibility', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const original = revisionWorld(f);
  f.collect(original, 'east', 11);
  // 修订稿依赖一条额外的独立来源，需单独授权；未授权前换版不能固定。
  f.write('extra-source', 'curator', 11, node('extra', 'fr', []));
  f.write('aligned-v3', 'curator', 11,
    node('alignment-v3', 'zh', ['source-fr', 'source-zh', 'extra-source']));
  assert.throws(() => f.write('blocked-revision', 'curator', 12, {
    kind: 'propose-revision', predecessor: original.id, purpose: 'comparison',
    recipients: ['east', 'west'], starts: at(13), ends: at(29),
    replacement: [{ from: 'aligned', to: 'aligned-v3' }],
    revisionNote: '新增独立来源', note: 'x',
  }), { code: 'release_not_eligible' });
  // 补齐该来源自身的授权后，新版才能独立交付。
  f.write('extra-right', 'steward', 13, grant('extra-source', { starts: at(13), ends: at(90) }));
  const proposal = f.write('revision', 'curator', 14, {
    kind: 'propose-revision', predecessor: original.id, purpose: 'comparison',
    recipients: ['east', 'west'], starts: at(15), ends: at(29),
    replacement: [{ from: 'aligned', to: 'aligned-v3' }],
    revisionNote: '新增独立来源', note: 'x',
  });
  assert.equal(proposal.status, 'proposed');
});

test('an independent safety stop of the old source ends transition use without blocking the successor', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const original = revisionWorld(f);
  const oldCopy = f.collect(original, 'east', 11);
  // 修订稿改用一条独立的替代来源，使其能独立于旧版的安全变更交付。
  f.write('safe-source', 'curator', 11, node('safe-source', 'fr', []));
  f.write('aligned-safe', 'curator', 11,
    node('alignment-safe', 'zh', ['source-zh', 'safe-source']));
  f.write('safe-right', 'steward', 12, grant('safe-source', { starts: at(12), ends: at(90) }));
  const proposal = f.write('revision', 'curator', 12, {
    kind: 'propose-revision', predecessor: original.id, purpose: 'comparison',
    recipients: ['east', 'west'], starts: at(13), ends: at(29),
    replacement: [{ from: 'aligned', to: 'aligned-safe' }],
    revisionNote: '替换受隔离来源', note: 'x',
  });
  f.write('review-rev', 'reviewer', 13, {
    kind: 'approve-revision', release: proposal.id, seal: proposal.seal,
    decision: 'approve', note: '批准',
  });
  f.write('publish-rev', 'curator', 13, { kind: 'publish-revision', release: proposal.id });
  // 过渡期内旧版依赖来源被独立隔离：老发布单立即停用，不能再以过渡为由取用。
  const withdrawn = f.write('isolate', 'steward', 14, {
    kind: 'hold', node: 'source-fr', reason: '上游来源隔离',
  });
  assert.deepEqual(withdrawn.stopped, [original.id]);
  assert.throws(() => f.read('packet', { release: original.id }, 14, 'east'), { code: 'no_current_access' });
  // 后继版固定时来源仍可用，独立判断后照常交付。
  const newCopy = f.collect(proposal, 'east', 15);
  assert.notEqual(newCopy.digest, oldCopy.digest);
  f.write('switch', 'east', 16, {
    kind: 'confirm-switch', release: proposal.id, digest: newCopy.digest,
    observed: at(16), reference: 'east-switch-proof',
  });
  const matrix = f.read('revision-matrix', { release: proposal.id }, 16);
  const row = matrix.items.find((entry) => entry.id === 'east');
  assert.equal(row.independentStop.cause, 'lineage');
  assert.equal(row.retired.cause, 'switch');
  // 旧发布单的停用通知仍走原独立处置流程。
  const notices = f.read('notice-inbox', { collection: 'readings' }, 16, 'east');
  assert.equal(notices.items[0].cause, 'lineage');
  assert.equal(inspectState(f.db.state(), 'audit').status, 'consistent');
});

test('switch rejection keeps the retirement record and a new proof completes the switch in order', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const original = revisionWorld(f);
  f.collect(original, 'east', 11);
  const proposal = f.write('revision', 'curator', 12, revised(12, original));
  f.write('review-rev', 'reviewer', 13, {
    kind: 'approve-revision', release: proposal.id, seal: proposal.seal,
    decision: 'approve', note: '批准',
  });
  f.write('publish-rev', 'curator', 13, { kind: 'publish-revision', release: proposal.id });
  const newCopy = f.collect(proposal, 'east', 14);
  f.write('switch-one', 'east', 15, {
    kind: 'confirm-switch', release: proposal.id, digest: newCopy.digest,
    observed: at(15), reference: 'switch-proof-one',
  });
  f.write('reject-one', 'reviewer', 16, {
    kind: 'review-switch', release: proposal.id, recipient: 'east',
    reference: 'switch-proof-one', note: '证据不足', decision: 'reject',
  });
  const matrix = f.read('revision-matrix', { release: proposal.id }, 16);
  assert.equal(matrix.items[0].status, 'needs_evidence');
  assert.throws(() => f.write('same-proof', 'east', 17, {
    kind: 'resubmit-switch', release: proposal.id, digest: newCopy.digest,
    observed: at(17), reference: 'switch-proof-one',
  }), { code: 'switch_amendment' });
  assert.throws(() => f.write('early-proof', 'east', 17, {
    kind: 'resubmit-switch', release: proposal.id, digest: newCopy.digest,
    observed: at(15), reference: 'switch-proof-two',
  }), { code: 'switch_amendment_time' });
  f.write('switch-two', 'east', 17, {
    kind: 'resubmit-switch', release: proposal.id, digest: newCopy.digest,
    observed: at(17), reference: 'switch-proof-two',
  });
  f.write('accept-two', 'reviewer', 18, {
    kind: 'review-switch', release: proposal.id, recipient: 'east',
    reference: 'switch-proof-two', note: '接受新凭据', decision: 'accept',
  });
  const delivery = f.db.state().releases[proposal.id].deliveries.east.switch;
  assert.deepEqual(delivery.history.map((entry) => entry.reference), ['switch-proof-one']);
  assert.equal(delivery.reference, 'switch-proof-two');
  assert.equal(inspectState(f.db.state(), 'audit').status, 'consistent');
});

test('denied and withdrawn revisions release the predecessor for another replacement attempt', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const original = revisionWorld(f);
  const first = f.write('rev-one', 'curator', 12, revised(12, original));
  f.write('deny-one', 'reviewer', 13, {
    kind: 'approve-revision', release: first.id, seal: first.seal,
    decision: 'deny', note: '退回修订',
  });
  assert.equal(f.db.state().releases[original.id].supersededBy, undefined);
  const second = f.write('rev-two', 'curator', 14, revised(14, original, { starts: at(15) }));
  f.write('approve-two', 'reviewer', 15, {
    kind: 'approve-revision', release: second.id, seal: second.seal,
    decision: 'approve', note: '批准',
  });
  f.write('publish-two', 'curator', 15, { kind: 'publish-revision', release: second.id });
  assert.equal(f.db.state().releases[original.id].supersededBy, second.id);
  const detail = f.read('detail', { release: original.id }, 15);
  assert.equal(detail.supersededBy, second.id);
  const compare = f.read('compare-releases', { earlier: original.id, later: second.id }, 15);
  assert.deepEqual(compare.items.map((row) => row.state), ['removed', 'added']);
  assert.equal(inspectState(f.db.state(), 'audit').status, 'consistent');
});

test('no transition access survives the original license end even without an accepted switch', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.ingest();
  f.authorize();
  f.write('aligned-v2', 'curator', 5,
    node('alignment-v2', 'zh', ['source-fr', 'source-zh']));
  const original = f.propose('edition', 6, draft());
  f.approve(original, 7);
  f.publish(original, 10);
  f.collect(original, 'east', 11);
  const proposal = f.write('revision', 'curator', 12, {
    kind: 'propose-revision', predecessor: original.id, purpose: 'comparison',
    recipients: ['east', 'west'], starts: at(13), ends: at(29),
    replacement: [{ from: 'aligned', to: 'aligned-v2' }],
    revisionNote: '措辞修订', note: 'x',
  });
  f.write('approve', 'reviewer', 13, {
    kind: 'approve-revision', release: proposal.id, seal: proposal.seal,
    decision: 'approve', note: '批准',
  });
  f.write('publish', 'curator', 13, { kind: 'publish-revision', release: proposal.id });
  // east 一直不接受换版；原许可终点到达后，老版不得再以过渡为由取用。
  assert.throws(() => f.read('packet', { release: original.id }, 30, 'east'),
    { code: 'no_current_access' });
  // 后继版仍在自身窗口内，可继续领取并切换。
  const copy = f.collect(proposal, 'east', 20);
  assert.equal(copy.status, 'collected');
  f.write('late-switch', 'east', 21, {
    kind: 'confirm-switch', release: proposal.id, digest: copy.digest,
    observed: at(21), reference: 'late-switch-proof',
  });
  const matrix = f.read('revision-matrix', { release: proposal.id }, 21);
  assert.equal(matrix.items.find((row) => row.id === 'east').independentStop, null);
  assert.equal(matrix.items.find((row) => row.id === 'east').retired.cause, 'switch');
});

test('revision flow is available end to end through the CLI acceptance path', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const original = revisionWorld(f);
  f.collect(original, 'east', 11);
  const proposal = f.write('revision', 'curator', 12, revised(12, original));
  f.write('approve', 'reviewer', 13, {
    kind: 'approve-revision', release: proposal.id, seal: proposal.seal,
    decision: 'approve', note: '批准',
  });
  f.write('publish', 'curator', 13, { kind: 'publish-revision', release: proposal.id });
  const copy = f.collect(proposal, 'east', 14);
  f.write('switch', 'east', 15, {
    kind: 'confirm-switch', release: proposal.id, digest: copy.digest,
    observed: at(15), reference: 'cli-switch-proof',
  });
  f.write('review', 'reviewer', 16, {
    kind: 'review-switch', release: proposal.id, recipient: 'east',
    reference: 'cli-switch-proof', note: '完成', decision: 'accept',
  });
  const audit = f.db.audit('audit');
  assert.equal(audit.status, 'verified');
  const rebuilt = f.db.audit('audit', true);
  assert.equal(rebuilt.head, audit.head);
});

test('unaffected content keeps its original authorization and normal delivery semantics', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  // 多条目发布：只换其中一项，其余内容沿用原授权。
  f.ingest();
  f.authorize();
  f.write('aligned-v2', 'curator', 5,
    node('alignment-v2', 'zh', ['source-fr', 'source-zh']));
  const original = f.propose('multi', 6, { items: ['aligned', 'source-zh'], languages: ['fr', 'zh'] });
  f.approve(original, 7);
  f.publish(original, 10);
  f.collect(original, 'east', 11);
  const proposal = f.write('revision', 'curator', 12, {
    kind: 'propose-revision', predecessor: original.id, purpose: 'comparison',
    recipients: ['east', 'west'], starts: at(13), ends: at(29),
    replacement: [{ from: 'aligned', to: 'aligned-v2' }],
    revisionNote: '仅修订派生译文', note: 'x',
  });
  const evidence = f.read('revision-evidence', { release: proposal.id }, 12);
  assert.deepEqual(evidence.predecessor.items, ['aligned', 'source-zh']);
  assert.deepEqual(evidence.revision.items, ['aligned-v2', 'source-zh']);
  f.write('approve', 'reviewer', 13, {
    kind: 'approve-revision', release: proposal.id, seal: proposal.seal,
    decision: 'approve', note: '批准',
  });
  f.write('publish', 'curator', 13, { kind: 'publish-revision', release: proposal.id });
  const nextPacket = f.collect(proposal, 'east', 14);
  const packetView = f.read('packet', { release: proposal.id }, 14, 'east');
  assert.equal(packetView.digest, nextPacket.digest);
  assert.deepEqual(packetView.items.map((entry) => entry.id).sort(), ['aligned-v2', 'source-zh']);
  assert.equal(hash(packetView.items), hash(JSON.parse(JSON.stringify(packetView.items))));
});
