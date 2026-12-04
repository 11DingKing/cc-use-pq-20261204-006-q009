import { packet } from '../distribution/receipts.mjs';
import { closure } from '../lineage/nodes.mjs';
import { recheck } from '../lineage/vetting.mjs';
import { globalAudit } from '../rights/registry.mjs';
import { hash, own } from '../rights/values.mjs';

function checkNode(state, node, issue) {
  const parents = node.parents.map((parent) => own(state.nodes, parent));
  if (parents.some((parent) => !parent || parent.depth >= node.depth || parent.collection !== node.collection)) {
    issue('lineage', '父资料不存在、范围不同或深度次序错误');
    return;
  }
  const expected = node.form === 'source' ? [node.id] : [...new Set(parents.flatMap((parent) => parent.sources))].sort();
  if (hash(expected) !== hash(node.sources)) issue('sources', '独立来源集合与上游不符');
  const current = own(state.holds, node.id);
  if (current && hash(current) !== hash(own(state.holdHistory, current.id) ?? null)) {
    issue('hold_history', '现行隔离与其历史凭据不同');
  }
}

function checkStop(stop, issue) {
  const earlier = stop.previous ?? [];
  const attempts = stop.response ? [...earlier, stop.response] : earlier;
  let earliest = stop.at;
  const seen = new Set();
  for (const [index, attempt] of attempts.entries()) {
    if (attempt.observed < earliest || attempt.at < attempt.observed ||
      (attempt.review && attempt.review.at < attempt.at)) {
      issue('stop_timeline', '处置回证与复核的时间次序不符');
    }
    if (seen.has(attempt.reference)) issue('stop_reference', '同一领取物重复使用处置回证');
    if (index < earlier.length && attempt.review?.decision !== 'reject') {
      issue('stop_review', '已被替代的回证缺少退回复核');
    }
    seen.add(attempt.reference);
    earliest = attempt.review?.at ?? attempt.at;
  }
}

function checkRelease(state, release, issue) {
  const target = Object.fromEntries(
    ['collection', 'purpose', 'recipients', 'items', 'languages', 'starts', 'ends']
      .map((key) => [key, release[key]]));
  if (release.seal !== hash({ target, pinned: release.pinned })) issue('release_seal', '批准范围摘要不符');
  if (release.items.some((key) => !own(state.nodes, key))) {
    issue('release_item', '发布单引用了不存在的资料');
    return;
  }
  const scope = closure(state, release.items).map((node) => node.id);
  if (hash(scope) !== hash(release.pinned.graph)) issue('release_lineage', '固定图范围与原资料链不同');
  if (release.pinned.authorizations.some((link) => !own(state.grants, link.grant))) {
    issue('release_grant', '发布单引用了不存在的授权');
  } else if (!release.invalidated && release.approved?.decision !== 'deny' && release.ends > state.at &&
    !recheck(state, release).ok) {
    issue('unpropagated_stop', '当前发布未记录应有的撤回');
  }
  for (const [recipient, delivery] of Object.entries(release.deliveries)) {
    if (!release.published || !release.recipients.includes(recipient) ||
      packet(state, release, recipient).digest !== delivery.digest) {
      issue('delivery', '领取者或文件摘要不在原发布范围');
    }
    if (Boolean(release.invalidated) !== Boolean(delivery.stop) ||
      (delivery.stop && delivery.stop.at !== release.invalidated?.at)) {
      issue('delivery_stop', '停用决定未透传到实际领取回执');
    }
    if (delivery.stop) checkStop(delivery.stop, issue);
  }
}

export function inspectState(state, actor) {
  globalAudit(state, actor);
  const issues = [];
  for (const item of Object.values(state.nodes)) {
    checkNode(state, item, (field, description) => issues.push({ id: item.id, field, description }));
  }
  for (const item of Object.values(state.releases)) {
    checkRelease(state, item, (field, description) => issues.push({ id: item.id, field, description }));
  }
  return { status: issues.length ? 'inconsistent' : 'consistent', issues,
    nodes: Object.keys(state.nodes).length, releases: Object.keys(state.releases).length };
}
