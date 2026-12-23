import { describe, expect, it } from 'vitest';
import {
  buildBreadcrumb,
  buildInspect,
  decodeBase64ForUnpack,
  recognizeValue,
} from '../../../src/core/inspect';
import {
  INSPECT_BASE64_PREVIEW_MAX_BYTES,
  INSPECT_BASE64_RAW_MAX_CHARS,
  INSPECT_CONTAINER_MAX_CHARS,
  INSPECT_EMBEDDED_JSON_MAX_CHARS,
  INSPECT_SCALAR_MAX_CHARS,
} from '../../../src/protocol/versions';

/* ------------------------------ helpers ------------------------------ */

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
const b64Bytes = (bytes: number[]): string => Buffer.from(bytes).toString('base64');
const b64url = (text: string): string => Buffer.from(text, 'utf8').toString('base64url');
const b64urlBytes = (bytes: number[]): string => Buffer.from(bytes).toString('base64url');

const jwtFromRaw = (headerText: string, payloadText: string, signature = 'sig'): string =>
  `${b64url(headerText)}.${b64url(payloadText)}.${signature}`;
const jwtOf = (header: unknown, payload: unknown, signature = 'sig'): string =>
  jwtFromRaw(JSON.stringify(header), JSON.stringify(payload), signature);

const kinds = (value: unknown): string[] => recognizeValue(value).map((r) => r.kind);

/** 一条合法 base64 的完整期望结果（未截断、无 embeddedJson）。 */
const base64Record = (text: string) => ({
  kind: 'base64' as const,
  text,
  truncated: false,
  byteLength: Buffer.byteLength(text, 'utf8'),
});

/* ------------------------------ buildInspect: scalar ------------------------------ */

describe('buildInspect — scalar display', () => {
  it('returns raw string contents without quotes or trimming', () => {
    expect(buildInspect('hello')).toEqual({
      kind: 'string',
      count: 0,
      value: {
        form: 'scalar',
        text: 'hello',
        truncated: false,
        charLength: 5,
        byteLength: 5,
        hasControlBreaks: false,
      },
      recognitions: [],
    });
    expect(buildInspect('  hi "there"  ')).toMatchObject({
      kind: 'string',
      count: 0,
      value: { form: 'scalar', text: '  hi "there"  ', truncated: false },
    });
  });

  it('reports UTF-16 charLength and UTF-8 byteLength separately', () => {
    const result = buildInspect('a😀é');
    expect(result.kind).toBe('string');
    expect(result.value).toMatchObject({
      form: 'scalar',
      text: 'a😀é',
      truncated: false,
      charLength: 4,
      byteLength: 7,
      hasControlBreaks: false,
    });
  });

  it('flags newline, tab, CR, C0 controls and DEL as control breaks', () => {
    for (const ch of ['\n', '\r', '\t', '\u0000', '\u0001', '\u0008', '\u000b', '\u000c', '\u001f', '\u007f']) {
      const result = buildInspect('a' + ch + 'b');
      expect(result.value, 'control U+' + ch.charCodeAt(0).toString(16)).toMatchObject({
        form: 'scalar',
        hasControlBreaks: true,
      });
    }
    expect(buildInspect('plain 😀 text').value).toMatchObject({ hasControlBreaks: false });
  });

  it('formats numbers with JSON.stringify-compatible display', () => {
    const cases: [number, string][] = [
      [42, '42'],
      [1.5, '1.5'],
      [-0, '0'],
      [0, '0'],
      [1e21, '1e+21'],
      [Number.POSITIVE_INFINITY, 'null'],
      [Number.NEGATIVE_INFINITY, 'null'],
      [Number.NaN, 'null'],
    ];
    for (const [input, expected] of cases) {
      const result = buildInspect(input);
      expect(result.kind).toBe('number');
      expect(result.count).toBe(0);
      expect(result.value).toEqual({
        form: 'scalar',
        text: expected,
        truncated: false,
        charLength: expected.length,
        byteLength: expected.length,
        hasControlBreaks: false,
      });
      expect(result.recognitions).toEqual([]);
    }
  });

  it('formats bigint as plain decimal digits without n', () => {
    expect(buildInspect(297532588187238660n)).toEqual({
      kind: 'number',
      count: 0,
      value: {
        form: 'scalar',
        text: '297532588187238660',
        truncated: false,
        charLength: 18,
        byteLength: 18,
        hasControlBreaks: false,
      },
      recognitions: [],
    });
    expect(buildInspect(-12345678901234567890n).value).toMatchObject({
      form: 'scalar',
      text: '-12345678901234567890',
      charLength: 21,
      byteLength: 21,
    });
  });

  it('formats booleans and null', () => {
    expect(buildInspect(true)).toMatchObject({
      kind: 'boolean',
      count: 0,
      value: { form: 'scalar', text: 'true' },
    });
    expect(buildInspect(false)).toMatchObject({
      kind: 'boolean',
      count: 0,
      value: { form: 'scalar', text: 'false' },
    });
    expect(buildInspect(null)).toMatchObject({
      kind: 'null',
      count: 0,
      value: { form: 'scalar', text: 'null', charLength: 4, byteLength: 4 },
      recognitions: [],
    });
  });

  it('does not truncate text of exactly INSPECT_SCALAR_MAX_CHARS', () => {
    const max = INSPECT_SCALAR_MAX_CHARS;
    const text = 'a'.repeat(max);
    const result = buildInspect(text);
    expect(result.value).toEqual({
      form: 'scalar',
      text,
      truncated: false,
      charLength: max,
      byteLength: max,
      hasControlBreaks: false,
    });
  });

  it('truncates text by UTF-16 code units but keeps full lengths', () => {
    const max = INSPECT_SCALAR_MAX_CHARS;
    const text = 'b'.repeat(max + 1);
    const result = buildInspect(text);
    expect(result.value).toEqual({
      form: 'scalar',
      text: 'b'.repeat(max),
      truncated: true,
      charLength: max + 1,
      byteLength: max + 1,
      hasControlBreaks: false,
    });
    expect((result.value as { text: string }).text.length).toBeLessThanOrEqual(max);
  });

  it('keeps full byteLength for multibyte text beyond the cap', () => {
    const max = INSPECT_SCALAR_MAX_CHARS;
    // 每个 'é' 是 1 个 UTF-16 码元、2 个 UTF-8 字节
    const result = buildInspect('é'.repeat(70_000));
    expect(result.value).toEqual({
      form: 'scalar',
      text: 'é'.repeat(max),
      truncated: true,
      charLength: 70_000,
      byteLength: 140_000,
      hasControlBreaks: false,
    });
    // 每个 '😀' 是 2 个 UTF-16 码元、4 个 UTF-8 字节；截断点恰好落在代理对边界
    const emoji = buildInspect('😀'.repeat(40_000));
    expect(emoji.value).toEqual({
      form: 'scalar',
      text: '😀'.repeat(32_768),
      truncated: true,
      charLength: 80_000,
      byteLength: 160_000,
      hasControlBreaks: false,
    });
  });

  it('never leaves a lone high surrogate at the truncation boundary', () => {
    const max = INSPECT_SCALAR_MAX_CHARS;
    const text = 'a' + '😀'.repeat(40_000);
    const value = buildInspect(text).value as {
      form: 'scalar';
      text: string;
      truncated: boolean;
      charLength: number;
    };
    expect(value.truncated).toBe(true);
    expect(value.charLength).toBe(80_001);
    expect(value.text).toBe('a' + '😀'.repeat(32_767));
    expect(value.text.length).toBe(max - 1);
    const last = value.text.charCodeAt(value.text.length - 1);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
  });

  it('computes hasControlBreaks from the full untruncated text', () => {
    const result = buildInspect('x'.repeat(INSPECT_SCALAR_MAX_CHARS) + '\n');
    expect(result.value).toMatchObject({
      form: 'scalar',
      truncated: true,
      charLength: INSPECT_SCALAR_MAX_CHARS + 1,
      hasControlBreaks: true,
    });
  });

  it('attaches semantic recognitions for scalars', () => {
    const url = buildInspect('https://example.com/path');
    expect(url.recognitions).toEqual([
      {
        kind: 'url',
        url: 'https://example.com/path',
        protocol: 'https:',
        hostname: 'example.com',
        origin: 'https://example.com',
      },
    ]);
    const ts = buildInspect(1_700_000_000);
    expect(ts.recognitions).toEqual([
      { kind: 'timestamp', epochMs: 1_700_000_000_000, unit: 's', ambiguous: false },
    ]);
  });
});

/* ------------------------------ buildInspect: container ------------------------------ */

describe('buildInspect — container summary', () => {
  it('reports kind/count and exact compact JSON for small containers', () => {
    const value = { a: 1, b: [1, 2, { c: 'x' }], empty: {}, none: [] };
    const result = buildInspect(value);
    expect(result).toEqual({
      kind: 'object',
      count: 4,
      value: { form: 'container', summary: JSON.stringify(value), truncated: false },
      recognitions: [],
    });
    expect(JSON.stringify(value)).toBe('{"a":1,"b":[1,2,{"c":"x"}],"empty":{},"none":[]}');
  });

  it('handles empty containers and arrays', () => {
    expect(buildInspect({})).toEqual({
      kind: 'object',
      count: 0,
      value: { form: 'container', summary: '{}', truncated: false },
      recognitions: [],
    });
    expect(buildInspect([])).toEqual({
      kind: 'array',
      count: 0,
      value: { form: 'container', summary: '[]', truncated: false },
      recognitions: [],
    });
    expect(buildInspect([null, true, false])).toMatchObject({
      kind: 'array',
      count: 3,
      value: { form: 'container', summary: '[null,true,false]', truncated: false },
    });
  });

  it('matches JSON.stringify compact output for ordinary JSON values', () => {
    const values: unknown[] = [
      { b: 1, a: [true, null, 'x'], 2: 'two', 10: 'ten' },
      ['a\nb"c\\', '😀', '\ud800', 'ключ', []],
      { 'a"b\n': 1, 'x.y': { 'с пробелом': [] } },
      [0, -0, 1.5, 1e21, -1e-7],
      { nested: { deeper: { arr: [[[{ k: 'v' }]]] } } },
    ];
    for (const value of values) {
      const result = buildInspect(value);
      expect(result.value).toEqual({
        form: 'container',
        summary: JSON.stringify(value),
        truncated: false,
      });
    }
  });

  it('formats bigint as raw decimal digits and non-finite numbers as null inside containers', () => {
    const value = [10n, 297532588187238660n, Number.NaN, Number.POSITIVE_INFINITY, -0, -10n];
    expect(buildInspect(value)).toEqual({
      kind: 'array',
      count: 6,
      value: {
        form: 'container',
        summary: '[10,297532588187238660,null,null,0,-10]',
        truncated: false,
      },
      recognitions: [],
    });
  });

  it('uses own enumerable string keys only, in Object.keys order', () => {
    const proto = { inherited: 'nope' };
    const obj: Record<string, unknown> = Object.create(proto);
    obj.b = 2;
    obj[2] = 'two';
    obj[10] = 'ten';
    obj.a = 1;
    Object.defineProperty(obj, 'hidden', { value: 3, enumerable: false });
    const result = buildInspect(obj);
    expect(result.count).toBe(4);
    expect(result.value).toMatchObject({
      form: 'container',
      summary: JSON.stringify(obj),
      truncated: false,
    });
    expect(JSON.stringify(obj)).toBe('{"2":"two","10":"ten","b":2,"a":1}');
  });

  it('skips undefined/function/symbol object values and renders array holes as null like JSON.stringify', () => {
    const obj = { a: undefined, b: 1, c: () => 1, d: Symbol('x') };
    expect(buildInspect(obj).value).toMatchObject({
      form: 'container',
      summary: '{"b":1}',
      truncated: false,
    });
    const arr = [undefined, () => 1, Symbol('x'), 2];
    expect(buildInspect(arr).value).toMatchObject({
      form: 'container',
      summary: '[null,null,null,2]',
      truncated: false,
    });
  });

  it('returns the full summary when compact JSON is exactly INSPECT_CONTAINER_MAX_CHARS', () => {
    const max = INSPECT_CONTAINER_MAX_CHARS;
    const inner = 'a'.repeat(max - 4); // [" + inner + "] == max
    const value = [inner];
    expect(JSON.stringify(value).length).toBe(max);
    const result = buildInspect(value);
    expect(result.value).toEqual({
      form: 'container',
      summary: JSON.stringify(value),
      truncated: false,
    });
  });

  it('clips one char past the cap to max-1 chars plus an ellipsis', () => {
    const max = INSPECT_CONTAINER_MAX_CHARS;
    const value = ['a'.repeat(max - 3)]; // compact JSON length == max + 1
    const full = JSON.stringify(value);
    expect(full.length).toBe(max + 1);
    const result = buildInspect(value);
    const summary = (result.value as { form: 'container'; summary: string; truncated: boolean }).summary;
    expect(result.value).toMatchObject({ form: 'container', truncated: true });
    expect(summary).toBe(full.slice(0, max - 1) + '…');
    expect(summary.length).toBe(max);
    expect(summary.endsWith('…')).toBe(true);
  });

  it('stops early on a 200k-element array (bounded output, fast)', () => {
    const huge: number[] = [];
    for (let i = 0; i < 200_000; i += 1) huge.push(i);
    const started = performance.now();
    const result = buildInspect(huge);
    const elapsed = performance.now() - started;
    expect(result.kind).toBe('array');
    expect(result.count).toBe(200_000);
    const value = result.value as { form: 'container'; summary: string; truncated: boolean };
    expect(value.form).toBe('container');
    expect(value.truncated).toBe(true);
    expect(value.summary.length).toBeLessThanOrEqual(INSPECT_CONTAINER_MAX_CHARS);
    expect(value.summary.length).toBe(INSPECT_CONTAINER_MAX_CHARS);
    expect(value.summary.startsWith('[0,1,2,3,4,5,6,7,8,9,')).toBe(true);
    expect(value.summary.endsWith('…')).toBe(true);
    expect(elapsed).toBeLessThan(1000);
  });

  it('never materializes a huge string value inside a container', () => {
    const hugeString = 'x'.repeat(2_000_000);
    const started = performance.now();
    const result = buildInspect({ big: hugeString, after: [1, 2, 3] });
    const elapsed = performance.now() - started;
    const value = result.value as { form: 'container'; summary: string; truncated: boolean };
    expect(value.truncated).toBe(true);
    expect(value.summary.length).toBe(INSPECT_CONTAINER_MAX_CHARS);
    expect(value.summary).toBe('{"big":"' + 'x'.repeat(INSPECT_CONTAINER_MAX_CHARS - 8 - 1) + '…');
    expect(elapsed).toBeLessThan(1000);
  });

  it('stops descending very deep nesting as soon as the budget fills', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 50_000; i += 1) deep = [deep];
    const result = buildInspect(deep);
    const value = result.value as { form: 'container'; summary: string; truncated: boolean };
    expect(value.truncated).toBe(true);
    expect(value.summary).toBe('['.repeat(INSPECT_CONTAINER_MAX_CHARS - 1) + '…');
  });

  it('does not split an astral character into a dangling high surrogate when clipping', () => {
    const value = ['a' + '😀'.repeat(10_000)];
    const result = buildInspect(value);
    const summary = (result.value as { summary: string }).summary;
    expect(summary.length).toBeLessThanOrEqual(INSPECT_CONTAINER_MAX_CHARS);
    expect(summary.endsWith('…')).toBe(true);
    const beforeEllipsis = summary.slice(0, -1);
    const last = beforeEllipsis.charCodeAt(beforeEllipsis.length - 1);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
  });
});

/* ------------------------------ recognizeValue: timestamps ------------------------------ */

type TimestampRecognition = {
  kind: 'timestamp';
  epochMs: number;
  unit: 's' | 'ms';
  ambiguous: boolean;
};
const ts = (epochMs: number, unit: 's' | 'ms', ambiguous: boolean): TimestampRecognition => ({
  kind: 'timestamp',
  epochMs,
  unit,
  ambiguous,
});

describe('recognizeValue — timestamp', () => {
  it('accepts 10-digit second and 13-digit millisecond numbers', () => {
    expect(recognizeValue(1_700_000_000)).toEqual([ts(1_700_000_000_000, 's', false)]);
    expect(recognizeValue(4_102_444_800)).toEqual([ts(4_102_444_800_000, 's', false)]);
    expect(recognizeValue(1_000_000_000)).toEqual([ts(1_000_000_000_000, 's', false)]);
    expect(recognizeValue(1_700_000_000_123)).toEqual([ts(1_700_000_000_123, 'ms', false)]);
    expect(recognizeValue(4_102_444_800_000)).toEqual([ts(4_102_444_800_000, 'ms', false)]);
  });

  it('rejects out-of-range, wrong-length, fractional and non-finite numbers', () => {
    for (const value of [
      4_102_444_801,
      9_999_999_999,
      999_999_999,
      0,
      -1_700_000_000,
      4_102_444_800_001,
      9_999_999_999_999,
      1_700_000_000.5,
      4_102_444_800.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(recognizeValue(value), String(value)).toEqual([]);
    }
  });

  it('accepts bigint timestamps and ranges, with ambiguous false', () => {
    expect(recognizeValue(1_700_000_000n)).toEqual([ts(1_700_000_000_000, 's', false)]);
    expect(recognizeValue(4_102_444_800n)).toEqual([ts(4_102_444_800_000, 's', false)]);
    expect(recognizeValue(1_700_000_000_123n)).toEqual([ts(1_700_000_000_123, 'ms', false)]);
    expect(recognizeValue(4_102_444_800_000n)).toEqual([ts(4_102_444_800_000, 'ms', false)]);
    for (const value of [
      4_102_444_801n,
      999_999_999n,
      4_102_444_800_001n,
      99_999_999_999_999n,
      297532588187238660n,
      -1_700_000_000n,
    ]) {
      expect(recognizeValue(value), String(value)).toEqual([]);
    }
  });

  it('recognizes pure-digit strings with ambiguous true, trimming surrounding whitespace', () => {
    expect(recognizeValue('1700000000')).toEqual([ts(1_700_000_000_000, 's', true)]);
    expect(recognizeValue('  4102444800\n')).toEqual([ts(4_102_444_800_000, 's', true)]);
    expect(recognizeValue('1700000000123')).toEqual([ts(1_700_000_000_123, 'ms', true)]);
    expect(recognizeValue('\t4102444800000 ')).toEqual([ts(4_102_444_800_000, 'ms', true)]);
    expect(recognizeValue('0000000000')).toEqual([ts(0, 's', true)]);
  });

  it('rejects strings with signs, spaces inside, non-ASCII digits, bad ranges or other lengths', () => {
    for (const value of [
      '+1700000000',
      '-1700000000',
      ' 1700 000000 ',
      '1700000000.0',
      '1700000000a',
      '17000000000',
      '999999999',
      '9999999999',
      '4102444801',
      '4102444800001',
      '9999999999999',
      '１７００００００００',
      '1700000000e0',
    ]) {
      expect(recognizeValue(value), value).toEqual([]);
    }
  });

  it('applies timestamp recognition to strings only in the timestamp order slot', () => {
    // 不是字符串标量时不识别：boolean / null
    expect(recognizeValue(true)).toEqual([]);
    expect(recognizeValue(false)).toEqual([]);
    expect(recognizeValue(null)).toEqual([]);
  });
});

/* ------------------------------ recognizeValue: color ------------------------------ */

describe('recognizeValue — color', () => {
  it('recognizes standard hex forms (case-insensitive, trimmed)', () => {
    const cases: [string, string][] = [
      ['#fff', '#fff'],
      ['#FFF', '#FFF'],
      ['#abcd', '#abcd'],
      ['#a1B2c3', '#a1B2c3'],
      ['#a1b2c3d4', '#a1b2c3d4'],
      ['  #ABCDEF  ', '#ABCDEF'],
    ];
    for (const [input, value] of cases) {
      expect(recognizeValue(input), input).toEqual([{ kind: 'color', format: 'hex', value }]);
    }
  });

  it('recognizes rgb/rgba forms with numeric or percentage channels and alpha', () => {
    const cases: [string, 'rgb' | 'rgba' | 'hsl' | 'hsla'][] = [
      ['rgb(255, 0, 128)', 'rgb'],
      ['rgb(120, 0, 5)', 'rgb'],
      ['rgb(100%, 0%, 50%)', 'rgb'],
      ['rgb( 1 , 2 , 3 )', 'rgb'],
      ['rgb(1.5, 0, 255)', 'rgb'],
      ['rgba(0, 0, 0, 0.5)', 'rgba'],
      ['rgba(255, 0, 0, 1)', 'rgba'],
      ['rgba(255, 0, 0, 50%)', 'rgba'],
      ['rgba(0, 0, 0, .25)', 'rgba'],
      ['  rgba(10, 20, 30, 0.4)  ', 'rgba'],
    ];
    for (const [input, format] of cases) {
      expect(recognizeValue(input), input).toEqual([{ kind: 'color', format, value: input.trim() }]);
    }
  });

  it('recognizes hsl/hsla forms with a numeric hue and percentage saturation/lightness', () => {
    const cases: [string, 'hsl' | 'hsla'][] = [
      ['hsl(120, 100%, 50%)', 'hsl'],
      ['hsl(0, 0%, 100%)', 'hsl'],
      ['hsl(-30, 100%, 50%)', 'hsl'],
      ['hsl(400.5, 50%, 50%)', 'hsl'],
      ['hsla(120, 50%, 50%, 0.25)', 'hsla'],
      ['hsla(120, 50%, 50%, 50%)', 'hsla'],
      ['HSL( 200 , 100% , 50% )', 'hsl'],
    ];
    for (const [input, format] of cases) {
      expect(recognizeValue(input), input).toEqual([{ kind: 'color', format, value: input.trim() }]);
    }
  });

  it('rejects malformed hex and functional color strings', () => {
    const invalid = [
      '#ff',
      '#fffff',
      '#fffffff',
      '#fffffffff',
      '#ggg',
      '#12 34',
      'fff',
      '##fff',
      'rgb(256, 0, 0)',
      'rgb(0, 0, -1)',
      'rgb(0, 0, 0.5.5)',
      'rgb(1, 2)',
      'rgb(1, 2, 3, 4)',
      'rgb(1, 2, 3, 0.5)',
      'rgba(1, 2, 3)',
      'rgba(1, 2, 3, 1.5)',
      'rgba(1, 2, 3, -0.1)',
      'rgba(1, 2, 3, 101%)',
      'rgba(1, 2, 3, 0.5px)',
      'rgb(101%, 0%, 0%)',
      'rgb(1 2 3)',
      'rgb(1, 2, 3,)',
      'rgb()',
      'rgb (1, 2, 3)',
      'rgb(1, 2, 3)extra',
      'rgb(1, 2, 3',
      'hsl(120, 100, 50%)',
      'hsl(120, 101%, 50%)',
      'hsl(120, 100%, 50)',
      'hsl(120, 100%, 50%, 0.5)',
      'hsl(120, 50%, 50%, 0.5)',
      'hsla(120, 100%, 50%)',
      'hsl(abc, 100%, 50%)',
      'rgb(a, 0, 0)',
    ];
    for (const input of invalid) {
      expect(recognizeValue(input), input).toEqual([]);
    }
  });
});

/* ------------------------------ recognizeValue: jwt ------------------------------ */

describe('recognizeValue — jwt', () => {
  it('decodes header and payload objects from a three-segment base64url token', () => {
    const header = { alg: 'HS256', typ: 'JWT' };
    const payload = { sub: '1234567890', name: 'John Doe', admin: true };
    const token = jwtOf(header, payload);
    expect(recognizeValue(token)).toEqual([
      {
        kind: 'jwt',
        header,
        payload,
        headerText: JSON.stringify(header, null, 2),
        payloadText: JSON.stringify(payload, null, 2),
        timestamps: [],
      },
    ]);
    // JWT 命中时不再产出 base64
    expect(kinds(token)).toEqual(['jwt']);
  });

  it('extracts exp/iat/nbf in that order with epochMs = seconds * 1000', () => {
    const token = jwtOf(
      { alg: 'HS256' },
      { nbf: 1_600_000_000, iat: 1_500_000_000, exp: 1_700_000_000, sub: 'x' },
    );
    const recs = recognizeValue(token);
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({
      kind: 'jwt',
      timestamps: [
        { claim: 'exp', epochMs: 1_700_000_000_000 },
        { claim: 'iat', epochMs: 1_500_000_000_000 },
        { claim: 'nbf', epochMs: 1_600_000_000_000 },
      ],
    });
  });

  it('keeps only the present claims and skips non-integer/invalid timestamp claims', () => {
    expect(recognizeValue(jwtOf({}, { iat: 100 }))[0]).toMatchObject({
      timestamps: [{ claim: 'iat', epochMs: 100_000 }],
    });
    expect(recognizeValue(jwtOf({}, { exp: 100.5, iat: '200', nbf: 300 }))[0]).toMatchObject({
      timestamps: [{ claim: 'nbf', epochMs: 300_000 }],
    });
    expect(recognizeValue(jwtOf({}, { exp: true, iat: null, nbf: {} }))[0]).toMatchObject({
      timestamps: [],
    });
    // 9007199254740993 超出安全整数，parseLossless 解析为 BigInt；不在安全范围内 → 跳过
    expect(recognizeValue(jwtFromRaw('{}', '{"exp":9007199254740993}'))[0]).toMatchObject({
      timestamps: [],
    });
    // 64 位整数（Snowflake uid 等）必须无损序列化到 payloadText，不能触发 JSON.stringify(BigInt) 崩溃
    const bigIntJwt = recognizeValue(
      jwtFromRaw('{"alg":"HS256"}', '{"uid":297532588187238660,"exp":1700000000}'),
    )[0];
    expect(bigIntJwt).toMatchObject({
      kind: 'jwt',
      payload: { uid: 297532588187238660n, exp: 1_700_000_000 },
      timestamps: [{ claim: 'exp', epochMs: 1_700_000_000_000 }],
    });
    if (bigIntJwt?.kind === 'jwt') {
      expect(bigIntJwt.payloadText).toContain('"uid": 297532588187238660');
      expect(bigIntJwt.headerText).toContain('"alg": "HS256"');
    }
    // 负的整数秒仍是整数，照常换算
    expect(recognizeValue(jwtOf({}, { exp: -1 }))[0]).toMatchObject({
      timestamps: [{ claim: 'exp', epochMs: -1000 }],
    });
  });

  it('requires exactly three non-empty base64url segments', () => {
    const header = b64url('{"alg":"HS256"}');
    const payload = b64url('{"a":1}');
    const invalid = [
      `${header}.${payload}`,
      `${header}.${payload}.sig.extra`,
      `.${payload}.sig`,
      `${header}..sig`,
      `${header}.${payload}.`,
      `${header}.${payload}.sig+/`,
      `${header}.${payload}.sig=`,
      `${header}=.${payload}.sig`,
      `${header}.${payload}.sig with space`,
    ];
    for (const token of invalid) {
      expect(kinds(token), token).not.toContain('jwt');
      expect(kinds(token), token).not.toContain('base64');
    }
  });

  it('requires header and payload to decode as UTF-8 JSON plain objects', () => {
    const invalid = [
      jwtFromRaw('[1,2]', '{"a":1}'),
      jwtFromRaw('{"alg":"HS256"}', '[1,2]'),
      jwtFromRaw('{"alg":"HS256"}', 'null'),
      jwtFromRaw('{"alg":"HS256"}', '"string"'),
      jwtFromRaw('{"alg":"HS256"}', '123'),
      jwtFromRaw('{"alg":"HS256"}', 'true'),
      jwtFromRaw('null', '{"a":1}'),
      jwtFromRaw('{oops}', '{"a":1}'),
      jwtFromRaw('{"alg":"HS256"}', '{"a":}'),
      `${b64urlBytes([0xff, 0xfe, 0xfd])}.${b64url('{"a":1}')}.sig`,
      `${b64url('{"a":1}')}.${b64urlBytes([0xff, 0xfe, 0xfd])}.sig`,
      // 段长 mod 4 === 1 不可能是合法 base64url
      `${'a'.repeat(5)}.${b64url('{"a":1}')}.sig`,
    ];
    for (const token of invalid) {
      expect(kinds(token), token).not.toContain('jwt');
    }
  });

  it('does not verify signatures and accepts any non-empty base64url third segment', () => {
    const header = { alg: 'none' };
    const payload = { sub: 'x' };
    for (const signature of ['a', 'AA', 'AAAA', 'not-a-real-signature', '_--_']) {
      expect(recognizeValue(jwtOf(header, payload, signature))).toHaveLength(1);
      expect(kinds(jwtOf(header, payload, signature))).toEqual(['jwt']);
    }
  });

  it('does not treat arbitrary dotted strings as JWT', () => {
    for (const input of ['a.b.c', 'hello.world.here', '...', 'eyJ.eyJ.sig']) {
      expect(kinds(input), input).not.toContain('jwt');
    }
  });
});

/* ------------------------------ recognizeValue: base64 ------------------------------ */

describe('recognizeValue — base64', () => {
  it('recognizes a valid standard base64 string of printable UTF-8 text', () => {
    const text = 'Hello, world! Base64 payload';
    const raw = b64(text);
    expect(raw.length % 4).toBe(0);
    expect(recognizeValue(raw)).toEqual([base64Record(text)]);
    expect(kinds(raw)).toEqual(['base64']);
  });

  it('trims surrounding whitespace before length/validity checks', () => {
    const text = 'Hello, world! Base64 payload';
    const raw = b64(text);
    expect(recognizeValue(`  ${raw}\n\t`)).toEqual([base64Record(text)]);
  });

  it('enforces the minimum raw length of 16', () => {
    // 12 bytes -> 16 base64 chars（刚好达线，无填充）
    const twelve = 'Hello World!';
    expect(b64(twelve).length).toBe(16);
    expect(recognizeValue(b64(twelve))).toEqual([base64Record(twelve)]);
    // 10 bytes -> 16 base64 chars（含 == 填充）
    const ten = 'Hello Worl';
    expect(b64(ten).length).toBe(16);
    expect(recognizeValue(b64(ten))).toEqual([base64Record(ten)]);
    // 9 bytes -> 12 base64 chars（不足 16）
    const nine = 'Hello Wor';
    expect(b64(nine).length).toBe(12);
    expect(recognizeValue(b64(nine))).toEqual([]);
  });

  it('requires legal standard alphabet, length multiple of 4 and correct end padding', () => {
    const raw = b64('Hello World'); // 16 chars, ends with '='
    expect(raw.length).toBe(16);
    expect(recognizeValue(raw)).toEqual([base64Record('Hello World')]);
    const invalid = [
      raw + '=',
      raw.slice(0, -1),
      '=' + raw.slice(1),
      raw + 'AAAA',
      raw.slice(0, 12) + '====',
      raw.slice(0, -1) + '*',
      raw.slice(0, -1) + '_',
      raw.slice(0, -1) + '-',
      raw.slice(0, 8) + ' ' + raw.slice(8),
      raw.replace('V29ybGQ', 'V29ybGQ\u0000'),
    ];
    for (const input of invalid) {
      expect(kinds(input), JSON.stringify(input)).not.toContain('base64');
    }
  });

  it('rejects decoded bytes that are not valid UTF-8', () => {
    const badUtf8 = [0xff, 0xfe, 0xfd, 0xc0, 0xaf, 0xe0, 0x80, 0xaf, 0xed, 0xa0, 0x80, 0xf5, 0x80, 0x80, 0x80, 0x80];
    const raw = b64Bytes(badUtf8);
    expect(raw.length).toBe(24);
    expect(recognizeValue(raw)).toEqual([]);
  });

  it('rejects decoded text containing disallowed control characters, but allows tab/LF/CR', () => {
    for (const ch of ['\u0000', '\u0001', '\u0007', '\u0008', '\u000b', '\u000c', '\u000e', '\u001f', '\u007f']) {
      const raw = b64('abcdefghijkl' + ch);
      expect(recognizeValue(raw), 'control U+' + ch.charCodeAt(0).toString(16)).toEqual([]);
    }
    const allowed = 'abc\tdef\nghi\rjkl';
    expect(recognizeValue(b64(allowed))).toEqual([base64Record(allowed)]);
  });

  it('enforces the raw length cap before decoding (even for otherwise valid base64)', () => {
    // 98,304 bytes -> 131,072 base64 chars == cap
    const atCap = 'a'.repeat(98_304);
    const atCapRaw = b64(atCap);
    expect(atCapRaw.length).toBe(INSPECT_BASE64_RAW_MAX_CHARS);
    const rec = recognizeValue(atCapRaw)[0] as { kind: string; truncated: boolean; byteLength: number };
    expect(rec).toMatchObject({ kind: 'base64', truncated: true, byteLength: 98_304 });
    // 98,307 bytes -> 131,076 base64 chars > cap
    const overCapRaw = b64('a'.repeat(98_307));
    expect(overCapRaw.length).toBe(INSPECT_BASE64_RAW_MAX_CHARS + 4);
    expect(overCapRaw.length % 4).toBe(0);
    expect(recognizeValue(overCapRaw)).toEqual([]);
  });

  it('keeps full byteLength while capping the preview at INSPECT_BASE64_PREVIEW_MAX_BYTES', () => {
    const text = 'a'.repeat(20_000);
    const rec = recognizeValue(b64(text));
    expect(rec).toEqual([
      {
        kind: 'base64',
        text: 'a'.repeat(INSPECT_BASE64_PREVIEW_MAX_BYTES),
        truncated: true,
        byteLength: 20_000,
      },
    ]);
  });

  it('does not truncate when decoded UTF-8 is exactly at the preview byte cap', () => {
    const text = 'a'.repeat(INSPECT_BASE64_PREVIEW_MAX_BYTES);
    expect(recognizeValue(b64(text))).toEqual([base64Record(text)]);
  });

  it('cuts the preview on a UTF-8 code point boundary (multi-byte characters)', () => {
    // 16,383 个 'a' + 4 字节的 emoji：边界 16,384 落在 emoji 中间 → 回退到 16,383
    const splitEmoji = 'a'.repeat(INSPECT_BASE64_PREVIEW_MAX_BYTES - 1) + '😀' + 'b'.repeat(50);
    const rec = recognizeValue(b64(splitEmoji))[0] as {
      kind: string;
      text: string;
      truncated: boolean;
      byteLength: number;
    };
    expect(rec.kind).toBe('base64');
    expect(rec.truncated).toBe(true);
    expect(rec.text).toBe('a'.repeat(INSPECT_BASE64_PREVIEW_MAX_BYTES - 1));
    expect(rec.byteLength).toBe(Buffer.byteLength(splitEmoji, 'utf8'));
    expect(rec.text.includes('\ufffd')).toBe(false);

    // 16,382 个 'a' + 2 字节的 'é'：边界 16,384 正好是下一个码点的起点 → 完整保留 'é'
    const splitAccent = 'a'.repeat(INSPECT_BASE64_PREVIEW_MAX_BYTES - 2) + 'é' + 'b'.repeat(50);
    const rec2 = recognizeValue(b64(splitAccent))[0] as { text: string; truncated: boolean };
    expect(rec2.truncated).toBe(true);
    expect(rec2.text).toBe('a'.repeat(INSPECT_BASE64_PREVIEW_MAX_BYTES - 2) + 'é');
  });

  it('adds embeddedJson when the full decoded text trims to an object or array', () => {
    const objectText = '{"a":1,"b":[1,2,3]}';
    expect(recognizeValue(b64(objectText))).toEqual([
      {
        kind: 'base64',
        text: objectText,
        truncated: false,
        byteLength: objectText.length,
        embeddedJson: { rootKind: 'object', count: 2 },
      },
    ]);
    const arrayText = '\n [1, 2, 3] \t';
    expect(recognizeValue(b64(arrayText))).toEqual([
      {
        kind: 'base64',
        text: arrayText,
        truncated: false,
        byteLength: arrayText.length,
        embeddedJson: { rootKind: 'array', count: 3 },
      },
    ]);
  });

  it('detects embeddedJson from the full decoded text even when the preview is truncated', () => {
    const json = '{"a":1}';
    const padded = json + ' '.repeat(20_000);
    const rec = recognizeValue(b64(padded))[0] as {
      kind: string;
      text: string;
      truncated: boolean;
      embeddedJson?: { rootKind: string; count: number };
    };
    expect(rec.kind).toBe('base64');
    expect(rec.truncated).toBe(true);
    expect(rec.text.length).toBe(INSPECT_BASE64_PREVIEW_MAX_BYTES);
    expect(rec.text.startsWith(json)).toBe(true);
    expect(rec.embeddedJson).toEqual({ rootKind: 'object', count: 1 });
  });

  it('does not add embeddedJson for non-JSON, invalid JSON or JSON scalars', () => {
    const cases = [
      '{oops}'.padEnd(24, ' '),
      '123456789012345',
      '"just a string"',
      'true' + ' '.repeat(12),
      'null' + ' '.repeat(12),
      '[1, 2' + ' '.repeat(12),
    ];
    for (const text of cases) {
      const raw = b64(text);
      expect(raw.length, text).toBeGreaterThanOrEqual(16);
      const recs = recognizeValue(raw);
      expect(recs, text).toHaveLength(1);
      expect(recs[0]?.kind, text).toBe('base64');
      expect('embeddedJson' in (recs[0] as object), text).toBe(false);
    }
  });

  it('does not return base64 when the raw string is not valid base64 or is too short', () => {
    for (const input of ['hello world', 'not base64 !!!', 'abcd', 'aGVsbG8=', '===='.repeat(4)]) {
      expect(kinds(input), input).not.toContain('base64');
    }
  });
});

/* ------------------------------ recognizeValue: embedded-json ------------------------------ */

describe('recognizeValue — embedded-json', () => {
  it('recognizes trimmed object/array strings into a root kind and child count', () => {
    expect(recognizeValue('{"a":1,"b":2}')).toEqual([
      { kind: 'embedded-json', rootKind: 'object', count: 2 },
    ]);
    expect(recognizeValue(' [1,2,3] ')).toEqual([
      { kind: 'embedded-json', rootKind: 'array', count: 3 },
    ]);
    expect(recognizeValue('{\n  "x": [\n    1,\n    2\n  ]\n}\n')).toEqual([
      { kind: 'embedded-json', rootKind: 'object', count: 1 },
    ]);
    expect(recognizeValue('{}')).toEqual([
      { kind: 'embedded-json', rootKind: 'object', count: 0 },
    ]);
    expect(recognizeValue(' [ ] ')).toEqual([
      { kind: 'embedded-json', rootKind: 'array', count: 0 },
    ]);
    // 大整数经 parseLossless 仍可解析（BigInt 不抛错）
    expect(recognizeValue('[12345678901234567890]')).toEqual([
      { kind: 'embedded-json', rootKind: 'array', count: 1 },
    ]);
  });

  it('rejects JSON scalars and non-object/array roots', () => {
    for (const input of ['123', '0', 'true', 'false', 'null', '"hello"', ' 123 ', '"{\\"a\\":1}"']) {
      expect(kinds(input), input).not.toContain('embedded-json');
    }
  });

  it('rejects malformed or trailing-garbage JSON strings silently', () => {
    for (const input of [
      '{a:1}',
      '[1,2',
      '{"a":1,}',
      '[1,2,]',
      '{"a":1} trailing',
      '{}x',
      '[',
      '{',
      '[]]',
      '{}{}',
    ]) {
      expect(kinds(input), input).not.toContain('embedded-json');
    }
  });

  it('enforces INSPECT_EMBEDDED_JSON_MAX_CHARS before parsing', () => {
    const max = INSPECT_EMBEDDED_JSON_MAX_CHARS;
    const exact = '[' + ' '.repeat(max - 2) + ']';
    expect(exact.length).toBe(max);
    expect(recognizeValue(exact)).toEqual([{ kind: 'embedded-json', rootKind: 'array', count: 0 }]);

    const over = '[' + ' '.repeat(max - 1) + ']';
    expect(over.length).toBe(max + 1);
    expect(recognizeValue(over)).toEqual([]);
  });

  it('ignores empty/whitespace-only strings', () => {
    for (const input of ['', '   ', '\n\t ']) {
      expect(recognizeValue(input)).toEqual([]);
    }
  });
});

/* ------------------------------ recognizeValue: url ------------------------------ */

describe('recognizeValue — url', () => {
  it('recognizes plain http/https URLs and exposes protocol/hostname/origin', () => {
    expect(recognizeValue('https://example.com/path?x=1#h')).toEqual([
      {
        kind: 'url',
        url: 'https://example.com/path?x=1#h',
        protocol: 'https:',
        hostname: 'example.com',
        origin: 'https://example.com',
      },
    ]);
    expect(recognizeValue('  http://example.com  ')).toEqual([
      {
        kind: 'url',
        url: 'http://example.com',
        protocol: 'http:',
        hostname: 'example.com',
        origin: 'http://example.com',
      },
    ]);
    expect(recognizeValue('HTTP://Example.COM:8080/a')).toEqual([
      {
        kind: 'url',
        url: 'HTTP://Example.COM:8080/a',
        protocol: 'http:',
        hostname: 'example.com',
        origin: 'http://example.com:8080',
      },
    ]);
    expect(recognizeValue('http://localhost:3000/x')).toEqual([
      {
        kind: 'url',
        url: 'http://localhost:3000/x',
        protocol: 'http:',
        hostname: 'localhost',
        origin: 'http://localhost:3000',
      },
    ]);
  });

  it('rejects non-http(s) schemes including javascript/data/file/vbscript/blob/ftp', () => {
    const invalid = [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'javascript://example.com/%0aalert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'FILE:///etc/passwd',
      'vbscript:msgbox(1)',
      'blob:https://example.com/1234',
      'ftp://example.com/file',
      'mailto:someone@example.com',
      'ws://example.com/socket',
      'wss://example.com/socket',
      'view-source:http://example.com',
      'chrome://settings',
      '//example.com/path',
      'example.com',
      'http:example.com',
      'http:/example.com',
    ];
    for (const input of invalid) {
      expect(kinds(input), input).not.toContain('url');
    }
  });

  it('rejects malformed http(s) strings and control-character tricks', () => {
    const invalid = [
      'http://',
      'https://',
      'http://exa mple.com',
      'https://example.com:notaport',
      '\u0000javascript:alert(1)',
      '\u0001http://example.com',
      'java\nscript:alert(1)',
      ' java\tscript:alert(1)',
      'http://example.com\u0000x',
    ];
    for (const input of invalid) {
      expect(kinds(input), JSON.stringify(input)).not.toContain('url');
    }
  });

  it('handles URL-escaped and IPv6 hosts without network access', () => {
    expect(recognizeValue('https://[::1]:8080/')).toEqual([
      {
        kind: 'url',
        url: 'https://[::1]:8080/',
        protocol: 'https:',
        hostname: '[::1]',
        origin: 'https://[::1]:8080',
      },
    ]);
    expect(recognizeValue('http://xn--fsqu00a.xn--0zwm56d/')).toMatchObject([
      { kind: 'url', protocol: 'http:', hostname: 'xn--fsqu00a.xn--0zwm56d' },
    ]);
  });
});

/* ------------------------------ breadcrumb ------------------------------ */

describe('buildBreadcrumb', () => {
  it('returns only the root level for $', () => {
    expect(buildBreadcrumb({ a: 1 }, '$')).toEqual([
      { path: '$', key: '$', kind: 'object', index: 0, count: 0 },
    ]);
    expect(buildBreadcrumb([1, 2], '$')).toEqual([
      { path: '$', key: '$', kind: 'array', index: 0, count: 0 },
    ]);
    expect(buildBreadcrumb('x', '$')).toEqual([
      { path: '$', key: '$', kind: 'string', index: 0, count: 0 },
    ]);
    expect(buildBreadcrumb(null, '$')).toEqual([
      { path: '$', key: '$', kind: 'null', index: 0, count: 0 },
    ]);
    expect(buildBreadcrumb(12345678901234567890n, '$')).toEqual([
      { path: '$', key: '$', kind: 'number', index: 0, count: 0 },
    ]);
  });

  it('walks object members and array elements with cumulative paths, indexes and sibling counts', () => {
    const root = {
      data: {
        list: [{ id: 7, tags: ['a', 'b'] }, 'second'],
        flag: true,
      },
      other: null,
    };
    expect(buildBreadcrumb(root, '$.data.list[0].tags[1]')).toEqual([
      { path: '$', key: '$', kind: 'object', index: 0, count: 0 },
      { path: '$.data', key: 'data', kind: 'object', index: 0, count: 2 },
      { path: '$.data.list', key: 'list', kind: 'array', index: 0, count: 2 },
      { path: '$.data.list[0]', key: '[0]', kind: 'object', index: 0, count: 2 },
      { path: '$.data.list[0].tags', key: 'tags', kind: 'array', index: 1, count: 2 },
      { path: '$.data.list[0].tags[1]', key: '[1]', kind: 'string', index: 1, count: 2 },
    ]);
  });

  it('uses the object key display index (not 0) and the target scalar kind', () => {
    expect(buildBreadcrumb({ a: 1, b: 2, c: { d: 3 } }, '$.c.d')).toEqual([
      { path: '$', key: '$', kind: 'object', index: 0, count: 0 },
      { path: '$.c', key: 'c', kind: 'object', index: 2, count: 3 },
      { path: '$.c.d', key: 'd', kind: 'number', index: 0, count: 1 },
    ]);
  });

  it('works for scalar array targets, null elements and nested arrays', () => {
    expect(buildBreadcrumb([10, 20, 30], '$[2]')).toEqual([
      { path: '$', key: '$', kind: 'array', index: 0, count: 0 },
      { path: '$[2]', key: '[2]', kind: 'number', index: 2, count: 3 },
    ]);
    expect(buildBreadcrumb([null, [1]], '$[1][0]')).toEqual([
      { path: '$', key: '$', kind: 'array', index: 0, count: 0 },
      { path: '$[1]', key: '[1]', kind: 'array', index: 1, count: 2 },
      { path: '$[1][0]', key: '[0]', kind: 'number', index: 0, count: 1 },
    ]);
    expect(buildBreadcrumb([null, [1]], '$[0]')).toEqual([
      { path: '$', key: '$', kind: 'array', index: 0, count: 0 },
      { path: '$[0]', key: '[0]', kind: 'null', index: 0, count: 2 },
    ]);
  });

  it('formats non-identifier and quoted keys with formatPath escaping', () => {
    const root = { 'a b': { 'x.y': { "q'z": [true] } } };
    expect(buildBreadcrumb(root, "$['a b']['x.y']['q\\'z'][0]")).toEqual([
      { path: '$', key: '$', kind: 'object', index: 0, count: 0 },
      { path: "$['a b']", key: 'a b', kind: 'object', index: 0, count: 1 },
      { path: "$['a b']['x.y']", key: 'x.y', kind: 'object', index: 0, count: 1 },
      { path: "$['a b']['x.y']['q\\'z']", key: "q'z", kind: 'array', index: 0, count: 1 },
      { path: "$['a b']['x.y']['q\\'z'][0]", key: '[0]', kind: 'boolean', index: 0, count: 1 },
    ]);
  });

  it('resolves object keys given as index segments and array elements given as key segments', () => {
    expect(buildBreadcrumb({ '0': 'zero', '1': 'one' }, '$[1]')).toEqual([
      { path: '$', key: '$', kind: 'object', index: 0, count: 0 },
      { path: '$[1]', key: '1', kind: 'string', index: 1, count: 2 },
    ]);
    expect(buildBreadcrumb({ '0': 'zero', '1': 'one' }, "$['1']")).toEqual([
      { path: '$', key: '$', kind: 'object', index: 0, count: 0 },
      { path: "$['1']", key: '1', kind: 'string', index: 1, count: 2 },
    ]);
    expect(buildBreadcrumb(['a', 'b'], "$['1']")).toEqual([
      { path: '$', key: '$', kind: 'array', index: 0, count: 0 },
      { path: "$['1']", key: '[1]', kind: 'string', index: 1, count: 2 },
    ]);
  });

  it('reports bigint targets as kind number', () => {
    const levels = buildBreadcrumb({ n: 12345678901234567890n }, '$.n');
    expect(levels[1]).toEqual({
      path: '$.n',
      key: 'n',
      kind: 'number',
      index: 0,
      count: 1,
    });
  });

  it('throws an ordinary Error when a path does not resolve', () => {
    const notFound: [unknown, string][] = [
      [{ a: 1 }, '$.missing'],
      [{ a: 1 }, '$.a.b'],
      [{ a: 1 }, '$.a[0]'],
      [[1, 2], '$[2]'],
      [[1, 2], '$[-1]'],
      [[1, 2], '$[1.5]'],
      [[1, 2], '$[abc]'],
      [[1, 2], "$['x']"],
      [{ a: 1 }, '$.toString'],
      [{ a: 1 }, '$.hasOwnProperty'],
      [5, '$.a'],
      [null, '$.a'],
      [undefined, '$[0]'],
    ];
    for (const [root, path] of notFound) {
      let caught: unknown;
      try {
        buildBreadcrumb(root, path);
      } catch (err) {
        caught = err;
      }
      expect(caught, path).toBeInstanceOf(Error);
      expect((caught as Error).constructor, path).toBe(Error);
    }
  });

  it('does not resolve non-enumerable own keys', () => {
    const root: Record<string, unknown> = { shown: 1 };
    Object.defineProperty(root, 'hidden', { value: 2, enumerable: false });
    expect(() => buildBreadcrumb(root, '$.hidden')).toThrow(Error);
    expect(buildBreadcrumb(root, '$.shown')).toHaveLength(2);
  });

  it('throws an ordinary Error for malformed path strings', () => {
    for (const path of ['data.a', 'a', '$.a[', "$['unterminated", '$.a..b', '$..a']) {
      let caught: unknown;
      try {
        buildBreadcrumb({ a: { b: 1 } }, path);
      } catch (err) {
        caught = err;
      }
      expect(caught, path).toBeInstanceOf(Error);
      expect((caught as Error).constructor, path).toBe(Error);
    }
  });
});

/* ------------------------------ decodeBase64ForUnpack ------------------------------ */

describe('decodeBase64ForUnpack', () => {
  it('decodes standard base64 to UTF-8 text', () => {
    expect(decodeBase64ForUnpack(b64('{"a":1}'))).toBe('{"a":1}');
    expect(decodeBase64ForUnpack('SGVsbG8sIFdvcmxkIQ==')).toBe('Hello, World!');
  });

  it('trims surrounding whitespace', () => {
    expect(decodeBase64ForUnpack(`  ${b64('hello')}\n\t`)).toBe('hello');
  });

  it('does not require a minimum length or printable output', () => {
    expect(decodeBase64ForUnpack('YQ==')).toBe('a');
    expect(decodeBase64ForUnpack('YWI=')).toBe('ab');
    expect(decodeBase64ForUnpack('YWJj')).toBe('abc');
    expect(decodeBase64ForUnpack(b64('abcdefghijkl'))).toBe('abcdefghijkl');
    expect(decodeBase64ForUnpack('AAEC')).toBe('\u0000\u0001\u0002');
    expect(decodeBase64ForUnpack(b64('\u0000\u007f\t\n'))).toBe('\u0000\u007f\t\n');
  });

  it('decodes an empty payload to an empty string', () => {
    expect(decodeBase64ForUnpack('')).toBe('');
    expect(decodeBase64ForUnpack('   \n\t ')).toBe('');
  });

  it('rejects malformed base64 (alphabet, padding, length)', () => {
    for (const input of [
      '***',
      'YQ=',
      'YQ',
      'Y===',
      'YQ===',
      'YQ==YQ==',
      'Y Q==',
      'YQ==\nYQ==',
      '=YQ=',
      'SGVsbG8gV29ybGQ==',
      'SGVsbG8gV29ybGQ',
      'SGVsbG8gV29ybGQh=',
    ]) {
      expect(decodeBase64ForUnpack(input), JSON.stringify(input)).toBeNull();
    }
  });

  it('rejects invalid UTF-8 byte sequences', () => {
    const badUtf8 = b64Bytes([0xff, 0xfe, 0xfd, 0xc0, 0xaf, 0xed, 0xa0, 0x80]);
    expect(decodeBase64ForUnpack(badUtf8)).toBeNull();
  });

  it('rejects raw input longer than INSPECT_BASE64_RAW_MAX_CHARS after trimming', () => {
    const max = INSPECT_BASE64_RAW_MAX_CHARS;
    const atCap = b64('a'.repeat(98_304));
    expect(atCap.length).toBe(max);
    const decoded = decodeBase64ForUnpack(atCap);
    expect(decoded).not.toBeNull();
    expect(decoded?.length).toBe(98_304);

    const overCap = b64('a'.repeat(98_307));
    expect(overCap.length).toBe(max + 4);
    expect(decodeBase64ForUnpack(overCap)).toBeNull();
    // 前后空白在长度守卫前被去掉
    expect(decodeBase64ForUnpack(`  ${overCap}  `)).toBeNull();
  });

  it('returns null for non-string input defensively', () => {
    expect(decodeBase64ForUnpack(undefined as unknown as string)).toBeNull();
    expect(decodeBase64ForUnpack(null as unknown as string)).toBeNull();
  });
});
