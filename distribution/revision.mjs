import { collectionOf, allowed } from '../rights/registry.mjs';
import { clock, digest, fields, hash, id, own, pick, requireFact, text, vector } from '../rights/values.mjs';
import { nodeOf } from '../lineage/nodes.mjs';
import { scan, timeWindow } from '../lineage/vetting.mjs';
import { releaseOf } from './outbox.mjs';

function activeSuccessor(state, key) {
  return Object.values(state.releases).find((candidate) =>
    candidate.supersedes === key && !candidate.invalidated && candidate.approved?.decision !== 'deny');
}

function successorOf(state, raw) {
  const item = releaseOf(state, raw.release);
  requireFact(item.revision, 'unknown_revision', '该发布单不是换版后继版');
  return item;
}

export function proposeRevision(state, actor, raw, context) {
  fields(raw, ['kind', 'predecessor', 'purpose', 'recipients', 'starts', 'ends',
    'replacement', 'revisionNote', 'note']);
  const predecessor = releaseOf(state, raw.predecessor);
  allowed(state, actor, 'curator', predecessor.collection);
  requireFact(actor === predecessor.actor && predecessor.published && !predecessor.invalidated &&
    predecessor.approved?.decision !== 'deny' && context.now < predecessor.ends,
    'revision_not_eligible', '原发布单不具备换版办理状态');
  requireFact(!activeSuccessor(state, predecessor.id), 'revision_pending', '已有在办后继版，请先完成或撤回');
  const target = {
    collection: predecessor.collection,
    purpose: raw.purpose,
    recipients: vector(raw.recipients, 1, 30, (value) => id(value, '接收方'), (value) => value)
      .sort((left, right) => (left < right ? -1 : 1)),
    starts: clock(raw.starts),
    ends: clock(raw.ends),
  };
  // 改动范围或上游权利基础超出原约定时，不能走换版，应按新发布审核。
  requireFact(target.purpose === predecessor.purpose &&
    hash(target.recipients) === hash(predecessor.recipients) &&
    target.starts >= predecessor.starts && target.ends <= predecessor.ends,
    'revision_scope', '用途、接收范围或许可窗口超出原约定，请按新发布办理');
  timeWindow(raw, context.now);
  const replacement = vector(raw.replacement, 1, 80, (pair) => {
    fields(pair, ['from', 'to']);
    return { from: id(pair.from, '被替换资料'), to: id(pair.to, '修订资料') };
  }, (pair) => pair.from);
  const fromIds = replacement.map((pair) => pair.from).sort();
  const toIds = replacement.map((pair) => pair.to).sort();
  requireFact(new Set(fromIds).size === replacement.length && new Set(toIds).size === replacement.length,
    'duplicate_item', '换版对应关系存在重复资料');
  requireFact(fromIds.every((key) => predecessor.items.includes(key)),
    'revision_scope', '被替换资料不在原发布清单内');
  requireFact(!toIds.some((key) => predecessor.items.includes(key)),
    'revision_scope', '修订资料与原清单重复');
  const targetItems = predecessor.items.map((key) => {
    const pair = replacement.find((row) => row.from === key);
    return pair ? pair.to : key;
  });
  const languages = [];
  for (const pair of replacement) {
    const before = nodeOf(state, pair.from);
    const after = nodeOf(state, pair.to);
    requireFact(before.collection === predecessor.collection && after.collection === predecessor.collection,
      'item_scope', '包内资料跨资料集');
    requireFact(before.language === after.language, 'revision_language', '修订资料须与原发放语种对应');
    languages.push(after.language);
  }
  requireFact(new Set(languages).size === languages.length, 'revision_language', '同一语种存在多份修订');
  const targetFull = { ...target, items: targetItems, languages: predecessor.languages };
  const pinned = scan(state, targetFull);
  requireFact(!pinned.held.length && !pinned.missing.length && !pinned.missingLanguages.length,
    'release_not_eligible', '修订对象缺少授权、资料隔离或独立来源不足');
  const revisionNote = text(raw.revisionNote, '修订说明');
  const descriptor = {
    supersedes: predecessor.id, purpose: target.purpose, recipients: target.recipients,
    starts: target.starts, ends: target.ends, replacement, languages, revisionNote,
  };
  const seal = hash({ target: targetFull, pinned, revision: descriptor });
  const successor = {
    ...targetFull,
    id: context.request, pinned, seal, actor, created: context.now, note: text(raw.note),
    approved: null, published: null, invalidated: null, deliveries: {},
    supersedes: predecessor.id, revision: descriptor,
  };
  state.releases[successor.id] = successor;
  predecessor.supersededBy = successor.id;
  return {
    id: successor.id, status: 'proposed', seal, supersedes: predecessor.id,
    sources: pinned.sources.length, replaced: replacement.length,
  };
}

export function approveRevision(state, actor, raw, context) {
  fields(raw, ['kind', 'release', 'seal', 'decision', 'note']);
  const item = successorOf(state, raw);
  allowed(state, actor, 'reviewer', item.collection);
  requireFact(!item.approved && actor !== item.actor, 'independent_review', '需要未复核的单及独立批准人');
  requireFact(context.now < item.ends, 'release_invalid', '换版窗口已结束');
  requireFact(digest(raw.seal) === item.seal, 'review_seal', '审核摘要与换版计划不符');
  const decision = pick(raw.decision, ['approve', 'deny'], '审核决定');
  item.approved = { actor, decision, at: context.now, note: text(raw.note) };
  if (decision === 'deny') delete state.releases[item.supersedes].supersededBy;
  return { id: item.id, status: decision, supersedes: item.supersedes };
}

export function publishRevision(state, actor, raw, context) {
  fields(raw, ['kind', 'release']);
  const item = successorOf(state, raw);
  allowed(state, actor, 'curator', item.collection);
  requireFact(actor === item.actor && item.approved?.decision === 'approve' && !item.published,
    'publish_not_ready', '须由原经办人发布已批准的换版');
  const predecessor = releaseOf(state, item.supersedes);
  requireFact(!predecessor.invalidated && context.now < predecessor.ends &&
    context.now >= item.starts && context.now < item.ends, 'release_invalid', '换版发布窗口已失效');
  item.published = { actor, at: context.now };
  predecessor.supersededBy = item.id;
  return { id: item.id, status: 'published', seal: item.seal, supersedes: item.supersedes };
}

function recordRetired(delivery, source, time) {
  if (delivery.retired) return;
  delivery.retired = { at: time, cause: source.kind, reference: source.reference };
}

export function confirmSwitch(state, actor, raw, context) {
  fields(raw, ['kind', 'release', 'digest', 'observed', 'reference']);
  const successor = successorOf(state, raw);
  allowed(state, actor, 'recipient', successor.collection);
  requireFact(successor.recipients.includes(actor), 'actor_scope', '人员无此资料集的操作权');
  const delivery = own(successor.deliveries, actor);
  requireFact(delivery && !delivery.switch && delivery.digest === digest(raw.digest),
    'switch_proof', '回证不属于当前人员的换版领取');
  const predecessor = releaseOf(state, successor.supersedes);
  const old = own(predecessor.deliveries, actor);
  requireFact(old, 'switch_without_old', '未领用旧版者直接确认领取即可，无需办理切换');
  const observed = clock(raw.observed);
  requireFact(observed >= delivery.collected && observed <= context.now,
    'switch_time', '切换确认须依据领取之后的现场证据');
  delivery.switch = {
    at: context.now, observed, reference: id(raw.reference, '切换回证'), review: null, history: [],
  };
  recordRetired(old, { kind: 'switch', reference: successor.id }, context.now);
  return { release: successor.id, recipient: actor, status: 'awaiting_switch_review',
    supersedes: predecessor.id };
}

export function reviewSwitch(state, actor, raw, context) {
  fields(raw, ['kind', 'release', 'recipient', 'reference', 'note', 'decision']);
  const successor = successorOf(state, raw);
  allowed(state, actor, 'reviewer', successor.collection);
  const recipient = id(raw.recipient);
  const delivery = own(successor.deliveries, recipient);
  requireFact(actor !== recipient && delivery?.switch && !delivery.switch.review &&
    delivery.switch.reference === id(raw.reference), 'switch_review', '没有对应且尚未复核的切换回执');
  const decision = pick(raw.decision, ['accept', 'reject'], '复核结论');
  delivery.switch.review = { actor, at: context.now, note: text(raw.note), decision };
  return { release: successor.id, recipient,
    status: decision === 'accept' ? 'switched' : 'switch_needs_evidence' };
}

export function resubmitSwitch(state, actor, raw, context) {
  fields(raw, ['kind', 'release', 'digest', 'observed', 'reference']);
  const successor = successorOf(state, raw);
  allowed(state, actor, 'recipient', successor.collection);
  const delivery = own(successor.deliveries, actor);
  const previous = delivery?.switch;
  const reference = id(raw.reference, '切换回证');
  requireFact(previous?.review?.decision === 'reject' && previous.reference !== reference &&
    !previous.history.some((attempt) => attempt.reference === reference),
    'switch_amendment', '仅可为退回的切换回执提供新证据');
  const observed = clock(raw.observed);
  requireFact(observed >= previous.review.at, 'switch_amendment_time', '补正应依据退回之后的新现场证据');
  requireFact(delivery.digest === digest(raw.digest), 'switch_proof', '回证不属于当前人员的换版领取');
  // 保留退回回执的扁平快照，避免在切换记录内形成循环引用。
  const { review, history: _history, ...attempt } = previous;
  previous.history.push(attempt);
  delivery.switch = { at: context.now, observed, reference, review: null, history: previous.history };
  const predecessor = releaseOf(state, successor.supersedes);
  recordRetired(own(predecessor.deliveries, actor), { kind: 'switch', reference: successor.id }, context.now);
  return { release: successor.id, recipient: actor, status: 'awaiting_switch_review',
    supersedes: predecessor.id };
}
