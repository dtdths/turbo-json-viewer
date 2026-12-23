import { describe, expect, it } from 'vitest';
import { evaluateExpression } from '../../../src/core/expression/engine';
import { locateOriginalPath } from '../../../src/core/expression/locate';
import type { EvalBudget, EvalOutcome, EvaluateOptions } from '../../../src/core/expression/types';
import type { ExprError } from '../../../src/protocol/types';
import {
  ARRAY_METHODS,
  ELEMENT_CALLBACK_METHODS,
  GLOBAL_NAMES,
  OBJECT_MEMBERS,
} from '../../../src/core/expression/whitelist';

/* --------------------------------- 测试夹具 --------------------------------- */

function makeDoc() {
  const nested = { count: 2, label: 'n' };
  const data = { name: 'hotel', nested, z: 1 };
  const items = [
    { id: 1, name: 'a', tags: ['t1', 't2'], meta: { ok: true } },
    { id: 2, name: 'b', tags: ['t3'], meta: { ok: false } },
    { id: 3, name: 'c', tags: [], meta: { ok: true } },
  ];
  return {
    data,
    items,
    nums: [30, 10, 20],
    bigs: [30n, 10n, 20n],
    mixed: [10, 2n, 30],
    nested: [[1, 2], [3], [4, [5]]],
    pairs: [
      ['first', { v: 1 }],
      ['second', { v: 2 }],
    ],
    nothing: null,
    flag: true,
    empty: {},
    obj: { a: 1, b: 2, c: 3 },
  };
}

const DOC = makeDoc();
type Doc = ReturnType<typeof makeDoc>;

function makeBudget(over: Partial<EvalBudget> = {}): EvalBudget {
  return { level: 'standard', maxTimeMs: 500, maxSteps: 5_000_000, maxResult: 200_000, ...over };
}

interface RunOptions {
  doc?: unknown;
  strict?: boolean;
  budget?: Partial<EvalBudget>;
  now?: () => number;
}

function run(text: string, options: RunOptions = {}): EvalOutcome {
  const evaluateOptions: EvaluateOptions = {
    strict: options.strict ?? false,
    budget: makeBudget(options.budget),
    now: options.now ?? (() => 0),
  };
  return evaluateExpression(text, options.doc === undefined ? DOC : options.doc, evaluateOptions);
}

function ok(text: string, options: RunOptions = {}) {
  const outcome = run(text, options);
  if (!outcome.ok) throw new Error(`expected ok, got ${JSON.stringify(outcome.error)} for: ${text}`);
  return outcome;
}

function valueOf(text: string, options: RunOptions = {}): unknown {
  return ok(text, options).value;
}

function errorOf(text: string, options: RunOptions = {}): ExprError {
  const outcome = run(text, options);
  expect(outcome.ok, `expected error for: ${text}`).toBe(false);
  return (outcome as { ok: false; error: ExprError }).error;
}

/** 深冻结文档：任何原地写（sort/reverse/赋值）在严格模式下都会抛 TypeError。 */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

/* ------------------------------ 白名单 / 校验 ------------------------------ */

describe('expression Slice 4 — whitelist / validation', () => {
  it('whitelist 单一来源：Object 4 成员 + 数组 5 新方法 + 3 个回调方法，变异方法仍不在表内', () => {
    expect(GLOBAL_NAMES).toContain('Object');
    expect(OBJECT_MEMBERS).toEqual(['keys', 'values', 'entries', 'fromEntries']);
    for (const name of ['flatMap', 'toSorted', 'toReversed', 'findLast', 'findLastIndex']) {
      expect(ARRAY_METHODS).toContain(name);
    }
    for (const name of ['flatMap', 'findLast', 'findLastIndex']) {
      expect(ELEMENT_CALLBACK_METHODS).toContain(name);
      expect(ARRAY_METHODS).toContain(name);
    }
    for (const name of ['sort', 'reverse', 'push', 'splice', 'pop', 'shift', 'unshift', 'fill', 'copyWithin']) {
      expect(ARRAY_METHODS).not.toContain(name);
    }
  });

  it('新全局/方法通过静态校验并执行（点号与字符串下标两种写法）', () => {
    expect(valueOf('Object.keys($.obj)')).toEqual(['a', 'b', 'c']);
    expect(valueOf("Object['values']($.obj)")).toEqual([1, 2, 3]);
    expect(valueOf('Object.entries($.obj)[0]')).toEqual(['a', 1]);
    expect(valueOf("Object.fromEntries($.pairs).second.v")).toBe(2);
    expect(valueOf('$.nums.toSorted()')).toEqual([10, 20, 30]);
    expect(valueOf('$.nums.toReversed()')).toEqual([20, 10, 30]);
    expect(valueOf('$.items.flatMap(x => x.id)')).toEqual([1, 2, 3]);
    expect(valueOf('$.items.findLast(x => x.meta.ok).id')).toBe(3);
    expect(valueOf('$.items.findLastIndex(x => x.meta.ok)')).toBe(2);
  });

  it('Object 未知成员被静态拒绝（default-deny）；数组变异方法仍被拒', () => {
    expect(errorOf('Object.assign($.obj, 1)')).toMatchObject({ code: 'STATIC_ERR_CALL', params: ['assign'] });
    expect(errorOf('Object.freeze($.obj)')).toMatchObject({ code: 'STATIC_ERR_CALL', params: ['freeze'] });
    expect(errorOf('Object.create(null)')).toMatchObject({ code: 'STATIC_ERR_CALL', params: ['create'] });
    expect(errorOf('Object.getPrototypeOf($.obj)')).toMatchObject({
      code: 'STATIC_ERR_CALL',
      params: ['getPrototypeOf'],
    });
    expect(errorOf("Object['hasOwn']($.obj, 'a')")).toMatchObject({
      code: 'STATIC_ERR_CALL',
      params: ['hasOwn'],
    });
    for (const name of ['sort', 'reverse', 'push', 'splice', 'pop', 'shift', 'unshift', 'fill', 'copyWithin']) {
      expect(errorOf(`$.nums.${name}()`)).toMatchObject({ code: 'STATIC_ERR_CALL', params: [name] });
    }
    expect(errorOf('$.nums.sort((a, b) => a - b)')).toMatchObject({ code: 'STATIC_ERR_CALL', params: ['sort'] });
  });

  it('new / Set / Map / RegExp 仍被默认拒绝', () => {
    for (const text of ['new Set()', 'new Map()', "new RegExp('x')", 'new Object()']) {
      expect(errorOf(text)).toMatchObject({ code: 'STATIC_ERR_NODE', params: ['NewExpression'] });
    }
  });

  it('Object 命名空间本身不可调用、未知属性运行时确定报错', () => {
    expect(errorOf('Object()')).toMatchObject({ code: 'STATIC_ERR_CALL', params: ['Object'] });
    // 属性访问（非调用）不过静态 CallError，运行时命名空间成员校验拒绝未知成员。
    expect(errorOf('Object.prototype')).toMatchObject({ code: 'EVAL_ILLEGAL_CALL', params: ['prototype'] });
  });

  it('全局 Object 优先于文档根同名字段（与 Math / Array / JSON 同口径）', () => {
    const shadowDoc = { Object: { keys: 'fake' }, data: { a: 1 } };
    expect(valueOf('Object.keys($.data)', { doc: shadowDoc })).toEqual(['a']);
    expect(valueOf('typeof Object', { doc: shadowDoc })).toBe('object');
    expect(valueOf('Object.keys($.Object)', { doc: shadowDoc })).toEqual(['keys']);
  });
});

/* ------------------------- Object.keys / values / entries ------------------------- */

describe('expression Slice 4 — Object keys / values / entries', () => {
  it('对象：own enumerable 键按插入序；values 保持值；entries 为 [键, 值] 新数组', () => {
    expect(valueOf('Object.keys($.obj)')).toEqual(['a', 'b', 'c']);
    expect(valueOf('Object.values($.obj)')).toEqual([1, 2, 3]);
    expect(valueOf('Object.entries($.obj)')).toEqual([
      ['a', 1],
      ['b', 2],
      ['c', 3],
    ]);
    expect(valueOf('Object.keys($.data)')).toEqual(['name', 'nested', 'z']);
    const values = ok('Object.values($.data)').value as unknown[];
    expect(values[1]).toBe(DOC.data.nested);
    const entries = ok('Object.entries($.data)').value as [string, unknown][];
    expect(entries[1]?.[1]).toBe(DOC.data.nested);
    expect(entries[1]?.[0]).toBe('nested');
  });

  it('数组：键为字符串下标 0..n-1（与 JS 同口径）；空数组 → 空', () => {
    expect(valueOf('Object.keys($.nums)')).toEqual(['0', '1', '2']);
    expect(valueOf('Object.values($.nums)')).toEqual([30, 10, 20]);
    expect(valueOf('Object.entries($.nums)')).toEqual([
      ['0', 30],
      ['1', 10],
      ['2', 20],
    ]);
    expect(valueOf('Object.values($.items)[1].name')).toBe('b');
    expect(valueOf('Object.keys([])')).toEqual([]);
    expect(valueOf('Object.values([])')).toEqual([]);
    expect(valueOf('Object.entries([])')).toEqual([]);
  });

  it('字符串：index 键；数字 / 布尔 / BigInt / 内部运行时对象 → 确定性空列表', () => {
    expect(valueOf("Object.keys('ab')")).toEqual(['0', '1']);
    expect(valueOf("Object.values('ab')")).toEqual(['a', 'b']);
    expect(valueOf("Object.entries('ab')")).toEqual([
      ['0', 'a'],
      ['1', 'b'],
    ]);
    expect(valueOf('Object.keys(7)')).toEqual([]);
    expect(valueOf('Object.values(true)')).toEqual([]);
    expect(valueOf('Object.entries(7n)')).toEqual([]);
    expect(valueOf('Object.keys(Math)')).toEqual([]);
    expect(valueOf('Object.values(Object)')).toEqual([]);
    expect(valueOf('Object.entries(x => x)')).toEqual([]);
  });

  it('绝不遍历原型链：Object.prototype 上的属性不出现', () => {
    const proto = { inherited: 'p', toString: 'not-a-function' };
    const weird = Object.assign(Object.create(proto), { a: 1, b: 2 });
    const doc = { weird, plain: { a: 1 } };
    expect(valueOf('Object.keys($.weird)', { doc })).toEqual(['a', 'b']);
    expect(valueOf('Object.values($.weird)', { doc })).toEqual([1, 2]);
    expect(valueOf('Object.entries($.weird)', { doc })).toEqual([
      ['a', 1],
      ['b', 2],
    ]);
    for (const key of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'inherited']) {
      expect(valueOf(`Object.keys($.plain).includes('${key}')`, { doc })).toBe(false);
      expect(valueOf(`Object.values($.plain).includes('${key}')`, { doc })).toBe(false);
    }
  });

  it('自有 __proto__ 数据属性照常枚举（不走原型 setter）', () => {
    const doc = JSON.parse('{"weird":{"__proto__":{"x":1},"a":2}}');
    expect(valueOf('Object.keys($.weird)', { doc })).toEqual(['__proto__', 'a']);
    expect((valueOf('Object.values($.weird)', { doc }) as unknown[])[0]).toEqual({ x: 1 });
    expect((valueOf('Object.entries($.weird)', { doc }) as unknown[])[0]).toEqual([
      '__proto__',
      { x: 1 },
    ]);
  });

  it('null / undefined / 缺参 → 确定 EVAL_ILLEGAL_CALL（无未捕获 TypeError 泄漏）', () => {
    expect(errorOf('Object.keys($.nothing)')).toMatchObject({
      code: 'EVAL_ILLEGAL_CALL',
      params: ['Object.keys'],
    });
    expect(errorOf('Object.values(undefined)')).toMatchObject({
      code: 'EVAL_ILLEGAL_CALL',
      params: ['Object.values'],
    });
    expect(errorOf('Object.entries(null)')).toMatchObject({
      code: 'EVAL_ILLEGAL_CALL',
      params: ['Object.entries'],
    });
    expect(errorOf('Object.keys()')).toMatchObject({ code: 'EVAL_ILLEGAL_CALL', params: ['Object.keys'] });
  });

  it('遍历计入步数：超步 → EVAL_STEP_LIMIT', () => {
    const error = errorOf('Object.keys($.obj)', { budget: { maxSteps: 4 } });
    expect(error).toMatchObject({ code: 'EVAL_STEP_LIMIT', params: [4] });
    expect(errorOf('Object.values($.obj)', { budget: { maxSteps: 4 } })).toMatchObject({
      code: 'EVAL_STEP_LIMIT',
      params: [4],
    });
    expect(errorOf('Object.entries($.obj)', { budget: { maxSteps: 4 } })).toMatchObject({
      code: 'EVAL_STEP_LIMIT',
      params: [4],
    });
  });

  it('遍历计入时间：假时钟 → EVAL_TIME_LIMIT', () => {
    const bigDoc = { list: Array.from({ length: 5000 }, (_, i) => i) };
    let clock = 0;
    const now = () => {
      clock += 10;
      return clock;
    };
    const error = errorOf('Object.values($.list)', {
      doc: bigDoc,
      now,
      budget: { maxTimeMs: 5, maxSteps: 1_000_000 },
    });
    expect(error).toMatchObject({ code: 'EVAL_TIME_LIMIT', params: [5] });
  });

  it('maxResult 截断：keys/values/entries 截断并置 truncated，步数不变（继续遍历）', () => {
    const fullKeys = ok('Object.keys($.obj)');
    const cappedKeys = ok('Object.keys($.obj)', { budget: { maxResult: 2 } });
    expect(cappedKeys.value).toEqual(['a', 'b']);
    expect(cappedKeys.truncated).toBe(true);
    expect(fullKeys.truncated).toBe(false);
    expect(cappedKeys.steps).toBe(fullKeys.steps);

    const fullValues = ok('Object.values($.obj)');
    const cappedValues = ok('Object.values($.obj)', { budget: { maxResult: 2 } });
    expect(cappedValues.value).toEqual([1, 2]);
    expect(cappedValues.truncated).toBe(true);
    expect(cappedValues.steps).toBe(fullValues.steps);

    const fullEntries = ok('Object.entries($.obj)');
    const cappedEntries = ok('Object.entries($.obj)', { budget: { maxResult: 2 } });
    expect(cappedEntries.value).toEqual([
      ['a', 1],
      ['b', 2],
    ]);
    expect(cappedEntries.truncated).toBe(true);
    expect(cappedEntries.steps).toBe(fullEntries.steps);
  });
});

/* ------------------------------ Object.fromEntries ------------------------------ */

describe('expression Slice 4 — Object.fromEntries', () => {
  it('2 元数组对 → 新对象；重复键后写覆盖、保留首次插入位置', () => {
    expect(valueOf("Object.fromEntries([['a', 1], ['b', 2]])")).toEqual({ a: 1, b: 2 });
    expect(valueOf("Object.fromEntries([['a', 1], ['b', 2], ['a', 3]])")).toEqual({ a: 3, b: 2 });
    expect(valueOf("Object.keys(Object.fromEntries([['a', 1], ['b', 2], ['a', 3]]))")).toEqual(['a', 'b']);
    expect(valueOf("Object.fromEntries([['a', 1]]).a")).toBe(1);
    expect(valueOf('Object.fromEntries([])')).toEqual({});
    expect(valueOf('Object.fromEntries($.pairs)')).toEqual({ first: { v: 1 }, second: { v: 2 } });
  });

  it('键按 ToPropertyKey 语义强制为字符串（字符串 / 数字 / 布尔 / null / BigInt）', () => {
    const result = valueOf(
      "Object.fromEntries([['s', 1], [2, 2], [true, 3], [null, 4], [5n, 5]])",
    ) as Record<string, unknown>;
    expect(result).toEqual({ s: 1, '2': 2, true: 3, null: 4, '5': 5 });
    expect(result['2']).toBe(2);
    expect(result['true']).toBe(3);
    expect(result['5']).toBe(5);
  });

  it('值保持文档容器引用（元素引用不复制）', () => {
    const result = valueOf('Object.fromEntries($.pairs)') as Record<string, unknown>;
    expect(result.first).toBe(DOC.pairs[0]?.[1]);
    expect(result.second).toBe(DOC.pairs[1]?.[1]);
    const fromLiteral = valueOf("Object.fromEntries([['items', $.items]])") as Record<string, unknown>;
    expect(fromLiteral.items).toBe(DOC.items);
  });

  it('__proto__ 成为 own data property：原型不变、Object.prototype 不被污染、JSON 序列化包含它', () => {
    const outcome = ok(
      "Object.fromEntries([['__proto__', { polluted: 1 }], ['constructor', 2], ['prototype', 3]])",
    );
    const result = outcome.value as Record<string, unknown>;
    expect(Object.hasOwn(result, '__proto__')).toBe(true);
    expect(Object.hasOwn(result, 'constructor')).toBe(true);
    expect(Object.hasOwn(result, 'prototype')).toBe(true);
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(result, '__proto__')).toMatchObject({
      value: { polluted: 1 },
      enumerable: true,
      writable: true,
      configurable: true,
    });
    expect(Object.keys(result)).toEqual(['__proto__', 'constructor', 'prototype']);
    expect(result.constructor).toBe(2);
    expect(result.prototype).toBe(3);
    expect((result as { __proto__: { polluted: number } }).__proto__.polluted).toBe(1);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    expect((Object.prototype as { polluted?: unknown }).polluted).toBeUndefined();
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
    expect(JSON.stringify(result)).toBe(
      '{"__proto__":{"polluted":1},"constructor":2,"prototype":3}',
    );
    expect(JSON.stringify(result)).toContain('"__proto__"');

    // 后续 Object.* 读取的是 own 键，不是原型链。
    expect(valueOf("Object.keys(Object.fromEntries([['__proto__', 1]]))")).toEqual(['__proto__']);
    expect(valueOf("Object.values(Object.fromEntries([['__proto__', 1]]))")).toEqual([1]);
    expect(valueOf("Object.entries(Object.fromEntries([['__proto__', 1]]))")).toEqual([
      ['__proto__', 1],
    ]);
  });

  it('畸形输入 → 确定 EVAL_ILLEGAL_CALL ["Object.fromEntries"]（不崩）', () => {
    for (const text of [
      'Object.fromEntries()',
      'Object.fromEntries(undefined)',
      'Object.fromEntries($.obj)',
      "Object.fromEntries('ab')",
      "Object.fromEntries([['a']])",
      "Object.fromEntries([['a', 1, 2]])",
      "Object.fromEntries(['ab'])",
      "Object.fromEntries([['a', 1], 2])",
    ]) {
      expect(errorOf(text), text).toMatchObject({
        code: 'EVAL_ILLEGAL_CALL',
        params: ['Object.fromEntries'],
      });
    }
  });

  it('容器键（对象 / 数组）→ 确定 EVAL_SHAPE_ERROR ["index"]', () => {
    expect(errorOf('Object.fromEntries([[{}, 1]])')).toMatchObject({
      code: 'EVAL_SHAPE_ERROR',
      params: ['index'],
    });
    expect(errorOf("Object.fromEntries([[['a'], 1]])")).toMatchObject({
      code: 'EVAL_SHAPE_ERROR',
      params: ['index'],
    });
  });

  it('entry 遍历计入步数 / 时间；超限确定报错', () => {
    // 前 6 步是调用点 / 字面量求值；第 7 步是 fromEntries 的第 1 个 entry tick。
    expect(errorOf("Object.fromEntries([['a', 1]])", { budget: { maxSteps: 6 } })).toMatchObject({
      code: 'EVAL_STEP_LIMIT',
      params: [6],
    });
    const bigDoc = { entries: Array.from({ length: 5000 }, (_, i) => [`k${i}`, i]) };
    let clock = 0;
    const now = () => {
      clock += 10;
      return clock;
    };
    expect(
      errorOf('Object.fromEntries($.entries)', {
        doc: bigDoc,
        now,
        budget: { maxTimeMs: 5, maxSteps: 1_000_000 },
      }),
    ).toMatchObject({ code: 'EVAL_TIME_LIMIT', params: [5] });
  });

  it('maxResult：新键超过上限 → 截断 + truncated，已存在键仍可覆盖，步数不变', () => {
    const full = ok('Object.fromEntries($.pairs)');
    const capped = ok('Object.fromEntries($.pairs)', { budget: { maxResult: 1 } });
    expect(capped.value).toEqual({ first: { v: 1 } });
    expect(capped.truncated).toBe(true);
    expect(full.truncated).toBe(false);
    expect(capped.steps).toBe(full.steps);

    // 注意：字面量 pair 自身也受 maxResult 截断（长度为 1 就不再是合法 pair），
    // 因此「已存在键仍可覆盖」用文档里的 pair 数组（文档值不被 maxResult 预截断）来验证。
    const overwrite = ok('Object.fromEntries($.dups)', {
      doc: {
        dups: [
          ['a', 1],
          ['a', 2],
          ['a', 3],
        ],
      },
      budget: { maxResult: 1 },
    });
    expect(overwrite.value).toEqual({ a: 3 });
    expect(overwrite.truncated).toBe(false);
  });
});

/* ------------------------------------ flatMap ------------------------------------ */

describe('expression Slice 4 — Array.flatMap', () => {
  it('展平回调返回的数组一层；非数组返回值原样保留；结果为新数组', () => {
    expect(valueOf('$.items.flatMap(x => x.tags)')).toEqual(['t1', 't2', 't3']);
    expect(valueOf('[[1, 2], [3]].flatMap(x => x)')).toEqual([1, 2, 3]);
    expect(valueOf('[[[1]], [[2]]].flatMap(x => x)')).toEqual([[1], [2]]);
    expect(valueOf('[1, 2].flatMap(x => [x, [x]])')).toEqual([1, [1], 2, [2]]);
    expect(valueOf('[1, 2].flatMap(x => x > 1 ? x : undefined)')).toEqual([2]);
    expect(valueOf('$.nums.flatMap(x => x > 15 ? [x, x] : x)')).toEqual([30, 30, 10, 20, 20]);
    const outcome = ok('$.items.flatMap(x => [x])');
    expect(outcome.value).not.toBe(DOC.items);
    expect((outcome.value as unknown[])[0]).toBe(DOC.items[0]);
    expect(DOC.items.map((item) => item.id)).toEqual([1, 2, 3]);
  });

  it('回调收到 element / index / source；空数组 → 空；用户显式 undefined 不计 skipped', () => {
    expect(valueOf('$.items.flatMap((x, i) => i === 1 ? [x.id, i] : x.id)')).toEqual([1, 2, 1, 3]);
    expect(valueOf('[].flatMap(x => [x])')).toEqual([]);
    const explicit = ok('[1, 2].flatMap(x => x > 1 ? x : undefined)');
    expect(explicit.value).toEqual([2]);
    expect(explicit.skipped).toBe(0);
  });

  it('MISSING 缺失字段：非严格丢弃并 skipped++，严格报 EVAL_UNKNOWN_FIELD', () => {
    const outcome = ok('$.items.flatMap(x => x.zzz)');
    expect(outcome.value).toEqual([]);
    expect(outcome.skipped).toBe(3);
    expect(errorOf('$.items.flatMap(x => x.zzz)', { strict: true })).toMatchObject({
      code: 'EVAL_UNKNOWN_FIELD',
      params: ['zzz'],
    });
    const mixed = ok('$.items.flatMap(x => x.id === 1 ? x.zzz : [x.id])');
    expect(mixed.value).toEqual([2, 3]);
    expect(mixed.skipped).toBe(1);
  });

  it('回调不是函数 / 缺参 → EVAL_ILLEGAL_CALL ["flatMap"]', () => {
    expect(errorOf('$.items.flatMap()')).toMatchObject({
      code: 'EVAL_ILLEGAL_CALL',
      params: ['flatMap'],
    });
    expect(errorOf('$.items.flatMap(1)')).toMatchObject({
      code: 'EVAL_ILLEGAL_CALL',
      params: ['flatMap'],
    });
  });

  it('步数 / 时间预算：外层与展平后的每个元素都计步；超限确定报错', () => {
    expect(errorOf('$.items.flatMap(x => x.tags)', { budget: { maxSteps: 12 } })).toMatchObject({
      code: 'EVAL_STEP_LIMIT',
      params: [12],
    });
    const bigDoc = { list: Array.from({ length: 5000 }, (_, i) => i) };
    let clock = 0;
    const now = () => {
      clock += 10;
      return clock;
    };
    expect(
      errorOf('$.list.flatMap(x => [x])', {
        doc: bigDoc,
        now,
        budget: { maxTimeMs: 5, maxSteps: 1_000_000 },
      }),
    ).toMatchObject({ code: 'EVAL_TIME_LIMIT', params: [5] });
  });

  it('maxResult：展平结果截断 + truncated，继续遍历（步数不变）', () => {
    const full = ok('$.items.flatMap(x => x.tags)');
    const capped = ok('$.items.flatMap(x => x.tags)', { budget: { maxResult: 2 } });
    expect(capped.value).toEqual(['t1', 't2']);
    expect(capped.truncated).toBe(true);
    expect(full.truncated).toBe(false);
    expect(capped.steps).toBe(full.steps);
  });
});

/* ------------------------------------ toSorted ------------------------------------ */

describe('expression Slice 4 — Array.toSorted', () => {
  it('无参默认：数字 / BigInt 数值升序；字符串码元序；结果为新数组，原数组不动', () => {
    expect(valueOf('$.nums.toSorted()')).toEqual([10, 20, 30]);
    expect(valueOf('$.bigs.toSorted()')).toEqual([10n, 20n, 30n]);
    expect(valueOf("['b', 'a', 'B', 'A'].toSorted()")).toEqual(['A', 'B', 'a', 'b']);
    expect(valueOf('([{ a: 2 }, { a: 1 }]).toSorted()')).toEqual([{ a: 1 }, { a: 2 }]);
    expect(valueOf('[].toSorted()')).toEqual([]);
    // 原文档数组保持原顺序（值是共享引用，绝不能原地 sort）。
    expect(valueOf('$.nums.toSorted()')).toEqual([10, 20, 30]);
    expect(DOC.nums).toEqual([30, 10, 20]);
    expect(DOC.bigs).toEqual([30n, 10n, 20n]);
    const sorted = ok('$.nums.toSorted()');
    expect(sorted.value).not.toBe(DOC.nums);
  });

  it('JSON-aware 默认序：null < boolean < number < string < array < object；相等保持原序', () => {
    expect(
      valueOf("[3, 'a', null, true, false, [1], { a: 1 }].toSorted()"),
    ).toEqual([null, false, true, 3, 'a', [1], { a: 1 }]);
    expect(valueOf('[[2], [1], { b: 1 }, { a: 1 }].toSorted()')).toEqual([
      [1],
      [2],
      { a: 1 },
      { b: 1 },
    ]);
    expect(valueOf('[true, false, true, false].toSorted()')).toEqual([false, false, true, true]);
  });

  it('混合 BigInt 与 Number：无参默认排序 → EVAL_MIXED_NUMBER（不抛未捕获 TypeError）', () => {
    for (const text of [
      '$.mixed.toSorted()',
      '[1n, 2].toSorted()',
      '[2, 1n].toSorted()',
      '[1n, 2, 3n].toSorted()',
      '[1, 2n].toSorted(undefined)',
    ]) {
      expect(errorOf(text), text).toMatchObject({ code: 'EVAL_MIXED_NUMBER' });
    }
    // 错误不改变原数组。
    expect(DOC.mixed).toEqual([10, 2n, 30]);
  });

  it('比较回调：数值比较、降序、稳定平局、BigInt 返回按符号归一', () => {
    expect(valueOf('$.nums.toSorted((a, b) => a - b)')).toEqual([10, 20, 30]);
    expect(valueOf('$.nums.toSorted((a, b) => b - a)')).toEqual([30, 20, 10]);
    expect(valueOf('$.items.toSorted((a, b) => b.id - a.id).map(x => x.id)')).toEqual([3, 2, 1]);
    // 稳定：相等回调（全 0）保持原序；按 meta.ok 分组时 false 先、true 组内保持 1→3。
    expect(valueOf('$.items.toSorted(() => 0).map(x => x.id)')).toEqual([1, 2, 3]);
    expect(
      valueOf(
        '$.items.toSorted((a, b) => a.meta.ok === b.meta.ok ? 0 : a.meta.ok ? 1 : -1).map(x => x.id)',
      ),
    ).toEqual([2, 1, 3]);
    // 同类型 BigInt 降序；回调返回 BigInt 时按符号取比较结果。
    expect(valueOf('$.bigs.toSorted((a, b) => a > b ? -1 : a < b ? 1 : 0)')).toEqual([30n, 20n, 10n]);
    expect(valueOf('$.bigs.toSorted((a, b) => (a - b) / 2n)')).toEqual([10n, 20n, 30n]);
    // 显式 undefined 等价于无参（原生默认排序语义）。
    expect(valueOf('$.nums.toSorted(undefined)')).toEqual([10, 20, 30]);
  });

  it('比较回调里的 BigInt/Number 混算 → EVAL_MIXED_NUMBER（回调自身语义）；关系比较允许混合', () => {
    expect(errorOf('$.mixed.toSorted((a, b) => a - b)')).toMatchObject({ code: 'EVAL_MIXED_NUMBER' });
    expect(
      valueOf('$.mixed.toSorted((a, b) => a > b ? 1 : a < b ? -1 : 0)'),
    ).toEqual([2n, 10, 30]);
  });

  it('比较回调必须是闭包；返回非有限 number / 非 number|bigint → 确定错误', () => {
    expect(errorOf('$.nums.toSorted(1)')).toMatchObject({
      code: 'EVAL_ILLEGAL_CALL',
      params: ['toSorted'],
    });
    expect(errorOf('$.nums.toSorted(null)')).toMatchObject({
      code: 'EVAL_ILLEGAL_CALL',
      params: ['toSorted'],
    });
    for (const text of [
      "['a', 'b'].toSorted((a, b) => '1')",
      '$.nums.toSorted((a, b) => true)',
      '$.nums.toSorted((a, b) => null)',
      '$.nums.toSorted((a, b) => undefined)',
      '$.nums.toSorted((a, b) => 0 / 0)',
      '$.nums.toSorted((a, b) => 1 / 0)',
      '$.items.toSorted((a, b) => a - b)',
    ]) {
      expect(errorOf(text), text).toMatchObject({ code: 'EVAL_ILLEGAL_CALL', params: ['toSorted'] });
    }
    // 非严格模式下回调读到缺失字段 → MISSING 不是合法比较结果 → 同样确定报错。
    expect(errorOf('$.items.toSorted((a, b) => a.zzz)')).toMatchObject({
      code: 'EVAL_ILLEGAL_CALL',
      params: ['toSorted'],
    });
    // 严格模式：缺失字段按既有分级报 EVAL_UNKNOWN_FIELD。
    expect(errorOf('$.items.toSorted((a, b) => a.zzz)', { strict: true })).toMatchObject({
      code: 'EVAL_UNKNOWN_FIELD',
      params: ['zzz'],
    });
  });

  it('比较回调计入步数 / 时间预算：超限 → EVAL_STEP_LIMIT / EVAL_TIME_LIMIT', () => {
    expect(errorOf('$.nums.toSorted((a, b) => a - b)', { budget: { maxSteps: 10 } })).toMatchObject({
      code: 'EVAL_STEP_LIMIT',
      params: [10],
    });
    // 假时钟每次调用 +10：第一次比较就超过 maxTimeMs=5 → 时间预算确定触发。
    let clock = 0;
    const now = () => {
      clock += 10;
      return clock;
    };
    expect(
      errorOf('$.nums.toSorted((a, b) => a - b)', {
        now,
        budget: { maxTimeMs: 5, maxSteps: 1_000_000 },
      }),
    ).toMatchObject({ code: 'EVAL_TIME_LIMIT', params: [5] });
  });

  it('maxResult：排序结果截断 + truncated；步数不变；原数组不动', () => {
    const full = ok('$.nums.toSorted((a, b) => a - b)');
    const capped = ok('$.nums.toSorted((a, b) => a - b)', { budget: { maxResult: 2 } });
    expect(capped.value).toEqual([10, 20]);
    expect(capped.truncated).toBe(true);
    expect(full.truncated).toBe(false);
    expect(capped.steps).toBe(full.steps);
    expect(DOC.nums).toEqual([30, 10, 20]);
  });

  it('可在任意表达式结果上继续链式调用（新数组可再排序/反转）', () => {
    expect(valueOf('$.nums.toSorted().toReversed()')).toEqual([30, 20, 10]);
    expect(valueOf('$.items.flatMap(x => x.tags).toSorted()')).toEqual(['t1', 't2', 't3']);
    expect(valueOf('$.nums.toReversed().toSorted()')).toEqual([10, 20, 30]);
  });
});

/* ----------------------------------- toReversed ----------------------------------- */

describe('expression Slice 4 — Array.toReversed', () => {
  it('返回逆序新数组；不修改原数组；元素引用不变', () => {
    expect(valueOf('$.nums.toReversed()')).toEqual([20, 10, 30]);
    expect(DOC.nums).toEqual([30, 10, 20]);
    const outcome = ok('$.items.toReversed()');
    expect(outcome.value).not.toBe(DOC.items);
    expect((outcome.value as unknown[])[0]).toBe(DOC.items[2]);
    expect((outcome.value as unknown[])[1]).toBe(DOC.items[1]);
    expect((outcome.value as unknown[])[2]).toBe(DOC.items[0]);
    expect(DOC.items.map((item) => item.id)).toEqual([1, 2, 3]);
    expect(valueOf('[].toReversed()')).toEqual([]);
    expect(valueOf('[1].toReversed()')).toEqual([1]);
  });

  it('非数组接收者 → EVAL_SHAPE_ERROR ["base-kind"]', () => {
    expect(errorOf('$.obj.toReversed()')).toMatchObject({
      code: 'EVAL_SHAPE_ERROR',
      params: ['base-kind'],
    });
    expect(errorOf("'ab'.toReversed()")).toMatchObject({
      code: 'EVAL_SHAPE_ERROR',
      params: ['base-kind'],
    });
  });

  it('步数预算与 maxResult 截断（步数不变）', () => {
    expect(errorOf('$.nums.toReversed()', { budget: { maxSteps: 5 } })).toMatchObject({
      code: 'EVAL_STEP_LIMIT',
      params: [5],
    });
    const full = ok('$.nums.toReversed()');
    const capped = ok('$.nums.toReversed()', { budget: { maxResult: 2 } });
    expect(capped.value).toEqual([20, 10]);
    expect(capped.truncated).toBe(true);
    expect(capped.steps).toBe(full.steps);
  });
});

/* ---------------------------- findLast / findLastIndex ---------------------------- */

describe('expression Slice 4 — Array.findLast / findLastIndex', () => {
  it('从末尾向前扫描：findLast 返回命中元素，findLastIndex 返回下标；未命中 undefined / -1', () => {
    expect(valueOf('$.items.findLast(x => x.meta.ok).id')).toBe(3);
    expect(valueOf('$.items.findLast(x => x.meta.ok).name')).toBe('c');
    expect(valueOf('$.items.findLast(x => x.tags.length > 1).id')).toBe(1);
    expect(valueOf('$.items.findLast(x => x.id > 9)')).toBe(null);
    expect(valueOf('$.items.findLastIndex(x => x.meta.ok)')).toBe(2);
    expect(valueOf('$.items.findLastIndex(x => x.id > 9)')).toBe(-1);
    expect(valueOf('$.items.findLast((x, i) => i < 2).id')).toBe(2);
    expect(valueOf('$.items.findLastIndex((x, i) => i < 2)')).toBe(1);
    expect(valueOf('[].findLast(x => true)')).toBe(null);
    expect(valueOf('[].findLastIndex(x => true)')).toBe(-1);
    expect(DOC.items.map((item) => item.id)).toEqual([1, 2, 3]);
  });

  it('命中元素保持文档引用与来源路径', () => {
    const outcome = ok('$.items.findLast(x => x.meta.ok)');
    expect(outcome.value).toBe(DOC.items[2]);
    expect(outcome.origins.root).toBe('$.items[2]');
    expect(outcome.origins.objects.get(DOC.items[2] as object)).toBe('$.items[2]');
  });

  it('MISSING 当 falsy（非严格）；严格 → EVAL_UNKNOWN_FIELD', () => {
    expect(valueOf('$.items.findLast(x => x.zzz)')).toBe(null);
    expect(valueOf('$.items.findLastIndex(x => x.zzz)')).toBe(-1);
    expect(errorOf('$.items.findLast(x => x.zzz)', { strict: true })).toMatchObject({
      code: 'EVAL_UNKNOWN_FIELD',
      params: ['zzz'],
    });
    expect(errorOf('$.items.findLastIndex(x => x.zzz)', { strict: true })).toMatchObject({
      code: 'EVAL_UNKNOWN_FIELD',
      params: ['zzz'],
    });
  });

  it('缺回调 / 非函数 → EVAL_ILLEGAL_CALL [方法名]', () => {
    for (const name of ['findLast', 'findLastIndex']) {
      expect(errorOf(`$.items.${name}()`)).toMatchObject({
        code: 'EVAL_ILLEGAL_CALL',
        params: [name],
      });
      expect(errorOf(`$.items.${name}(1)`)).toMatchObject({
        code: 'EVAL_ILLEGAL_CALL',
        params: [name],
      });
    }
  });

  it('扫描计入步数预算', () => {
    expect(errorOf('$.items.findLast(x => x.meta.ok)', { budget: { maxSteps: 5 } })).toMatchObject({
      code: 'EVAL_STEP_LIMIT',
      params: [5],
    });
    expect(errorOf('$.items.findLastIndex(x => x.meta.ok)', { budget: { maxSteps: 5 } })).toMatchObject({
      code: 'EVAL_STEP_LIMIT',
      params: [5],
    });
  });
});

/* --------------------------------- 来源映射 origins --------------------------------- */

describe('expression Slice 4 — origins 透传（结果行 → 原文档路径）', () => {
  function locate(text: string, path: string): string | null {
    const outcome = ok(text);
    return locateOriginalPath(outcome.value, outcome.origins, path);
  }

  it('toSorted：元素路径随排序重排；容器映射指回原对象', () => {
    const outcome = ok('$.items.toSorted((a, b) => b.id - a.id)');
    expect((outcome.value as unknown[])[0]).toBe(DOC.items[2]);
    expect((outcome.value as unknown[])[2]).toBe(DOC.items[0]);
    expect(outcome.origins.top).toEqual(['$.items[2]', '$.items[1]', '$.items[0]']);
    expect(outcome.origins.objects.get(DOC.items[2] as object)).toBe('$.items[2]');
    expect(locateOriginalPath(outcome.value, outcome.origins, '$[0]')).toBe('$.items[2]');
    expect(locateOriginalPath(outcome.value, outcome.origins, '$[0].name')).toBe('$.items[2].name');
    expect(locateOriginalPath(outcome.value, outcome.origins, '$[2].meta.ok')).toBe('$.items[0].meta.ok');
  });

  it('toReversed：逆序后仍按元素路径定位', () => {
    const outcome = ok('$.items.toReversed()');
    expect(outcome.origins.top).toEqual(['$.items[2]', '$.items[1]', '$.items[0]']);
    expect(locateOriginalPath(outcome.value, outcome.origins, '$[0]')).toBe('$.items[2]');
    expect(locateOriginalPath(outcome.value, outcome.origins, '$[2].id')).toBe('$.items[0].id');
  });

  it('findLast：命中元素根 / 子字段可定位', () => {
    expect(locate('$.items.findLast(x => x.meta.ok)', '$')).toBe('$.items[2]');
    expect(locate('$.items.findLast(x => x.meta.ok)', '$.name')).toBe('$.items[2].name');
    expect(locate('$.items.findLast(x => x.meta.ok)', '$.meta.ok')).toBe('$.items[2].meta.ok');
  });

  it('flatMap：展平的标量元素有 top 来源；返回的文档容器保持引用与映射', () => {
    const flat = ok('$.items.flatMap(x => x.tags)');
    expect(flat.value).toEqual(['t1', 't2', 't3']);
    expect(flat.origins.top).toEqual(['$.items[0].tags[0]', '$.items[0].tags[1]', '$.items[1].tags[0]']);
    expect(locateOriginalPath(flat.value, flat.origins, '$[1]')).toBe('$.items[0].tags[1]');
    expect(locateOriginalPath(flat.value, flat.origins, '$[2]')).toBe('$.items[1].tags[0]');

    const metas = ok('$.items.flatMap(x => [x.meta])');
    expect((metas.value as unknown[])[0]).toBe(DOC.items[0]?.meta);
    expect(metas.origins.top).toEqual(['$.items[0].meta', '$.items[1].meta', '$.items[2].meta']);
    expect(locateOriginalPath(metas.value, metas.origins, '$[0].ok')).toBe('$.items[0].meta.ok');
  });

  it('Object.values：元素路径 = 原对象属性路径；嵌套容器可继续定位', () => {
    const outcome = ok('Object.values($.data)');
    expect(outcome.value).toEqual(['hotel', DOC.data.nested, 1]);
    expect(outcome.origins.top).toEqual(['$.data.name', '$.data.nested', '$.data.z']);
    expect(outcome.origins.objects.get(DOC.data.nested as object)).toBe('$.data.nested');
    expect(locateOriginalPath(outcome.value, outcome.origins, '$[0]')).toBe('$.data.name');
    expect(locateOriginalPath(outcome.value, outcome.origins, '$[1]')).toBe('$.data.nested');
    expect(locateOriginalPath(outcome.value, outcome.origins, '$[1].count')).toBe('$.data.nested.count');

    expect(valueOf('Object.values($.items).map(x => x.id)')).toEqual([1, 2, 3]);
    expect(locate('Object.values($.items)', '$[2].name')).toBe('$.items[2].name');
    expect(locate('Object.values($.nums)', '$[0]')).toBe('$.nums[0]');
  });

  it('Object.values 的产出对象/数组参数也透传 kids 来源', () => {
    expect(locate('Object.values({ name: $.data.name, list: $.items })', '$[0]')).toBe('$.data.name');
    expect(locate('Object.values({ name: $.data.name, list: $.items })', '$[1][0].id')).toBe('$.items[0].id');
  });

  it('Object.entries：值容器保留 objects 映射（pair 自身是计算值无来源）', () => {
    const entries = ok('Object.entries($.data)');
    expect(entries.origins.top).toEqual([null, null, null]);
    expect(entries.origins.objects.get(DOC.data.nested as object)).toBe('$.data.nested');
    expect(locateOriginalPath(entries.value, entries.origins, '$[1][1]')).toBe('$.data.nested');
    expect(locateOriginalPath(entries.value, entries.origins, '$[1][1].count')).toBe('$.data.nested.count');
    expect(locateOriginalPath(entries.value, entries.origins, '$[1][0]')).toBe(null);
    expect(locateOriginalPath(entries.value, entries.origins, '$[0]')).toBe(null);
  });

  it('Object.keys：产出的是计算字符串，无来源（诚实返回 null）', () => {
    const keys = ok('Object.keys($.data)');
    expect(keys.origins.top).toEqual([null, null, null]);
    expect(locateOriginalPath(keys.value, keys.origins, '$[0]')).toBe(null);
  });

  it('Object.fromEntries($.pairs)：值路径 = pairs[i][1]，容器映射可定位', () => {
    const outcome = ok('Object.fromEntries($.pairs)');
    expect(outcome.origins.top).toEqual({ first: '$.pairs[0][1]', second: '$.pairs[1][1]' });
    const result = outcome.value as Record<string, unknown>;
    expect(result.first).toBe(DOC.pairs[0]?.[1]);
    expect(locateOriginalPath(outcome.value, outcome.origins, '$.first')).toBe('$.pairs[0][1]');
    expect(locateOriginalPath(outcome.value, outcome.origins, '$.first.v')).toBe('$.pairs[0][1].v');
    expect(locateOriginalPath(outcome.value, outcome.origins, '$.second.v')).toBe('$.pairs[1][1].v');
  });

  it('Object.fromEntries 的 __proto__ own 键也保留来源（来源表不被原型 setter 吞掉）', () => {
    const doc = { pairs: [['__proto__', 1]] };
    const outcome = ok('Object.fromEntries($.pairs)', { doc });
    expect(Object.hasOwn(outcome.origins.top as object, '__proto__')).toBe(true);
    expect((outcome.origins.top as Record<string, unknown>)['__proto__']).toBe('$.pairs[0][1]');
    expect(locateOriginalPath(outcome.value, outcome.origins, '$.__proto__')).toBe('$.pairs[0][1]');
  });

  it('数组字面量 pair 的值若是文档容器，容器映射仍可兜底定位', () => {
    expect(valueOf("Object.fromEntries([['name', $.data.name]])")).toEqual({ name: 'hotel' });
    expect(locate("Object.fromEntries([['items', $.items]])", '$.items[0].id')).toBe('$.items[0].id');
  });
});

/* ------------------------------- 只读 / 不变量 ------------------------------- */

describe('expression Slice 4 — 只读不变量（深冻结文档）', () => {
  it('新方法 + Object.* 对深冻结文档全部只读（无原地 sort/reverse/赋值）', () => {
    const doc = deepFreeze({
      items: [
        { id: 2, tags: ['x', 'y'] },
        { id: 1, tags: ['z'] },
      ],
      nums: [3, 1, 2],
      obj: { b: 2, a: 1 },
      pairs: [
        ['p', { v: 1 }],
        ['q', { v: 2 }],
      ],
    });
    expect(valueOf('$.nums.toSorted().join(",")', { doc })).toBe('1,2,3');
    expect(valueOf('$.items.toSorted((a, b) => a.id - b.id).map(x => x.id).join(",")', { doc })).toBe('1,2');
    expect(valueOf('$.nums.toReversed().join(",")', { doc })).toBe('2,1,3');
    expect(valueOf('$.items.toReversed().map(x => x.id).join(",")', { doc })).toBe('1,2');
    expect(valueOf('Object.values($.obj).toSorted().join(",")', { doc })).toBe('1,2');
    expect(valueOf('Object.keys($.obj).join(",")', { doc })).toBe('b,a');
    expect(valueOf('Object.entries($.obj).map(e => e[0]).join(",")', { doc })).toBe('b,a');
    expect(valueOf('$.items.flatMap(x => x.tags).join(",")', { doc })).toBe('x,y,z');
    expect(valueOf('$.items.findLast(x => x.id === 1).tags[0]', { doc })).toBe('z');
    expect(valueOf('$.items.findLastIndex(x => x.id === 1)', { doc })).toBe(1);
    expect(valueOf('Object.fromEntries($.pairs).q.v', { doc })).toBe(2);
    // 原文档结构 / 顺序 / 引用全部未变。
    expect(doc.nums).toEqual([3, 1, 2]);
    expect(doc.items.map((item) => item.id)).toEqual([2, 1]);
    expect(Object.keys(doc.obj)).toEqual(['b', 'a']);
    expect(doc.items[0]?.tags).toEqual(['x', 'y']);
  });
});
