import { globalAudit } from '../rights/registry.mjs';
import { canonical, clock, digest, fields, hash, id, integer, requireFact, vector } from '../rights/values.mjs';
import { apply } from './transition.mjs';

export const genesis = '0'.repeat(64);
export const recordLimit = 1500;
export const archiveBytes = 8 * 1024 * 1024;

export function eventFromRow(row) {
  const entry = {
    position: row.seq, request: row.request, actor: row.actor, at: row.at, previous: row.previous,
    material: JSON.parse(row.material), answer: JSON.parse(row.answer),
  };
  requireFact(hash(entry) === row.digest && clock(entry.at) === row.utc, 'journal_integrity', '流水摘要不符');
  return { ...entry, digest: row.digest };
}

export function advance(prior, entry) {
  const { digest: checksum, ...record } = entry;
  requireFact(hash(record) === digest(checksum), 'journal_integrity', '传入记录摘要无效');
  requireFact(entry.position === prior.position + 1 && entry.previous === prior.head,
    'journal_sequence', '流水位置与父摘要须连续');
  const replay = apply(prior.state, entry);
  requireFact(canonical(replay.answer) === canonical(entry.answer),
    'journal_answer', '业务结论与原办理材料不符');
  return { position: entry.position, state: replay.state, head: entry.digest };
}

export const first = () => ({ position: 0, state: null, head: genesis });

function archiveEvent(entry) {
  fields(entry, ['position', 'request', 'actor', 'at', 'previous', 'material', 'answer', 'digest']);
  integer(entry.position, 1, recordLimit, '流水位置');
  id(entry.request);
  id(entry.actor);
  digest(entry.previous);
  clock(entry.at);
  return entry;
}

export function verifyArchive(bundle, external, actor) {
  fields(bundle, ['version', 'records']);
  fields(external, ['position', 'head']);
  requireFact(bundle.version === 1, 'archive_schema', '不支持此归档版本');
  const position = integer(external.position, 1, recordLimit, '可信位置');
  const head = digest(external.head);
  const records = vector(bundle.records, position, position, archiveEvent, (entry) => entry.request);
  const computed = records.reduce(advance, first());
  requireFact(computed.head === head, 'archive_anchor', '归档与独立检查点不符');
  globalAudit(computed.state, actor);
  return { ...computed, records };
}

export function pack(records) {
  const bundle = { version: 1, records };
  requireFact(records.length <= recordLimit && Buffer.byteLength(canonical(bundle)) + 1 <= archiveBytes,
    'archive_too_large', '完整前缀超过单次归档限制，请选较早位置');
  return bundle;
}
