import { allowed, collectionOf, purposes } from '../rights/registry.mjs';
import { digest, fields, hash, id, ids, own, pick, requireFact, text } from '../rights/values.mjs';
import { recheck, scan, timeWindow } from '../lineage/vetting.mjs';

export function releaseOf(state, key) {
  const release = own(state.releases, id(key, '发布单'));
  requireFact(release, 'unknown_release', '没有此发布单');
  return release;
}

export function intended(state, raw, now) {
  const collection = collectionOf(state, raw.collection);
  const target = {
    collection: collection.id, purpose: pick(raw.purpose, purposes, '用途'),
    recipients: ids(raw.recipients, 1, 30), items: ids(raw.items, 1, 80), languages: ids(raw.languages, 1, 20),
    ...timeWindow(raw, now),
  };
  requireFact(target.languages.every((language) => collection.languages.includes(language)),
    'unknown_language', '选定语种不属于资料集');
  for (const id of target.recipients) allowed(state, id, 'recipient', collection.id);
  return target;
}

export function proposeRelease(state, actor, raw, context) {
  fields(raw, ['kind', 'collection', 'purpose', 'recipients', 'items', 'languages', 'starts', 'ends', 'note']);
  const target = intended(state, raw, context.now);
  allowed(state, actor, 'curator', target.collection);
  const pinned = scan(state, target);
  requireFact(!pinned.held.length && !pinned.missing.length && !pinned.missingLanguages.length,
    'release_not_eligible', '发布对象缺少授权、资料隔离或独立来源不足');
  const seal = hash({ target, pinned });
  const request = { ...target, id: context.request, pinned, seal, actor, created: context.now,
    note: text(raw.note), approved: null, published: null, invalidated: null, deliveries: {} };
  state.releases[request.id] = request;
  return { id: request.id, status: 'proposed', seal, sources: pinned.sources.length };
}

function usable(state, item, time) {
  requireFact(!item.invalidated && time < item.ends && recheck(state, item).ok,
    'release_invalid', '批准资料或固定授权已失效');
}

export function approveRelease(state, actor, raw, context) {
  fields(raw, ['kind', 'release', 'seal', 'decision', 'note']);
  const item = releaseOf(state, raw.release);
  allowed(state, actor, 'reviewer', item.collection);
  requireFact(!item.approved && actor !== item.actor, 'independent_review', '需要未复核的单及独立批准人');
  usable(state, item, context.now);
  requireFact(digest(raw.seal) === item.seal, 'review_seal', '审核摘要与原发布计划不符');
  const decision = pick(raw.decision, ['approve', 'deny'], '审核决定');
  item.approved = { actor, decision, at: context.now, note: text(raw.note) };
  return { id: item.id, status: decision };
}

export function publishRelease(state, actor, raw, context) {
  fields(raw, ['kind', 'release']);
  const item = releaseOf(state, raw.release);
  allowed(state, actor, 'curator', item.collection);
  requireFact(actor === item.actor && item.approved?.decision === 'approve' && !item.published,
    'publish_not_ready', '须由原经办人发布已批准的内容');
  usable(state, item, context.now);
  requireFact(context.now >= item.starts, 'release_not_started', '发布窗口尚未生效');
  item.published = { actor, at: context.now };
  return { id: item.id, status: 'published', seal: item.seal };
}

export function releaseStatus(state, item, now) {
  if (item.invalidated) return 'withdrawn';
  if (item.approved?.decision === 'deny') return 'denied';
  if (now >= item.ends) return 'expired';
  if (!item.approved) return 'proposed';
  if (!item.published) return 'approved';
  return 'published';
}

export function invalidate(state, item, source, time) {
  if (item.invalidated || item.approved?.decision === 'deny') return false;
  if (time >= item.ends && Object.keys(item.deliveries).length === 0) return false;
  item.invalidated = { ...source, at: time };
  for (const record of Object.values(item.deliveries)) {
    record.stop = { at: time, cause: source.kind, reference: source.reference, response: null };
  }
  return true;
}

export function invalidateMatching(state, predicate, cause, now) {
  const found = [];
  for (const item of Object.values(state.releases)) {
    if (predicate(item) && invalidate(state, item, cause, now)) found.push(item.id);
  }
  return found.sort();
}

export function withdrawRelease(state, actor, raw, context) {
  fields(raw, ['kind', 'release', 'reason']);
  const item = releaseOf(state, raw.release);
  allowed(state, actor, 'steward', item.collection);
  const reason = text(raw.reason);
  requireFact(invalidate(state, item, { kind: 'release', reference: item.id, reason, actor }, context.now),
    'release_not_withdrawable', '发布单已停用或不具备可撤回状态');
  return { id: item.id, status: 'withdrawn', notified: Object.keys(item.deliveries).sort() };
}
