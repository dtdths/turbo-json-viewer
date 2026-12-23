import { describe, expect, it } from 'vitest';
import { DocService } from '../../../src/core/doc-service';
import { CoreError } from '../../../src/protocol/errors';
import type { LoadReply } from '../../../src/protocol/messages';
import type { InspectNodeReply } from '../../../src/protocol/types';

async function errorOf(promise: Promise<unknown>): Promise<CoreError> {
  try {
    await promise;
  } catch (err) {
    return err as CoreError;
  }
  throw new Error('expected the command to reject');
}

let loadSeq = 0;
async function load(
  svc: DocService,
  data: string,
  name = 'doc.json',
  opts?: { repair?: boolean; unescape?: boolean },
): Promise<LoadReply> {
  return svc.dispatch({ t: 'load', loadId: ++loadSeq, source: 'paste', data, name, opts });
}

describe('DocService — inspectNode（ADR-0034）', () => {
  const DOC = '{"s":"{\\"a\\":1}","arr":[1,2],"n":1700000000}';

  it('标量识别 + 面包屑 + 只读（不推进任何版本）', async () => {
    const svc = new DocService();
    const loaded = await load(svc, DOC);
    const before = await svc.dispatch({ t: 'stats', rootId: loaded.rootId });

    const reply: InspectNodeReply = await svc.dispatch({
      t: 'inspectNode',
      rootId: loaded.rootId,
      path: '$.n',
      seq: 7,
    });
    expect(reply).toMatchObject({ rootId: loaded.rootId, seq: 7, path: '$.n', kind: 'number' });
    expect(reply.value).toMatchObject({ form: 'scalar', text: '1700000000', truncated: false });
    expect(reply.recognitions).toEqual([
      { kind: 'timestamp', epochMs: 1700000000 * 1000, unit: 's', ambiguous: false },
    ]);
    expect(reply.breadcrumb.map((level) => level.path)).toEqual(['$', '$.n']);
    expect(reply.breadcrumb[1]).toMatchObject({ index: 2, count: 3, kind: 'number' });

    const after = await svc.dispatch({ t: 'stats', rootId: loaded.rootId });
    expect(after).toEqual(before);
  });

  it('容器只回紧凑摘要 + 项数；字符串内嵌 JSON 有识别', async () => {
    const svc = new DocService();
    const loaded = await load(svc, DOC);
    const arr = await svc.dispatch({ t: 'inspectNode', rootId: loaded.rootId, path: '$.arr', seq: 1 });
    expect(arr.kind).toBe('array');
    expect(arr.count).toBe(2);
    expect(arr.value).toMatchObject({ form: 'container', summary: '[1,2]', truncated: false });
    expect(arr.recognitions).toEqual([]);

    const s = await svc.dispatch({ t: 'inspectNode', rootId: loaded.rootId, path: '$.s', seq: 2 });
    expect(s.kind).toBe('string');
    expect(s.value).toMatchObject({ form: 'scalar', text: '{"a":1}' });
    expect(s.recognitions).toContainEqual({ kind: 'embedded-json', rootKind: 'object', count: 1 });
  });

  it('不存在的路径 / 根 → BAD_COMMAND / NO_ROOT', async () => {
    const svc = new DocService();
    const loaded = await load(svc, DOC);
    expect(
      (await errorOf(svc.dispatch({ t: 'inspectNode', rootId: loaded.rootId, path: '$.missing', seq: 1 }))).code,
    ).toBe('BAD_COMMAND');
    expect(
      (await errorOf(svc.dispatch({ t: 'inspectNode', rootId: 'doc:999', path: '$', seq: 1 }))).code,
    ).toBe('NO_ROOT');
  });
});

describe('DocService — unpackNodeJson（ADR-0035 §2.2）', () => {
  const DOC = '{"s":"{\\"a\\":1}","b64":"eyJhIjoxfQ==","bad":"not json","num":"123"}';

  it('raw 解包为独立 doc:M 根，保留解包文本作为 source', async () => {
    const svc = new DocService();
    const loaded = await load(svc, DOC, 'data.json');
    const unpacked = await svc.dispatch({ t: 'unpackNodeJson', rootId: loaded.rootId, path: '$.s' });
    expect(unpacked.rootId).toMatch(/^doc:\d+$/);
    expect(unpacked.rootId).not.toBe(loaded.rootId);
    expect(unpacked.meta.name).toBe('data-s.json');
    expect(unpacked.meta.format).toBeUndefined();
    expect((await svc.dispatch({ t: 'getNodeJson', rootId: unpacked.rootId, path: '$.a' })).text).toBe('1');
    expect((await svc.dispatch({ t: 'rawSource', rootId: unpacked.rootId })).text).toBe('{"a":1}');
    expect((await svc.dispatch({ t: 'inspectNode', rootId: unpacked.rootId, path: '$', seq: 1 })).kind).toBe(
      'object',
    );

    // 没有双向联动：改原文档不影响派生标签
    await svc.dispatch({
      t: 'replaceNode',
      rootId: loaded.rootId,
      path: '$.s',
      docRevision: loaded.docRevision,
      jsonText: '"{\\"a\\":2}"',
    });
    expect((await svc.dispatch({ t: 'getNodeJson', rootId: unpacked.rootId, path: '$.a' })).text).toBe('1');
  });

  it('base64 解包成功；非字符串 / 非法 JSON / 非对象数组 → 明确错误且不建根', async () => {
    const svc = new DocService();
    const loaded = await load(svc, DOC, 'data.json');
    const unpacked = await svc.dispatch({
      t: 'unpackNodeJson',
      rootId: loaded.rootId,
      path: '$.b64',
      sourceKind: 'base64',
    });
    expect(unpacked.meta.name).toBe('data-b64.json');
    expect((await svc.dispatch({ t: 'getNodeJson', rootId: unpacked.rootId, path: '$' })).text).toBe(
      '{\n  "a": 1\n}',
    );
    expect((await errorOf(svc.dispatch({ t: 'unpackNodeJson', rootId: loaded.rootId, path: '$.missing' }))).code).toBe(
      'BAD_COMMAND',
    );
    expect((await errorOf(svc.dispatch({ t: 'unpackNodeJson', rootId: loaded.rootId, path: '$.bad' }))).code).toBe(
      'PARSE',
    );
    expect((await errorOf(svc.dispatch({ t: 'unpackNodeJson', rootId: loaded.rootId, path: '$.num' }))).code).toBe(
      'BAD_COMMAND',
    );
    expect(
      (await errorOf(svc.dispatch({ t: 'unpackNodeJson', rootId: loaded.rootId, path: '$' }))).code,
    ).toBe('BAD_COMMAND');
  });
});

describe('DocService — promoteExprRoot（ADR-0036 §2.2）', () => {
  const DOC = '{"data":{"items":[{"v":1},{"v":2}]}}';

  it('物化为独立 doc:M 标签：全新值图 + source 可用，与来源互不影响', async () => {
    const svc = new DocService();
    const loaded = await load(svc, DOC, 'report.json');
    const evaluated = await svc.dispatch({
      t: 'eval',
      rootId: loaded.rootId,
      seq: 1,
      text: '$.data.items',
      strict: false,
      budget: 'standard',
    });
    expect(evaluated.ok).toBe(true);
    if (!evaluated.ok) return;
    const promoted = await svc.dispatch({ t: 'promoteExprRoot', exprRootId: evaluated.rootId });
    expect(promoted.rootId).toMatch(/^doc:\d+$/);
    expect(promoted.rootId).not.toBe(loaded.rootId);
    expect(promoted.meta.name).toBe('report-expr.json');
    expect(promoted.meta.format).toBeUndefined();
    expect((await svc.dispatch({ t: 'getNodeJson', rootId: promoted.rootId, path: '$' })).text).toBe(
      '[\n  {\n    "v": 1\n  },\n  {\n    "v": 2\n  }\n]',
    );
    const source = (await svc.dispatch({ t: 'rawSource', rootId: promoted.rootId })).text;
    expect(source).toContain('"v": 1');

    // 编辑来源文档 → 派生标签值图不变（引用已彻底切断）
    const edit = await svc.dispatch({
      t: 'replaceNode',
      rootId: loaded.rootId,
      path: '$.data.items[0].v',
      docRevision: loaded.docRevision,
      jsonText: '9',
    });
    expect(edit.docRevision).toBe(2);
    expect((await svc.dispatch({ t: 'getNodeJson', rootId: promoted.rootId, path: '$[0].v' })).text).toBe('1');

    // 关闭来源根（含其 expr 根）后，派生标签仍可用
    await svc.dispatch({ t: 'closeRoot', rootId: loaded.rootId });
    const stats = await svc.dispatch({ t: 'stats', rootId: promoted.rootId });
    expect(stats.totalRows).toBeGreaterThan(0);
  });

  it('非 expression 根 → BAD_COMMAND；未知根 → NO_ROOT', async () => {
    const svc = new DocService();
    const loaded = await load(svc, DOC, 'report.json');
    expect((await errorOf(svc.dispatch({ t: 'promoteExprRoot', exprRootId: loaded.rootId }))).code).toBe(
      'BAD_COMMAND',
    );
    expect((await errorOf(svc.dispatch({ t: 'promoteExprRoot', exprRootId: 'expr:999' }))).code).toBe(
      'NO_ROOT',
    );
  });

  it('截断结果在派生显示名上标 -truncated', async () => {
    const svc = new DocService();
    const items = Array.from({ length: 50_001 }, (_, i) => i % 10);
    const loaded = await load(svc, JSON.stringify({ items }), 'big.json');
    const evaluated = await svc.dispatch({
      t: 'eval',
      rootId: loaded.rootId,
      seq: 1,
      text: '$.items',
      strict: false,
      budget: 'strict',
    });
    expect(evaluated.ok).toBe(true);
    if (!evaluated.ok) return;
    expect(evaluated.truncated).toBe(true);
    const promoted = await svc.dispatch({ t: 'promoteExprRoot', exprRootId: evaluated.rootId });
    expect(promoted.meta.name).toBe('big-expr-truncated.json');
  });

  it('超过 20MB 守卫 → TOO_LARGE（不建根）', async () => {
    const svc = new DocService();
    // 结果容器本身不大（21 项 ≤ maxResult），但每项都是取自源文档的 1MB 字符串；
    // 表达式引擎不会重写被引用的文档元素，因此物化前必须命中原生 20MB 守卫。
    const bigList = Array.from({ length: 21 }, () => 'x'.repeat(1_000_000));
    const loaded = await load(svc, JSON.stringify({ bigList }), 'huge.json');
    const evaluated = await svc.dispatch({
      t: 'eval',
      rootId: loaded.rootId,
      seq: 1,
      text: '$.bigList',
      strict: false,
      budget: 'strict',
    });
    expect(evaluated.ok).toBe(true);
    if (!evaluated.ok) return;
    expect(evaluated.truncated).toBe(false);
    const err = await errorOf(svc.dispatch({ t: 'promoteExprRoot', exprRootId: evaluated.rootId }));
    expect(err.code).toBe('TOO_LARGE');
    expect(err.bytes).toBeGreaterThan(20 * 1024 * 1024);
  });
});

describe('DocService — NDJSON 导出 / 原文（ADR-0035 §2.3/§2.4）', () => {
  const NDJSON = '{"a":1}\n\n{"a":2}\n';

  it('加载为顶层数组并标注 NDJSON；默认导出每条一行紧凑 JSON', async () => {
    const svc = new DocService();
    const loaded = await load(svc, NDJSON, 'events.ndjson');
    expect(loaded.meta.format).toBe('ndjson');
    expect(loaded.meta.ndjsonLines).toBe(2);
    const root = await svc.dispatch({ t: 'inspectNode', rootId: loaded.rootId, path: '$', seq: 1 });
    expect(root.kind).toBe('array');
    expect(root.count).toBe(2);

    const reply = await svc.dispatch({ t: 'exportDoc', rootId: loaded.rootId });
    expect(reply.format).toBe('ndjson');
    expect(reply.text).toBe('{"a":1}\n{"a":2}');
    expect(reply.bytes).toBe(new TextEncoder().encode(reply.text).byteLength);

    const asJson = await svc.dispatch({ t: 'exportDoc', rootId: loaded.rootId, format: 'json' });
    expect(asJson.format).toBeUndefined();
    expect(JSON.parse(asJson.text)).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('根被编辑成非数组后默认导出自动回落标准 JSON', async () => {
    const svc = new DocService();
    const loaded = await load(svc, NDJSON, 'events.ndjson');
    await svc.dispatch({
      t: 'replaceNode',
      rootId: loaded.rootId,
      path: '$',
      docRevision: loaded.docRevision,
      jsonText: '{"x":1}',
    });
    const reply = await svc.dispatch({ t: 'exportDoc', rootId: loaded.rootId });
    expect(reply.format).toBeUndefined();
    expect(JSON.parse(reply.text)).toEqual({ x: 1 });
    const forced = await svc.dispatch({ t: 'exportDoc', rootId: loaded.rootId, format: 'ndjson' });
    expect(forced.format).toBeUndefined();
    expect(JSON.parse(forced.text)).toEqual({ x: 1 });
  });

  it('原文双向定位对 NDJSON 返回 null；原文仍可取', async () => {
    const svc = new DocService();
    const loaded = await load(svc, NDJSON, 'events.ndjson');
    const pathAt = await svc.dispatch({ t: 'rawPathAt', rootId: loaded.rootId, line: 1 });
    expect(pathAt.path).toBeNull();
    const offset = await svc.dispatch({ t: 'rawOffsetOf', rootId: loaded.rootId, path: '$[0]' });
    expect(offset.offset).toBeNull();
    expect((await svc.dispatch({ t: 'rawSource', rootId: loaded.rootId })).text).toBe(NDJSON);
  });

  it('末行截断修复挂绝对偏移；中间坏行拒绝并保留原文档行号', async () => {
    const svc = new DocService();
    const text = '{"a":1}\n{"b":2,"c":[1,2';
    const loaded = await load(svc, text, 'events.ndjson');
    expect(loaded.meta.format).toBe('ndjson');
    expect(loaded.meta.ndjsonLines).toBe(2);
    expect(loaded.meta.repair?.status).toBe('repaired');
    expect(loaded.meta.repair?.truncatedAt).toBe(text.length);
    for (const op of loaded.meta.repair?.ops ?? []) {
      expect(op.at).toBeGreaterThanOrEqual(text.indexOf('\n') + 1);
    }
    const exported = await svc.dispatch({ t: 'exportDoc', rootId: loaded.rootId });
    expect(exported.format).toBe('ndjson');
    expect(exported.text.split('\n')).toHaveLength(2);
    expect(JSON.parse(exported.text.split('\n')[1]!)).toEqual({ b: 2, c: [1, 2] });

    const bad = '{"a":1}\n\n{bad}\n{"c":3}';
    const err = await errorOf(load(svc, bad, 'bad.ndjson'));
    expect(err.code).toBe('PARSE');
    expect(err.line).toBe(3);
    expect(err.column).toBeGreaterThan(0);
  });

  it('场景 B：明文转义文本显式 unescape 才导入；普通解析报 PARSE 且带 candidate 标志', async () => {
    const svc = new DocService();
    const escaped = '{\\"a\\":1}';
    const err = await errorOf(load(svc, escaped, 'paste.json'));
    expect(err.code).toBe('PARSE');
    expect(err.unescapeCandidate).toBe(true);

    const loaded = await load(svc, escaped, 'paste.json', { unescape: true });
    expect(loaded.meta.name).toBe('paste.json');
    expect((await svc.dispatch({ t: 'rawSource', rootId: loaded.rootId })).text).toBe('{"a":1}');
    expect((await svc.dispatch({ t: 'getNodeJson', rootId: loaded.rootId, path: '$.a' })).text).toBe('1');

    // 场景 A：合法 JSON 字符串仍按根=string 打开，不静默去引号
    const sceneA = await load(svc, '"{\\"a\\":1}"', 'scene-a.json');
    const inspected = await svc.dispatch({ t: 'inspectNode', rootId: sceneA.rootId, path: '$', seq: 1 });
    expect(inspected.kind).toBe('string');
    expect(inspected.recognitions).toContainEqual({ kind: 'embedded-json', rootKind: 'object', count: 1 });
  });
});
