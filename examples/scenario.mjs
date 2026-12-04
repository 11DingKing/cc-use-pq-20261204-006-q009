import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash } from '../rights/values.mjs';

export const at = (step) => new Date(Date.UTC(2026, 11, 4, 4, step)).toISOString();

export function registry() {
  const both = ['readings', 'retellings'];
  return {
    name: '合成资料中心',
    collections: [
      { id: 'readings', name: '多语种阅读', languages: ['en', 'fr', 'zh'], minimumSources: 1 },
      { id: 'retellings', name: '分组复述', languages: ['fr', 'zh'], minimumSources: 1 },
    ],
    people: [
      { id: 'curator', collections: both, roles: ['curator', 'reviewer'] },
      { id: 'steward', collections: both, roles: ['steward'] },
      { id: 'reviewer', collections: both, roles: ['reviewer'] },
      { id: 'audit', collections: both, roles: ['auditor'] },
      { id: 'local-audit', collections: ['readings'], roles: ['auditor'] },
      { id: 'east', collections: ['readings'], roles: ['recipient'] },
      { id: 'west', collections: both, roles: ['recipient'] },
    ],
  };
}

export function node(label, lang, parents = [], options = {}) {
  return {
    kind: 'node', collection: 'readings', form: parents.length ? 'alignment' : 'source',
    language: lang, content: hash({ synthetic: label }), parents, name: '合成片段 ' + label, ...options,
  };
}

export function grant(source, options = {}) {
  return {
    kind: 'grant', source, purpose: 'comparison', recipients: ['east', 'west'],
    starts: at(5), ends: at(100), derivatives: true, note: '合成资料用途许可', ...options,
  };
}

export function draft(options = {}) {
  return {
    kind: 'propose-release', collection: 'readings', purpose: 'comparison',
    recipients: ['east', 'west'], items: ['aligned'], languages: ['fr', 'zh'],
    starts: at(10), ends: at(30), note: '封存资料摘要', ...options,
  };
}

export function temp(work) {
  const directory = mkdtempSync(join(tmpdir(), 'language-provenance-'));
  try {
    return work(directory);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}
