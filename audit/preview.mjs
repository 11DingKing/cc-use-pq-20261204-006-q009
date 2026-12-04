import { releaseOf, releaseStatus } from '../distribution/outbox.mjs';
import { nodeOf, downstream } from '../lineage/nodes.mjs';
import { grantOf } from '../rights/grants.mjs';
import { allowed } from '../rights/registry.mjs';
import { fields, own, pick, requireFact } from '../rights/values.mjs';
import { selectPage } from './impact.mjs';

function selector(state, raw) {
  const kind = pick(raw.kind, ['node', 'grant', 'release'], '停用对象');
  if (kind === 'node') {
    const node = nodeOf(state, raw.id);
    const records = downstream(state, [node.id], true);
    return { collection: node.collection, affected: records.map(({ id }) => id),
      match: (release) => release.pinned.graph.includes(node.id) };
  }
  if (kind === 'grant') {
    const entry = grantOf(state, raw.id);
    return { collection: entry.collection, affected: [entry.source],
      match: (release) => release.pinned.authorizations.some((row) => row.grant === entry.id) };
  }
  const entry = releaseOf(state, raw.id);
  return { collection: entry.collection, affected: entry.items,
    match: (release) => release.id === entry.id };
}

function exposure(release, at) {
  const delivered = Object.entries(release.deliveries);
  const active = release.starts <= at && at < release.ends;
  const possible = !active || !release.published ? [] :
    release.recipients.filter((id) => !own(release.deliveries, id));
  return { delivered: delivered.map(([id]) => id).sort(), possible,
    verified: delivered.filter(([, entry]) => entry.verified).map(([id]) => id).sort() };
}

export function previewStop(state, actor, raw, at) {
  fields(raw, ['kind', 'id'], ['limit', 'after']);
  const target = selector(state, raw);
  allowed(state, actor, 'steward', target.collection);
  const found = [];
  const totals = { pendingReview: 0, pendingStart: 0, copies: 0, confirmed: 0, avoided: 0 };
  for (const release of Object.values(state.releases)) {
    if (!target.match(release)) continue;
    const stage = releaseStatus(state, release, at);
    if (stage === 'denied' || stage === 'withdrawn') continue;
    const status = exposure(release, at);
    if (stage === 'expired' && !status.delivered.length) continue;
    if (stage === 'proposed') totals.pendingReview += 1;
    if (stage === 'approved') totals.pendingStart += 1;
    totals.copies += status.delivered.length;
    totals.confirmed += status.verified.length;
    totals.avoided += status.possible.length;
    found.push({ id: release.id, purpose: release.purpose, stage, ...status });
  }
  return { kind: raw.kind, id: raw.id, affectedNodes: target.affected.length, totals, ...selectPage(found, raw) };
}

function classifyProof(record) {
  if (!record) return 'no_collection';
  if (!record.stop) return record.verified ? 'collected_and_confirmed' : 'awaiting_collection_proof';
  if (!record.stop.response) return 'stop_notice';
  if (!record.stop.response.review) return 'stop_review';
  return record.stop.response.review.decision === 'accept' ? 'stopped' : 'stop_rejected';
}

export function receiptMatrix(state, actor, raw) {
  fields(raw, ['release'], ['limit', 'after', 'status']);
  const item = releaseOf(state, raw.release);
  allowed(state, actor, 'auditor', item.collection);
  const selected = item.recipients.map((recipient) => {
    const record = own(item.deliveries, recipient);
    return {
      id: recipient, status: classifyProof(record), issued: record?.collected ?? null,
      confirmed: record?.verified?.observed ?? null,
      stop: record?.stop?.at ?? null, finalReview: record?.stop?.response?.review?.at ?? null,
    };
  });
  const counts = {};
  for (const row of selected) counts[row.status] = (counts[row.status] ?? 0) + 1;
  if (raw.status !== undefined) {
    requireFact(typeof raw.status === 'string', 'bad_choice', '状态须为字符串');
  }
  return { release: item.id, recipients: item.recipients.length, counts,
    ...selectPage(selected.filter((row) => raw.status === undefined || row.status === raw.status), raw) };
}
