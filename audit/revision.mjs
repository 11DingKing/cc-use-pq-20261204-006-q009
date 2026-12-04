import { releaseOf } from '../distribution/outbox.mjs';
import { allowed, collectionOf } from '../rights/registry.mjs';
import { fields, own, requireFact } from '../rights/values.mjs';
import { selectPage } from './impact.mjs';

function switchStage(delivery) {
  if (!delivery?.switch) return null;
  if (!delivery.switch.review) return 'awaiting_review';
  return delivery.switch.review.decision === 'accept' ? 'switched' : 'needs_evidence';
}

// 审核视角：逐接收人区分 领了新内容 / 已正式切换 / 旧内容因独立安全变更被停用。
export function revisionMatrix(state, actor, raw) {
  fields(raw, ['release'], ['limit', 'after', 'status']);
  const successor = releaseOf(state, raw.release);
  requireFact(successor.revision, 'unknown_revision', '该发布单不是换版后继版');
  allowed(state, actor, 'auditor', successor.collection);
  const predecessor = releaseOf(state, successor.revision.supersedes);
  const selected = successor.recipients.map((recipient) => {
    const old = own(predecessor.deliveries, recipient);
    const delivery = own(successor.deliveries, recipient);
    let status;
    if (delivery?.switch?.review?.decision === 'accept') status = 'switched';
    else if (delivery?.switch) status = switchStage(delivery);
    else if (delivery) status = 'revised_collected';
    else if (old) status = 'old_only';
    else status = 'not_collected';
    const independentStop = old?.stop ?? null;
    return {
      id: recipient,
      oldIssued: old?.collected ?? null,
      revisedIssued: delivery?.collected ?? null,
      confirmedCollection: delivery?.verified?.observed ?? null,
      switch: delivery?.switch?.observed ?? null,
      switchReview: delivery?.switch?.review?.at ?? null,
      retired: old?.retired ?? null,
      independentStop: independentStop ? {
        at: independentStop.at, cause: independentStop.cause, reference: independentStop.reference,
        resolved: independentStop.response?.review?.decision === 'accept',
      } : null,
      status,
    };
  });
  const counts = {};
  for (const row of selected) counts[row.status] = (counts[row.status] ?? 0) + 1;
  return {
    release: successor.id, supersedes: predecessor.id, recipients: successor.recipients.length, counts,
    replacement: successor.revision.replacement, revisionNote: successor.revision.revisionNote,
    ...selectPage(selected.filter((row) => raw.status === undefined || row.status === raw.status), raw),
  };
}

// 接收人视角：列出本人需要办理的换版事项（领取、确认切换、补正）。
export function revisionInbox(state, actor, raw) {
  fields(raw, ['collection'], ['after', 'limit']);
  const group = collectionOf(state, raw.collection);
  allowed(state, actor, 'recipient', group.id);
  const rows = [];
  for (const successor of Object.values(state.releases)) {
    if (successor.collection !== group.id || !successor.revision ||
      successor.invalidated || successor.approved?.decision === 'deny' || !successor.published) {
      continue;
    }
    if (!successor.recipients.includes(actor)) continue;
    const predecessor = releaseOf(state, successor.revision.supersedes);
    const old = own(predecessor.deliveries, actor);
    const delivery = own(successor.deliveries, actor);
    const stage = switchStage(delivery);
    let action = null;
    if (!delivery) action = 'collect_revision';
    else if (!delivery.verified) action = 'confirm_collection';
    else if (old && stage === null) action = 'confirm_switch';
    else if (stage === 'needs_evidence') action = 'resubmit_switch';
    if (!action) continue;
    rows.push({
      id: successor.id, supersedes: predecessor.id, action,
      oldIssued: old?.collected ?? null, revisedIssued: delivery?.collected ?? null,
      oldRetired: old?.retired ?? null, ends: successor.ends,
    });
  }
  return { collection: group.id, ...selectPage(rows, raw) };
}

// 审核凭据：原清单凭据（原发布单 seal、原包摘要）与实际修订凭据（换版 seal、对应关系、修订说明）并列。
export function revisionEvidence(state, actor, raw) {
  fields(raw, ['release']);
  const successor = releaseOf(state, raw.release);
  requireFact(successor.revision, 'unknown_revision', '该发布单不是换版后继版');
  allowed(state, actor, 'auditor', successor.collection);
  const predecessor = releaseOf(state, successor.revision.supersedes);
  return {
    predecessor: {
      release: predecessor.id, seal: predecessor.seal, purpose: predecessor.purpose,
      recipients: predecessor.recipients, languages: predecessor.languages,
      starts: predecessor.starts, ends: predecessor.ends, items: predecessor.items,
    },
    revision: {
      release: successor.id, seal: successor.seal,
      replacement: successor.revision.replacement, note: successor.revision.revisionNote,
      items: successor.items, published: successor.published?.at ?? null,
    },
  };
}
