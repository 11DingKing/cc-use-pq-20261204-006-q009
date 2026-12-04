import { allowed, collectionOf } from '../rights/registry.mjs';
import { digest, fields, hash, id, ids, own, pick, requireFact, text } from '../rights/values.mjs';

export const forms = ['source', 'transcript', 'alignment', 'summary'];

export function nodeOf(state, key) {
  const node = own(state.nodes, id(key, '资料'));
  requireFact(node, 'unknown_node', '没有此资料');
  return node;
}

function validateLinks(form, parents, collection, language) {
  requireFact(form === 'source' ? parents.length === 0 :
    form === 'alignment' ? parents.length >= 2 : parents.length >= 1,
  'parent_count', '派生关系不符合资料类型');
  requireFact(parents.every((parent) => parent.collection === collection),
    'parent_scope', '不同资料集应先独立授权后登记');
  requireFact(form !== 'transcript' || parents.every((parent) => parent.language === language),
    'language_scope', '同语种转写的上游必须是同语言');
  requireFact(form !== 'alignment' || new Set(parents.map((parent) => parent.language)).size >= 2,
    'alignment_languages', '对齐必须含至少两种语言');
}

export function recordNode(state, actor, raw, context) {
  fields(raw, ['kind', 'collection', 'form', 'language', 'content', 'parents', 'name']);
  const group = collectionOf(state, raw.collection);
  allowed(state, actor, 'curator', group.id);
  const language = id(raw.language, '语种');
  requireFact(group.languages.includes(language), 'language_scope', '语种不在资料集范围');
  const form = pick(raw.form, forms, '资料类型');
  const parents = ids(raw.parents, 0, 12).map((key) => nodeOf(state, key));
  validateLinks(form, parents, group.id, language);
  const content = digest(raw.content);
  requireFact(!Object.values(state.nodes).some((node) => node.collection === group.id && node.content === content),
    'duplicate_content', '同一资料集的摘要已登记');
  const depth = parents.length ? Math.max(...parents.map((parent) => parent.depth)) + 1 : 0;
  requireFact(depth <= 20, 'lineage_depth', '资料图深度超限');
  const sources = form === 'source' ? [context.request] :
    [...new Set(parents.flatMap((parent) => parent.sources))].sort();
  requireFact(sources.length <= 100, 'lineage_width', '资料派生来源过多');
  const node = { id: context.request, collection: group.id, form, language, content,
    name: text(raw.name, '资料名称'), parents: parents.map((parent) => parent.id), sources, depth,
    recorded: context.now, author: actor };
  state.nodes[node.id] = node;
  return { id: node.id, fingerprint: hash(node), sources: node.sources, depth };
}

export function closure(state, roots) {
  const nodes = new Map();
  const pending = [...roots];
  while (pending.length) {
    const id = pending.pop();
    if (nodes.has(id)) continue;
    const entry = nodeOf(state, id);
    nodes.set(id, entry);
    pending.push(...entry.parents);
  }
  return [...nodes.values()].sort((a, b) => a.depth - b.depth || (a.id < b.id ? -1 : 1));
}

export function downstream(state, ids, include = false) {
  const affected = new Set(ids);
  const found = [];
  for (const entry of Object.values(state.nodes).sort((a, b) => a.depth - b.depth)) {
    if (entry.parents.some((parent) => affected.has(parent)) || (include && affected.has(entry.id))) {
      affected.add(entry.id);
      found.push(entry);
    }
  }
  return found;
}
