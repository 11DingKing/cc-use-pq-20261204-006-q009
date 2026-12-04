import { loadRegistry, globalAudit } from '../rights/registry.mjs';
import { grantSources, withdrawGrant } from '../rights/grants.mjs';
import { clock, fields, id, own, requireFact } from '../rights/values.mjs';
import { recordNode } from '../lineage/nodes.mjs';
import { holdNode, recoverNode } from '../lineage/holds.mjs';
import { approveRelease, invalidateMatching, proposeRelease, publishRelease, withdrawRelease } from '../distribution/outbox.mjs';
import { collect, confirmCollection, acknowledgeStop, reviewStop, resubmitStop } from '../distribution/receipts.mjs';
import { processExpired } from '../distribution/expiration.mjs';
import { proposeRevision, approveRevision, publishRevision, confirmSwitch, reviewSwitch, resubmitSwitch } from '../distribution/revision.mjs';

function withdraw(state, actor, raw, context) {
  const id = withdrawGrant(state, actor, raw, context);
  const stopped = invalidateMatching(state, (record) =>
    record.pinned.authorizations.some((link) => link.grant === id),
  { kind: 'grant', reference: id, actor }, context.now);
  return { id, status: 'withdrawn', stopped };
}

function quarantine(state, actor, raw, context) {
  const hold = holdNode(state, actor, raw, context);
  const stopped = invalidateMatching(state, (record) => record.pinned.graph.includes(hold.node),
    { kind: 'lineage', reference: hold.id, node: hold.node, actor }, context.now);
  return { id: hold.id, node: hold.node, status: 'held', stopped };
}

const handlers = {
  node: recordNode, grant: grantSources, 'withdraw-grant': withdraw,
  hold: quarantine, 'recover-node': recoverNode,
  'propose-release': proposeRelease, 'approve-release': approveRelease,
  'publish-release': publishRelease, 'withdraw-release': withdrawRelease,
  collect, 'confirm-collection': confirmCollection,
  'ack-stop': acknowledgeStop, 'review-stop': reviewStop, 'resubmit-stop': resubmitStop, 'process-expired': processExpired,
  'propose-revision': proposeRevision, 'approve-revision': approveRevision,
  'publish-revision': publishRevision,
  'confirm-switch': confirmSwitch, 'review-switch': reviewSwitch, 'resubmit-switch': resubmitSwitch,
};

export function apply(previous, entry) {
  const now = clock(entry.at);
  const actor = id(entry.actor);
  const request = id(entry.request);
  const operation = entry.material;
  if (!previous) {
    fields(operation, ['kind', 'registry']);
    requireFact(operation.kind === 'initialize', 'uninitialized', '先登记受信名册');
    const registry = loadRegistry(operation.registry);
    const state = {
      at: now, registry, nodes: {}, grants: {}, holds: {}, holdHistory: {},
      recoveryProofs: {}, releases: {},
    };
    globalAudit(state, actor);
    return { state, answer: { status: 'initialized', collections: Object.keys(registry.collections).length } };
  }
  requireFact(now >= previous.at, 'clock_backwards', '不能回改收录时钟');
  requireFact(operation && typeof operation === 'object' && !Array.isArray(operation),
    'bad_operation', '操作材料须为 JSON 对象');
  const handle = own(handlers, operation.kind);
  requireFact(handle, 'bad_operation', '未知办理事项');
  const answer = handle(previous, actor, operation, { now, request });
  previous.at = now;
  return { state: previous, answer };
}
