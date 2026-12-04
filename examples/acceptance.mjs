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
  console.log(JSON.stringify({ authorised: proposed.sources, withdrawn: stopped.stopped.length,
    notified: notices.items[0].outstanding.length, blocked: blocked.code,
    receipt: review.status, historical: verified.issued, verified: audit.position }));
});
