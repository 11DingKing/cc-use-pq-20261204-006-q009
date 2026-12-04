import { nodeOf } from '../lineage/nodes.mjs';
import { allowed, purposes } from './registry.mjs';
import { clock, day, fields, flag, id, ids, own, pick, requireFact, text } from './values.mjs';

export function grantOf(state, key) {
  const record = own(state.grants, id(key, '授权'));
  requireFact(record, 'unknown_grant', '没有此授权');
  return record;
}

export function grantSources(state, actor, raw, context) {
  fields(raw, ['kind', 'source', 'purpose', 'recipients', 'starts', 'ends', 'derivatives', 'note']);
  const source = nodeOf(state, raw.source);
  requireFact(source.form === 'source', 'source_required', '只给原始资料登记授权');
  allowed(state, actor, 'steward', source.collection);
  const purpose = pick(raw.purpose, purposes, '用途');
  const recipients = ids(raw.recipients, 1, 40);
  for (const recipient of recipients) allowed(state, recipient, 'recipient', source.collection);
  const start = clock(raw.starts);
  const end = clock(raw.ends);
  requireFact(start >= context.now && end > start && end <= start + 180 * day,
    'grant_window', '权限只能前瞻生效且最长 180 日');
  const grant = {
    id: context.request, source: source.id, collection: source.collection, purpose, recipients,
    start, end, derivatives: flag(raw.derivatives, '可供派生'), recordedAt: context.now,
    by: actor, note: text(raw.note), revoked: null,
  };
  state.grants[grant.id] = grant;
  return { id: grant.id, source: grant.source, status: 'registered', start, end };
}

export function fits(grant, { from, until, source, purpose, recipient, derivative }) {
  return grant.source === source && grant.purpose === purpose &&
    grant.recipients.includes(recipient) && grant.start <= from && grant.end >= until &&
    (!derivative || grant.derivatives) && !grant.revoked;
}

export function chooseGrant(state, requirement) {
  const valid = Object.values(state.grants).filter((grant) => fits(grant, requirement));
  valid.sort((a, b) => b.end - a.end || a.recordedAt - b.recordedAt || (a.id < b.id ? -1 : 1));
  return valid[0] ?? null;
}

export function withdrawGrant(state, actor, raw, context) {
  fields(raw, ['kind', 'grant', 'reason']);
  const grant = grantOf(state, raw.grant);
  allowed(state, actor, 'steward', grant.collection);
  requireFact(!grant.revoked, 'grant_already_revoked', '授权已撤回');
  grant.revoked = { at: context.now, actor, reason: text(raw.reason) };
  return grant.id;
}
