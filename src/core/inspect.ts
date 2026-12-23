/**
 * core/inspect — 节点检查器（Node Inspector）的纯 Worker 侧逻辑（ADR-0034 §2.1 / §2.2）。
 *
 * 四个导出：
 *   - `buildInspect`：标量完整显示文本（上限 `INSPECT_SCALAR_MAX_CHARS`）/ 容器有界紧凑摘要
 *     （上限 `INSPECT_CONTAINER_MAX_CHARS`，**绝不完整序列化大子树**）+ 结构化识别结果；
 *   - `recognizeValue`：6 类纯本地、零网络语义识别（timestamp / color / jwt / base64 /
 *     embedded-json / url）；
 *   - `buildBreadcrumb`：根 → 目标节点的面包屑层级链；
 *   - `decodeBase64ForUnpack`：解包入口复用的严格标准 Base64 解码。
 *
 * 纪律：零 DOM、零 i18n、零网络、零 `eval` / `new Function`；只产出结构化字段，不拼自然语言文案。
 * 模块只依赖 `protocol/*`、`shared/path`、`core/json-graph`、`core/lossless-json`。
 */
import type { BreadcrumbLevel, InspectValue, JsonKind, Path, ValueRecognition } from '../protocol/types';
import {
  INSPECT_BASE64_PREVIEW_MAX_BYTES,
  INSPECT_BASE64_RAW_MAX_CHARS,
  INSPECT_CONTAINER_MAX_CHARS,
  INSPECT_EMBEDDED_JSON_MAX_CHARS,
  INSPECT_SCALAR_MAX_CHARS,
} from '../protocol/versions';
import { formatPath, parsePath } from '../shared/path';
import { childCountOf, isContainer, jsonKind, type Container } from './json-graph';
import { parseLossless, serializeLossless } from './lossless-json';

/* ------------------------------------------------------------------------- */
/* 公共类型                                                                    */
/* ------------------------------------------------------------------------- */

/** `buildInspect` 的结果：`kind`/`count` 与 `InspectNodeReply` 的对应字段同口径。 */
export interface InspectResult {
  kind: JsonKind;
  count: number;
  value: InspectValue;
  recognitions: ValueRecognition[];
}

/** 按 `kind` 取出某一个 `ValueRecognition` 成员类型。 */
type RecognitionOf<K extends ValueRecognition['kind']> = Extract<ValueRecognition, { kind: K }>;

type EmbeddedJsonInfo = { rootKind: 'object' | 'array'; count: number };
type JwtTimestamp = { claim: 'exp' | 'iat' | 'nbf'; epochMs: number };

/* ------------------------------------------------------------------------- */
/* UTF-8 工具                                                                 */
/* ------------------------------------------------------------------------- */

const UTF8_ENCODER = new TextEncoder();

/** fatal UTF-8 解码：非法序列返回 `null`（不抛错）。默认会剥离开头的 BOM。 */
function decodeUtf8Fatal(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/* 标量显示文本 & 容器有界摘要                                                  */
/* ------------------------------------------------------------------------- */

/** 标量完整显示文本（未截断）：字符串裸内容，数字 JSON 兼容，BigInt 裸十进制数字。 */
function scalarDisplayText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return JSON.stringify(value) ?? 'null';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return 'null';
}

/** 是否含换行/制表/任意 C0 控制字符或 DEL（U+0000–U+001F / U+007F）。 */
function containsControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 有界字符串池：总长永不超过 `max`，写满即置 `overflow`（不再分配/追加）。 */
interface BoundedSink {
  readonly max: number;
  readonly parts: string[];
  length: number;
  overflow: boolean;
}

function pushText(sink: BoundedSink, text: string): void {
  if (sink.overflow || text.length === 0) return;
  const remaining = sink.max - sink.length;
  if (text.length <= remaining) {
    sink.parts.push(text);
    sink.length += text.length;
    return;
  }
  if (remaining > 0) {
    sink.parts.push(text.slice(0, remaining));
    sink.length = sink.max;
  }
  sink.overflow = true;
}

/** 只复制 `[start, end)` 中装得下的前缀，不构造整段大子串。 */
function pushSlice(sink: BoundedSink, source: string, start: number, end: number): void {
  if (sink.overflow || end <= start) return;
  const remaining = sink.max - sink.length;
  const len = end - start;
  if (len <= remaining) {
    sink.parts.push(source.slice(start, end));
    sink.length += len;
    return;
  }
  if (remaining > 0) {
    sink.parts.push(source.slice(start, start + remaining));
    sink.length = sink.max;
  }
  sink.overflow = true;
}

function pushQuotedString(sink: BoundedSink, text: string): void {
  pushText(sink, '"');
  let runStart = 0;
  let i = 0;
  const len = text.length;
  while (i < len && !sink.overflow) {
    const code = text.charCodeAt(i);
    let escape: string | null = null;
    let width = 1;
    if (code === 0x22) escape = '\\"';
    else if (code === 0x5c) escape = '\\\\';
    else if (code === 0x08) escape = '\\b';
    else if (code === 0x09) escape = '\\t';
    else if (code === 0x0a) escape = '\\n';
    else if (code === 0x0c) escape = '\\f';
    else if (code === 0x0d) escape = '\\r';
    else if (code < 0x20) escape = '\\u' + code.toString(16).padStart(4, '0');
    else if (code >= 0xd800 && code <= 0xdfff) {
      // 合法代理对原样输出；孤立代理项与 JSON.stringify 一样转成小写 \uXXXX
      const next = i + 1 < len ? text.charCodeAt(i + 1) : 0;
      if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) width = 2;
      else escape = '\\u' + code.toString(16).padStart(4, '0');
    }
    if (escape !== null) {
      pushSlice(sink, text, runStart, i);
      pushText(sink, escape);
      i += 1;
      runStart = i;
    } else {
      i += width;
      // 普通字符长串：一旦超出剩余预算立刻停，不扫描/复制整段大字符串
      const pending = i - runStart;
      const remaining = sink.max - sink.length;
      if (pending > remaining) {
        pushSlice(sink, text, runStart, runStart + remaining);
        sink.overflow = true;
      }
    }
  }
  pushSlice(sink, text, runStart, i);
  pushText(sink, '"');
}

function writeScalarToken(sink: BoundedSink, value: unknown): void {
  if (value === null) {
    pushText(sink, 'null');
    return;
  }
  switch (typeof value) {
    case 'string':
      pushQuotedString(sink, value);
      return;
    case 'number':
      pushText(sink, JSON.stringify(value) ?? 'null');
      return;
    case 'bigint':
      pushText(sink, value.toString());
      return;
    case 'boolean':
      pushText(sink, value ? 'true' : 'false');
      return;
    default:
      // undefined / function / symbol：与 JSON.stringify 的数组口径一致 → null
      pushText(sink, 'null');
  }
}

/** JSON.stringify 在对象里会跳过这些值（数组里变 null）。 */
function isSkippedObjectValue(value: unknown): boolean {
  return value === undefined || typeof value === 'function' || typeof value === 'symbol';
}

interface ArraySummaryFrame {
  isArray: true;
  container: unknown[];
  index: number;
  written: number;
}

interface ObjectSummaryFrame {
  isArray: false;
  container: Record<string, unknown>;
  keys: string[];
  index: number;
  written: number;
}

type SummaryFrame = ArraySummaryFrame | ObjectSummaryFrame;

/**
 * 容器紧凑摘要：与 `JSON.stringify(value)` 同口径的紧凑 JSON 前缀，**显式栈 + 有界字符串池**。
 * 输出总长 ≤ `maxChars`；完整输出放不下时取前 `maxChars - 1` 个 UTF-16 码元（不切断代理对）
 * 再加 `'…'`，`truncated = true`。一旦预算写满立刻停止遍历，不触碰剩余子树。
 */
function summarizeContainerBounded(
  root: Container,
  maxChars: number,
): { summary: string; truncated: boolean } {
  const max = Math.max(1, Math.floor(maxChars));
  const sink: BoundedSink = { max, parts: [], length: 0, overflow: false };
  const stack: SummaryFrame[] = [];

  const emitValue = (value: unknown): void => {
    if (sink.overflow) return;
    if (isContainer(value)) {
      openContainer(value);
      return;
    }
    writeScalarToken(sink, value);
  };

  const openContainer = (container: Container): void => {
    if (sink.overflow) return;
    if (Array.isArray(container)) {
      pushText(sink, '[');
      if (container.length === 0) {
        pushText(sink, ']');
        return;
      }
      stack.push({ isArray: true, container, index: 0, written: 0 });
      return;
    }
    pushText(sink, '{');
    if (sink.overflow) return;
    const keys = Object.keys(container);
    if (keys.length === 0) {
      pushText(sink, '}');
      return;
    }
    stack.push({ isArray: false, container: container as Record<string, unknown>, keys, index: 0, written: 0 });
  };

  if (isContainer(root)) openContainer(root);
  else writeScalarToken(sink, root);

  while (stack.length > 0 && !sink.overflow) {
    const frame = stack[stack.length - 1] as SummaryFrame;
    if (frame.isArray) {
      if (frame.index >= frame.container.length) {
        pushText(sink, ']');
        stack.pop();
        continue;
      }
      if (frame.written > 0) pushText(sink, ',');
      if (sink.overflow) break;
      const child = frame.container[frame.index];
      frame.index += 1;
      frame.written += 1;
      emitValue(child);
      continue;
    }
    // 对象：跳过 JSON.stringify 会忽略的键（先找下一个可写键，再决定是否补逗号）
    while (frame.index < frame.keys.length && isSkippedObjectValue(frame.container[frame.keys[frame.index] as string])) {
      frame.index += 1;
    }
    if (frame.index >= frame.keys.length) {
      pushText(sink, '}');
      stack.pop();
      continue;
    }
    const key = frame.keys[frame.index] as string;
    const child = frame.container[key];
    frame.index += 1;
    if (frame.written > 0) pushText(sink, ',');
    if (sink.overflow) break;
    frame.written += 1;
    pushQuotedString(sink, key);
    if (sink.overflow) break;
    pushText(sink, ':');
    if (sink.overflow) break;
    emitValue(child);
  }

  const full = sink.parts.join('');
  if (!sink.overflow) return { summary: full, truncated: false };
  let end = Math.min(full.length, max - 1);
  if (end > 0) {
    const last = full.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  }
  return { summary: full.slice(0, end) + '…', truncated: true };
}

/* ------------------------------------------------------------------------- */
/* 标量语义识别（ADR-0034 §2.2）                                               */
/* ------------------------------------------------------------------------- */

const TIMESTAMP_MAX_SECONDS = 4_102_444_800;
const TIMESTAMP_MAX_MS = 4_102_444_800_000;

function allAsciiDigits(text: string): boolean {
  if (text.length === 0) return false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x30 || code > 0x39) return false;
  }
  return true;
}

function timestampFromNumber(value: number | bigint): RecognitionOf<'timestamp'> | null {
  if (typeof value === 'bigint') {
    if (value < 0n) return null;
    const digits = value.toString();
    if (digits.length === 10) {
      if (value > BigInt(TIMESTAMP_MAX_SECONDS)) return null;
      return { kind: 'timestamp', epochMs: Number(value) * 1000, unit: 's', ambiguous: false };
    }
    if (digits.length === 13) {
      if (value > BigInt(TIMESTAMP_MAX_MS)) return null;
      return { kind: 'timestamp', epochMs: Number(value), unit: 'ms', ambiguous: false };
    }
    return null;
  }
  if (!Number.isInteger(value) || value < 0) return null;
  if (value > TIMESTAMP_MAX_MS) return null;
  const digits = String(value);
  if (digits.length === 10) {
    if (value > TIMESTAMP_MAX_SECONDS) return null;
    return { kind: 'timestamp', epochMs: value * 1000, unit: 's', ambiguous: false };
  }
  if (digits.length === 13) {
    return { kind: 'timestamp', epochMs: value, unit: 'ms', ambiguous: false };
  }
  return null;
}

function timestampFromString(trimmed: string): RecognitionOf<'timestamp'> | null {
  if (trimmed.length !== 10 && trimmed.length !== 13) return null;
  if (!allAsciiDigits(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return null;
  if (trimmed.length === 10) {
    if (value > TIMESTAMP_MAX_SECONDS) return null;
    return { kind: 'timestamp', epochMs: value * 1000, unit: 's', ambiguous: true };
  }
  if (value > TIMESTAMP_MAX_MS) return null;
  return { kind: 'timestamp', epochMs: value, unit: 'ms', ambiguous: true };
}

/* --------------------------- color --------------------------- */

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNCTION_COLOR_RE = /^(rgb|rgba|hsl|hsla)\(([^()]*)\)$/i;
const UNSIGNED_NUMBER_RE = /^(?:\d+(?:\.\d+)?|\.\d+)$/;
const SIGNED_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

function isAlphaArg(arg: string): boolean {
  const text = arg.trim();
  if (text.endsWith('%')) {
    const num = text.slice(0, -1);
    return UNSIGNED_NUMBER_RE.test(num) && Number(num) <= 100;
  }
  return UNSIGNED_NUMBER_RE.test(text) && Number(text) <= 1;
}

function isRgbChannelArg(arg: string): boolean {
  const text = arg.trim();
  if (text.endsWith('%')) {
    const num = text.slice(0, -1);
    return UNSIGNED_NUMBER_RE.test(num) && Number(num) <= 100;
  }
  return UNSIGNED_NUMBER_RE.test(text) && Number(text) <= 255;
}

function isPercentArg(arg: string): boolean {
  const text = arg.trim();
  if (!text.endsWith('%')) return false;
  const num = text.slice(0, -1);
  return UNSIGNED_NUMBER_RE.test(num) && Number(num) <= 100;
}

function isHueArg(arg: string): boolean {
  const text = arg.trim();
  return SIGNED_NUMBER_RE.test(text) && Number.isFinite(Number(text));
}

function recognizeColor(trimmed: string): RecognitionOf<'color'> | null {
  if (HEX_COLOR_RE.test(trimmed)) return { kind: 'color', format: 'hex', value: trimmed };
  const match = FUNCTION_COLOR_RE.exec(trimmed);
  if (!match) return null;
  const format = (match[1] as string).toLowerCase() as 'rgb' | 'rgba' | 'hsl' | 'hsla';
  const body = match[2] as string;
  if (body.trim().length === 0) return null;
  const args = body.split(',');
  if (format === 'rgb' || format === 'rgba') {
    if (args.length !== (format === 'rgb' ? 3 : 4)) return null;
    for (let i = 0; i < 3; i += 1) {
      if (!isRgbChannelArg(args[i] as string)) return null;
    }
    if (format === 'rgba' && !isAlphaArg(args[3] as string)) return null;
    return { kind: 'color', format, value: trimmed };
  }
  if (args.length !== (format === 'hsl' ? 3 : 4)) return null;
  if (!isHueArg(args[0] as string)) return null;
  if (!isPercentArg(args[1] as string) || !isPercentArg(args[2] as string)) return null;
  if (format === 'hsla' && !isAlphaArg(args[3] as string)) return null;
  return { kind: 'color', format, value: trimmed };
}

/* --------------------------- base64 解码原语 --------------------------- */

const STANDARD_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;

const B64_LOOKUP: Int16Array = (() => {
  const table = new Int16Array(128).fill(-1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i += 1) table[alphabet.charCodeAt(i)] = i;
  return table;
})();

/** 解码已通过 `STANDARD_BASE64_RE` 校验的标准 Base64（长度 4 的倍数，填充只在末尾）。 */
function decodeBase64Bytes(text: string): Uint8Array {
  let pad = 0;
  if (text.length >= 1 && text.charCodeAt(text.length - 1) === 0x3d) pad += 1;
  if (text.length >= 2 && text.charCodeAt(text.length - 2) === 0x3d) pad += 1;
  const outLen = (text.length / 4) * 3 - pad;
  const out = new Uint8Array(outLen);
  let outPos = 0;
  for (let i = 0; i < text.length; i += 4) {
    const c0 = B64_LOOKUP[text.charCodeAt(i)] as number;
    const c1 = B64_LOOKUP[text.charCodeAt(i + 1)] as number;
    const ch2 = text.charCodeAt(i + 2);
    const ch3 = text.charCodeAt(i + 3);
    const c2 = ch2 === 0x3d ? 0 : (B64_LOOKUP[ch2] as number);
    const c3 = ch3 === 0x3d ? 0 : (B64_LOOKUP[ch3] as number);
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outPos < outLen) out[outPos++] = (triple >> 16) & 0xff;
    if (outPos < outLen) out[outPos++] = (triple >> 8) & 0xff;
    if (outPos < outLen) out[outPos++] = triple & 0xff;
  }
  return out;
}

/** 解码一段 base64url（JWT 段，无填充）；非法长度/字符/填充返回 `null`。 */
function decodeBase64Url(segment: string): Uint8Array | null {
  if (!BASE64URL_SEGMENT_RE.test(segment)) return null;
  const rem = segment.length % 4;
  if (rem === 1) return null;
  const standard = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(rem === 0 ? 0 : 4 - rem);
  if (!STANDARD_BASE64_RE.test(standard)) return null;
  return decodeBase64Bytes(standard);
}

/** 解码为 fatal UTF-8 文本；非法 UTF-8 返回 `null`。 */
function decodeBase64ToText(text: string): string | null {
  return decodeUtf8Fatal(decodeBase64Bytes(text));
}

/* --------------------------- JSON 解析辅助 --------------------------- */

function startsLikeJsonContainer(trimmed: string): boolean {
  if (trimmed.length === 0) return false;
  const first = trimmed.charCodeAt(0);
  return first === 0x7b /* { */ || first === 0x5b /* [ */;
}

/** `parseLossless` 后必须是普通对象或数组（标量/null 一律不算）。 */
function parseJsonContainer(text: string): EmbeddedJsonInfo | null {
  let parsed: unknown;
  try {
    parsed = parseLossless(text);
  } catch {
    return null;
  }
  if (!isContainer(parsed)) return null;
  if (Array.isArray(parsed)) return { rootKind: 'array', count: childCountOf(parsed) };
  return { rootKind: 'object', count: childCountOf(parsed) };
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = parseLossless(text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

/* --------------------------- jwt --------------------------- */

const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const JWT_TIMESTAMP_CLAIMS = ['exp', 'iat', 'nbf'] as const;

/** JWT 数值时间戳声明 → Unix 秒；仅有限整数 number 或安全整数范围内的 bigint。 */
function claimSeconds(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && Number.isInteger(value) ? value : null;
  }
  if (typeof value === 'bigint') {
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) return null;
    return Number(value);
  }
  return null;
}

function recognizeJwt(trimmed: string): RecognitionOf<'jwt'> | null {
  if (!JWT_RE.test(trimmed)) return null;
  const firstDot = trimmed.indexOf('.');
  const secondDot = trimmed.indexOf('.', firstDot + 1);
  const headerSegment = trimmed.slice(0, firstDot);
  const payloadSegment = trimmed.slice(firstDot + 1, secondDot);
  const headerBytes = decodeBase64Url(headerSegment);
  if (headerBytes === null) return null;
  const payloadBytes = decodeBase64Url(payloadSegment);
  if (payloadBytes === null) return null;
  const headerText = decodeUtf8Fatal(headerBytes);
  if (headerText === null) return null;
  const payloadText = decodeUtf8Fatal(payloadBytes);
  if (payloadText === null) return null;
  const header = parseJsonObject(headerText);
  if (header === null) return null;
  const payload = parseJsonObject(payloadText);
  if (payload === null) return null;
  const timestamps: JwtTimestamp[] = [];
  for (const claim of JWT_TIMESTAMP_CLAIMS) {
    if (!Object.prototype.hasOwnProperty.call(payload, claim)) continue;
    const seconds = claimSeconds(payload[claim]);
    if (seconds === null) continue;
    timestamps.push({ claim, epochMs: seconds * 1000 });
  }
  return {
    kind: 'jwt',
    header,
    payload,
    headerText: serializeLossless(header, 2) ?? '{}',
    payloadText: serializeLossless(payload, 2) ?? '{}',
    timestamps,
  };
}

/* --------------------------- base64 --------------------------- */

/** 合法可打印 UTF-8 文本：非空；拒绝 C0 控制字符（\t \n \r 除外）与 DEL。 */
function isPrintableText(text: string): boolean {
  if (text.length === 0) return false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20) {
      if (code !== 0x09 && code !== 0x0a && code !== 0x0d) return false;
    } else if (code === 0x7f) {
      return false;
    }
  }
  return true;
}

function recognizeBase64(trimmed: string): RecognitionOf<'base64'> | null {
  const rawLength = trimmed.length;
  if (rawLength < 16 || rawLength > INSPECT_BASE64_RAW_MAX_CHARS) return null;
  if (rawLength % 4 !== 0 || !STANDARD_BASE64_RE.test(trimmed)) return null;
  const bytes = decodeBase64Bytes(trimmed);
  const text = decodeUtf8Fatal(bytes);
  if (text === null || !isPrintableText(text)) return null;

  let preview = text;
  let truncated = false;
  const encoded = UTF8_ENCODER.encode(text);
  if (encoded.length > INSPECT_BASE64_PREVIEW_MAX_BYTES) {
    truncated = true;
    let end = INSPECT_BASE64_PREVIEW_MAX_BYTES;
    // 回退到 UTF-8 码点边界：continuation byte 形如 10xxxxxx
    while (end > 0 && ((encoded[end] as number) & 0xc0) === 0x80) end -= 1;
    preview = decodeUtf8Fatal(encoded.subarray(0, end)) ?? '';
  }

  const recognition: RecognitionOf<'base64'> = {
    kind: 'base64',
    text: preview,
    truncated,
    // 解码文本是合法 UTF-8；这里取完整文本重新编码的字节数（与标量 byteLength 同口径）
    byteLength: encoded.length,
  };
  const embedded = embeddedJsonOf(text);
  if (embedded !== null) recognition.embeddedJson = embedded;
  return recognition;
}

/** 对解码后的完整文本做内嵌 JSON 识别（trim 后以 `{`/`[` 开头且可无损解析为对象/数组）。 */
function embeddedJsonOf(text: string): EmbeddedJsonInfo | null {
  const trimmed = text.trim();
  if (!startsLikeJsonContainer(trimmed)) return null;
  return parseJsonContainer(trimmed);
}

/* --------------------------- embedded-json --------------------------- */

function recognizeEmbeddedJson(trimmed: string): RecognitionOf<'embedded-json'> | null {
  if (!startsLikeJsonContainer(trimmed)) return null;
  if (trimmed.length > INSPECT_EMBEDDED_JSON_MAX_CHARS) return null;
  const parsed = parseJsonContainer(trimmed);
  if (parsed === null) return null;
  return { kind: 'embedded-json', rootKind: parsed.rootKind, count: parsed.count };
}

/* --------------------------- url --------------------------- */

function recognizeUrl(trimmed: string): RecognitionOf<'url'> | null {
  const head = trimmed.slice(0, 8).toLowerCase();
  if (!head.startsWith('http://') && !head.startsWith('https://')) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const protocol = parsed.protocol;
  if (protocol !== 'http:' && protocol !== 'https:') return null;
  if (parsed.hostname.length === 0) return null;
  return {
    kind: 'url',
    url: trimmed,
    protocol,
    hostname: parsed.hostname,
    origin: parsed.origin,
  };
}

/* ------------------------------------------------------------------------- */
/* 公共入口                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * 标量 / 容器的检查器载荷（ADR-0034 §2.1）。
 * 标量：完整显示文本上限 `INSPECT_SCALAR_MAX_CHARS`（UTF-16 码元），超限截断但 `charLength` /
 * `byteLength` / `hasControlBreaks` 仍按**完整文本**计算（截断不切断代理对，故截断后长度可能为上限 - 1）。
 * 容器：紧凑摘要上限 `INSPECT_CONTAINER_MAX_CHARS`，有界显式栈遍历，预算写满立即早停。
 */
export function buildInspect(value: unknown): InspectResult {
  const kind = jsonKind(value);
  if (isContainer(value)) {
    return {
      kind,
      count: childCountOf(value),
      value: { form: 'container', ...summarizeContainerBounded(value, INSPECT_CONTAINER_MAX_CHARS) },
      recognitions: recognizeValue(value),
    };
  }
  const full = scalarDisplayText(value);
  const charLength = full.length;
  const byteLength = UTF8_ENCODER.encode(full).byteLength;
  const truncated = charLength > INSPECT_SCALAR_MAX_CHARS;
  let text = full;
  if (truncated) {
    let end = INSPECT_SCALAR_MAX_CHARS;
    const last = full.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
    text = full.slice(0, end);
  }
  return {
    kind,
    count: 0,
    value: {
      form: 'scalar',
      text,
      truncated,
      charLength,
      byteLength,
      hasControlBreaks: containsControlChars(full),
    },
    recognitions: recognizeValue(value),
  };
}

/**
 * 本地语义识别（ADR-0034 §2.2）：只对标量生效；字符串按 timestamp → color → jwt → base64 →
 * embedded-json → url 的顺序评估并返回全部命中（JWT 命中时不再评估 base64）。
 */
export function recognizeValue(value: unknown): ValueRecognition[] {
  if (typeof value === 'number' || typeof value === 'bigint') {
    const timestamp = timestampFromNumber(value);
    return timestamp === null ? [] : [timestamp];
  }
  if (typeof value !== 'string') return [];
  const trimmed = value.trim();
  if (trimmed.length === 0) return [];

  const out: ValueRecognition[] = [];
  const timestamp = timestampFromString(trimmed);
  if (timestamp !== null) out.push(timestamp);
  const color = recognizeColor(trimmed);
  if (color !== null) out.push(color);
  const jwt = recognizeJwt(trimmed);
  if (jwt !== null) out.push(jwt);
  else {
    const base64 = recognizeBase64(trimmed);
    if (base64 !== null) out.push(base64);
  }
  const embedded = recognizeEmbeddedJson(trimmed);
  if (embedded !== null) out.push(embedded);
  const url = recognizeUrl(trimmed);
  if (url !== null) out.push(url);
  return out;
}

/**
 * 路径面包屑（ADR-0034 §2.1）：根 → 目标节点，每层 `{ path, key, kind, index, count }`。
 * 根层固定 `path:'$'`、`key:'$'`、`index:0`、`count:0`；后代 `key` 为对象原始键或数组 `'[i]'`，
 * `index` 为父容器中的 0-based 位置（对象为 `Object.keys` 显示序下标），`count` 为父子项数。
 * 路径不存在（或中间节点不是容器）抛普通 `Error`。
 */
export function buildBreadcrumb(rootValue: unknown, path: Path): BreadcrumbLevel[] {
  const segments = parsePath(path);
  const levels: BreadcrumbLevel[] = [
    { path: '$', key: '$', kind: jsonKind(rootValue), index: 0, count: 0 },
  ];
  let current: unknown = rootValue;

  for (let s = 0; s < segments.length; s += 1) {
    const segment = segments[s] as (typeof segments)[number];
    if (!isContainer(current)) throw new Error('path not found: ' + path);
    let key: string;
    let index: number;
    let count: number;
    let next: unknown;

    if (Array.isArray(current)) {
      const slot = segment.kind === 'index' ? segment.index : Number(segment.key);
      if (segment.kind === 'key' && (segment.key.trim() === '' || !Number.isInteger(slot))) {
        throw new Error('path not found: ' + path);
      }
      if (!Number.isInteger(slot) || slot < 0 || slot >= current.length) {
        throw new Error('path not found: ' + path);
      }
      key = '[' + slot + ']';
      index = slot;
      count = current.length;
      next = current[slot];
    } else {
      const object = current as Record<string, unknown>;
      const memberKey = segment.kind === 'key' ? segment.key : String(segment.index);
      if (!Object.prototype.propertyIsEnumerable.call(object, memberKey)) {
        throw new Error('path not found: ' + path);
      }
      const keys = Object.keys(object);
      key = memberKey;
      index = keys.indexOf(memberKey);
      count = keys.length;
      next = object[memberKey];
    }

    levels.push({
      path: formatPath(segments.slice(0, s + 1)),
      key,
      kind: jsonKind(next),
      index,
      count,
    });
    current = next;
  }
  return levels;
}

/**
 * 解包入口的严格标准 Base64 解码：trim 空白后做长度守卫（≤ `INSPECT_BASE64_RAW_MAX_CHARS`）、
 * 标准字母表 + 正确填充 + 整 4 长度校验，再 fatal UTF-8 解码；失败返回 `null`。
 * 不要求可打印、不要求最小长度（空串解码为 `''`）。
 */
export function decodeBase64ForUnpack(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length > INSPECT_BASE64_RAW_MAX_CHARS) return null;
  if (trimmed.length % 4 !== 0 || !STANDARD_BASE64_RE.test(trimmed)) return null;
  return decodeBase64ToText(trimmed);
}
