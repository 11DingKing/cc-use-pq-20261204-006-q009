#!/usr/bin/env node
import { resolve } from 'node:path';
import { query } from '../audit/views.mjs';
import { inspectState } from '../audit/invariants.mjs';
import { checkPacket } from '../distribution/verification.mjs';
import { archiveBytes } from '../journal/chain.mjs';
import { ArchiveLedger } from '../journal/sqlite.mjs';
import { clock, requireFact } from '../rights/values.mjs';
import { readJson } from './files.mjs';

const usage = `archive DB init ACTOR AT REQUEST REGISTRY.json
archive DB submit ACTOR AT REQUEST MATERIAL.json
archive DB query ACTOR AT QUERY.json
archive DB as-known ACTOR AT POSITION QUERY.json
archive DB verify-packet ACTOR AT PACKET.json
archive DB events ACTOR AFTER LIMIT
archive DB audit ACTOR
archive DB rebuild ACTOR
archive DB verify-state ACTOR
archive DB export ACTOR POSITION
archive DB restore ACTOR ARCHIVE.json CHECKPOINT.json`;

function arity(args, count) {
  requireFact(args.length === count, 'arguments', '参数数量不符，请用 --help');
}

function number(token) {
  requireFact(/^\d{1,16}$/.test(token ?? ''), 'arguments', '需要非负整数');
  return Number(token);
}

function dispatch(db, action, actor, args) {
  switch (action) {
    case 'init':
    case 'submit': {
      arity(args, 3);
      const [at, request, file] = args;
      const value = readJson(file);
      requireFact(action === 'init' || value?.kind !== 'initialize',
        'initialize_command', '名册须使用 init');
      return db.submit(actor, at, request, action === 'init' ? { kind: 'initialize', registry: value } : value);
    }
    case 'query': {
      arity(args, 2);
      const [at, file] = args;
      const raw = readJson(file);
      return db.transact('read', () => query(db.state(), actor, raw, at));
    }
    case 'as-known': {
      arity(args, 3);
      const [at, through, file] = args;
      const past = db.historical(actor, number(through));
      return { position: past.position, head: past.head,
        data: query(past.state, actor, readJson(file), at, { historical: true }) };
    }
    case 'verify-packet': {
      arity(args, 2);
      const [at, file] = args;
      const now = clock(at);
      const raw = readJson(file);
      return db.transact('read', () => {
        const state = db.state();
        requireFact(state && now >= state.at, 'history_required', '按当前台账核验发布物');
        return checkPacket(state, actor, raw, now);
      });
    }
    case 'events':
      arity(args, 2);
      return db.events(actor, number(args[0]), number(args[1]));
    case 'audit':
    case 'rebuild':
      arity(args, 0);
      return db.audit(actor, action === 'rebuild');
    case 'verify-state':
      arity(args, 0);
      return db.transact('read', () => {
        const state = db.state();
        requireFact(state, 'uninitialized', '尚未登记台账');
        return inspectState(state, actor);
      });
    case 'export':
      arity(args, 1);
      return db.export(actor, number(args[0]));
    case 'restore':
      arity(args, 2);
      return db.restore(actor, readJson(args[0], archiveBytes), readJson(args[1]));
    default:
      requireFact(false, 'arguments', '未知命令，请用 --help');
  }
}

function main([file, action, actor, ...args]) {
  if (!file || file === '--help') {
    console.log(usage);
    return;
  }
  requireFact(action && actor, 'arguments', '需指定操作和人员');
  process.umask(0o077);
  const db = new ArchiveLedger(resolve(file));
  try {
    const result = dispatch(db, action, actor, args);
    console.log(JSON.stringify(result));
    if (['projection_differs', 'inconsistent'].includes(result.status)) process.exitCode = 2;
  } finally {
    db.close();
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(JSON.stringify({ code: error.code ?? 'failed', message: error.message }) + '\n');
  process.exitCode = 1;
}
