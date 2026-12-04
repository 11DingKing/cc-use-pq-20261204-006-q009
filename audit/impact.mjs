import { grantOf } from '../rights/grants.mjs';
import { allowed, collectionOf } from '../rights/registry.mjs';
import { fields, id, integer, order, pick } from '../rights/values.mjs';
import { downstream, nodeOf } from '../lineage/nodes.mjs';
import { releaseStatus } from '../distribution/outbox.mjs';

function stopsOf(item) {
  const counts = { collected: 0, confirmed: 0, waiting: 0, review: 0, rejected: 0, acknowledged: 0 };
  for (const entry of Object.values(item.deliveries)) {
    counts.collected += 1;
    if (entry.verified) counts.confirmed += 1;
    if (!entry.stop) continue;
    if (!entry.stop.response) counts.waiting += 1;
    else if (!entry.stop.response.review) counts.review += 1;
    else if (entry.stop.response.review.decision === 'reject') counts.rejected += 1;
    else counts.acknowledged += 1;
  }
  return counts;
}

function summarize(state, item, time) {
  return { id: item.id, collection: item.collection, purpose: item.purpose, status: releaseStatus(state, item, time),
    recipients: item.recipients.length, invalidated: item.invalidated, ...stopsOf(item) };
}

export function selectPage(items, raw, defaultLength = 40) {
  const after = raw.after === undefined ? '' : id(raw.after, '游标');
  const length = integer(raw.limit ?? defaultLength, 1, 100, '页长');
  const selected = items.filter((item) => item.id > after).sort((a, b) => order(a.id, b.id));
  const page = selected.slice(0, length);
  return { total: items.length, items: page, next: selected.length > length ? page.at(-1).id : null };
}

export function influence(state, actor, raw, at) {
  fields(raw, ['kind', 'id'], ['limit', 'after']);
  const kind = pick(raw.kind, ['node', 'grant'], '影响对象');
  const grant = kind === 'grant' ? grantOf(state, raw.id) : null;
  const node = kind === 'node' ? nodeOf(state, raw.id) : nodeOf(state, grant.source);
  allowed(state, actor, 'auditor', node.collection);
  const affected = downstream(state, [node.id], true);
  const pins = new Set(affected.map(({ id }) => id));
  const releases = Object.values(state.releases).filter((record) => grant ?
    record.pinned.authorizations.some((link) => link.grant === grant.id) :
    record.items.some((id) => pins.has(id))).map((item) => summarize(state, item, at));
  return {
    kind, id: raw.id, node: node.id, descendants: affected.length - 1, releaseCount: releases.length,
    active: releases.filter((row) => row.status === 'published').length,
    ...selectPage(releases, raw),
  };
}

export function pendingStops(state, actor, raw) {
  fields(raw, ['collection'], ['limit', 'after', 'recipient']);
  const collection = collectionOf(state, raw.collection);
  allowed(state, actor, 'auditor', collection.id);
  const recipient = raw.recipient === undefined ? null : allowed(state, raw.recipient, 'recipient', collection.id).id;
  const rows = [];
  for (const item of Object.values(state.releases)) {
    if (item.collection !== collection.id || !item.invalidated) continue;
    const deliveries = Object.entries(item.deliveries).filter(([key, record]) =>
      (!recipient || key === recipient) && record.stop?.response?.review?.decision !== 'accept');
    if (!deliveries.length) continue;
    rows.push({
      id: item.id, stoppedAt: item.invalidated.at, cause: item.invalidated.kind,
      outstanding: deliveries.map(([id, entry]) => ({
        id, status: !entry.stop?.response ? 'waiting' :
          entry.stop.response.review?.decision === 'reject' ? 'needs_evidence' : 'awaiting_review',
      })).sort((a, b) => order(a.id, b.id)),
    });
  }
  return { collection: collection.id, ...selectPage(rows, raw) };
}
