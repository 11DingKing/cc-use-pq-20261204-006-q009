import { forms } from '../lineage/nodes.mjs';
import { allowed, actorOf, purposes } from '../rights/registry.mjs';
import { digest, fields, hash, id, integer, pick, requireFact, vector } from '../rights/values.mjs';
import { releaseOf, releaseStatus } from './outbox.mjs';

function arrayEntry(raw) {
  fields(raw, ['id', 'content', 'form', 'language']);
  id(raw.id, '资料代号');
  digest(raw.content);
  pick(raw.form, forms, '类型');
  id(raw.language, '语种');
  return raw;
}

export function checkPacket(state, actor, raw, at) {
  fields(raw, ['schema', 'release', 'recipient', 'purpose', 'ends', 'seal', 'collection', 'items', 'digest']);
  requireFact(raw.schema === 1, 'packet_schema', '发布物格式不受支持');
  id(raw.recipient, '接收方');
  id(raw.collection, '资料集');
  pick(raw.purpose, purposes, '用途');
  integer(raw.ends, 1, Number.MAX_SAFE_INTEGER, '结束时间');
  digest(raw.seal);
  const items = vector(raw.items, 1, 80, arrayEntry, (row) => row.id);
  requireFact(items.every((row, i) => i === 0 || items[i-1].id < row.id), 'packet_order', '资料顺序无效');
  const release = releaseOf(state, raw.release);
  const person = actorOf(state, actor);
  allowed(state, actor, person.id === raw.recipient ? 'recipient' : 'auditor', release.collection);
  const { digest: checksum, ...body } = raw;
  requireFact(digest(checksum) === hash(body), 'packet_hash', '发布物摘要不符');
  const record = Object.hasOwn(release.deliveries, raw.recipient) ? release.deliveries[raw.recipient] : null;
  requireFact(record && record.digest === checksum && release.seal === raw.seal && release.purpose === raw.purpose &&
    raw.collection === release.collection && release.ends === raw.ends,
  'packet_origin', '未找到对应发布及接收方的正式记录');
  return { release: release.id, digest: checksum, recipient: raw.recipient, issued: true,
    current: releaseStatus(state, release, at) === 'published',
    collected: record.collected, confirmed: Boolean(record.verified), stop: record.stop?.response ?? null };
}
