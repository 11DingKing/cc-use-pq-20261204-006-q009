import { at, draft, grant, node, registry } from '../examples/scenario.mjs';
import { query } from '../audit/views.mjs';
import { checkPacket } from '../distribution/verification.mjs';
import { ArchiveLedger } from '../journal/sqlite.mjs';

export function setup(path = ':memory:', edit = null) {
  const db = new ArchiveLedger(path);
  const raw = registry();
  edit?.(raw);
  const submit = (request, actor, tick, material) => db.submit(actor, at(tick), request, material);
  const write = (request, actor, tick, material) => submit(request, actor, tick, material).answer;
  write('initialize', 'audit', 0, { kind: 'initialize', registry: raw });
  function ingest() {
    write('source-zh', 'curator', 1, node('zh', 'zh'));
    write('source-fr', 'curator', 2, node('fr', 'fr'));
    return write('aligned', 'curator', 3, node('aligned', 'zh', ['source-fr', 'source-zh']));
  }
  function authorize(options = {}) {
    write('zh-right', 'steward', 4, grant('source-zh', options));
    return write('fr-right', 'steward', 4, grant('source-fr', options));
  }
  const propose = (key = 'edition', tick = 6, options = {}) => write(key, 'curator', tick, draft(options));
  const approve = (draft, tick = 7, actor = 'reviewer', change = {}) =>
    write('review-' + draft.id, actor, tick, {
      kind: 'approve-release', release: draft.id, seal: draft.seal, decision: 'approve', note: '核对并批准', ...change,
    });
  const publish = (edition, tick = 10) =>
    write('publish-' + edition.id, 'curator', tick, { kind: 'publish-release', release: edition.id });
  const collect = (edition, actor = 'east', tick = 11) =>
    write('collect-' + edition.id + '-' + actor, actor, tick, { kind: 'collect', release: edition.id });
  const read = (view, args, tick, actor = 'audit') =>
    db.transact('read', () => query(db.state(), actor, { view, args }, at(tick)));
  const check = (doc, tick, actor = 'audit') =>
    db.transact('read', () => checkPacket(db.state(), actor, doc, Date.parse(at(tick))));
  function basic() {
    ingest();
    authorize();
    const edition = propose();
    approve(edition);
    publish(edition);
    return edition;
  }
  return { db, submit, write, ingest, authorize, propose, approve, publish, collect, read, check, basic };
}
