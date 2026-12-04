import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { at, draft, grant, node, registry, temp } from './scenario.mjs';

const cli = fileURLToPath(new URL('../bin/archive.mjs', import.meta.url));

temp((folder) => {
  const ledger = join(folder, 'case.sqlite');
  function cliCall(command, actor, args, value, status = 0) {
    const result = spawnSync(process.execPath, [cli, ledger, command, actor, ...args],
      { encoding: 'utf8', input: value === undefined ? undefined : JSON.stringify(value) });
    assert.equal(result.status, status, result.stderr);
    return JSON.parse(status ? result.stderr.split('\n').find((line) => line.startsWith('{')) : result.stdout);
  }
  const submit = (request, actor, minute, material, status = 0) => {
    const response = cliCall('submit', actor, [at(minute), request, '-'], material, status);
    return status ? response : response.answer;
  };
  const query = (actor, minute, view, args, status = 0) =>
    cliCall('query', actor, [at(minute), '-'], { view, args }, status);
  cliCall('init', 'audit', [at(0), 'initialize', '-'], registry());
  submit('source-zh', 'curator', 1, node('zh', 'zh'));
  submit('source-fr', 'curator', 2, node('fr', 'fr'));
  submit('aligned', 'curator', 3, node('alignment', 'zh', ['source-zh', 'source-fr']));
  submit('zh-right', 'steward', 4, grant('source-zh'));
  submit('fr-right', 'steward', 4, grant('source-fr'));
  const proposed = submit('publication', 'curator', 6, draft());
  submit('reviewed', 'reviewer', 7, {
    kind: 'approve-release', release: proposed.id, seal: proposed.seal, decision: 'approve', note: '独立复核',
  });
  submit('published', 'curator', 10, { kind: 'publish-release', release: proposed.id });
  submit('collected', 'east', 11, { kind: 'collect', release: proposed.id });
  const issued = query('east', 11, 'packet', { release: proposed.id });
  const checkpoint = cliCall('audit', 'audit', []);
  const stopped = submit('withdraw', 'steward', 12, {
    kind: 'withdraw-grant', grant: 'fr-right', reason: '撤回一次派生授权',
  });
  assert.deepEqual(stopped.stopped, [proposed.id]);
  const blocked = query('east', 12, 'packet', { release: proposed.id }, 1);
  assert.equal(blocked.code, 'no_current_access');
  const notices = query('audit', 12, 'pending-stops', { collection: 'readings' });
  assert.deepEqual(notices.items[0].outstanding, [{ id: 'east', status: 'waiting' }]);
  const prior = cliCall('as-known', 'audit', [at(11), String(checkpoint.position), '-'],
    { view: 'detail', args: { release: proposed.id } });
  assert.equal(prior.data.status, 'published');
  submit('ack', 'east', 13, { kind: 'ack-stop', release: proposed.id, digest: issued.digest,
    mode: 'sealed', reference: 'desk-receipt', observed: at(13) });
  const review = submit('stop-proof', 'reviewer', 14, { kind: 'review-stop', release: proposed.id,
    recipient: 'east', reference: 'desk-receipt', note: '接受实际凭据', decision: 'accept' });
  const verified = cliCall('verify-packet', 'audit', [at(14), '-'], issued);
  assert.equal(verified.current, false);
  const consistency = cliCall('verify-state', 'audit', []);
  assert.equal(consistency.status, 'consistent');
  const audit = cliCall('audit', 'audit', []);
  assert.equal(audit.status, 'verified');
  const revision = runRevision({ cliCall, submit, query });
  console.log(JSON.stringify({ authorised: proposed.sources, withdrawn: stopped.stopped.length,
    notified: notices.items[0].outstanding.length, blocked: blocked.code,
    receipt: review.status, historical: verified.issued, verified: audit.position,
    revision: revision.replaced, switched: revision.switched, retired: revision.retired }));
});

// 真实换版办理：同语种修订稿 → 独立审核 → 后继版发布 → 领取 → 确认切换与停用核对。
function runRevision({ cliCall, submit, query }) {
  // 前序流程撤回了一次 fr 授权，换版资料沿用合法来源，先补登同期授权。
  submit('fr-right-renewed', 'steward', 19, grant('source-fr', { starts: at(20), ends: at(95) }));
  submit('node-v2', 'curator', 20, node('alignment-v2', 'zh', ['source-zh', 'source-fr'],
    { name: '合成片段 修订' }));
  const second = submit('edition-two', 'curator', 21, {
    ...draft(), items: ['aligned'], starts: at(22), ends: at(29), note: '换版原包',
  });
  submit('review-two', 'reviewer', 22, {
    kind: 'approve-release', release: second.id, seal: second.seal, decision: 'approve', note: '独立复核',
  });
  submit('publish-two', 'curator', 22, { kind: 'publish-release', release: second.id });
  const oldPacket = submit('collect-two', 'east', 23, { kind: 'collect', release: second.id });
  // 超出原约定用途的换版请求被拒绝，应走新发布审核。
  const outOfScope = submit('revision-scope', 'curator', 24, {
    kind: 'propose-revision', predecessor: second.id, purpose: 'teaching',
    recipients: ['east', 'west'], starts: at(25), ends: at(29),
    replacement: [{ from: 'aligned', to: 'node-v2' }],
    revisionNote: '改用途', note: 'x',
  }, 1);
  assert.equal(outOfScope.code, 'revision_scope');
  const revision = submit('revision-two', 'curator', 24, {
    kind: 'propose-revision', predecessor: second.id, purpose: 'comparison',
    recipients: ['east', 'west'], starts: at(25), ends: at(29),
    replacement: [{ from: 'aligned', to: 'node-v2' }],
    revisionNote: '修订法语译文措辞', note: '换版办理',
  });
  assert.equal(revision.replaced, 1);
  // 审核人员分别核对原清单凭据与实际修订凭据，原包摘要保持不变。
  const evidence = query('audit', 24, 'revision-evidence', { release: revision.id });
  assert.equal(evidence.predecessor.seal, second.seal);
  assert.equal(evidence.revision.replacement[0].to, 'node-v2');
  submit('review-revision', 'reviewer', 25, {
    kind: 'approve-revision', release: revision.id, seal: revision.seal,
    decision: 'approve', note: '核对语种对应与授权',
  });
  submit('publish-revision', 'curator', 25, { kind: 'publish-revision', release: revision.id });
  // 未领用旧版者不能再领老版，只能取后继版。
  const superseded = submit('west-old', 'west', 26, { kind: 'collect', release: second.id }, 1);
  assert.equal(superseded.code, 'superseded_release');
  const newPacket = submit('collect-revision', 'east', 26, { kind: 'collect', release: revision.id });
  assert.notEqual(newPacket.digest, oldPacket.digest);
  // 换版过渡期内老版仍在许可窗口，已领用者仍可取用原包，摘要不变。
  assert.equal(query('east', 26, 'packet', { release: second.id }).digest, oldPacket.digest);
  submit('switch', 'east', 27, {
    kind: 'confirm-switch', release: revision.id, digest: newPacket.digest,
    observed: at(27), reference: 'switch-receipt',
  });
  const matrix = query('audit', 27, 'revision-matrix', { release: revision.id });
  const east = matrix.items.find((row) => row.id === 'east');
  assert.equal(east.status, 'awaiting_review');
  assert.equal(east.retired.cause, 'switch');
  // 完成切换确认后老版不得再取用。
  assert.equal(query('east', 27, 'packet', { release: second.id }, 1).code, 'switched_release');
  const switched = submit('review-switch', 'reviewer', 28, {
    kind: 'review-switch', release: revision.id, recipient: 'east',
    reference: 'switch-receipt', note: '确认停用旧内容', decision: 'accept',
  });
  assert.equal(switched.status, 'switched');
  const finalMatrix = query('audit', 28, 'revision-matrix', { release: revision.id });
  assert.deepEqual(finalMatrix.counts, { switched: 1, not_collected: 1 });
  const state = cliCall('verify-state', 'audit', []);
  assert.equal(state.status, 'consistent');
  return { replaced: revision.replaced, switched: switched.status, retired: east.retired.cause };
}
