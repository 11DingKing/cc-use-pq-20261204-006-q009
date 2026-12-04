import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { Rejection, requireFact } from '../rights/values.mjs';

function readBounded(file, limit) {
  const chunks = [];
  let size = 0;
  for (;;) {
    const buffer = Buffer.alloc(Math.min(32 * 1024, limit - size + 1));
    const read = readSync(file, buffer, 0, buffer.length, null);
    if (read === 0) break;
    size += read;
    requireFact(size <= limit, 'input_bytes', '输入超限');
    chunks.push(buffer.subarray(0, read));
  }
  return Buffer.concat(chunks, size);
}

function parse(data) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    throw new Rejection('json_input', '输入不是有效 UTF-8 JSON');
  }
}

export function readJson(path, limit = 1024 * 1024) {
  requireFact(path, 'input_missing', '请提供 JSON 文件或 -');
  if (path === '-') return parse(readBounded(0, limit));
  const before = lstatSync(path);
  requireFact(before.isFile() && before.nlink === 1 && before.size <= limit,
    'file_kind', '仅使用单一链接的有界普通文件');
  const handle = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(handle);
    requireFact(opened.isFile() && opened.dev === before.dev && opened.ino === before.ino && opened.nlink === 1,
      'file_changed', '输入在打开前发生改变');
    const data = readBounded(handle, limit);
    const after = fstatSync(handle);
    requireFact(opened.size === data.length && opened.size === after.size &&
      opened.ctimeMs === after.ctimeMs && opened.mtimeMs === after.mtimeMs,
    'file_changed', '输入在读取时发生改变');
    return parse(data);
  } finally {
    closeSync(handle);
  }
}
