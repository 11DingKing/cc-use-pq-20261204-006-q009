import { nodeOf } from '../lineage/nodes.mjs';
import { recheck } from '../lineage/vetting.mjs';
import { allowed } from '../rights/registry.mjs';
import { clock, digest, fields, hash, id, own, pick, requireFact, text } from '../rights/values.mjs';
import { releaseOf, releaseStatus } from './outbox.mjs';

function publishedSuccessor(state, item) {
  const candidate = item.supersededBy ? own(state.releases, item.supersededBy) : null;
  return candidate && candidate.published && !candidate.invalidated &&
    candidate.approved?.decision !== 'deny' ? candidate : null;
}

export function packet(state, item, recipient) {
  const body = {
    schema: 1, release: item.id, recipient, purpose: item.purpose,
    ends: item.ends, seal: item.seal, collection: item.collection,
    items: item.items.map((key) => {
      const source = nodeOf(state, key);
      return { id: source.id, content: source.content, form: source.form, language: source.language };
    }),
  };
  return { ...body, digest: hash(body) };
}

function accessible(state, item, actor, at) {
  allowed(state, actor, 'recipient', item.collection);
  requireFact(item.recipients.includes(actor) && releaseStatus(state, item, at) === 'published' &&
    at >= item.starts && recheck(state, item).ok, 'no_current_access', '发布单当前不可领取');
}

export function collect(state, actor, raw, context) {
  fields(raw, ['kind', 'release']);
  const item = releaseOf(state, raw.release);
  // 后继版已发布后，尚未领用老版者只能取得当时有效的版；已领用者的重复领取仍返回原回证。
  if (!own(item.deliveries, actor)) {
    const successor = publishedSuccessor(state, item);
    requireFact(!successor, 'superseded_release', '该发布单已换版，请领取后继版 ' + (successor?.id ?? ''));
  }
  accessible(state, item, actor, context.now);
  const former = own(item.deliveries, actor);
  if (former) return { release: item.id, recipient: actor, digest: former.digest, status: 'collected' };
  const output = packet(state, item, actor);
  item.deliveries[actor] = { digest: output.digest, collected: context.now, request: context.request,
    verified: null, stop: null };
  return { release: item.id, recipient: actor, digest: output.digest, status: 'collected' };
}

export function download(state, actor, raw, at) {
  fields(raw, ['release']);
  const item = releaseOf(state, raw.release);
  accessible(state, item, actor, at);
  const delivery = own(item.deliveries, actor);
  requireFact(delivery, 'not_collected', '请先正式登记领取');
  requireFact(!delivery.retired, 'switched_release', '已确认切换，老版资料不得继续取用');
  const output = packet(state, item, actor);
  requireFact(delivery.digest === output.digest, 'packet_integrity', '发布物与登记摘要不同');
  return output;
}

export function confirmCollection(state, actor, raw, context) {
  fields(raw, ['kind', 'release', 'digest', 'observed', 'reference']);
  const item = releaseOf(state, raw.release);
  allowed(state, actor, 'recipient', item.collection);
  const record = own(item.deliveries, actor);
  requireFact(record && !record.verified && record.digest === digest(raw.digest),
    'collection_proof', '回证不属于当前人员的领取');
  const observed = clock(raw.observed);
  const cutoff = Math.min(item.ends, record.stop?.at ?? item.ends);
  requireFact(observed >= record.collected && observed < cutoff && observed <= context.now,
    'collection_time', '现场领取证据不在当时有效窗口');
  record.verified = { at: context.now, observed, reference: id(raw.reference, '回证') };
  return { release: item.id, status: record.stop ? 'historical_confirmation' : 'confirmed',
    digest: record.digest };
}

export function acknowledgeStop(state, actor, raw, context) {
  fields(raw, ['kind', 'release', 'digest', 'mode', 'reference', 'observed']);
  const item = releaseOf(state, raw.release);
  allowed(state, actor, 'recipient', item.collection);
  const record = own(item.deliveries, actor);
  requireFact(record?.stop && !record.stop.response && record.digest === digest(raw.digest),
    'stop_proof', '没有该人员和发布物的待停用记录');
  const observed = clock(raw.observed);
  requireFact(observed >= record.stop.at && observed <= context.now, 'stop_time', '停用确认须晚于决定');
  const mode = pick(raw.mode, ['erased', 'sealed'], '停用措施');
  record.stop.response = { at: context.now, observed, mode, reference: id(raw.reference, '处置回证'), review: null };
  return { release: item.id, recipient: actor, status: 'awaiting_review', mode };
}

export function reviewStop(state, actor, raw, context) {
  fields(raw, ['kind', 'release', 'recipient', 'reference', 'note', 'decision']);
  const item = releaseOf(state, raw.release);
  allowed(state, actor, 'reviewer', item.collection);
  const recipient = id(raw.recipient);
  const record = own(item.deliveries, recipient);
  requireFact(actor !== recipient && record?.stop?.response && !record.stop.response.review &&
    record.stop.response.reference === id(raw.reference), 'stop_review', '没有对应且尚未复核的停用回执');
  const decision = pick(raw.decision, ['accept', 'reject'], '复核结论');
  record.stop.response.review = { actor, at: context.now, note: text(raw.note), decision };
  return { release: item.id, recipient, status: decision === 'accept' ? 'confirmed_stopped' : 'needs_evidence' };
}

export function resubmitStop(state, actor, raw, context) {
  fields(raw, ['kind', 'release', 'digest', 'mode', 'reference', 'observed']);
  const item = releaseOf(state, raw.release);
  allowed(state, actor, 'recipient', item.collection);
  const record = own(item.deliveries, actor);
  const previous = record?.stop?.response;
  const reference = id(raw.reference, '处置回证');
  requireFact(previous?.review?.decision === 'reject' && previous.reference !== reference &&
    !record.stop.previous?.some((attempt) => attempt.reference === reference),
    'stop_amendment', '仅可为退回的回执提供新证据');
  const observed = clock(raw.observed);
  requireFact(observed >= previous.review.at, 'stop_amendment_time', '补正应依据退回之后的新现场证据');
  record.stop.previous ??= [];
  record.stop.previous.push(previous);
  record.stop.response = null;
  return acknowledgeStop(state, actor, raw, context);
}
