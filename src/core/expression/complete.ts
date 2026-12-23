/**
 * core/expression/complete — 静态补全（ADR-0018 §3；#43 / ADR-0025 §6：类型感知补全）。
 *
 * 规则：
 * - `<标识符前缀>` / 空文本 → 根字段 + 全局名；
 * - `X.` / `X?.` → 接收者解析：
 *   - **纯键链**（仅 `$` / 标识符 / `.` / `?.`，任意深：`items`、`data.items`、`$.data.items`）→
 *     去 `$` 后在 profile 的 `paths` 里精确匹配；命中给该路径的 `members`
 *     （`detail` = `{ scope: 'sampled-field', kind, freq, samples }`，多类型 `kind = 'mixed'`）；
 *     未命中 / profile 未就绪 → 退化为 `ARRAY_METHODS ∪ STRING_METHODS ∪ ['length']`；
 *   - 内建对象：`Math` → `MATH_MEMBERS`；`Array` → `isArray`；`JSON` → `parse/stringify`；
 *     `Object` → `OBJECT_MEMBERS`（detail 仅用既有 `{scope:'global'}` 形状，不新增词条）；
 *     `Number/String/Boolean` → 无成员；
 *   - 其它（下标 `items[0].` / 调用 / 运算等，**不做部分求值**）→ 沿用旧行为：最后一段标识符
 *     按上面同一套回落（通常是方法并集）。
 * - **不做前缀过滤**（CM6 会按前缀 filter），只把「前缀完全相同」的候选排到最前；
 * - 顺序：命中路径的字段按 profile 的 `members` 序（freq 降序、同频首次出现序）；根字段在前、全局在后。
 *
 * detail 是**结构化形状**（`CompletionDetail`，ADR-0026 §4）：worker 不拼语言，只给语义；
 * 页面按界面语言格式化成 CM6 的 `detail` 字符串（`i18n/format.ts`）。语义与旧中文串一一对应：
 * 根字段 `{scope:'root-field',kind}` / 无类型根字段 `{scope:'root-field-plain'}` /
 * 路径样本成员 `{scope:'sampled-field',kind,freq,samples}` / `{scope:'global'}` /
 * `{scope:'math-method'}` / `{scope:'array-method'}` / `{scope:'string-method'}` /
 * `{scope:'json-method'}` / `{scope:'property'}`。
 */
import type { CompletionDetail, ExprCompletion, FieldStat, PathSample } from '../../protocol/types';
import type { CompletionContext } from './types';
import {
  ARRAY_METHODS,
  ELEMENT_CALLBACK_METHODS,
  GLOBAL_NAMES,
  LENGTH_PROP,
  MATH_MEMBERS,
  OBJECT_MEMBERS,
  STRING_METHODS,
} from './whitelist';

/** 尾随标识符（可作为补全前缀 / 成员接收者的最后一段）。 */
const TRAILING_IDENTIFIER = /([A-Za-z_$][A-Za-z0-9_$]*)$/;
/** 成员访问尾部：`.` / `?.`（可带空白）。 */
const MEMBER_TAIL = /\s*\??\.\s*$/;
/** 纯键链：`$` 或标识符开头，后接任意深 `.key` / `?.key`（无下标 / 调用 / 运算）。 */
const KEY_CHAIN = /^(\$|[A-Za-z_$][A-Za-z0-9_$]*)(?:\s*\??\.\s*[A-Za-z_$][A-Za-z0-9_$]*)*$/;
/** 键链分隔（`.key` / `?.key`，允许空白）。 */
const CHAIN_SEPARATOR = /\s*\??\.\s*/;

/** 路径样本成员的 detail（`kind = 'mixed'` = 多类型；页面格式化为「<kind> · 采样 freq/samples」）。 */
function sampledFieldDetail(member: FieldStat, samples: number): CompletionDetail {
  return { scope: 'sampled-field', kind: member.kind, freq: member.freq, samples };
}

/**
 * 根字段 detail。根对象样本恒为单实例（`samples = 1`）→ 成员类型不可能是 `'mixed'`
 * （mixed 只在多实例采样时出现，profile 侧有单测守护）；`root-field` 只收 `JsonKind`，
 * 因此 mixed 保守落到无类型的「根字段」兜底（不可达分支，仅表达类型不变量）。
 */
function rootFieldDetail(kind: FieldStat['kind']): CompletionDetail {
  return kind === 'mixed' ? { scope: 'root-field-plain' } : { scope: 'root-field', kind };
}

/**
 * 解析纯键链：返回去掉根标记 `$` 后的 segments；非法（含下标 / 调用 / 运算）→ null。
 *
 * `$.a.b` / `$?.a.b` / `a.b` / `a?.b` 都合法；`items[0]` / `f()` / `a + b` 非法。
 */
function parseKeyChain(text: string): string[] | null {
  if (!KEY_CHAIN.test(text)) return null;
  const segments = text.split(CHAIN_SEPARATOR);
  if (segments[0] === '$') segments.shift();
  return segments;
}

/** 在 profile 的路径样本里按 segments 精确匹配。 */
function findPathSample(paths: PathSample[] | undefined, segments: string[]): PathSample | undefined {
  if (paths === undefined || segments.length === 0) return undefined;
  return paths.find(
    (sample) =>
      sample.segments.length === segments.length &&
      sample.segments.every((segment, index) => segment === segments[index]),
  );
}

/** 根级候选：profile 就绪 → 根路径样本的 members；否则退化到文档根顶层字段。 */
function rootCompletions(ctx: CompletionContext): ExprCompletion[] {
  const items: ExprCompletion[] = [];
  const seen = new Set<string>();
  const rootSample = ctx.paths?.[0];

  if (rootSample !== undefined) {
    // 根为数组 → 元素字段样本（sampled-field）；根为对象 → root-field（带 kind）
    for (const member of rootSample.members) {
      if (seen.has(member.name)) continue;
      seen.add(member.name);
      const detail =
        rootSample.kind === 'array' ? sampledFieldDetail(member, rootSample.samples) : rootFieldDetail(member.kind);
      items.push({ label: member.name, kind: 'field', detail });
    }
    // 根数组同样追加数组/字符串方法并集 + length（ADR-0025 §6 修订）：标量根数组 members 为空时
    // 不追加就会得到「只有全局名」的退化候选；与 `items.` 等数组路径保持同一规则。
    if (rootSample.kind === 'array') {
      for (const item of methodCompletions()) {
        if (seen.has(item.label)) continue;
        seen.add(item.label);
        items.push(item);
      }
    }
  } else {
    const rootKeys = Array.isArray(ctx.rootKeys) ? ctx.rootKeys : [];
    for (const key of rootKeys) {
      if (typeof key !== 'string' || seen.has(key)) continue;
      seen.add(key);
      const kind = ctx.rootKinds?.[key];
      items.push({
        label: key,
        kind: 'field',
        detail: kind ? { scope: 'root-field', kind } : { scope: 'root-field-plain' },
      });
    }
  }

  for (const name of GLOBAL_NAMES) {
    if (seen.has(name)) continue;
    seen.add(name);
    items.push({ label: name, kind: 'global', detail: { scope: 'global' } });
  }
  return items;
}

/** 内建对象 / 原始类型的成员（单段接收者专用；`null` = 不是内建接收者）。 */
function builtinReceiverCompletions(receiver: string): ExprCompletion[] | null {
  if (receiver === 'Math') {
    return MATH_MEMBERS.map(
      (name): ExprCompletion => ({ label: name, kind: 'method', detail: { scope: 'math-method' } }),
    );
  }
  if (receiver === 'Array') {
    return [{ label: 'isArray', kind: 'method', detail: { scope: 'array-method' } }];
  }
  if (receiver === 'JSON') {
    return [
      { label: 'parse', kind: 'method', detail: { scope: 'json-method' } },
      { label: 'stringify', kind: 'method', detail: { scope: 'json-method' } },
    ];
  }
  if (receiver === 'Object') {
    return OBJECT_MEMBERS.map(
      (name): ExprCompletion => ({ label: name, kind: 'method', detail: { scope: 'global' } }),
    );
  }
  if (receiver === 'Number' || receiver === 'String' || receiver === 'Boolean') return [];
  return null;
}

/** 数组/字符串方法并集 + length（未命中 / profile 未就绪时的退化行为）。 */
function methodCompletions(): ExprCompletion[] {
  const items: ExprCompletion[] = [];
  const seen = new Set<string>();
  for (const name of ARRAY_METHODS) {
    if (seen.has(name)) continue;
    seen.add(name);
    items.push({ label: name, kind: 'method', detail: { scope: 'array-method' } });
  }
  for (const name of STRING_METHODS) {
    if (seen.has(name)) continue;
    seen.add(name);
    items.push({ label: name, kind: 'method', detail: { scope: 'string-method' } });
  }
  if (!seen.has(LENGTH_PROP)) items.push({ label: LENGTH_PROP, kind: 'field', detail: { scope: 'property' } });
  return items;
}

/**
 * 命中 profile 路径样本 → 该路径的 members（detail = sampled-field）。
 *
 * 数组路径额外追加数组/字符串方法并集 + `length`（ADR-0025 §6）：这些方法对数组元素字段
 * 补全同样有效，且保证既有能力不回归（`$.big.` 这类标量数组命中时 members 为空，若不追加
 * 方法会得到空候选 = 退化成「没提示」）。对象路径只给成员字段（对象上没有数组/字符串方法）。
 */
function pathSampleCompletions(sample: PathSample): ExprCompletion[] {
  const items = memberFieldCompletions(sample);
  if (sample.kind !== 'array') return items;
  const seen = new Set(items.map((item) => item.label));
  for (const item of methodCompletions()) {
    if (seen.has(item.label)) continue;
    seen.add(item.label);
    items.push(item);
  }
  return items;
}

/** 数组元素字段候选（path 样本 / 回调参数共用，避免两处逐行重复）。 */
function memberFieldCompletions(sample: PathSample): ExprCompletion[] {
  return sample.members.map((member) => ({
    label: member.name,
    kind: 'field' as const,
    detail: sampledFieldDetail(member, sample.samples),
  }));
}

/**
 * 回调参数绑定正则：`<路径链>.map(param => …`（含括号单参 `(param) =>`）。方法名从
 * `ELEMENT_CALLBACK_METHODS`（`whitelist` 单一来源）动态拼接；**函数内构造**避免模块级 `/g`
 * 状态被并发调用污染。groups：1 = 路径链、2 = 括号参数、3 = 裸参数。
 */
function elementCallbackBind(): RegExp {
  return new RegExp(
    `([A-Za-z_$][A-Za-z0-9_$]*(?:\\s*\\??\\.\\s*[A-Za-z_$][A-Za-z0-9_$]*)*)\\s*\\??\\.\\s*(?:${ELEMENT_CALLBACK_METHODS.join('|')})\\s*\\(\\s*(?:\\(\\s*([A-Za-z_$][A-Za-z0-9_$]*)\\s*\\)|([A-Za-z_$][A-Za-z0-9_$]*))\\s*=>`,
    'g',
  );
}

/** 从 `(`（下标 open）扫到 `before` 末尾：回调是否仍未闭合（配对括号 / 字符串跳过）。 */
function callStillOpen(before: string, open: number): boolean {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < before.length; i++) {
    const ch = before[i] as string;
    if (quote !== null) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      if (depth <= 0) return false;
    }
  }
  return true;
}

/**
 * 解析「光标所在位置」最近的单层回调参数绑定（ADR-0025 修订）：
 * `<路径链>.map(param => …)` 里 `param` = 该路径的数组元素，返回该路径的元素样本。
 *
 * - **作用域级**：不要求紧跟 `=>`——对象字面量体（`({ a: param.a, b: param. })`）、多行 body 都算；
 * - **只认独立出现的 `param`**（前面不是 `.`）：`other.param.` 不算该绑定（链尾同名校验）；
 * - **闭合校验**：取「光标时仍未闭合」的最近一个绑定——回调已闭合（`map(x => x.a); x.`）不再提示；
 * - **根数组**：接收者为 `$`（`$.map(x => x.`）时用根样本；
 * - 只认**单参数**回调（`ELEMENT_CALLBACK_METHODS`，白名单子集）与纯键链接收者；
 *   `reduce`/`sort`（多参数）与嵌套回调链（`x => x.tags.map(t => t.`）、解构参数不解析（非目标）；
 * - 纯**文本**绑定、不做求值/变量作用域分析。
 */
function callbackParamSample(
  before: string,
  receiver: string,
  receiverIndex: number,
  ctx: CompletionContext,
): PathSample | undefined {
  if (receiverIndex > 0 && before[receiverIndex - 1] === '.') return undefined; // `other.param.`：不是该绑定
  let chain: string | undefined;
  const bind = elementCallbackBind();
  for (let match = bind.exec(before); match !== null; match = bind.exec(before)) {
    const param = match[2] ?? match[3];
    if (param !== receiver) continue;
    const arrowEnd = match.index + match[0].length;
    if (arrowEnd > receiverIndex) continue; // 参数出现必须早于使用处
    const open = match.index + match[0].indexOf('(');
    if (!callStillOpen(before, open)) continue; // 已闭合的回调不再绑定
    chain = match[1];
  }
  if (chain === undefined) return undefined;
  const segments = parseKeyChain(chain);
  if (segments === null) return undefined;
  // `$.map(x => x.`：`$` 去根后 segments 为空 → 根样本（根为数组时才有元素字段）
  if (segments.length === 0) {
    const root = ctx.paths?.[0];
    return root !== undefined && root.kind === 'array' ? root : undefined;
  }
  const sample = findPathSample(ctx.paths, segments);
  return sample !== undefined && sample.kind === 'array' ? sample : undefined;
}

/**
 * 成员访问（`X.` / `X?.`）的候选表。
 *
 * @param chainText 尾部 `.` 之前的接收者文本（如 `items` / `$.data.items`）
 */
function memberCompletions(chainText: string, ctx: CompletionContext): ExprCompletion[] {
  const chain = parseKeyChain(chainText);
  if (chain === null) {
    // 含下标 / 调用 / 运算：不做部分求值（ADR-0025 §6 非目标）→ 沿用旧行为
    const lastIdentifier = TRAILING_IDENTIFIER.exec(chainText);
    if (lastIdentifier === null) return rootCompletions(ctx);
    return builtinReceiverCompletions(lastIdentifier[1] as string) ?? methodCompletions();
  }
  if (chain.length === 0) return rootCompletions(ctx); // `$.` / `$?.`
  if (chain.length === 1) {
    const builtin = builtinReceiverCompletions(chain[0] as string);
    if (builtin !== null) return builtin;
  }
  const sample = findPathSample(ctx.paths, chain);
  return sample !== undefined ? pathSampleCompletions(sample) : methodCompletions();
}

/**
 * 计算补全候选（纯静态；不执行表达式、不遍历文档）。
 *
 * @param text 编辑器全文
 * @param pos 光标位置（UTF-16 偏移；越界夹到 `[0, text.length]`）
 * @param ctx 文档根字段 / 根字段类型 / 缓存的 profile 路径样本（由 doc-service 拼装）
 */
export function getCompletions(text: string, pos: number, ctx: CompletionContext): ExprCompletion[] {
  const source = typeof text === 'string' ? text : '';
  const rawPos = typeof pos === 'number' && Number.isFinite(pos) ? Math.trunc(pos) : 0;
  const cursor = Math.max(0, Math.min(rawPos, source.length));
  const before = source.slice(0, cursor);

  let prefix = '';
  let head = before;
  const identifier = TRAILING_IDENTIFIER.exec(before);
  if (identifier) {
    prefix = identifier[1] as string;
    head = before.slice(0, before.length - prefix.length);
  }

  const tail = MEMBER_TAIL.exec(head);
  let items: ExprCompletion[];
  if (tail === null) {
    // 无 `.` 的裸前缀（`param` / `param.` 被剥掉后）：先看是不是回调参数（作用域级绑定，ADR-0025 修订）
    const bound =
      prefix.length > 0 ? callbackParamSample(before, prefix, before.length - prefix.length, ctx) : undefined;
    items = bound !== undefined ? memberFieldCompletions(bound) : rootCompletions(ctx);
  } else {
    const chainText = head.slice(0, head.length - tail[0].length);
    // `param?.` 等尾部为 `.` / `?.` 时：取接收者末段标识符，若是回调参数则给元素字段
    const receiver = TRAILING_IDENTIFIER.exec(chainText)?.[1];
    const bound =
      receiver === undefined
        ? undefined
        : callbackParamSample(before, receiver, chainText.length - receiver.length, ctx);
    items = bound !== undefined ? memberFieldCompletions(bound) : memberCompletions(chainText, ctx);
  }

  // 「前缀完全相同」优先（稳定：同组内保持字段/白名单顺序）；其余交给 CM6 过滤。
  if (prefix.length === 0) return items;
  const exact: ExprCompletion[] = [];
  const rest: ExprCompletion[] = [];
  for (const item of items) {
    if (item.label === prefix) exact.push(item);
    else rest.push(item);
  }
  return exact.concat(rest);
}
