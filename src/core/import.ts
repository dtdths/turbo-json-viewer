/**
 * core/import — 导入管线。
 *
 * 真相源 = 无损解析值图（ADR-0020：整数超安全范围用 BigInt；不再用 JSON.parse）；
 * **解码出的源文本随结果返回并保留在 doc 根上**
 * （ADR-0003 修订 2026-11-03 §2：原文视图 / 修复摘要跳行的唯一真相；永不落盘、不出 Worker）。
 * 解码在 Worker 内做：ArrayBuffer → TextDecoder('utf-8')（ir-spec §5）。
 *
 * 截断修复（#8 / ADR-0004 修订）：只在解析失败时调用 `core/repair.ts`；
 * 只做语法层闭合（不猜内容），修复结果自校验后才采纳，并把 provenance 挂到 meta.repair。
 * 非 EOF 形态的语法错误仍按原样抛 PARSE（带行列），不产生值图。
 *
 * NDJSON（ADR-0035 §2.3）：整文解析失败且文本非空时按行尝试；有效记录 ≥2 条，
 * 或 `.ndjson` / `.jsonl` 文件名 + 有效记录 ≥1 条才判定为 NDJSON。中间坏行精确报 PARSE，
 * 只有最后一条非空行允许走截断修复，且修复操作偏移换算回源文本绝对偏移。
 *
 * 内嵌转义 JSON（ADR-0035 §2.2 场景 B）：显式 `unescape` 导入，或由 CoreError 的
 * `unescapeCandidate` 提示候选。绝不静默改写合法 JSON 字符串。
 */
import { CoreError } from '../protocol/errors';
import type { LoadSource } from '../protocol/messages';
import { LosslessParseError, parseLossless } from './lossless-json';
import type { DocumentMeta, RepairProvenance } from '../protocol/types';
import { repairTruncatedJson } from './repair';
import { INSPECT_EMBEDDED_JSON_MAX_CHARS } from '../protocol/versions';

export interface LoadDocumentInput {
  source: LoadSource;
  data: ArrayBuffer | string;
  name?: string;
  /** false = 关闭截断自动修复（设置面板「导入时自动修复截断」；ADR-0011 §5） */
  repair?: boolean;
  /** true = 把全文视作转义 JSON 字符串内容（ADR-0035 §2.2 场景 B）；显式路径，忽略 repair */
  unescape?: boolean;
}

export interface LoadDocumentResult {
  value: unknown;
  meta: DocumentMeta;
  /** 解码出的**原始**源文本（截断修复时仍是被修复前的文本，供原文视图展示） */
  text: string;
}

const SOURCE_DEFAULT_NAME: Record<LoadSource, string> = {
  file: 'untitled.json',
  paste: 'pasted.json',
  clipboard: 'clipboard.json',
};

/** ArrayBuffer / 字符串 → UTF-8 文本。 */
export function decodeText(data: ArrayBuffer | string): string {
  if (typeof data === 'string') return data;
  // TODO(#11): >50MB 时改成分片/流式解码，避免一次性 2× 文本峰值（ir-spec §5）。
  return new TextDecoder('utf-8').decode(data);
}

/** 原始载荷字节数（和解码后的字符数不是一回事）。 */
export function byteLengthOf(data: ArrayBuffer | string): number {
  if (typeof data === 'string') return new TextEncoder().encode(data).byteLength;
  return data.byteLength;
}

/** 从 JSON.parse 的错误信息里尽量还原 line/column（V8 会带 "(line X column Y)"）。 */
export function parseErrorPosition(text: string, message: string): { line?: number; column?: number } {
  const lc = /line\s+(\d+)\s+column\s+(\d+)/i.exec(message);
  if (lc) return { line: Number(lc[1]), column: Number(lc[2]) };
  const pos = /position\s+(\d+)/i.exec(message);
  if (!pos) return {};
  const offset = Number(pos[1]);
  if (!Number.isFinite(offset)) return {};
  return offsetToLineColumn(text, offset);
}

export function offsetToLineColumn(text: string, offset: number): { line: number; column: number } {
  const pos = Math.min(Math.max(Math.floor(offset), 0), text.length);
  let line = 1;
  let lastNewline = -1;
  for (let i = 0; i < pos; i++) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lastNewline = i;
    }
  }
  return { line, column: pos - lastNewline };
}

/** 统一构造 PARSE 错误（带行列；修复失败与原语法错误同形）。 */
function parseError(text: string, err: unknown): CoreError {
  const message = err instanceof Error ? err.message : String(err);
  // 无损 parser 自带 1-based 行列（ADR-0020），优先用它；其它错误仍从消息里还原
  const position =
    err instanceof LosslessParseError
      ? { line: err.line, column: err.column }
      : parseErrorPosition(text, message);
  const shape: { code: 'PARSE'; message: string; line?: number; column?: number } = {
    code: 'PARSE',
    message: `JSON parse failed: ${message}`,
  };
  if (position.line !== undefined) shape.line = position.line;
  if (position.column !== undefined) shape.column = position.column;
  return new CoreError(shape);
}

/**
 * 单文档解析失败的 PARSE 错误：额外探测「反转义后是否为对象/数组」，供导入层给出显式入口。
 * 只在通用单文档失败路径使用；NDJSON 的逐行错误不携带这个标记。
 */
function genericParseError(text: string, err: unknown): CoreError {
  const base = parseError(text, err);
  if (!isUnescapeCandidate(text)) return base;
  const shape = base.toShape();
  shape.unescapeCandidate = true;
  return new CoreError(shape);
}

/** NDJSON 逐行解析错误：line 是原文档精确 1-based 行号（空白行也计数），column 来自该行解析错误。 */
function ndjsonLineError(lineNo: number, lineText: string, err: unknown): CoreError {
  const message = err instanceof Error ? err.message : String(err);
  const position =
    err instanceof LosslessParseError
      ? { line: err.line, column: err.column }
      : parseErrorPosition(lineText, message);
  const shape: { code: 'PARSE'; message: string; line: number; column?: number } = {
    code: 'PARSE',
    message: `JSON parse failed: ${message}`,
    line: lineNo,
  };
  if (position.column !== undefined) shape.column = position.column;
  return new CoreError(shape);
}

/* ------------------------- NDJSON / JSONL（ADR-0035 §2.3） ------------------------- */

interface SourceLine {
  /** 1-based line number in the original source (blank lines counted) */
  lineNo: number;
  /** UTF-16 offset of this line's first character in the original source */
  start: number;
  /** line text without the trailing `\n` or `\r\n` */
  text: string;
}

interface NdjsonParseResult {
  records: unknown[];
  repair?: RepairProvenance;
}

/** 按 `\n` 切分（CRLF 去掉行尾 `\r`），保留每条原始行的 1-based 行号与绝对起始偏移。 */
function splitSourceLines(text: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let start = 0;
  let lineNo = 1;
  for (;;) {
    const nl = text.indexOf('\n', start);
    const end = nl === -1 ? text.length : nl;
    let lineText = text.slice(start, end);
    if (lineText.endsWith('\r')) lineText = lineText.slice(0, -1);
    lines.push({ lineNo, start, text: lineText });
    if (nl === -1) break;
    start = nl + 1;
    lineNo += 1;
  }
  return lines;
}

/**
 * 尝试把整文按 NDJSON 解析。返回 null = 触发条件未满足（调用方回退标准单文档流程）；
 * 触发条件满足但存在坏行时抛带原文档行列的 PARSE。
 */
function parseNdjsonDocument(
  text: string,
  name: string,
  repairEnabled: boolean,
): NdjsonParseResult | null {
  const lines = splitSourceLines(text).filter((line) => line.text.trim().length > 0);
  if (lines.length === 0) return null;

  const records: unknown[] = [];
  let firstBadLine: { line: SourceLine; err: unknown } | null = null;
  let lastBadLine: { line: SourceLine; err: unknown } | null = null;
  let repair: RepairProvenance | undefined;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const isLast = i === lines.length - 1;
    try {
      records.push(parseLossless(line.text));
      continue;
    } catch (err) {
      if (!isLast) {
        // 中间坏行绝不跳过；先记住第一条，等统计完有效记录再决定是否判定为 NDJSON。
        if (firstBadLine === null) firstBadLine = { line, err };
        continue;
      }
      // 只有最后一条非空行才允许截断修复。
      let adopted = false;
      if (repairEnabled) {
        const attempt = repairTruncatedJson(line.text);
        if (attempt.status === 'repaired' && attempt.text !== undefined) {
          try {
            // 自校验：修复文本必须能被无损 parser 解析（repair 内部已验过，这里再确认一次）
            const repairedValue = parseLossless(attempt.text);
            records.push(repairedValue);
            repair = {
              status: 'repaired',
              truncatedAt: line.start + (attempt.truncatedAt ?? line.text.length),
              parseError: err instanceof Error ? err.message : String(err),
              counts: attempt.counts,
              ops: attempt.ops?.map((op) => ({ ...op, at: op.at + line.start })),
            };
            adopted = true;
          } catch {
            // 自校验失败：不采纳修复，按坏末行处理
          }
        }
      }
      if (!adopted) lastBadLine = { line, err };
    }
  }

  const validCount = records.length;
  const ndjsonName = /\.(?:ndjson|jsonl)$/i.test(name);
  const triggered = validCount >= 2 || (ndjsonName && validCount >= 1);
  if (!triggered) return null;
  if (firstBadLine !== null) {
    throw ndjsonLineError(firstBadLine.line.lineNo, firstBadLine.line.text, firstBadLine.err);
  }
  if (lastBadLine !== null) {
    throw ndjsonLineError(lastBadLine.line.lineNo, lastBadLine.line.text, lastBadLine.err);
  }
  return repair === undefined ? { records } : { records, repair };
}

/* ---------------------- 内嵌转义 JSON 解包（ADR-0035 §2.2） ---------------------- */

/**
 * 把 `text` 当作 JSON 字符串字面量的内容（没有外层引号）解码。
 * 总长度超过 `INSPECT_EMBEDDED_JSON_MAX_CHARS` 直接拒绝；非法转义 / 非字符串结果返回 null。
 */
export function decodeEscapedJsonText(text: string): string | null {
  // 先判候选文本总长度，避免为超长候选再拼一份大字符串。
  if (text.length > INSPECT_EMBEDDED_JSON_MAX_CHARS) return null;
  const wrapped = `"${text}"`;
  try {
    const parsed = parseLossless(wrapped);
    return typeof parsed === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 解码转义文本并解析为 JSON；只接受对象 / 数组（标量 / 非法值返回 null）。
 * 成功时同时返回解码后的 JSON 文本（新文档的 source 文本）。
 */
export function unescapeJsonTextToObject(text: string): { value: unknown; text: string } | null {
  const decoded = decodeEscapedJsonText(text);
  if (decoded === null) return null;
  let value: unknown;
  try {
    value = parseLossless(decoded);
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  return { value, text: decoded };
}

/** 该文本是否是「反转义后可解析为对象 / 数组」的候选（导入层场景 B 的按钮依据）。 */
export function isUnescapeCandidate(text: string): boolean {
  return unescapeJsonTextToObject(text) !== null;
}

/** 显式 `unescape: true` 导入路径（ADR-0035 §2.2 场景 B）；失败一律 PARSE，不带候选标记。 */
function loadUnescaped(
  text: string,
  input: LoadDocumentInput,
  name: string,
  bytes: number,
): LoadDocumentResult {
  const wrapped = `"${text}"`;
  let decoded: string;
  try {
    const parsed = parseLossless(wrapped);
    if (typeof parsed !== 'string') {
      throw new Error('unescaped source is not a JSON string');
    }
    decoded = parsed;
  } catch (err) {
    throw parseError(wrapped, err);
  }
  let value: unknown;
  try {
    value = parseLossless(decoded);
  } catch (err) {
    throw parseError(decoded, err);
  }
  if (value === null || typeof value !== 'object') {
    throw new CoreError({
      code: 'PARSE',
      message: 'JSON parse failed: unescaped text is not an object or array',
    });
  }
  const meta: DocumentMeta = { name, bytes, source: input.source, format: 'json' };
  return { value, meta, text: decoded };
}

export function loadDocument(input: LoadDocumentInput): LoadDocumentResult {
  const text = decodeText(input.data);
  const bytes = input.data instanceof ArrayBuffer ? input.data.byteLength : byteLengthOf(input.data);
  const name = input.name?.trim() || SOURCE_DEFAULT_NAME[input.source] || 'untitled.json';

  // 显式反转义导入：只看转义文本，不管标准解析 / 截断修复（ADR-0035 §2.2 场景 B）。
  if (input.unescape === true) {
    return loadUnescaped(text, input, name, bytes);
  }

  let value: unknown;
  let repair: RepairProvenance | undefined;
  try {
    value = parseLossless(text);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // 标准单值解析失败且文本非空 → 尝试 NDJSON（ADR-0035 §2.3）。
    if (text.length > 0) {
      const ndjson = parseNdjsonDocument(text, name, input.repair !== false);
      if (ndjson !== null) {
        const meta: DocumentMeta = {
          name,
          bytes,
          source: input.source,
          format: 'ndjson',
          ndjsonLines: ndjson.records.length,
        };
        if (ndjson.repair !== undefined) meta.repair = ndjson.repair;
        return { value: ndjson.records, meta, text };
      }
    }
    // 设置关闭了自动修复（ADR-0011 §1）：不尝试修复，直接抛原 PARSE
    if (input.repair === false) throw genericParseError(text, err);
    // 截断修复（ADR-0004 §6）：只做语法闭合；非 EOF 形态 → unrepairable，仍抛原 PARSE
    const attempt = repairTruncatedJson(text);
    if (attempt.status !== 'repaired' || attempt.text === undefined) {
      throw genericParseError(text, err);
    }
    try {
      value = parseLossless(attempt.text);
    } catch {
      // 自校验失败（理论上 repair 已验证过）：保守地退回 PARSE，不产生半修复文档
      throw genericParseError(text, err);
    }
    repair = {
      status: 'repaired',
      truncatedAt: attempt.truncatedAt ?? text.length,
      parseError: message,
      counts: attempt.counts,
      ops: attempt.ops,
    };
  }

  const meta: DocumentMeta = { name, bytes, source: input.source };
  if (repair) meta.repair = repair;
  return { value, meta, text };
}
