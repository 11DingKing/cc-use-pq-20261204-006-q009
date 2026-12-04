import { allowed, collectionOf } from '../rights/registry.mjs';
import { fields, id, own, requireFact, pick } from '../rights/values.mjs';
import { releaseOf } from '../distribution/outbox.mjs';
import { selectPage } from './impact.mjs';

function status(stop) {
  if (!stop.response) return 'waiting';
  if (!stop.response.review) return 'review';
  return stop.response.review.decision === 'accept' ? 'accepted' : 'rejected';
}

export function noticeInbox(state, actor, raw) {
  fields(raw, ['collection'], ['status', 'after', 'limit']);
  const group = collectionOf(state, raw.collection);
  allowed(state, actor, 'recipient', group.id);
  const wanted = raw.status === undefined ? null : pick(raw.status, ['waiting', 'review', 'accepted', 'rejected'], '状态');
  const rows = [];
  for (const item of Object.values(state.releases)) {
    if (item.collection !== group.id) continue;
    const copy = own(item.deliveries, actor);
    if (!copy?.stop) continue;
    const stage = status(copy.stop);
    if (!wanted || wanted === stage) {
      rows.push({ id: item.id, issued: copy.collected, digest: copy.digest, status: stage,
        cause: copy.stop.cause, notified: copy.stop.at, reference: copy.stop.response?.reference ?? null });
    }
  }
  return { collection: group.id, ...selectPage(rows, raw) };
}

export function resolutionHistory(state, actor, raw) {
  fields(raw, ['release', 'recipient']);
  const item = releaseOf(state, raw.release);
  const recipient = id(raw.recipient, '接收方');
  allowed(state, actor, recipient === actor ? 'recipient' : 'auditor', item.collection);
  const record = own(item.deliveries, recipient);
  requireFact(record?.stop, 'stop_missing', '没有这份领取物的停用记录');
  const submissions = [...(record.stop.previous ?? [])];
  if (record.stop.response) submissions.push(record.stop.response);
  return {
    release: item.id, recipient, digest: record.digest, notification: record.stop.at, status: status(record.stop),
    history: submissions,
  };
}
