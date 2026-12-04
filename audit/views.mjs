import { compareRelease, grantInventory, releaseEvidence } from './explain.mjs';
import { noticeInbox, resolutionHistory } from './recipient.mjs';
import { previewStop, receiptMatrix } from './preview.mjs';
import { revisionEvidence, revisionInbox, revisionMatrix } from './revision.mjs';
import { languageCoverage, nextWindow } from '../lineage/scope.mjs';
import { closure, nodeOf } from '../lineage/nodes.mjs';
import { scan } from '../lineage/vetting.mjs';
import { allowed, collectionOf } from '../rights/registry.mjs';
import { clock, fields, own, requireFact } from '../rights/values.mjs';
import { download } from '../distribution/receipts.mjs';
import { intended, releaseOf, releaseStatus } from '../distribution/outbox.mjs';
import { influence, pendingStops, selectPage } from './impact.mjs';

function lineage(state, actor, raw) {
  fields(raw, ['node']);
  const item = nodeOf(state, raw.node);
  allowed(state, actor, 'auditor', item.collection);
  return { id: item.id, nodes: closure(state, [item.id]).map((node) => ({
    id: node.id, form: node.form, language: node.language, parents: node.parents,
    depth: node.depth, held: Boolean(own(state.holds, node.id) && !state.holds[node.id].recovered),
  })) };
}

function coverage(state, actor, raw, at) {
  fields(raw, ['collection', 'purpose', 'recipients', 'items', 'languages', 'starts', 'ends']);
  const target = intended(state, raw, at);
  allowed(state, actor, 'curator', target.collection);
  const result = scan(state, target);
  const { authorizations, graph, sources, ...visible } = result;
  return { ...visible, matchingAuthorizations: authorizations.length, checkedNodes: graph.length,
    independentSources: sources.length };
}

function detail(state, actor, raw, at) {
  fields(raw, ['release']);
  const item = releaseOf(state, raw.release);
  allowed(state, actor, 'auditor', item.collection);
  return { ...item, status: releaseStatus(state, item, at) };
}

function releases(state, actor, raw, at) {
  fields(raw, ['collection'], ['limit', 'after', 'status']);
  const group = collectionOf(state, raw.collection);
  allowed(state, actor, 'auditor', group.id);
  const rows = Object.values(state.releases).filter((item) => item.collection === group.id)
    .map((item) => ({
      id: item.id, status: releaseStatus(state, item, at), purpose: item.purpose,
      deadline: item.ends, held: Boolean(item.invalidated), recipients: item.recipients.length,
    }));
  const statusCounts = {};
  for (const item of rows) statusCounts[item.status] = (statusCounts[item.status] ?? 0) + 1;
  const candidates = raw.status === undefined ? rows : rows.filter((item) => item.status === raw.status);
  return { collection: group.id, statusCounts, ...selectPage(candidates, raw) };
}

function myDeliveries(state, actor, raw, at) {
  fields(raw, ['collection'], ['limit', 'after']);
  const group = collectionOf(state, raw.collection);
  allowed(state, actor, 'recipient', group.id);
  const rows = [];
  for (const item of Object.values(state.releases)) {
    if (item.collection !== group.id || !item.recipients.includes(actor)) continue;
    const delivery = own(item.deliveries, actor) ?? null;
    const status = releaseStatus(state, item, at);
    if (!delivery && status !== 'published') continue;
    rows.push({ id: item.id, purpose: item.purpose, status, delivery, ends: item.ends });
  }
  return { recipient: actor, ...selectPage(rows, raw) };
}

function holdHistory(state, actor, raw) {
  fields(raw, ['node'], ['after', 'limit']);
  const node = nodeOf(state, raw.node);
  allowed(state, actor, 'auditor', node.collection);
  return { node: node.id, ...selectPage(Object.values(state.holdHistory).filter((entry) =>
    entry.node === node.id), raw) };
}

const views = { lineage, coverage, detail, releases, influence, 'pending-stops': pendingStops,
  'my-deliveries': myDeliveries, 'hold-history': holdHistory, packet: download,
  'next-window': nextWindow, 'language-coverage': languageCoverage,
  'preview-stop': previewStop, 'receipt-matrix': receiptMatrix, 'release-evidence': releaseEvidence, 'compare-releases': compareRelease,
  'grant-inventory': grantInventory, 'notice-inbox': noticeInbox, 'resolution-history': resolutionHistory,
  'revision-matrix': revisionMatrix, 'revision-inbox': revisionInbox, 'revision-evidence': revisionEvidence,
};

export function query(state, actor, raw, atValue, { historical = false } = {}) {
  requireFact(state, 'uninitialized', '尚未登记台账');
  fields(raw, ['view', 'args']);
  const at = clock(atValue);
  requireFact(at >= state.at, 'history_required', '早期查询须固定认知位置');
  requireFact(!historical || raw.view !== 'packet', 'historic_packet', '历史查询仅保留审计与回证');
  const view = own(views, raw.view);
  requireFact(view, 'unknown_view', '无此查询');
  return view(state, actor, raw.args, at);
}
