import { allowed, collectionOf } from '../rights/registry.mjs';
import { fields, id, integer, requireFact, text } from '../rights/values.mjs';
import { invalidate } from './outbox.mjs';

export function processExpired(state, actor, raw, context) {
  fields(raw, ['kind', 'collection', 'note'], ['after', 'limit']);
  const group = collectionOf(state, raw.collection);
  allowed(state, actor, 'steward', group.id);
  const reason = text(raw.note);
  const after = raw.after === undefined ? '' : id(raw.after, '游标');
  const limit = integer(raw.limit ?? 40, 1, 100, '每批数量');
  const candidates = Object.values(state.releases)
    .filter((item) => item.collection === group.id && !item.invalidated && item.ends <= context.now &&
      Object.keys(item.deliveries).length && item.id > after)
    .sort((left, right) => left.id < right.id ? -1 : 1);
  const started = [];
  for (const item of candidates.slice(0, limit)) {
    const triggered = invalidate(state, item, { kind: 'expiration', reference: item.id, reason, actor }, context.now);
    requireFact(triggered, 'expiration_sealed', '已有处置记录');
    started.push({ release: item.id, recipients: Object.keys(item.deliveries).sort() });
  }
  return { collection: group.id, started, next: candidates.length > limit ? started.at(-1).release : null };
}
