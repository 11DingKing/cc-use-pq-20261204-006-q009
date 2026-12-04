import { allowed } from '../rights/registry.mjs';
import { digest, fields, own, requireFact, text } from '../rights/values.mjs';
import { closure, nodeOf } from './nodes.mjs';

export function holdNode(state, actor, raw, context) {
  fields(raw, ['kind', 'node', 'reason']);
  const node = nodeOf(state, raw.node);
  allowed(state, actor, 'steward', node.collection);
  const previous = own(state.holds, node.id);
  requireFact(!previous || previous.recovered, 'already_held', '资料已在隔离中');
  const entry = { id: context.request, node: node.id, collection: node.collection, actor, at: context.now,
    reason: text(raw.reason), previous: previous?.id ?? null, recovered: null };
  state.holds[node.id] = entry;
  state.holdHistory[entry.id] = entry;
  return entry;
}

export function recoverNode(state, actor, raw, context) {
  fields(raw, ['kind', 'node', 'evidence', 'reason']);
  const node = nodeOf(state, raw.node);
  allowed(state, actor, 'reviewer', node.collection);
  const item = own(state.holds, node.id);
  requireFact(item && !item.recovered && item.actor !== actor, 'hold_recovery', '须独立复核现有隔离');
  const evidence = digest(raw.evidence);
  requireFact(!own(state.recoveryProofs, evidence), 'proof_reused', '复核凭据已办理');
  const ancestors = closure(state, node.parents);
  requireFact(ancestors.every((ancestor) => !own(state.holds, ancestor.id) || state.holds[ancestor.id].recovered),
    'ancestor_held', '上游还在隔离');
  const recovered = { by: actor, at: context.now, evidence, reason: text(raw.reason) };
  item.recovered = recovered;
  state.holdHistory[item.id] = { ...item };
  state.recoveryProofs[evidence] = item.id;
  return { id: item.id, node: node.id, status: 'available' };
}
