import { dictionary, fields, id, ids, integer, own, pick, requireFact, text, vector } from './values.mjs';

export const purposes = ['teaching', 'replication', 'comparison'];
export const roles = ['curator', 'steward', 'reviewer', 'recipient', 'auditor'];

function collection(raw) {
  fields(raw, ['id', 'name', 'languages', 'minimumSources']);
  return { id: id(raw.id), name: text(raw.name, '资料集'),
    languages: ids(raw.languages, 1, 30),
    minimumSources: integer(raw.minimumSources, 1, 30, '最低独立来源数') };
}

function person(raw) {
  fields(raw, ['id', 'collections', 'roles']);
  return { id: id(raw.id), collections: ids(raw.collections, 1, 30),
    roles: vector(raw.roles, 1, roles.length, (value) => pick(value, roles, '角色'), (value) => value).sort() };
}

export function loadRegistry(raw) {
  fields(raw, ['name', 'collections', 'people']);
  const collections = dictionary(vector(raw.collections, 1, 30, collection, (item) => item.id));
  const people = dictionary(vector(raw.people, 1, 200, person, (item) => item.id));
  for (const actor of Object.values(people)) {
    requireFact(actor.collections.every((key) => own(collections, key)),
      'unknown_collection', '人员授权引用未知资料集');
  }
  for (const key of Object.keys(collections)) {
    const actors = Object.values(people).filter(({ collections }) => collections.includes(key));
    for (const role of roles) {
      requireFact(actors.some((actor) => actor.roles.includes(role)),
        'role_unfilled', '资料集缺少角色 ' + key + '/' + role);
    }
    requireFact(actors.some((actor) => actor.roles.includes('curator') && actors.some((other) =>
      other.id !== actor.id && other.roles.includes('reviewer'))),
    'independence', '资料集需要独立编审');
  }
  return { name: text(raw.name, '机构'), collections, people };
}

export function collectionOf(state, key) {
  const result = own(state.registry.collections, id(key, '资料集'));
  requireFact(result, 'unknown_collection', '没有此资料集');
  return result;
}

export function actorOf(state, key) {
  const result = own(state.registry.people, id(key, '人员'));
  requireFact(result, 'unknown_actor', '没有此人员');
  return result;
}

export function allowed(state, actor, role, collection) {
  const subject = actorOf(state, actor);
  requireFact(subject.collections.includes(collection) && subject.roles.includes(role),
    'actor_scope', '人员无此资料集的操作权');
  return subject;
}

export function globalAudit(state, actor) {
  const subject = actorOf(state, actor);
  requireFact(subject.roles.includes('auditor') &&
    Object.keys(state.registry.collections).every((key) => subject.collections.includes(key)),
  'actor_scope', '仅全站审计人员可办理');
}
