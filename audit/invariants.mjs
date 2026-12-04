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

function checkSwitch(switchRecord, issue) {
  const attempts = [...switchRecord.history];
  if (switchRecord.review) attempts.push(switchRecord);
  const seen = new Set();
  for (const attempt of attempts) {
    if (attempt.observed < attempt.at || (attempt.review && attempt.review.at < attempt.at)) {
      issue('switch_timeline', '切换回证与复核的时间次序不符');
    }
    if (seen.has(attempt.reference)) issue('switch_reference', '同一换版领取重复使用切换回证');
    seen.add(attempt.reference);
  }
}

function checkRevision(state, release, issue) {
  const descriptor = release.revision;
  const predecessor = own(state.releases, descriptor.supersedes);
  if (!predecessor) {
    issue('revision_link', '后继版缺少原发布单');
    return;
  }
  const dormant = Boolean(release.invalidated || release.approved?.decision === 'deny');
  if (!dormant && predecessor.supersededBy !== release.id) {
    issue('revision_link', '原发布单未指向该后继版');
  }
  for (const key of ['collection', 'purpose']) {
    if (release[key] !== predecessor[key]) issue('revision_scope', '换版改变了资料集或用途');
  }
  if (hash(release.recipients) !== hash(predecessor.recipients) ||
    hash(release.languages) !== hash(predecessor.languages)) {
    issue('revision_scope', '换版改变了接收范围或语种范围');
  }
  if (release.starts < predecessor.starts || release.ends > predecessor.ends) {
    issue('revision_scope', '换版窗口超出原许可窗口');
  }
  const fromIds = descriptor.replacement.map((pair) => pair.from).sort();
  const toIds = descriptor.replacement.map((pair) => pair.to).sort();
  const expectedItems = predecessor.items.map((key) => {
    const pair = descriptor.replacement.find((row) => row.from === key);
    return pair ? pair.to : key;
  }).sort();
  if (hash(expectedItems) !== hash(release.items)) issue('revision_items', '后继清单与换版对应关系不符');
  for (const pair of descriptor.replacement) {
    const before = own(state.nodes, pair.from);
    const after = own(state.nodes, pair.to);
    if (!before || !after) {
      issue('revision_items', '换版对应关系引用了不存在的资料');
      continue;
    }
    if (!predecessor.items.includes(pair.from) || predecessor.items.includes(pair.to)) {
      issue('revision_items', '换版对应关系不在原清单范围内');
    }
    if (before.language !== after.language) issue('revision_language', '修订资料与原发放语种不对应');
  }
  if (!fromIds.length || new Set([...fromIds, ...toIds]).size !== fromIds.length * 2) {
    issue('revision_items', '换版对应关系存在重复或空项');
  }
  for (const [recipient, delivery] of Object.entries(release.deliveries)) {
    const old = predecessor.deliveries[recipient];
    if (delivery.switch) {
      checkSwitch(delivery.switch, issue);
      const firstAttempt = delivery.switch.history[0];
      const switchedAt = firstAttempt ? Math.min(firstAttempt.at, delivery.switch.at) : delivery.switch.at;
      if (!old?.retired || old.retired.cause !== 'switch' ||
        old.retired.reference !== release.id || old.retired.at < switchedAt) {
        issue('switch_retirement', '切换确认未对应旧领取物的停用进度');
      }
    }
  }
}

function checkRelease(state, release, issue) {
  const target = Object.fromEntries(
    ['collection', 'purpose', 'recipients', 'items', 'languages', 'starts', 'ends']
      .map((key) => [key, release[key]]));
  const expectedSeal = release.revision
    ? hash({ target, pinned: release.pinned, revision: release.revision })
    : hash({ target, pinned: release.pinned });
  if (release.seal !== expectedSeal) {
    issue(release.revision ? 'revision_seal' : 'release_seal',
      release.revision ? '换版计划摘要不符' : '批准范围摘要不符');
  }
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
  if (release.revision) checkRevision(state, release, issue);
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
  for (const item of Object.values(state.releases).filter((release) => release.revision)) {
    const active = Object.values(state.releases).filter((candidate) =>
      candidate.revision?.supersedes === item.revision.supersedes && !candidate.invalidated &&
      candidate.approved?.decision !== 'deny');
    if (active.length > 1) {
      issues.push({ id: item.id, field: 'revision_link', description: '同一原发布单存在多个在办后继版' });
    }
  }
  return { status: issues.length ? 'inconsistent' : 'consistent', issues,
    nodes: Object.keys(state.nodes).length, releases: Object.keys(state.releases).length };
}
