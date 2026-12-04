import { createHash } from 'node:crypto';

export class Rejection extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function requireFact(valid, code, message) {
  if (!valid) throw new Rejection(code, message);
}

export function fields(value, required, allowed = []) {
  requireFact(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype,
    'bad_object', '期待 JSON 对象');
  const keys = new Set([...required, ...allowed]);
  for (const key of required) {
    requireFact(Object.hasOwn(value, key), 'missing_field', '缺少 ' + key);
  }
  for (const key of Object.keys(value)) {
    requireFact(keys.has(key), 'unexpected_field', '未知字段 ' + key);
  }
  return value;
}

export function id(value, name = '代号') {
  requireFact(typeof value === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(value),
    'bad_id', name + ' 格式错误');
  return value;
}

export function digest(value) {
  requireFact(typeof value === 'string' && /^[0-9a-f]{64}$/.test(value), 'bad_digest', '需要小写 SHA-256');
  return value;
}

export function text(value, name = '备注', maximum = 300) {
  requireFact(typeof value === 'string' && value.length && value.length <= maximum && value.trim() === value &&
    !/[\p{Cc}\p{Cs}\p{Cf}]/u.test(value), 'bad_text', name + ' 格式错误');
  return value;
}

export function integer(value, min, max, name = '数值') {
  requireFact(Number.isSafeInteger(value) && min <= value && value <= max, 'bad_integer', name + ' 超限');
  return value;
}

export function pick(value, options, name) {
  requireFact(options.includes(value), 'bad_choice', name + ' 不支持');
  return value;
}

export function vector(value, min, max, decode, identity = null) {
  requireFact(Array.isArray(value) && value.length >= min && value.length <= max, 'bad_array', '列表数量超限');
  const items = value.map((item) => decode(item));
  if (identity) requireFact(new Set(items.map(identity)).size === items.length, 'duplicate_item', '列表有重复项');
  return items;
}

export function flag(value, name) {
  requireFact(typeof value === 'boolean', 'bad_boolean', name + ' 应为布尔');
  return value;
}

export function clock(value) {
  requireFact(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value),
    'bad_time', '应为 UTC 毫秒时刻');
  const parsed = Date.parse(value);
  requireFact(Number.isFinite(parsed) && new Date(parsed).toISOString() === value, 'bad_time', '无效日期');
  return parsed;
}

export const day = 86_400_000;
export const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const own = (table, key) => Object.hasOwn(table, key) ? table[key] : undefined;
export const dictionary = (items) => Object.fromEntries(items.map((item) => [item.id, item]));
export const ids = (value, min, max) => vector(value, min, max, id, (item) => item).sort(order);

function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.keys(value).sort(order).map((key) => [key, normalize(value[key])]));
  }
  requireFact(value === null || typeof value === 'string' || typeof value === 'boolean' ||
    Number.isSafeInteger(value), 'bad_json_value', '仅接受普通 JSON 与安全整数');
  return value;
}

export const canonical = (value) => JSON.stringify(normalize(value));
export const hash = (value) => createHash('sha256').update(canonical(value)).digest('hex');
