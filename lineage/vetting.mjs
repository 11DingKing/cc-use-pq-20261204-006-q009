import { chooseGrant, fits, grantOf } from '../rights/grants.mjs';
import { collectionOf } from '../rights/registry.mjs';
import { clock, day, order, own, requireFact } from '../rights/values.mjs';
import { closure, nodeOf } from './nodes.mjs';

export function scan(state, target) {
  const policy = collectionOf(state, target.collection);
  const releases = target.items.map((id) => nodeOf(state, id));
  requireFact(releases.every((node) => node.collection === policy.id), 'item_scope', '包内资料跨资料集');
  const graph = closure(state, target.items);
  const held = graph.filter((node) => own(state.holds, node.id) && !state.holds[node.id].recovered);
  const requirements = new Map();
  for (const entry of releases) {
    for (const source of entry.sources) {
      const derive = entry.id !== source;
      requirements.set(source, derive || requirements.get(source) === true);
    }
  }
  const sources = [...requirements.keys()].sort(order);
  const coverage = {};
  for (const source of sources) {
    const language = state.nodes[source].language;
    coverage[language] = (coverage[language] ?? 0) + 1;
  }
  const missingLanguages = target.languages.filter((key) => (coverage[key] ?? 0) < policy.minimumSources);
  const missing = [];
  const authorizations = [];
  for (const source of sources) {
    for (const recipient of target.recipients) {
      const scope = { source, recipient, derivative: requirements.get(source), purpose: target.purpose,
        from: target.starts, until: target.ends };
      const grant = chooseGrant(state, scope);
      if (grant) authorizations.push({ source, recipient, derivative: scope.derivative, grant: grant.id });
      else missing.push({ source, recipient, derivative: scope.derivative });
    }
  }
  return {
    authorizations, missing, coverage, missingLanguages, held: held.map((node) => node.id),
    graph: graph.map((node) => node.id), sources,
    ok: !held.length && !missingLanguages.length && !missing.length,
  };
}

export function recheck(state, release) {
  const invalid = [];
  const held = release.pinned.graph.filter((key) => own(state.holds, key) && !state.holds[key].recovered);
  for (const link of release.pinned.authorizations) {
    const grant = grantOf(state, link.grant);
    if (!fits(grant, { ...link, purpose: release.purpose, from: release.starts, until: release.ends })) {
      invalid.push({ grant: grant.id, recipient: link.recipient, source: link.source });
    }
  }
  return { ok: !invalid.length && !held.length, invalid, held };
}

export function timeWindow(raw, now) {
  const starts = clock(raw.starts);
  const ends = clock(raw.ends);
  requireFact(starts >= now && starts <= now + 14 * day && starts < ends && ends <= starts + 30 * day,
    'release_window', '发布开始须在两周内，发布期最长30日');
  return { starts, ends };
}
