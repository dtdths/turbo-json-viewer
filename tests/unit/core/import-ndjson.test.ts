/**
 * core/import — NDJSON / JSONL 导入与内嵌转义 JSON 解包（ADR-0035 §2.2 / §2.3）。
 *
 * 覆盖：
 *   - NDJSON 触发规则（≥2 有效记录；.ndjson/.jsonl + ≥1）与整文优先规则；
 *   - 原始行号 / 绝对偏移（CRLF、空行、空白行）；
 *   - 中间坏行精确行列、末行 EOF 截断修复（绝对偏移）、非 EOF 不修复、关闭修复；
 *   - 未达触发阈值时回退既有单文档流程（含整文修复）；
 *   - 转义文本解包 helpers 与显式 `unescape: true` / 通用 PARSE 的 unescapeCandidate 标记。
 */
import { describe, expect, it } from 'vitest';
import { CoreError } from '../../../src/protocol/errors';
import {
  decodeEscapedJsonText,
  isUnescapeCandidate,
  loadDocument,
  unescapeJsonTextToObject,
} from '../../../src/core/import';
import type { LoadDocumentInput } from '../../../src/core/import';
import { repairTruncatedJson } from '../../../src/core/repair';
import { INSPECT_EMBEDDED_JSON_MAX_CHARS } from '../../../src/protocol/versions';

/** 无外层引号的转义文本（场景 B 的形态） */
const ESCAPED_OBJ = String.raw`{\"a\":1}`;
const ESCAPED_ARR = String.raw`[\"x\",2]`;
const ESCAPED_NESTED = String.raw`{\"a\":{\"b\":[1,true,null]}}`;
const ESCAPED_INVALID = String.raw`{\"a\":}`;
const ESCAPED_TRUNCATED = String.raw`{\"a\":1`;
const DECODED_OBJ = '{"a":1}';
const DECODED_ARR = '["x",2]';

type LoadOpts = Partial<Pick<LoadDocumentInput, 'name' | 'repair' | 'unescape'>>;

function load(data: string, opts: LoadOpts = {}): ReturnType<typeof loadDocument> {
  return loadDocument({ source: 'paste', data, name: 'data.json', ...opts });
}

function failureOf(data: string, opts: LoadOpts = {}): CoreError {
  try {
    load(data, opts);
  } catch (err) {
    expect(err).toBeInstanceOf(CoreError);
    return err as CoreError;
  }
  throw new Error('expected loadDocument to throw');
}

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).byteLength;

/** 把一段合法 JSON 文本编码成「无外层引号的转义文本」 */
function escapedContent(jsonText: string): string {
  return JSON.stringify(jsonText).slice(1, -1);
}

describe('loadDocument — NDJSON 触发与数据形态', () => {
  it('多行 2 条记录（无扩展名）→ 顶层数组 + format ndjson + ndjsonLines', () => {
    const text = '{"a":1}\n{"b":2}';
    const result = load(text);
    expect(result.value).toEqual([{ a: 1 }, { b: 2 }]);
    expect(result.meta).toEqual({
      name: 'data.json',
      bytes: utf8Bytes(text),
      source: 'paste',
      format: 'ndjson',
      ndjsonLines: 2,
    });
    expect(result.text).toBe(text);
    expect(result.meta.repair).toBeUndefined();
  });

  it('3 条标量记录也是 NDJSON 数组（逐行 parseLossless，不限定对象）', () => {
    const result = load('1\n2\n3');
    expect(result.value).toEqual([1, 2, 3]);
    expect(result.meta.format).toBe('ndjson');
    expect(result.meta.ndjsonLines).toBe(3);
  });

  it('.ndjson 的单个合法值仍走整文解析（空白包裹也保持普通 JSON）', () => {
    const text = '{"a":1}\n';
    const result = load(text, { name: 'log.ndjson' });
    expect(result.value).toEqual({ a: 1 });
    expect(result.meta.format).toBeUndefined();
    expect(result.meta.ndjsonLines).toBeUndefined();
    expect(result.meta).toEqual({ name: 'log.ndjson', bytes: utf8Bytes(text), source: 'paste' });
  });

  it('.jsonl 的单个合法值 + 周围空行/空白仍是普通 JSON（不是单元素数组）', () => {
    const text = '\n  {"a":1}\n\n';
    const result = load(text, { name: 'LOG.JSONL' });
    expect(result.value).toEqual({ a: 1 });
    expect(result.meta.format).toBeUndefined();
    expect(result.meta.ndjsonLines).toBeUndefined();
  });

  it('.ndjson 单条（截断修复后有效）→ 单元素 NDJSON 数组（扩展名触发）', () => {
    const text = '{"a":1,"b":"x';
    const result = load(text, { name: 'log.ndjson' });
    expect(result.value).toEqual([{ a: 1, b: 'x' }]);
    expect(result.meta.format).toBe('ndjson');
    expect(result.meta.ndjsonLines).toBe(1);
    expect(result.meta.repair?.status).toBe('repaired');
    expect(result.meta.repair?.truncatedAt).toBe(text.length);
    expect(result.meta.repair?.ops?.every((op) => op.at === text.length)).toBe(true);
  });

  it('.jsonl 扩展名大小写不敏感（单条截断修复后触发）', () => {
    const text = '{"a":1';
    const result = load(text, { name: 'LOG.JSONL' });
    expect(result.value).toEqual([{ a: 1 }]);
    expect(result.meta.format).toBe('ndjson');
    expect(result.meta.ndjsonLines).toBe(1);
  });

  it('空行 / 纯空白行 / CRLF 被忽略，记录按行序组成数组，text 保留原文', () => {
    const text = '{"a":1}\r\n\r\n  \t \r\n{"b":2}\r\n';
    const result = load(text);
    expect(result.value).toEqual([{ a: 1 }, { b: 2 }]);
    expect(result.meta.format).toBe('ndjson');
    expect(result.meta.ndjsonLines).toBe(2);
    expect(result.meta.bytes).toBe(utf8Bytes(text));
    expect(result.text).toBe(text);
    expect(result.meta.repair).toBeUndefined();
  });

  it('ArrayBuffer 输入：bytes 取原始载荷字节数，text 是解码后的原文', () => {
    const text = '{"a":1}\r\n{"b":2}\r\n';
    const bytes = new TextEncoder().encode(text);
    const result = loadDocument({ source: 'file', data: bytes.buffer, name: 'stream.ndjson' });
    expect(result.value).toEqual([{ a: 1 }, { b: 2 }]);
    expect(result.meta.bytes).toBe(bytes.byteLength);
    expect(result.text).toBe(text);
    expect(result.meta.format).toBe('ndjson');
    expect(result.meta.ndjsonLines).toBe(2);
  });
});

describe('loadDocument — NDJSON 坏行与截断修复', () => {
  it('中间坏行：报告原文档精确 1-based 行号（空行计数）与列号，不跳过', () => {
    const text = '{"a":1}\n\n{"b":}\n{"c":3}';
    const err = failureOf(text);
    expect(err.code).toBe('PARSE');
    expect(err.line).toBe(3);
    expect(err.column).toBe(6);
    expect(err.message).toContain('JSON parse failed:');
    // 逐行错误不带 unescapeCandidate
    expect(err.unescapeCandidate).toBeUndefined();
    expect('unescapeCandidate' in err.toShape()).toBe(false);
  });

  it('坏行之后的更多有效记录仍然只是计数，不覆盖第一条坏行', () => {
    const text = '{"a":1}\nbad\n{"b":2}\n{"c":3}';
    const err = failureOf(text);
    expect(err.code).toBe('PARSE');
    expect(err.line).toBe(2);
    expect(err.column).toBe(1);
  });

  it('多个坏行时报告第一条坏行', () => {
    const text = '{"a":1}\nbad\n{"b":2}\nbad2';
    const err = failureOf(text);
    expect(err.line).toBe(2);
    expect(err.column).toBe(1);
  });

  it('末行 EOF 截断：仅修复末行，meta.repair 的 truncatedAt / op.at 为源文本绝对偏移', () => {
    const line1 = '{"a":1}';
    const lineText = '{"b":"hello wor';
    const lineStart = line1.length + 1; // \n
    const text = `${line1}\n${lineText}`;
    const attempt = repairTruncatedJson(lineText);
    expect(attempt.status).toBe('repaired');

    const result = load(text);
    expect(result.value).toEqual([{ a: 1 }, { b: 'hello wor' }]);
    expect(result.meta.format).toBe('ndjson');
    expect(result.meta.ndjsonLines).toBe(2);
    expect(result.text).toBe(text);

    const repair = result.meta.repair;
    expect(repair).toBeDefined();
    expect(repair?.status).toBe('repaired');
    expect(repair?.truncatedAt).toBe(lineStart + (attempt.truncatedAt ?? lineText.length));
    expect(repair?.truncatedAt).toBe(text.length);
    expect(repair?.parseError).toContain('Unterminated string');
    expect(repair?.counts).toEqual({ brackets: 1, quotes: 1, commas: 0, deletedChars: 0 });
    expect(repair?.ops).toEqual(attempt.ops?.map((op) => ({ ...op, at: op.at + lineStart })));
    expect(repair?.ops?.length).toBeGreaterThan(0);
    expect(repair?.ops?.every((op) => op.at >= lineStart)).toBe(true);
  });

  it('末行保留尾部空格时修复偏移仍换算为绝对偏移', () => {
    const line1 = '{"a":1}';
    const lineText = '{"b":2  ';
    const lineStart = line1.length + 1;
    const text = `${line1}\n${lineText}`;
    const result = load(text);
    expect(result.value).toEqual([{ a: 1 }, { b: 2 }]);
    const repair = result.meta.repair;
    expect(repair?.truncatedAt).toBe(lineStart + lineText.length);
    expect(repair?.ops?.every((op) => op.at === lineStart + lineText.length)).toBe(true);
  });

  it('CRLF：末行修复的绝对偏移不包含被剥离的 \\r', () => {
    const line1 = '{"a":1}';
    const lineText = '{"b":2';
    const lineStart = line1.length + 2; // \r\n
    const text = `${line1}\r\n${lineText}`;
    const attempt = repairTruncatedJson(lineText);
    const result = load(text);
    expect(result.value).toEqual([{ a: 1 }, { b: 2 }]);
    expect(result.meta.repair?.truncatedAt).toBe(lineStart + (attempt.truncatedAt ?? lineText.length));
    expect(result.meta.repair?.truncatedAt).toBe(text.length);
    expect(result.meta.repair?.ops?.map((op) => op.at)).toEqual(
      attempt.ops?.map((op) => op.at + lineStart),
    );
  });

  it('末行非 EOF 错误不修复；前面有 2 条有效记录时仍判 NDJSON 并抛带行列 PARSE', () => {
    const text = '{"a":1}\n{"b":2}\n{bad}';
    const err = failureOf(text);
    expect(err.code).toBe('PARSE');
    expect(err.line).toBe(3);
    expect(err.column).toBe(2);
    expect(err.unescapeCandidate).toBeUndefined();
  });

  it('末行非 EOF（完整值后有垃圾）也不修复', () => {
    const text = '{"a":1}\n{"b":2}\n{"c":3} trailing';
    const err = failureOf(text);
    expect(err.code).toBe('PARSE');
    expect(err.line).toBe(3);
    expect(err.column).toBe(9);
  });

  it('repair:false 时末行截断不修复；前面 2 条有效记录 → 抛带行列 PARSE', () => {
    const text = '{"a":1}\n{"b":2}\n{"c":3';
    const err = failureOf(text, { repair: false });
    expect(err.code).toBe('PARSE');
    expect(err.line).toBe(3);
    expect(err.column).toBe(7);
    expect(err.unescapeCandidate).toBeUndefined();
  });

  it('repair:false + .ndjson 单条截断：无有效记录，不触发 NDJSON，回退原始 PARSE', () => {
    const err = failureOf('{"a":1', { name: 'log.ndjson', repair: false });
    expect(err.code).toBe('PARSE');
    expect(err.line).toBe(1);
    expect(err.column).toBe(7);
  });

  it('未达触发阈值的单行截断：回退整文修复（结果仍是普通 JSON 对象）', () => {
    const text = '{"a":1,"b":"hello wor';
    const attempt = repairTruncatedJson(text);
    const result = load(text);
    expect(result.value).toEqual({ a: 1, b: 'hello wor' });
    expect(result.meta.format).toBeUndefined();
    expect(result.meta.ndjsonLines).toBeUndefined();
    expect(result.meta.repair).toEqual({
      status: 'repaired',
      truncatedAt: attempt.truncatedAt ?? text.length,
      parseError: expect.stringContaining('Unterminated string'),
      counts: attempt.counts,
      ops: attempt.ops,
    });
    // 整文修复的 op.at 相对整份源文本（不是行内偏移）
    expect(result.meta.repair?.ops?.every((op) => op.at >= 0 && op.at <= text.length)).toBe(true);
  });

  it('未达触发阈值的坏行不会被静默丢弃：回退单文档流程并抛 PARSE', () => {
    // 1 条有效记录 + 坏末行，无扩展名 → 不是 NDJSON；既不能丢行，也不能当 NDJSON 数组
    const err = failureOf('{"a":1}\n{oops');
    expect(err.code).toBe('PARSE');
    expect(err.line).toBe(2);
    expect(err.column).toBe(1);
  });
});

describe('loadDocument — 标准 JSON 兼容', () => {
  it('普通对象：meta 形状不变（无 format / ndjsonLines / repair）', () => {
    const text = '{"a":1}';
    const result = load(text);
    expect(result.value).toEqual({ a: 1 });
    expect(result.meta).toEqual({ name: 'data.json', bytes: utf8Bytes(text), source: 'paste' });
    expect('format' in result.meta).toBe(false);
    expect('ndjsonLines' in result.meta).toBe(false);
    expect(result.text).toBe(text);
  });

  it('合法 JSON 字符串字面量仍以 string 为根（.ndjson 名字也不改写）', () => {
    const text = '"{\\"a\\":1}"';
    const result = load(text, { name: 'log.ndjson' });
    expect(result.value).toBe('{"a":1}');
    expect(typeof result.value).toBe('string');
    expect(result.meta.format).toBeUndefined();
    expect(result.meta.ndjsonLines).toBeUndefined();
    expect(result.text).toBe(text);
  });

  it('普通单文档截断修复的 meta.repair 字段与现行行为一致（偏移相对整文）', () => {
    const text = '{"a":1,"b":"hello wor';
    const attempt = repairTruncatedJson(text);
    const result = load(text);
    expect(result.meta.repair).toEqual({
      status: 'repaired',
      truncatedAt: attempt.truncatedAt ?? text.length,
      parseError: expect.stringContaining('Unterminated string'),
      counts: attempt.counts,
      ops: attempt.ops,
    });
  });

  it('普通非法 JSON 的行列与原有行为一致', () => {
    const err = failureOf('{\n  "a": 1,\n  bad\n}');
    expect(err.code).toBe('PARSE');
    expect(err.line).toBe(3);
    expect(err.column).toBe(3);
  });

  it('名称规则不变：trim 后为空时按 source 兜底', () => {
    const result = loadDocument({ source: 'clipboard', data: '{"a":1}', name: '   ' });
    expect(result.meta.name).toBe('clipboard.json');
  });
});

describe('转义 JSON 解包 helpers（ADR-0035 §2.2）', () => {
  it('decodeEscapedJsonText：对象 / 数组内容解码为 JSON 文本', () => {
    expect(decodeEscapedJsonText(ESCAPED_OBJ)).toBe(DECODED_OBJ);
    expect(decodeEscapedJsonText(ESCAPED_ARR)).toBe(DECODED_ARR);
    expect(decodeEscapedJsonText(ESCAPED_NESTED)).toBe('{"a":{"b":[1,true,null]}}');
  });

  it('decodeEscapedJsonText：解 \\uXXXX 等 JSON 字符串转义', () => {
    expect(decodeEscapedJsonText(String.raw`\u4e2d\u6587`)).toBe('\u4e2d\u6587');
    expect(decodeEscapedJsonText(String.raw`line1\nline2`)).toBe('line1\nline2');
    expect(decodeEscapedJsonText('')).toBe('');
  });

  it('decodeEscapedJsonText：非法转义 / 未转义引号 / 原始换行返回 null', () => {
    expect(decodeEscapedJsonText(String.raw`\q`)).toBeNull();
    expect(decodeEscapedJsonText('a"b')).toBeNull();
    expect(decodeEscapedJsonText('a\nb')).toBeNull();
    expect(decodeEscapedJsonText(String.raw`\u12`)).toBeNull();
  });

  it('unescapeJsonTextToObject：对象 / 数组接受，同时返回解码后的文本', () => {
    expect(unescapeJsonTextToObject(ESCAPED_OBJ)).toEqual({ value: { a: 1 }, text: DECODED_OBJ });
    expect(unescapeJsonTextToObject(ESCAPED_ARR)).toEqual({ value: ['x', 2], text: DECODED_ARR });
    expect(unescapeJsonTextToObject(ESCAPED_NESTED)).toEqual({
      value: { a: { b: [1, true, null] } },
      text: '{"a":{"b":[1,true,null]}}',
    });
  });

  it('unescapeJsonTextToObject：标量（数字 / 字符串 / 布尔 / null）一律拒绝', () => {
    for (const jsonText of ['123', '"abc"', 'true', 'false', 'null']) {
      const escaped = escapedContent(jsonText);
      expect(unescapeJsonTextToObject(escaped)).toBeNull();
      expect(isUnescapeCandidate(escaped)).toBe(false);
    }
  });

  it('unescapeJsonTextToObject：非法转义 / 解码后非法 JSON / 普通 JSON 返回 null', () => {
    expect(unescapeJsonTextToObject(ESCAPED_INVALID)).toBeNull();
    expect(unescapeJsonTextToObject(String.raw`\q`)).toBeNull();
    expect(unescapeJsonTextToObject(DECODED_OBJ)).toBeNull(); // 没转义的引号无法包成字符串
    expect(unescapeJsonTextToObject('not json')).toBeNull();
  });

  it('isUnescapeCandidate：仅当反转义后是对象 / 数组才为 true', () => {
    expect(isUnescapeCandidate(ESCAPED_OBJ)).toBe(true);
    expect(isUnescapeCandidate(ESCAPED_ARR)).toBe(true);
    expect(isUnescapeCandidate(ESCAPED_NESTED)).toBe(true);
    expect(isUnescapeCandidate(ESCAPED_INVALID)).toBe(false);
    expect(isUnescapeCandidate(DECODED_OBJ)).toBe(false);
    expect(isUnescapeCandidate('')).toBe(false);
    expect(isUnescapeCandidate('{"a":1')).toBe(false);
  });

  it('超过 INSPECT_EMBEDDED_JSON_MAX_CHARS 的候选直接拒绝（不做解析）', () => {
    const huge = 'a'.repeat(INSPECT_EMBEDDED_JSON_MAX_CHARS + 1);
    expect(decodeEscapedJsonText(huge)).toBeNull();
    expect(unescapeJsonTextToObject(huge)).toBeNull();
    expect(isUnescapeCandidate(huge)).toBe(false);
  });
});

describe('loadDocument — unescape:true 显式导入（场景 B）', () => {
  it('对象：值为对象，text = 解码后的 JSON 文本，meta 保留原始字节 / source / name，format=json', () => {
    const result = loadDocument({
      source: 'file',
      data: ESCAPED_OBJ,
      name: ' msg.txt ',
      unescape: true,
    });
    expect(result.value).toEqual({ a: 1 });
    expect(result.text).toBe(DECODED_OBJ);
    expect(result.meta).toEqual({
      name: 'msg.txt',
      bytes: utf8Bytes(ESCAPED_OBJ),
      source: 'file',
      format: 'json',
    });
    expect(result.meta.repair).toBeUndefined();
    expect(result.meta.ndjsonLines).toBeUndefined();
  });

  it('数组：同样接受', () => {
    const result = load(ESCAPED_ARR, { unescape: true, name: 'log.jsonl' });
    expect(result.value).toEqual(['x', 2]);
    expect(result.text).toBe(DECODED_ARR);
    expect(result.meta.format).toBe('json');
    expect(result.meta.ndjsonLines).toBeUndefined();
    expect(result.meta.repair).toBeUndefined();
  });

  it('repair 选项与显式路径无关：repair:false 仍可导入；解码后截断文本不修复', () => {
    const ok = load(ESCAPED_OBJ, { unescape: true, repair: false });
    expect(ok.value).toEqual({ a: 1 });
    expect(ok.text).toBe(DECODED_OBJ);

    // 解码后是 {"a":1（截断），即使 repair 默认开启也不走整文修复
    const err = failureOf(ESCAPED_TRUNCATED, { unescape: true });
    expect(err.code).toBe('PARSE');
    expect(err.line).toBe(1);
    expect(err.column).toBe(7);
    expect(err.unescapeCandidate).toBeUndefined();

    const err2 = failureOf(ESCAPED_TRUNCATED, { unescape: true, repair: false });
    expect(err2.code).toBe('PARSE');
    expect(err2.unescapeCandidate).toBeUndefined();
  });

  it('失败：标量结果 / 非法解码 / 原始文本本身已合法 → PARSE 且不设 unescapeCandidate', () => {
    const scalar = failureOf(escapedContent('"abc"'), { unescape: true });
    expect(scalar.code).toBe('PARSE');
    expect(scalar.unescapeCandidate).toBeUndefined();
    expect('unescapeCandidate' in scalar.toShape()).toBe(false);

    const invalid = failureOf(ESCAPED_INVALID, { unescape: true });
    expect(invalid.code).toBe('PARSE');
    expect(invalid.line).toBe(1);
    expect(invalid.column).toBe(6);
    expect(invalid.unescapeCandidate).toBeUndefined();

    // 已是合法 JSON 的文本不会被标准解析兜底（显式路径失败即失败）
    const plain = failureOf('{"a":1}', { unescape: true });
    expect(plain.code).toBe('PARSE');
    expect(plain.unescapeCandidate).toBeUndefined();
  });

  it('名称/默认名遵循既有规则', () => {
    const result = loadDocument({ source: 'clipboard', data: ESCAPED_OBJ, unescape: true });
    expect(result.meta.name).toBe('clipboard.json');
    expect(result.meta.source).toBe('clipboard');
  });
});

describe('通用单文档 PARSE 失败 — unescapeCandidate 标记', () => {
  it('{\\"a\\":1}：PARSE + unescapeCandidate=true（实例与 toShape 形状都带）', () => {
    const err = failureOf(ESCAPED_OBJ);
    expect(err).toBeInstanceOf(CoreError);
    expect(err.code).toBe('PARSE');
    expect(err.line).toBe(1);
    expect(err.column).toBe(2);
    expect(err.unescapeCandidate).toBe(true);
    expect(err.toShape()).toMatchObject({
      code: 'PARSE',
      line: 1,
      column: 2,
      unescapeCandidate: true,
    });
    expect(err.toShape().unescapeCandidate).toBe(true);
  });

  it('repair:false 的通用 PARSE 同样带 unescapeCandidate=true', () => {
    const err = failureOf(ESCAPED_OBJ, { repair: false });
    expect(err.code).toBe('PARSE');
    expect(err.unescapeCandidate).toBe(true);
  });

  it('NDJSON 未触发并回退单文档流程时，候选标记仍按整份原文判断', () => {
    // 单行、未触发 NDJSON（有效记录 0）；整份原文反转义后是合法对象
    const err = failureOf(`  ${ESCAPED_OBJ}`);
    expect(err.code).toBe('PARSE');
    expect(err.unescapeCandidate).toBe(true);
  });

  it('无效且不可解码的文本不带 unescapeCandidate', () => {
    const err = failureOf('{bad}');
    expect(err.code).toBe('PARSE');
    expect(err.unescapeCandidate).toBeUndefined();
    expect('unescapeCandidate' in err.toShape()).toBe(false);

    const notJson = failureOf('not json');
    expect(notJson.unescapeCandidate).toBeUndefined();

    // 解码后仍是非法 JSON
    const invalid = failureOf(ESCAPED_INVALID);
    expect(invalid.unescapeCandidate).toBeUndefined();
  });

  it('NDJSON 逐行错误不携带 unescapeCandidate', () => {
    const err = failureOf('{"a":1}\nbad\n{"b":2}', { repair: false });
    expect(err.code).toBe('PARSE');
    expect(err.line).toBe(2);
    expect(err.unescapeCandidate).toBeUndefined();
  });
});
