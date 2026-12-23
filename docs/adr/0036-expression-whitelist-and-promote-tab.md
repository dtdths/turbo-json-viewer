# ADR-0036：表达式只读白名单扩展与结果物化为独立标签

- **状态**：Accepted（2026-12-23，已实现）
- **关联术语**：`CONTEXT.md`「表达式」「表达式结果根」「派生标签」「高级预算」
- **相关 ADR**：ADR-0009（多文档标签）、ADR-0018（表达式视图与预算）、ADR-0020（无损 BigInt）、ADR-0025（类型感知补全与回调绑定）、ADR-0027（原文档路径）

## 1. 背景与目标

表达式视图（ADR-0018）已支持白名单 JS 子集过滤、投影与结果导出，但实际使用中存在两个明显短板：
1. 缺少 `Object.keys/values/entries/fromEntries` 与非变异数组方法（`flatMap`、`toSorted`、`toReversed`、`findLast`、`findLastIndex`），导致对象转数组、按字段排序、嵌套数组展平等常见查询难以写出；
2. 表达式结果根 `expr:N` 与原文档共享容器引用且只读（LRU 3），用户无法对筛选出的结果继续搜索、再跑二次表达式或做临时编辑。

## 2. 核心决策

### 2.1 白名单精确增补（`src/core/expression/whitelist.ts` 单一来源）

引擎（`validate.ts` / `walk.ts`）与补全（`complete.ts`）继续共用同一份白名单表：

1. **新增全局 `Object` 命名空间**（加入 `GLOBAL_NAMES`，标识符解析全局优先，与 `Math` / `Array` / `JSON` 同口径），开放 4 个只读静态方法：
   - `Object.keys(obj)` / `Object.values(obj)` / `Object.entries(obj)`：仅读取 own enumerable properties（绝不遍历原型链）；结果与遍历计入步数与结果上限预算。
   - `Object.fromEntries(entries)`：**防止原型污染**——建键一律走 `Object.defineProperty`（或等价安全路径，与 `parseLossless` 同口径），避免 `__proto__` 破坏对象原型。
2. **数组新增 5 个非变异方法**（加入 `ARRAY_METHODS`）：
   - `flatMap`（单参数回调，同步加入 `ELEMENT_CALLBACK_METHODS` 以获得回调参数字段补全）；
   - `toSorted`（返回新数组、**绝不变异原数组**；支持无参默认排序或双参比较回调 `(a, b) => number`；比较回调每次调用计入步数/时间预算；BigInt 与 Number 混算/混排统一归口为 `EVAL_MIXED_NUMBER`，不得抛出未捕获异常）；
   - `toReversed`（返回新数组，不改原数组）；
   - `findLast`、`findLastIndex`（单参数回调，同步加入 `ELEMENT_CALLBACK_METHODS` 以获得回调参数字段补全）。
3. **继续禁用**：`new`、`Set`、`Map`、`RegExp` 以及全部变异方法（`sort` / `reverse` / `push` / `splice` / `pop` 等），守住无 ReDoS、纯 JSON 值域与只读不变量。
4. **来源映射（`origins`）**：`toSorted` / `toReversed` / `findLast` / `flatMap` / `Object.values` 尽量透传被引用原文档容器的身份映射，保证结果行仍可回跳原文档。

### 2.2 表达式结果物化为独立标签（`promoteExprRoot`）

- **协议**：新增命令：
  ```ts
  { t: 'promoteExprRoot'; exprRootId: RootId; name?: string }
  ```
  返回 `LoadReply`（新分配单调 `doc:M` 根，与 `load` 同构）。`exprRootId` 不是活着的 expression 根时抛 `BAD_COMMAND` / `NO_ROOT`。
- **体积守卫与彻底隔离**：
  - 在 Worker 内先用 `jsonSizeLowerBoundChars(value, PROMOTE_MAX_BYTES)` 做分配前守卫（`PROMOTE_MAX_BYTES = 20 * 1024 * 1024`，与剪贴板导出上限同口径；超限抛 `TOO_LARGE` 并引导用户走「导出文件」）。
  - 使用 `serializeLossless(value, 2)` 序列化为规范 pretty JSON 文本后，再经 `parseLossless` 解析出**彻底独立的值图**：
    - 彻底切断与原文档的对象引用共享，避免两边临时编辑互相污染；
    - 天然获得 `source` 源文本，使派生标签的原文视图与双向定位开箱可用；
    - 遵循 ADR-0035 的**派生标签统一模型**（独立 `doc:M` 根、计入 8 标签上限、无双向联动）。
- **UI 入口与溯源**：
  - 在表达式结果常驻条 `#exprBar` 上、「返回文档树」左侧新增「在新标签打开」按钮。
  - 满 8 个标签时按钮禁用并 tooltip 提示「已达标签上限（8）」。
  - 默认显示名 `<原显示名基名>-expr.json`；若表达式结果 `truncated === true`，在派生标签显示名追加 `-truncated` 或在顶部展示可关闭的 info 提示条，诚实告知数据来自被预算截断的表达式结果。

## 3. 备选方案与取舍

| 维度 | 备选方案 | 不选原因 |
|------|----------|----------|
| 去重/集合能力 | 开放 `new Set()` / `new Map()` | 引入 `new` 与非 JSON 运行时对象类型，违背纯 JSON 子集约束 |
| 排序方法 | 开放 `Array.prototype.sort` | 变异方法，会破坏文档只读不变量 |
| 结果物化方式 | 直接复用 `expr:N` 对象引用注册 `doc:M` | 原文档与派生标签临时编辑会互相污染 |
| 在表达式根上直接编辑 | 放开 `expr:N` 的 `replaceNode` | 破坏 `origins` 映射与引用不变量，模型过于复杂 |

## 4. 验收标准

- `Object.keys/values/entries/fromEntries`、`flatMap`、`toSorted`、`toReversed`、`findLast`、`findLastIndex` 均可通过白名单校验、在 Worker 内按预算执行且在补全中出现；`flatMap`/`findLast`/`findLastIndex` 支持回调参数字段补全。
- `toSorted`/`toReversed` 不修改原文档数组；`Object.fromEntries([['__proto__', { polluted: 1 }]])` 不发生原型污染；`toSorted` 比较回调超步/超时与 BigInt/Number 混用均可确定性报错且不崩 Worker。
- `promoteExprRoot` 在 ≤20MB 时创建独立 `doc:M` 标签（原文视图、双向定位、搜索、临时编辑、二次表达式均可用；原标签关闭/编辑互不影响）；超限抛 `TOO_LARGE`；满 8 标签禁用；截断结果带明确溯源标记。
- `npm run check` 与对应单测、冒烟脚本全绿。
