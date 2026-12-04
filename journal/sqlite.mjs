import { DatabaseSync } from 'node:sqlite';
import { canonical, clock, hash, id, integer, requireFact } from '../rights/values.mjs';
import { globalAudit } from '../rights/registry.mjs';
import { advance, eventFromRow, first, pack, recordLimit, verifyArchive } from './chain.mjs';
import { apply } from './transition.mjs';

const schema = `
  CREATE TABLE IF NOT EXISTS journal (
    seq INTEGER PRIMARY KEY, request TEXT NOT NULL UNIQUE, actor TEXT NOT NULL, at TEXT NOT NULL,
    utc INTEGER NOT NULL, previous TEXT NOT NULL, material TEXT NOT NULL CHECK(json_valid(material)),
    answer TEXT NOT NULL CHECK(json_valid(answer)), digest TEXT NOT NULL UNIQUE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS materialized (
    id INTEGER PRIMARY KEY CHECK(id=1), seq INTEGER NOT NULL REFERENCES journal(seq),
    head TEXT NOT NULL, state TEXT NOT NULL CHECK(json_valid(state)), digest TEXT NOT NULL
  ) STRICT;
`;

export class ArchiveLedger {
  constructor(file) {
    this.db = new DatabaseSync(file);
    try {
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
      this.db.exec(schema);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close() {
    this.db.close();
  }

  transact(intent, work) {
    this.db.exec(intent === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const answer = work();
      this.db.exec('COMMIT');
      return answer;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  newest() {
    const row = this.db.prepare('SELECT * FROM journal ORDER BY seq DESC LIMIT 1').get();
    return row ? eventFromRow(row) : null;
  }

  projection() {
    return this.db.prepare('SELECT * FROM materialized WHERE id=1').get();
  }

  state() {
    const last = this.newest();
    const view = this.projection();
    if (!last && !view) return null;
    requireFact(last && view && view.seq === last.position && view.head === last.digest,
      'projection_anchor', '物化状态与日志位置不一致');
    const state = JSON.parse(view.state);
    requireFact(hash(state) === view.digest && state.at === clock(last.at), 'projection_digest', '物化状态摘要不符');
    return state;
  }

  save({ position, head, state }) {
    this.db.prepare(`
      INSERT INTO materialized VALUES(1,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET seq=excluded.seq, head=excluded.head,
        state=excluded.state, digest=excluded.digest
    `).run(position, head, canonical(state), hash(state));
  }

  insert(entry) {
    this.db.prepare('INSERT INTO journal VALUES(?,?,?,?,?,?,?,?,?)')
      .run(entry.position, entry.request, entry.actor, entry.at, clock(entry.at), entry.previous,
        canonical(entry.material), canonical(entry.answer), entry.digest);
  }

  submit(actor, at, request, material) {
    id(actor);
    id(request);
    clock(at);
    return this.transact('write', () => {
      const state = this.state();
      const existing = this.db.prepare('SELECT * FROM journal WHERE request=?').get(request);
      if (existing) {
        const entry = eventFromRow(existing);
        requireFact(entry.actor === actor && canonical(entry.material) === canonical(material),
          'request_reuse', '请求号已被不同身份或不同内容使用');
        return { position: entry.position, head: entry.digest, duplicate: true, answer: entry.answer };
      }
      const last = this.newest();
      const next = apply(state, { actor, at, request, material });
      const entry = {
        position: (last?.position ?? 0) + 1, request, actor, at, previous: last?.digest ?? first().head,
        material, answer: next.answer,
      };
      const head = hash(entry);
      this.insert({ ...entry, digest: head });
      this.save({ position: entry.position, head, state: next.state });
      return { position: entry.position, head, duplicate: false, answer: next.answer };
    });
  }

  replay(through) {
    const rows = this.db.prepare('SELECT * FROM journal WHERE seq<=? ORDER BY seq').iterate(through);
    let result = first();
    for (const row of rows) result = advance(result, eventFromRow(row));
    return result;
  }

  historical(actor, through) {
    integer(through, 1, Number.MAX_SAFE_INTEGER, '历史位置');
    return this.transact('read', () => {
      const result = this.replay(through);
      requireFact(result.position === through, 'history_missing', '没有该历史位置');
      globalAudit(result.state, actor);
      return result;
    });
  }

  audit(actor, repair = false) {
    return this.transact(repair ? 'write' : 'read', () => {
      const computed = this.replay(Number.MAX_SAFE_INTEGER);
      requireFact(computed.state, 'uninitialized', '尚未登记台账');
      globalAudit(computed.state, actor);
      const stored = this.projection();
      const match = stored?.seq === computed.position && stored.head === computed.head &&
        stored.state === canonical(computed.state) && stored.digest === hash(computed.state);
      if (repair && !match) this.save(computed);
      return { position: computed.position, head: computed.head,
        status: match ? 'verified' : repair ? 'rebuilt' : 'projection_differs' };
    });
  }

  export(actor, through) {
    integer(through, 1, recordLimit, '归档位置');
    return this.transact('read', () => {
      const computed = this.replay(through);
      requireFact(computed.position === through, 'history_missing', '没有这个检查点');
      globalAudit(computed.state, actor);
      return pack(this.db.prepare('SELECT * FROM journal WHERE seq<=? ORDER BY seq')
        .all(through).map(eventFromRow));
    });
  }

  restore(actor, bundle, anchor) {
    return this.transact('write', () => {
      requireFact(!this.newest() && !this.projection(), 'restore_nonempty', '只能恢复空台账');
      const checked = verifyArchive(bundle, anchor, actor);
      for (const entry of checked.records) this.insert(entry);
      this.save(checked);
      return { position: checked.position, head: checked.head, status: 'restored' };
    });
  }

  events(actor, after, limit) {
    integer(after, 0, Number.MAX_SAFE_INTEGER, '起始位置');
    integer(limit, 1, 120, '页长');
    return this.transact('read', () => {
      const state = this.state();
      requireFact(state, 'uninitialized', '尚未登记台账');
      globalAudit(state, actor);
      const rows = this.db.prepare('SELECT * FROM journal WHERE seq>? ORDER BY seq LIMIT ?').all(after, limit + 1);
      const items = rows.slice(0, limit).map(eventFromRow).map(({ position, request, actor, at, material, digest }) =>
        ({ position, request, actor, at, kind: material.kind, digest }));
      return { items, next: rows.length > limit ? items.at(-1).position : null };
    });
  }
}
