import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { linkSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { at, draft, node, temp } from '../examples/scenario.mjs';
import { inspectState } from '../audit/invariants.mjs';
import { query } from '../audit/views.mjs';
import { readJson } from '../bin/files.mjs';
import { ArchiveLedger } from '../journal/sqlite.mjs';
import { setup } from './setup.mjs';

test('bounded UTF-8 reader accepts actual named files and refuses aliases', () => {
  temp((root) => {
    const file = join(root, 'actual.json');
    writeFileSync(file, '{"text":"录入"}');
    assert.deepEqual(readJson(file), { text: '录入' });
    assert.throws(() => readJson(file, 5), { code: 'file_kind' });
    const linked = join(root, 'linked.json');
    symlinkSync(file, linked);
    assert.throws(() => readJson(linked), { code: 'file_kind' });
    linkSync(file, join(root, 'same-inode.json'));
    assert.throws(() => readJson(file), { code: 'file_kind' });
    writeFileSync(join(root, 'bad.json'), Buffer.from([0x22, 0xff, 0x22]));
    assert.throws(() => readJson(join(root, 'bad.json')), { code: 'json_input' });
  });
});

test('only an exact request and original operator may reuse a journal request number', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const material = node('source', 'zh');
  const receipt = f.submit('source', 'curator', 2, material);
  const duplicate = f.submit('source', 'curator', 3, material);
  assert.equal(duplicate.duplicate, true);
  assert.equal(receipt.head, duplicate.head);
  assert.equal(receipt.position, duplicate.position);
  assert.throws(() => f.submit('source', 'steward', 3, material), { code: 'request_reuse' });
  assert.throws(() => f.submit('source', 'curator', 3, node('modified', 'zh')), { code: 'request_reuse' });
  assert.throws(() => f.submit('past', 'curator', 1, node('different', 'fr')), { code: 'clock_backwards' });
  assert.equal(f.db.audit('audit').position, 2);
});

test('past knowledge preserves approval without turning old material into a current copy', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const release = f.basic();
  f.collect(release);
  const checkpoint = f.db.audit('audit');
  f.write('withdraw', 'steward', 12, { kind: 'withdraw-grant', grant: 'zh-right', reason: '停止' });
  const history = f.db.historical('audit', checkpoint.position);
  const details = { view: 'detail', args: { release: release.id } };
  assert.equal(query(history.state, 'audit', details, at(11), { historical: true }).status, 'published');
  assert.equal(f.read('detail', details.args, 12).status, 'withdrawn');
  assert.throws(() => f.read('detail', details.args, 11), { code: 'history_required' });
  assert.throws(() => query(history.state, 'east', { view: 'packet', args: details.args }, at(11), { historical: true }),
    { code: 'historic_packet' });
  assert.throws(() => f.db.historical('local-audit', checkpoint.position), { code: 'actor_scope' });
  assert.throws(() => f.db.historical('audit', 99), { code: 'history_missing' });
});

test('deterministic replay rebuilds stale projection but rejects altered source rows', () => {
  temp((root) => {
    const file = join(root, 'database.sqlite');
    const f = setup(file);
    try {
      f.basic();
      const trusted = f.db.audit('audit');
      const other = new DatabaseSync(file);
      try {
        other.prepare('UPDATE materialized SET state=?').run('{}');
        assert.throws(() => f.db.state(), { code: 'projection_digest' });
        assert.equal(f.db.audit('audit').status, 'projection_differs');
        assert.equal(f.db.audit('audit', true).status, 'rebuilt');
        assert.equal(f.db.audit('audit').head, trusted.head);
        assert.equal(f.read('detail', { release: 'edition' }, 10).status, 'published');
        other.prepare('UPDATE journal SET utc=0 WHERE seq=2').run();
        assert.throws(() => f.db.audit('audit', true), { code: 'journal_integrity' });
        assert.throws(() => f.db.export('audit', 9), { code: 'journal_integrity' });
      } finally {
        other.close();
      }
    } finally {
      f.db.close();
    }
  });
});

test('trusted prefix restores only after replay and independent anchor verification', (t) => {
  const f = setup();
  const empty = new ArchiveLedger(':memory:');
  t.after(() => {
    f.db.close();
    empty.close();
  });
  const edition = f.basic();
  const point = f.db.audit('audit');
  const anchor = { position: point.position, head: point.head };
  const body = f.db.export('audit', point.position);
  f.collect(edition);
  assert.throws(() => f.db.export('local-audit', point.position), { code: 'actor_scope' });
  assert.throws(() => empty.restore('audit', body, { ...anchor, head: 'f'.repeat(64) }), { code: 'archive_anchor' });
  const changed = structuredClone(body);
  changed.records[2].answer.depth = 99;
  assert.throws(() => empty.restore('audit', changed, anchor), { code: 'journal_integrity' });
  assert.equal(empty.state(), null);
  assert.equal(empty.restore('audit', body, anchor).status, 'restored');
  assert.equal(empty.audit('audit').head, anchor.head);
  assert.deepEqual(empty.state().releases.edition.deliveries, {});
  assert.equal(empty.events('audit', 1, 1).items[0].request, 'source-zh');
  assert.equal(empty.events('audit', 1, 1).next, 2);
  assert.throws(() => empty.restore('audit', body, anchor), { code: 'restore_nonempty' });
});

test('invariant checks cite current unpropagated withdrawal and inconsistent receipt references', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const edition = f.basic();
  f.collect(edition);
  const state = f.db.state();
  assert.equal(inspectState(state, 'audit').status, 'consistent');
  state.releases.edition.deliveries.east.digest = '1'.repeat(64);
  state.grants['zh-right'].revoked = { at: Date.parse(at(11)) };
  const result = inspectState(state, 'audit');
  assert.deepEqual(result.issues.map((row) => row.field), ['unpropagated_stop', 'delivery']);
  assert.throws(() => inspectState(state, 'local-audit'), { code: 'actor_scope' });
});

function launch(path, request, data) {
  const entry = fileURLToPath(new URL('../bin/archive.mjs', import.meta.url));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, path, 'submit', 'east', at(11), request, '-']);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(JSON.parse(stdout));
      else reject(new Error(stderr));
    });
    child.stdin.end(JSON.stringify(data));
  });
}

test('two concurrent CLI collectors retry exactly once against the same SQLite ledger', async () => {
  const path = await mkdtemp(join(tmpdir(), 'language-concurrent-'));
  const file = join(path, 'shared.sqlite');
  try {
    const f = setup(file);
    f.basic();
    f.db.close();
    const material = { kind: 'collect', release: 'edition' };
    const attempts = await Promise.all([launch(file, 'the-copy', material), launch(file, 'the-copy', material)]);
    assert.deepEqual(attempts.map((record) => record.duplicate).sort(), [false, true]);
    assert.equal(attempts[0].head, attempts[1].head);
    const db = new ArchiveLedger(file);
    try {
      assert.equal(db.audit('audit').position, 10);
      assert.deepEqual(Object.keys(db.state().releases.edition.deliveries), ['east']);
    } finally {
      db.close();
    }
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});
