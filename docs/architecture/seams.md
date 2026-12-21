# 模块 seam 草案（#13）

> 关联：#13、[架构蓝图](README.md)（分层/模块清单）、ADR-0001–0008、`docs/design/{ir,edit,json-map}-spec.md`、`prototype/visual/c/`。
> 本文只定义 **seam** 与跨 seam 契约；层内实现见蓝图与各 spec。术语按 codebase-design：module / interface / implementation / seam / adapter / depth / leverage / locality。

## 1. 总则

**seam** 是「不改动该处就能替换行为」的位置，也是 caller 与 test 共同穿越的 interface；**adapter** 是填进 seam 的实现。一个 adapter 只是假想 seam，两个以上才是真 seam。

只放 5 个，标准是「≥2 个真实 adapter，或一条不可绕过的进程/宿主边界」：线程（S1）、渲染宿主（S3）、样式宿主（S4）、存储/编辑器宿主（S5），外加行窗口来源（S2，真实 transport vs 脚本回放）。行模型、协议形状、状态机**不做可替换接口**——它们变一次要同时改三层，包成 seam 只是给复杂度改名。

**依赖方向**：`app → view → viewmodel → protocol`，`core → protocol`，`i18n` 是叶子（自身只依赖 `protocol` 的零依赖常量/类型；release 数据另仅 `import type` 自 `shared/release-notes`，无运行时依赖；`app` / `view` 依赖它的 `t()`），`shared` 零依赖被所有层引用；`view` 不 import `core`，`core` 不碰 DOM、**不 import `i18n`**（诊断只回结构化 code+params，见 ADR-0026 §4）；`shared` / `viewmodel` 同样**不 value-import i18n**（本地化展示 helper 放 `view/`，语言标签单一来源在 `protocol/versions`），由 `tests/unit/i18n/layering.test.ts` 守护。`app` 是唯一装配点。

| # | seam | interface | v1 adapter | 测试 adapter | 接口背后藏什么（depth） |
|---|---|---|---|---|---|
| S1 | 主线程 ↔ Worker | `CoreApi` + `CoreTransport` | `WorkerTransport`（MessageChannel） | `InProcessTransport`、`FakeTransport` | 35 条命令（清单以 `src/protocol/messages.ts` 为单一真相）、4 类根、两套版本号、取消/超时/load 生命周期 |
| S2 | viewmodel → view | `RowWindowSource.snapshot()` / `RawWindowSource.snapshot()` | `TransportRowSource` + `RawWindowSource` | `ScriptedRowSource` | 单飞、合并、seq 丢弃、版本校验、overscan、预取、锚点换算 |
| S3 | TreeView → 单行 / RawView → 单行 | `RowRenderer` | `DomRowPool` + `RawView` 行池 | `RecordingRowRenderer` | 行池复用、textContent、选中/命中态、固定行高纪律 |
| S4 | 全局 → 样式 | `ThemeController` + `RowMetrics` | `tokens.css`（`data-theme`） | `FixedThemeController` | token 名与语义、双主题、Canvas palette 读取 |
| S5 | 全局 → 宿主 | `ViewStateStore`、`CodeEditor` | `ChromeViewStateStore`、`Cm6Editor` | `MemoryViewStateStore`、`TextareaEditor` | 容量/配额/降级、编辑器生命周期与诊断 |

## 2. S1 · Worker 边界

**位置**：`viewmodel` ↔ `core`。这条 seam 的主线程一侧一个字节的文档都没有。

```ts
// src/protocol/core-api.ts —— viewmodel 唯一依赖的核心 interface
export interface CoreApi {
  load(i: LoadInput): Promise<LoadedReply>;        cancelLoad(loadId: number): void;   // 新 load 抢占旧 load
  window(r: WindowRequest): Promise<WindowReply>;  toggle(r: ToggleRequest): Promise<EditReply>;  // rowVersion++
  toggleSubtree(r: ToggleRequest): Promise<EditReply>;  // 子树批量展开/收起（#22）：原子 + ROW_BUDGET
  expandTo(r: { rootId: RootId; path: Path }): Promise<ExpandReply>;  // 展开祖先链、返回行号（跳转）
  replaceNode(r: ReplaceRequest): Promise<EditReply>;  getNodeJson(r: NodeRef): Promise<NodeJsonReply>;  // ≤5MB
  getTrail(r: NodeRef): Promise<TrailReply>;       search(r: SearchRequest): Promise<SearchReply>;     // O(depth) / 不建 root
  cancelSearch(seq: number): void;                 eval(r: EvalRequest): Promise<EvalReply>;           // 新 expr root，LRU 3
  copy(r: CopyRequest): Promise<CopyReply>;        undo(rootId: RootId): Promise<EditReply>;
  rawOpen(r: { rootId: RootId }): Promise<RawMeta>;                    // 原文行索引（惰性构建，ADR-0003 修订）
  rawWindow(r: RawWindowRequest): Promise<RawWindow>;                   // 只回行文本（≤4096 字符/行）
  rawLocate(r: { rootId: RootId; offset: number }): Promise<RawLocateReply>;  // 源偏移 → 1-based 行
  rawSource(r: { rootId: RootId; maxBytes?: number }): Promise<RawSourceReply>; // 整份原文（20MB 守卫）
  outline(r: OutlineRequest): Promise<OutlineReply>;                    // 大纲页：按容器分页取子项（只读，ADR-0013）
  fidelity(r: { rootId: RootId }): Promise<FidelityReply>;             // 保真扫描：源文本线性扫描（只读，ADR-0003 修订）
  redo(rootId: RootId): Promise<EditReply>;        reset(rootId: RootId): Promise<EditReply>;          // 回到导入值
  profile(rootId: RootId): Promise<DocumentProfile>;  stats(rootId: RootId): Promise<StatsReply>;      // 文档概要：#28 / ADR-0025，只读、按 (rootId,docRevision) 缓存；stats = 版本/行数快照
}
// src/protocol/messages.ts —— 线上形态（structured-clone-safe）
export type Command =
  | { t:'load'; loadId:number; source:'paste'|'file'|'clipboard'; bytes:ArrayBuffer|string }
  | { t:'cancelLoad'; loadId:number }
  | { t:'window'; rootId:RootId; rowVersion:Rev; seq:number; start:number; count:number }
  | { t:'toggle'; rootId:RootId; path:Path; open:boolean }
  | { t:'toggleSubtree'; rootId:RootId; path:Path; open:boolean }   // 子树内所有非空容器批量 open / 深度复位
  | { t:'expandTo'; rootId:RootId; path:Path }
  | { t:'replaceNode'; rootId:RootId; path:Path; docRevision:Rev; jsonText:string }
  | { t:'getNodeJson'|'getTrail'; rootId:RootId; path:Path|null }
  | { t:'search'; rootId:RootId; seq:number; query:string; opts:SearchOpts } | { t:'cancelSearch'; seq:number }
  | { t:'eval'; rootId:RootId; seq:number; expr:string } | { t:'copy'; rootId:RootId; path:Path; format:CopyFormat }
  | { t:'undo'|'redo'|'reset'; rootId:RootId } | { t:'profile'; rootId:RootId }
  | { t:'rawOpen'; rootId:RootId } | { t:'rawWindow'; rootId:RootId; seq:number; start:number; count:number }
  | { t:'rawLocate'; rootId:RootId; offset:number } | { t:'rawSource'; rootId:RootId; maxBytes?:number }
  | { t:'outline'; rootId:RootId; path:Path; start:number; count:number }
  | { t:'fidelity'; rootId:RootId }
  | { t:'setOrder'; order:SortOrder }                                 // #40 / ADR-0024：全局显示顺序，对全部活根重排
  | { t:'rowOfPath'; rootId:RootId; path:Path }                       // #40 / ADR-0024：路径→可见行号（只读）
  | { t:'setNodeOrder'; rootId:RootId; path:Path; order:SortOrder|null } // #41 / ADR-0024 修订：单节点子键排序覆盖（null = 恢复全局）
  | { t:'stats'; rootId:RootId };
export type ReplyOf<C extends Command> = ReplyByKind[C['t']];
// src/app/transport/worker-transport.ts —— 3 个方法；替换传输不改调用方
export interface CoreTransport {
  request<C extends Command>(cmd: C): Promise<ReplyOf<C>>;
  on(l: (e: CoreEvent) => void): () => void;   // progress / repair / fidelity / root / stale / error
  close(): void;
}
```

| Command | Reply（关键字段） | 不变式 |
|---|---|---|
| `load` | `LoadedReply(rootId, docRevision, rowVersion, totalRows, repair?)` | 首帧不等待保真扫描（ADR-0004）；**文档概要不随 load 返回**（#28 / ADR-0025 §2：按需 `profile` 命令，不在导入路径上采样） |
| `window` | `WindowReply(rootId, rowVersion, seq, start, rows, totalRows)` | 40 行 ≈3.1KB；p95 0.1ms |
| `toggle` / `toggleSubtree` / `expandAll` / `collapseAll` / `replaceNode` / `undo·redo·reset` | `EditReply(rootId, docRevision, rowVersion, totalRows, changedRow?, changedPath?, history)` | 8 条命令走**根变更路径**（ADR-0002 修订 2026-11-09）：`view` 意图（前四条）只在 `changed` 时推 `rowVersion`，`value` 意图推 `docRevision` + `rowVersion`（reset 的每步各推一次）；`history` 恒定必填；`replaceNode` 只 `JSON.parse` 编辑文本一次；`undo`/`redo` 空栈抛 `NO_HISTORY`、`reset` 空栈 no-op 不推版本 |
| `toggleSubtree` | `EditReply(...)`（同上，`history` 恒定） | 子树批量展开/收起（#22 / ADR-0002 修订）：展开 = 子树内所有非空容器 open（与 expandAll 同口径）、收起 = 深度复位；**原子**（超 `ROW_BUDGET` 抛 `TOO_MANY_ROWS` 零部分修改）；根/空容器 no-op、标量 `BAD_COMMAND`；只有可见结果变化才推 `rowVersion` |
| `expandTo` | `ExpandReply(rootId, rowVersion, row, totalRows)` | 只展开祖先链（不 toggle 目标自身）；`row` 为展开后行号，跳转用 |
| `getNodeJson` / `getTrail` | `NodeJsonReply(text, bytes, nodes)` / `TrailReply(MapTrail)` | ≤5MB 否则 `TOO_LARGE`；O(depth)、兄弟 ±2（ADR-0007） |
| `search` | `SearchReply(seq, docRevision, hits, total, truncated)` | 不建 root、可取消；`total` = 回包命中数（截断时即 `SEARCH_LIMIT`，raw 需放开上限统计） |
| `fidelity` | `FidelityReply(rootId, docRevision, report)` | **只读**、不推版本；扫描 worker 内保留的源文本（单趟线性、每 256K 字符让出（宏任务）、可取消）；报告按根对象身份缓存（编辑不重扫）；文档替换 → `CANCELLED`；报告只留 ≤100 条片段（ADR-0003 修订 2026-11-09 / #23） |
| `stats` | `StatsReply(rootId, docRevision, rowVersion, totalRows)` | 只读版本/行数快照，不推进任何版本 |
| `setOrder` | `SetOrderReply(order, changed, roots[{rootId,rowVersion,totalRows}])` | **全局**显示顺序（#40 / ADR-0024）：对全部活根重排并各自 `rowVersion++`（`docRevision` 不动）；同挡 `changed=false` 版本不动但仍回全量 roots 快照 |
| `rowOfPath` | `RowOfPathReply(rootId, row, totalRows)` | 只读、不推版本；祖先折叠 → `row=-1`、路径不存在 → `BAD_COMMAND`（与 `valueAt` 同口径） |
| `setNodeOrder` | `EditReply`（复用） | 单节点显示顺序覆盖（#41 / ADR-0024 修订）：只改该容器**直接子键**的显示序、不向下继承；覆盖变化才推 `rowVersion`（`docRevision` 不动）；数组/标量/坏路径 `BAD_COMMAND` |
| `rawOpen` / `rawWindow` / `rawLocate` / `rawSource` | `RawMeta(mode,totalLines,chars,maxLineLength,buildMs?,damaged?)` / `RawWindow(seq,start,lines,totalLines,mode,truncated?)` / `RawLocateReply(line,totalLines)` / `RawSourceReply(text,bytes)` | 只读、不推版本；首调惰性建索引；行文本 ≤4096 字符；`rawSource` 超 `maxBytes` 抛 `TOO_LARGE`（ADR-0003 修订） |
| `outline` | `OutlineReply(rootId, path, kind, total, start, children[OutlineChild])` | 只读、不推版本；按容器**按需分页**（`OUTLINE_PAGE=200` / 上限 500），不建树、不缓存、不依赖树展开态；scalar 路径回 `total:0`（ADR-0013） |
| `eval` | `EvalReply(rootId, docRevision, totalRows, ms)` | 最多保留 3 个结果根 |
| `copy` / `profile` | `CopyReply(text, bytes)` / `DocumentProfile(rootKind, nodeCount, maxDepth, sampled, sampledNodes, truncated, paths[PathSample])` | 大子树 `truncated`；`profile` **只读**、不推版本、只接受文档根（expr 根 → `BAD_COMMAND`）、按 `(rootId, docRevision)` 缓存并回填 `nodeCountCache`（#28 / ADR-0025） |

| Adapter | implementation | 用途 |
|---|---|---|
| `WorkerTransport` | `MessageChannel` 专供 `window` 回包、`postMessage` 走控制命令；`seq→resolver` 表；`onerror`/`onmessageerror` → 崩溃收口 | 生产（v1） |
| `InProcessCore` | `src/app/transport/in-process-core.ts`：直接持有 `DocService.dispatch`，方法调用转 Promise，无克隆（结构接口，不 import `core`） | `tests/contract` 双适配器用例、bench |
| `FakeWorker`（测试替身） | `tests/contract/fake-worker.ts`：`WorkerLike` 假 worker，把 `connect` 的 ctrl/win 接到真实 `DocService`；`route`/`hold` 两模式复现超时/崩溃/关闭 | 契约测试、错误路径 |

**不变式（顺序与生命周期）**
1. 每个 `request` 的 reply **恰好一次**（resolve 或 reject）；`CoreEvent` 可多次、与 reply 无序，但**只从 ctrl 通道单次派发**（`worker.ts` 事件不向 win 广播——否则订阅者会收到两份，2026-11-09 契约测试发现并修复）。
2. `seq` 单调（`window`/`search`/`eval` 各自独立计数器）；迟到回包按 `seq` 丢弃，不 notify。
3. 一切读请求带 `rootId + 版本`；版本不匹配由 core 回 `STALE_ROOT`/`STALE_DOC`，不返回旧数据。
4. `load` 可被下一次 `load` 抢占：旧 pending 以 `CANCELLED` 结束、旧根释放，主线程按 `loadId` 丢弃。
5. 超时默认 5s（`window`/`getTrail` 2s）且 **不自动重试**；`close()` **幂等**，pending 全部 reject `CLOSED`、关闭端口、不再派 event；Worker 崩溃（`onerror`/`onmessageerror`）→ pending 全部 reject `WORKER_CRASH`、清 timer，**之后新命令立即 reject 且不再 postMessage**（文档已丢失）。
6. 同一 `rootId` 的结构变更（`toggle`/`toggleSubtree`/`replaceNode`/`undo`）由主线程串行化，读可并发；消息体必须 structured-clone-safe（`ArrayBuffer` 只在 `load` transfer）。

**契约测试**（2026-11-09 落地）：`tests/contract/` 一份共享用例（`core-transport.cases.ts`）分别打在 `InProcessCore` 与 `createWorkerCore(FakeWorker)` 上（load/window/toggle/expand/search/outline/编辑/复制/导出/raw/fidelity/stats/trail/profile/事件通道）；TIMEOUT/CLOSED/WORKER_CRASH 属 Worker 适配器专有，放独立 describe。

**失败模式**：`PARSE`（含 line/column）、`TIMEOUT`、`WORKER_CRASH`（文档丢失 → 提示重新导入，源文本已释放）。
**性能约束**：`window` 端到端 ~2ms；50MB 首帧 150ms、主线程堆 0.72MB。
**删除测试**：删掉 → 每个 view 各自 `postMessage` 并维护 `seq`/超时/取消；`InProcessTransport`/`FakeTransport` 消失，`core` 只能靠真浏览器测。

## 3. S2 · 行窗口源

**位置**：`viewmodel` 内，向 `view` 只暴露一个不可变快照；`view` 不知道行窗口从哪来。

```ts
// src/viewmodel/row-window.ts
export interface RowMetrics { rowHeight: number; viewportRows: number }   // 唯一进入逻辑层的视觉参数
export const WINDOW_POLICY = { overscan: 8, prefetchScreens: 1 } as const; // S2 的策略参数（低端机 overscan 可提到 16）
export interface WindowSnapshot { rootId: RootId; rows: readonly Row[]; totalRows: number; start: number; rowVersion: Rev; stale: boolean; scrollTopPx: number }
export interface RowWindowSource {
  setMetrics(m: RowMetrics): void;                   // 行高/视口变化后必须重取
  setRoot(rootId: RootId, rowVersion: Rev, totalRows: number): void;
  scrollTo(startPx: number): void;                   // 只吃像素；scrollTop↔行号换算在内部
  requestWindow(): void;                             // 幂等，可每帧调用
  snapshot(): WindowSnapshot;
  subscribe(fn: (s: WindowSnapshot) => void): () => void;
  invalidate(reason: 'toggle' | 'replace' | 'stale'): void;
  anchor(): { row: number; offsetPx: number } | null;
}
```

**窗口状态机（2026-11-09 收口，ADR-0008 修订）**：上述规则现在只有一份实现——`src/viewmodel/window-machine.ts` 的 `WindowMachine<P>`（几何 / 单飞 + 合并 / `epoch` / `seq` 丢弃 / stale 帧 / 空窗口帧 / 锚点 / 过期重试上限）。`RowWindowSource` 与 `RawWindowSource` 保留原 interface，内部组合它，退化为 adapter：

```ts
export interface WindowAdapter<P, Reply> {
  fetchWindow(target: Target, ctx: FetchCtx): Promise<Reply>;  // row: CoreApi.window；raw: CoreApi.rawWindow
  validate(reply: Reply, sent: SentRequest): 'ok' | 'stale' | 'wrong-root';
  toSnapshot(reply: Reply): P;                                 // WindowSnapshot / RawSnapshot
  emptySnapshot(): P;                                          // totalRows/totalLines = 0 的空帧
}
```

**原文窗口（同上，ADR-0003 修订）**：`RawWindowSource` 也是 adapter——关方向预取、无 `rowVersion`、`open()` 的异步两拍 + `ready` 门与 `alignTruncated` 留在自身映射；快照仍是 `RawSnapshot { mode, lines, start, totalLines, stale }`。改 S2 语义只改 machine 一处。

**契约（machine 内统一，adapter 只做映射）**
- **单飞 + 合并**：同一时刻最多 1 个 in-flight；新目标覆盖排队目标，不取消 in-flight（回包后按 `seq` 丢弃）。连续拖动最多 1 个在途请求。
- **`epoch` / `seq` 丢弃**：换根/换文档/`open` 递增 `epoch`；迟到回包按 `seq`（row 另加 `rowVersion`）丢弃、不 notify；`CANCELLED` / `CLOSED` 不标 stale。
- **过期重试（2026-11-09 统一）**：`STALE_ROW` / `STALE_ROOT` / `STALE_DOC` 自动重取，**上限 3 次**，成功后清零、换根/换 `epoch` 重置；超限或普通错误 → 保留上一帧 + `stale` + `lastError`，不自动重试。
- **窗口范围与预取（per-adapter 配置）**：`start = floor(scrollTop / rowHeight) - overscan`（夹到 `[0, totalRows)`），`count = viewportRows + 1 + 2 × overscan`；row 开方向预取（`|ΔscrollTop| > overscan × rowHeight` 扩一屏、合并最多 3 屏），raw 关。
- **滚动锚点**：row 用——`toggle`/`replaceNode` 前记 `(row, offsetPx)`，模型更新后 `scrollTo(row × rowHeight + offsetPx)` 并重取；raw 不调用。
- **总数落地即重算排队目标**：目标窗口由 `(scrollTop, totalRows, metrics)` 推导；`totalRows` 未知（`0` = 空文档或尚未回包）时 `computeTarget` **不按 `totalRows` 夹取** `count`（否则占位值 0 会把目标夹成 1 行），且总数落地（raw 的 `open` 回包 → `refreshStale`）时必须作废并重算 `desired`。回归：首次进入原文视图时 `setMetrics` / `scroll` 可能先于 `rawOpen` 回包，沿用旧目标会让首窗永远只有 1 行（2026-11-09 修复）。
- **空窗口帧**：目标 `totalRows` / `totalLines = 0` 时，当前帧 stale 或带 payload → 发一张空且非 stale 的帧（两个 adapter 同一规则）。
- **滚动条映射**：`contentPx = min(totalRows × rowHeight, 33_554_428)`；展开触及 1,000,000 行软预算时由 `core` 回 `TOO_MANY_ROWS`，view 显示护栏提示；映射与窗口协议不变（ADR-0001）。
- **超时/断连**：`stale = true` 保留上一帧，view 显示细的「加载中」，**不出现空白列表**。

| Adapter | implementation | 用途 |
|---|---|---|
| `RowWindowSource` | `WindowMachine` + row adapter（`CoreApi.window`、`rowVersion`、方向预取、3 屏上限、锚点） | v1 生产（树） |
| `RawWindowSource` | `WindowMachine` + raw adapter（`CoreApi.rawWindow`、`ready` 门、`alignTruncated`） | v1 生产（原文） |
| 测试替身 | 注入伪 `CoreApi`（脚本化 seq / 版本 / 超时 / 错误）；共享契约套件对两个 adapter 各跑一遍 | viewmodel 单测 |

**失败模式**：`STALE_ROW`/`STALE_ROOT`/`STALE_DOC` 在重试上限内内部消化、不冒泡；超限或连续超时 → `stale` 常驻 + `lastError` + 提示「数据未就绪」。
**性能约束**：单行窗口 p95 0.1ms；端到端含 rAF ≈2ms；overscan 8 下平滑滚动空白率 0。
**删除测试**：删掉 machine → row/raw 各自复制单飞/合并/版本/重试/锚点，S2 语义分叉、两套测试复现；删掉 adapter → `view` 越过 S2 直接依赖传输形状，换数据源要改 `TreeView`/`RawView`。

### 3.1 值图读（`core/json-graph`）——不是 seam，是 S2 下面的数据边界

**位置**：`src/core/json-graph.ts`（Worker 内，纯函数、零状态）。ADR-0002 修订 2026-11-19，票 #59。

```ts
export function walkPath(root: unknown, path: Path): { parent: Container; key: string; node: unknown }[];
export function valueAt(root: unknown, path: Path): unknown;   // 缺失段 → BAD_COMMAND
export function jsonKind(node: unknown): JsonKind;
export function isContainer(node: unknown): node is Container;
export function childCountOf(container: Container): number;
export function previewOf(node: unknown, open: boolean): string; // + scalarPreview / inlinePreview / summarizeContainer / shortPreview
export function countAllExpandedRows(value: unknown, limit: number): number;
```

**不变式**
- 只 import `protocol/*` 与 `shared/path`；**不 import `core/order`**——显示序一行都不进值图。
- 路径解析**顺序无关**：对象问自有属性，数组按下标规则；`RowModel` 需要的显示 slot 由它自己按 `keysOf` 换算（几何本来就该知道显示序）。
- `RowModel.valueAt` 是一行委托；`row-model.ts` **不 re-export** 任何图函数（单入口）。
- 行为等价由 `tests/unit/core/json-graph.test.ts` 的旧口径参考实现守着（参考实现只存在于测试）。

**删除测试**：删掉 → `search` / `outline` / `profile` / `doc-service` 重新 import 整个行模型（现 846 行）；路径语法回到「几何与数据读共用一份实现」，读一个节点要先有显示序的键表。

## 4. S3 · 行渲染器

**位置**：`view` 内，`TreeView` 与「一行 DOM」之间——**这是「逻辑不动调渲染」的唯一开关**。

```ts
// src/view/row-renderer.ts
export interface RowHandle { readonly key: number }          // DOM 适配器里是行池索引
export interface RowContext {
  selected: boolean; hit: boolean; current: boolean; searchTerm?: string;   // current = 搜索当前命中
  typeColumn: boolean; showActions: boolean;
}
export interface RowRenderer {
  readonly rowHeight: number;                                // 固定；来源 RowMetrics，不自行测量
  create(): void;                                            // 预建视口 + overscan 行池
  update(handle: RowHandle | null, row: Row, ctx: RowContext): RowHandle;
  setSelected(handle: RowHandle | null): void;
  destroy(): void;
}
```

> 2026-11-09 技术债清理：删掉从未被调用的 `setHit()`（命中态实际走 `RowContext.hit`），`DomRowPool` 收敛为单一构造 `(host, opts?)`（原双构造重载无第二调用点）。

**固定行高契约（硬）**
- `rowHeight` 恒定、唯一来源 `RowMetrics.rowHeight`；行内容必须单行（`nowrap` + ellipsis），不得 wrap、不得由内容撑高，缩进用 `padding-left` 不用嵌套容器。
- 原因在 ADR-0001：滚动映射 `row = round(scrollTop / rowHeight)` 是 O(1) 线性；可变行高要逐行测量 + 高度前缀和，且 C 布局面板开合会改树宽 → 每次重算 2,958,550 行，50MB 首帧 150ms 预算失效。换行不是 CSS 取舍，是架构决定。
- 行高 24 → 22/26 走 `RowMetrics` → S2 `setMetrics` → 重取窗口，renderer 不自行感知；单行 DOM 结构（guides/caret/key/value/count/preview/type/actions）可改，只要输入仍是 `Row + RowContext`。

| Adapter | implementation | 依据 |
|---|---|---|
| `DomRowPool` | 行节点池 + `textContent` 复用（不用 innerHTML） | ADR-0005：1000 帧 31.2ms（innerHTML 86.2ms）；0.03–0.09ms/帧 |
| `RecordingRowRenderer` | 无 DOM，记录 `update` 序列与 `RowContext` | 树视图逻辑单测 |
| `CanvasRowRenderer` | 同一 interface 的未来实现 | 无文本层 → 选择/复制/a11y 自造，ADR-0001 已否决 v1 |

**失败模式**：`handle` 已被回收 → 创建新行，不 assert；未知 `kind` → `?` 占位，不抛。
**性能约束**：40 行/帧 0.03–0.09ms；池大小 = `viewportRows + 2 × overscan`。
**删除测试**：删掉 → `TreeView` 自己拼 innerHTML，行复用/主题重绘/命中态散落；canvas 实验要重写整棵树。

## 4.5 S3b · 虚拟列表（VirtualList）

**位置**：`src/view/virtual-list.ts`（view 层，DOM 依赖；纯几何 + 池化）。候选 5 / 2026-11-19，票 #61。

```ts
export class VirtualList {
  constructor(opts: VirtualListOptions);   // scroller / spacer / host / rowHeight / overscan
                                           // + createSlot / paint / clearSlot（面板注入）
                                           // + afterDraw（每次重画后的收尾：大纲写 aria、搜索刷底栏）
  setSize(n: number): void;                // spacer = min(n × rowHeight, MAX_SCROLL_PX) + 重画
  setRowHeight(px: number): void;          // 槽位高度 / spacer / 窗口一起重排
  draw(): void;                            // 按 size + 滚动位置重算可见窗口
  refresh(): void;                         // 面板由隐藏变可见时重画（clientHeight 为 0 的那一帧）
  get size(): number;
  get rowHeight(): number;
  get rendered(): number;                  // 可见槽位数
  get/set scrollTop: number;
  viewportPx(): number;
  destroy(): void;
}
```

**不变式**
- 模块**只碰槽位元素的 `style.top` / `style.height` 与 `hidden`**；class / 子节点 / dataset / aria / 高亮全在 `paint` 里——冒烟断言读的是这些形状，模块不该有意见。
- 槽位由面板 `createSlot()` 造；被窗口淘汰时模块调 `clearSlot(el)`：**清理的时机**归模块，**清什么**归面板（幽灵 mark / 残留 title / 残留可点态是四份实现里最容易漏的地方）。
- 模块只认 `size`（显示几条）与 `paint(index)`；`index → 数据` 的映射归面板。今天 `search-state` 的 `size` 恒等于 `hits.length`，这条边界是为「显示条数 ≠ 数组长度」的将来留的，不是现状。
- 窗口由模块按 `size` + 滚动位置 + 视口算（search 44/4、大纲 24/6）。树与原文的窗口来自 viewmodel 的 `WindowMachine`（`viewportRows + 1 + 2×overscan` + 预取，**另一个公式**），故**不接**本模块（见 ADR-0008 修订段）。

**删除测试**：删掉 → 搜索与大纲各自再写一遍 spacer / 池增长 / 隐藏清理 / ResizeObserver（这次重构前就是两份几乎逐行相同的实现）。

## 5. S4 · 主题与 token 注入

**位置**：`view` 与样式之间。主题不是组件，是一条 token 契约：`<html data-theme="dark|light">` + `docs/design/tokens.css` 的 CSS 变量。

```ts
// src/view/theme.ts
export interface ThemeController { set(theme: 'dark' | 'light'): void; current(): 'dark' | 'light' }
export interface RowMetricsSource { read(): RowMetrics }   // 读 --row-h 与树容器高度（ResizeObserver 重算）
```

| 只改 CSS 就能调（不动逻辑） | 逻辑敏感（必须走 interface） |
|---|---|
| 语法/命中/选中色、圆角、阴影、动效、双主题 | `rowHeight` → `RowMetrics` → S2 `setMetrics` + 重取窗口 |
| 行高 22–26、缩进 12/16、字体/字号 | 视口行数（容器高度变化）→ `RowMetrics` |
| 类型列 88、左面板 320、右工作区 300、活动栏 48、状态栏 26、地图 260×220、面板开合（`data-panel`/`rail-collapsed`） | 树最大宽度 1280 居中（改 CSS 即触发 ResizeObserver） |

- `tokens.css` 是唯一真相源；`view` 不 import 颜色常量。双主题是同一组变量两套值，不是反色。
- 仅有的非 CSS 消费者：Canvas 地图（`draw()` 时 `getComputedStyle` 读 palette）与 `ThemeController`（只写 `data-theme` + 把选择交给 S5，不遍历组件重绘）。

| Adapter | implementation | 用途 |
|---|---|---|
| `CssThemeController` | `data-theme` + `ViewStateStore` | v1 |
| `FixedThemeController` | 固定 palette / fixture token 表，覆盖 CSS 变量 | 截图基线与 theme 单测 |

**删除测试**：删掉 → 各组件自行 `matchMedia`/写死颜色，切主题要遍历重绘；Canvas 调色与主题脱节；`RowMetrics` 失去唯一来源。

## 6. S5 · 持久化与编辑器适配

**位置**：`app` 装配层；消费者是 `viewmodel`（主题/面板/展开）与 `view`（编辑器宿主）。

```ts
// src/app/view-state-store.ts
export interface ViewStateStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>; remove(key: string): Promise<void>;
}
// src/view/editor.ts
export interface CodeEditor {
  setValue(text: string): void;   getValue(): string;   focus(): void;
  onChange(fn: (text: string) => void): () => void;
  setDiagnostics(items: Diagnostic[]): void;   // {line, column, message, severity}
  destroy(): void;
}
```

**不变式**
- `ViewStateStore` 只存**视图状态**：主题、面板开合、展开路径集合、滚动锚点、类型列开关；**永不存文档内容/源文本/编辑值**（ADR-0003/0006 红线）。
- key 命名 `view.<docFingerprint>.<name>`；写入 debounce 200ms；容量护栏（展开路径 ≤10,000 条 / ≤512KB，超出丢最旧）；读失败/配额失败/无权限 → `undefined`/no-op、**不阻塞启动**（持久化 best-effort）。
- `CodeEditor` 文本上限 5MB（edit-spec §7）；超限由 core 回 `TOO_LARGE`，编辑器只读并提示「请选择更小的子树」。
- `onChange` 只更新「Apply 可用/脏标记」**不自动 Apply**；`setDiagnostics` 用 `PARSE` 的 line/column，非法时 Apply 禁用；`destroy()` 解绑事件并释放 CM6 view。

| Adapter | implementation | 用途 |
|---|---|---|
| `ChromeViewStateStore` | `chrome.storage.local`（MV3 唯一 pending 权限 `storage`） | v1 |
| `MemoryViewStateStore` | Map + 可注入失败 | 单测、隐私模式 |
| `Cm6Editor` | CM6 最小集 + `@codemirror/lang-json`（99.4KB gz / 含 lang 142.8KB gz） | v1 表达式 + 子树编辑 |
| `TextareaEditor` | 自研补全/高亮降级（≈1.0KB gz） | 体积预算 <80KB 时的兜底 |

**删除测试**：删掉 → 每个组件自己 `chrome.storage`/`textarea`，容量/配额/降级散落；CM6 与逻辑耦合、体积预算无人守。

## 6.5 app · 回包落地（Reply Landing）

**位置**：`src/app/doc-session.ts`（纯 TS、零 DOM）；副作用执行器 `applyLanding(plan)` 在 `main.ts`（app 仍是唯一装配点，§1 不变）。

```ts
export interface VersionedReply { rootId: string; rowVersion: number; totalRows: number;
  docRevision?: number; changedRow?: number; changedPath?: string; history?: EditHistoryState }
export type LandingIntent = {kind:'document'} | {kind:'toggle'} | {kind:'subtree'}
  | {kind:'expandAll'} | {kind:'edit'} | {kind:'jump'; path:string; row:number}
export class DocSession {
  readonly rootId: string | null; readonly docRevision: number; readonly rowVersion: number; readonly totalRows: number;
  land(reply: VersionedReply, intent: LandingIntent, ctx?: LandingContext): LandingPlan;
}
```

**不变式**
- 会话字段（`rootId` / `docRevision` / `rowVersion` / `totalRows`）只在 `land()` 里更新；handler 不再赋值。
- `land()` 无副作用；`applyLanding(plan)` 是 app 唯一副作用点：换根/回顶/居中/锚点平移 → `requestWindow` → 重推命中 → 大纲刷新 → 搜索 stale → 选中/闪改 → 状态栏。
- 意图矩阵固定：`document` 回顶 + 清选中；`toggle` / `subtree` 保持视口（subtree 重推命中）；`expandAll` 回顶 + 重推命中；`edit` 锚点换算 + 大纲刷新 + 搜索 stale + 闪改 + 历史同步；`jump` 居中 + 选中。
- `plan.changed` = `rowVersion` 是否真的推进，是 no-op toast 的唯一判据（不再手抄 `rowVersionBefore`）。
- 字段归属：只四个会话字段；`meta` / 选中 / 编辑目标 / 锚点仍归 app。`expandTo` 回包没有 `docRevision`/`history`，jump 不改文档版本。

**删除测试**：删掉 → 6 个回包站点各自手抄「换版本 → `setRoot` → `requestWindow` →（附加动作）→ 状态栏」，漏一步只表现为窗口悄悄停在旧版本。

## 6.6 app · 测试钩子（Dev Hook）

**位置**：`src/app/dev-hook.ts`（纯 TS；装配表在 `main.ts` 的 `buildDevHookDeps()`）；只在 HTTP 冒烟页面安装（`!isExtension`）。

```ts
// src/app/dev-hook.ts
export interface DevHook { /* 58 个成员，见 ADR-0008 修订 */ }
export function createDevHook(deps: DevHookDeps): DevHook;
export function installDevHook(deps: DevHookDeps): void;   // 挂 globalThis.__tjv
```

**不变式**
- 成员名 / 参数 / 返回形状 = 13 套冒烟脚本的硬契约（`DevHook` interface 钉住成员表；冒烟零改动）。
- hook 只做两件事：**转发** app 真实入口（导入/搜索/编辑/导出/原文…）与**组装快照**；不重写链路、不直连 core 走 UI 之外的分支（只读导出/原文/复制解析除外，语义沿用历史契约）。
- 模块真值（树当前命中是否渲染、原文可见行与 flash、搜索面板计数/滚动几何、大纲开合）一律问 module；hook 只保留**视觉/布局探针**（computed style、CSS 变量、元素文本）。
- 扩展构建不安装（`smoke-extension` 断言 `window.__tjv` 不存在）。

**删除测试**：删掉 → `main.ts` 尾部再长出 ~450 行第二套 app（重写入口、直连 core、刮 DOM），行为验证只能压进 7k 行浏览器冒烟。

## 6.7 app · 每标签视图态（Tab View）

**位置**：存档类型 `src/viewmodel/tab-view-data.ts`、数据住 `TabState.view`；搬运在 `src/app/tab-view-state.ts`（纯 TS、零 DOM）；镜像是 `main.ts` 的模块级 `let`（表达式四个字段的镜像由 `ExpressionWorkspace.mirror` 提供，仍是同一张表的一端）。ADR-0008 修订 2026-11-19，实现票 #58。

```ts
// src/app/tab-view-state.ts
export const VIEW_FIELD_KEYS = ['rawMetaInfo','fidelity','exprView','searchOpts','anchor',
  'exprLastText','exprErrorState','exprStatusState','searchPatternCore','fidelityIndex'] as const;
export type TabViewAccessors = { readonly [K in MirroredViewField]: {
  get(): TabViewData[K]; set(value: TabViewData[K]): void } };
export class TabViewState {
  constructor(deps: TabViewDeps);   // workspace + 字段表 + live() + 两个滚动读法 + resetTransient
  capture(): void;  restore(tab: TabState): void;  clear(): void;
  syncVersions(roots: readonly RootVersion[]): void;
}
```

**不变式**
- 每标签视图态只有**一份存档**（`TabState.view`）与**一份活动镜像**（`main.ts` 的模块级 `let`，或持有该状态的模块自己字段——表达式四个字段在 `ExpressionWorkspace`）；镜像 ↔ 存档只走 `VIEW_FIELD_KEYS` 这一张表。加字段 = `TabViewData` 1 行 + `defaultTabViewData()` 1 行 + `VIEW_FIELD_KEYS` 1 行 + accessor 1 行 + 镜像 1 行（`let` 或模块字段，都在相邻块）；`VIEW_FIELDS_ALL_CLASSIFIED` 是编译期守卫——漏归类会构建失败。
- 归属：**活状态问 `DocSession` / `ExpressionWorkspace`，存档问 `TabViewState`**。所以 `syncVersions` 只碰标签与非活动标签的表达式结果视图；活动会话由 `DocSession`、活动 `exprView` 与文档会话存档由 `ExpressionWorkspace.syncVersions` 各自扇出。
- 版本字段 / `selected` / `meta` 不进 `view`：它们本就住在 `TabState` 顶层，`capture()` 走 `workspace.update` 写，别再存第二份。
- 两个滚动位置**没有镜像**：`restoreActiveTabView` 从 `tab.view` 直读；给它们造镜像会多两个 `let` 且没有第二个读者。
- 换文档的存档复位归 `WorkspaceState.replace`（单一 owner），不是本模块的方法。
- `restore(tab)` 顺带复位表达式视图的瞬时状态（`ExpressionWorkspace.resetTransient()`：显示态与存档一起清）——表达式结果不跨标签自动激活。
- dev hook 兼容：`h.state()` 仍取活动实时会话；`workspaceHookState()` 的 `live ? session.docRevision : tab.docRevision` / `totalRows` 口径与 `TabHookState` 字段名逐字不变。

**删除测试**：删掉 → 每标签视图态退回「三张手写字段清单 + 第二张 tabId map」（加一个字段改 6–7 处，漏一处就表现为切标签串味或空态残留旧锚点）。

## 6.8 app · 表达式工作区（Expression Workspace）

**位置**：`src/app/expression-workspace.ts`（纯 TS、零 DOM import）；ADR-0008 修订 2026-11-20，实现票 #62。

```ts
// src/app/expression-workspace.ts
export class ExpressionWorkspace {
  constructor(deps: ExpressionWorkspaceDeps);  // panel / bar / session / rows / tree / core / shell /
                                               // budget / terminate / reload / toast / error / watchdogFlag / storage
  readonly mirror: ExpressionMirror;           // 交给 TabViewState 的四个字段（exprView / lastText / error / status）
  readonly view: ExprViewState | null; readonly active: boolean;
  documentRootId(): string | null; documentRevision(): number;   // 文档口径唯一入口（表达式激活时取存档）
  stale(): boolean; activeRootId(): string | null;
  run(text?, strict?): Promise<void>; rerun(): Promise<void>; cancel(): void;
  back(opts?: {silent?: boolean}): void; enterFromArchive(): void;
  resetTransient(): void; clear(): void;
  syncVersions(roots): void; syncLandedRoot(entry: RootVersion): void;
  applyInlineText(): void; renderAfterTabSwitch(): void; renderBar(stale?): void;
  refreshOrigin(): void; jumpFromRow(path): Promise<void>;
  completions(text, pos): Promise<ExprCompletion[]>; locate(path): Promise<{path: Path | null}>;
  examples(): Promise<string[]>; refreshExamples(): void; consumeWatchdogFlag(): void;
}
```

**不变式**
- **一个 owner**：结果视图态、文档会话存档、在途 `seq`/`running`、行内错误/状态行、原路径缓存都只住在这里；`main.ts` 的 `expr*` 模块级 `let` 已全部删除。
- **文档口径**：表达式视图激活时 `session.*` 是 expr 根，「当前文档根 / 版本」只能问 `documentRootId()` / `documentRevision()`（profile 采样、补全、eval 输入同源）。存档在 `suspended`，`back()` 完整 `session.restore`。
- **进入只有一条路径**：`run()` 成功后与 `enterFromArchive()`（面板恢复 LRU）共用私有前置 `prepareResultView()`（原文→树、存档文档会话、置激活、同步定位开关）与收尾 `finishEnter()`（结果条 / 状态行 / 状态栏）；`enterFromArchive()` **幂等**（已激活即 no-op），不再覆盖存档。差异只剩「怎么落地根」：一个是 `session.land()`，一个是 `session.restore()`。
- **在途**：`seq` 自增作废迟到回包；`running` 闸门；`cancel()` 在切标签 / 关标签 / 回空态 / 换文档时调用。watchdog 经端口终止 worker + 重载；重载标记的写入与读取都在模块内，存储默认全局 `sessionStorage`、可经 `storage` 端口注入（隐私模式 / 单测）。
- **存档边界**：每标签存档仍归 `TabViewState`（`mirror` 提供 accessor）；`resetTransient()` 只复位「是否正显示」与存档副本，结果本体留在模块里供 LRU 恢复。
- **dev hook 兼容**：`expression` 命名空间的成员名与语义逐字不变（`stale()` 由本模块回答）。

**删除测试**：删掉 → 表达式规则退回 `main.ts` 的 161 个引用点，两条进入路径各写一半，文档会话出现第二份副本（已实际发生过一次存档覆盖）。

## 6.9 app · 选区导入（Selection Intake）

**位置**：SW 规则层 `src/app/selection-intake.ts`（纯 TS、零 `chrome`）；页面消费层 `src/app/incoming-selection.ts`（零 DOM）；接线 `sw.ts` / `main.ts`。ADR-0031，实现票 #57。

```ts
// src/app/selection-intake.ts（Service Worker 侧）
export const INCOMING_MENU_ID = 'tjv-open-selection';          // 父项（品牌名）
export const INCOMING_MENU_VIEW = 'tjv-open-selection-view';
export const INCOMING_MENU_DOWNLOAD = 'tjv-open-selection-download';
export function modeOfMenuItem(id: string | number): IncomingMode | null;
export const INCOMING_KEY_PREFIX = 'tjv.incoming.';
export const SELECTION_MAX_CHARS = 2_000_000;   // ≈4MB UTF-16
export const INCOMING_TTL_MS = 60 * 60 * 1000;
export function isJsonCandidate(text: string): boolean;   // trim 首字符 { / [（不设长度下限）
export function deliverSelection(port: SelectionIntakePort, raw: string, mode?: IncomingMode): Promise<void>;
//   port = { storage: chrome.storage.session, open(token), uuid(), now() }   // 形状与端口类型在 shared/incoming

// src/app/incoming-selection.ts（页面侧）
export function incomingTokenFromHash(hash: string): string | null;  // 只认安全 token
export function takeIncoming(store: IncomingStore | null, token: string): Promise<IncomingRead | null>;   // {kind:'import', text, mode} | {kind:'error'}
export function suspectedTruncated(text: string): boolean;           // ≥16384 字符
```

**不变式**
- **不注入页面**：选区只来自 `contextMenus` 回调的 `info.selectionText`；manifest 无 `content_scripts` / `host_permissions` / `scripting` / `activeTab`。
- **一次性 token**：`storage.session` 的 `tjv.incoming.<uuid>` 由页面读到即删；URL 只带 token（`page.html#incoming=<token>`），页面**先 `history.replaceState` 抹 hash 再读**——刷新/回退不会重复导入。
- **失败也有反馈**：「不像 JSON」「过大」写成错误 token，页面开页 toast 解释；SW 没有通知/剪贴板通道，不为此加权限。
- **SW 仍不持文档**：选区文本只在 `storage.session` 停留到读完；SW 不 import 页面模块，页面不 import SW 模块（共享**值**会让 esbuild 拆出首屏共享 chunk，键前缀各写一份、注释互指；条目形状与存储端口类型在 `shared/incoming`，纯类型零运行时）。
- **清理**：SW 每次投递前清 1 小时前的残留（`createdAt` 不合法的一并清）；`storage.session` 本身在浏览器重启时清空。
- **落点/命名**：沿用设置「导入位置」（默认新标签），文档名固定 `selection.json`，来源 `'clipboard'`。
- **二级菜单（#63）**：父项只出子菜单（品牌名不翻译），子项 `打开查看` / `下载 JSON`；`mode='download'` 时页面导入成功后 `core.exportDoc` + `<a download>` 直接落盘（不经保存对话框、**不关标签页**）。菜单图标靠 manifest `icons` 的 16×16。

**删除测试**：删掉 → 右键入口消失；或退回「SW 直连当天文档 / 页面读全局变量」的形态，token 生命周期与刷新去重只能靠真机手测。

## 6.10 app · 新手首访会话（Onboarding Session）

**位置**：`src/app/onboarding-session.ts`（纯 TS、零 DOM import）；领域名见 `CONTEXT.md`。ADR-0008 修订 2026-12-21；
**已实现（2026-12-21）**。

**interface 形状（语义）**：一组按领域命名的用户动作命令（开始导览、加载/重播示例、忽略欢迎条）＋ app 生命周期信号
（用户开始了导入、标签切换/关闭、示例标签被替换、回到空态）＋ 注入端口（示例/导览懒加载、打开文档、切换面板/视图模式、
焦点归还、设置查询/写入、欢迎条 presenter）。落地为 `OnboardingSession` 的领域语义方法 +
`OnboardingSessionPorts` 注入端口；不暴露通用 `dispatch`。

**不变式**
- **一个 owner**：欢迎条显隐、`onboardingDone`、示例标签身份、复用/重播/8 标签上限、导览启动/停止/中断与示例 JSON
  懒加载都只住这一个 module；`main.ts` 只装配 presenter、端口与入口信号。
- **身份是首访会话的私有状态**：记住页面侧 tab id，不写 `WorkspaceState`/`TabState`、不持久化；改名/编辑不改变身份，
  关闭或替换才清。示例仍以普通文档进入现有导入管线。
- **不碰 DOM / Worker**：聚光灯 UI 是 `view/onboarding/onboarding-tour` 的 view adapter；欢迎条 DOM 由 main 的薄
  presenter 写；session 不 import core、不订阅 `WorkspaceState`。
- **在途纪律**：示例打开单飞（重复触发合并），中断/标签变化同时作废在途尝试，迟到结果不得认领标签或启动导览。
- **行为与预算**：普通流程用户可见行为保持；导览 UI 与示例 JSON 继续动态 import，首帧 `page.js` 守当时 58KB gz（候选 02 后预算 59，见 §6.11），
  不改 CSS；若超预算先停下单独决定。

**测试面（已落地）**：`tests/unit/app/onboarding-session.test.ts`（node env；假 workspace/opener/presenter/tour factory）
**16 例**覆盖欢迎条、首次文档写入、示例复用/上限/失败、身份清除、中断、`onboardingDone`、单飞与迟到结果
（含导览懒加载期间）。现有 tour view 单测保留；本轮不新增正式浏览器 smoke / dev hook 探针
（另做过一次性 headless Chrome 验证，见 ADR-0008 修订第 11 条）。

**删除测试**：删掉 → 首访规则重新散回 `switchTab`、`closeTab`、`onLoaded`、`enterEmptyState`、各导入入口与启动尾部；
在途与退出时序只剩真实冒烟或手测能守。

## 6.11 app · 标签转换（Tab Transition）

**位置**：`src/app/tab-transition.ts`（纯 TS、零 DOM import）；领域名见 `CONTEXT.md`。ADR-0008 修订 2026-12-21；
**已实现（2026-12-21）**。

```ts
// src/app/tab-transition.ts
export class TabTransition {
  constructor(deps: TabTransitionDeps); // workspace / session(land) / participants / shell / confirmClose / releaseRoot
  switchTab(tabId: string): boolean;     // 同标签 / 未知标签 → false，无副作用
  closeTab(tabId: string, opts?: { force?: boolean }): 'closed' | 'declined' | 'missing';
  documentLoaded(reply: LoadReply, target: 'replace' | 'new-tab'): boolean; // 容量不足 → false
}
export interface TabTransitionParticipant {
  leave?(ctx: { tab: TabState; kind: 'switch' | 'close' | 'replace' | 'open-new' }): void;
  archive?(tab: TabState): void;
  removed?(tabId: string): void;
  replaced?(tabId: string): void;
  enter?(tab: TabState, ctx: { kind: 'switch' | 'close-neighbor' | 'replace' | 'open-new';
                               plan: LandingPlan | null }): void;
  empty?(): void;
}
```

**不变式**
- **一个顺序 owner**：切到已有标签、关闭（含回空态）、替换 / 新标签落地全部经 `TabTransition`；`main.ts` 只保留
  同一处的参与者注册与 `shell` presenter（`bind` / `present` / `presentEmpty` / `focusTree` / `rejectLoaded`）。
  不引入事件总线、不让模块订阅 `WorkspaceState`；`WorkspaceState` 仍是纯数据状态机。
- **阶段顺序固定**：`leave`（旧活动标签仍活跃）→ `archive`（仅切到保留标签 / 开新标签）→ workspace 变更 →
  `removed` / `replaced` → `bind` → `enter` → `present` → `focusTree`；关到空态是 remove → removed → release →
  `empty` → `presentEmpty`。**只有 `leave` 全部跑完才 `archive`**：表达式先退回文档会话，`TabViewState` 再 capture。
  同一阶段内按注册顺序：`TabViewState → ExpressionWorkspace → SubtreeEditor → Search → Outline → OnboardingSession`。
- **存档规则**：切换 / 开新标签时旧标签保留 → capture；关闭与替换会丢弃旧标签 / 旧文档 → 不 archive。新标签落地
  先判容量，放不下时不产生 `leave` / `archive` / `replace`，只释放新根并 `rejectLoaded`，`DocSession` 不被落地到
  失败的新根；replace 在新文档成功入工作区并 `session.land` 后才释放旧根。
- **统一离开规则**：关活动标签也走 `leave`（关闭子树编辑器、清 app 侧编辑簿记、作废表达式在途并回文档树）；
  替换当前文档不再做无用的 archive。关闭前若未保存修改，`confirmClose(tab)` 为 false 即 `declined` 且零副作用；
  `force` 绕过确认；`releaseRoot` fire-and-forget。
- **焦点**：任何成功关闭后，若仍有标签 → `shell.focusTree()`；空态 → `shell.presentEmpty()` 把焦点交给空态入口。
- **Search debounce**：`Search.leave` 清掉未触发的 `searchTimer`，未提交输入不得落到下一个标签；已经 `begin`
  的 pending 查询仍随标签存档在切回时重跑。
- **Onboarding 契约不变**：`OnboardingSession` 的公开 API 与 16 条单测保持；参与者把 removed / replaced /
  enter / empty 适配到 `tabRemoved` / `tabReplaced` / `tabChanged(id)` / `tabChanged(null)`；
  `userImportStarted` 仍由导入入口直接发。
- **预算**：首屏 `page.js` 58.3KB gz；2026-12-21 用户明确批准预算 **58 → 59KB gz**（原 58 已无法容纳已确认的
  跨模块顺序层；没有静默抬价），其余 CSS / worker / 懒加载块不变。

**测试面（已落地）**：`tests/unit/app/tab-transition.test.ts`（node env；真实 `WorkspaceState` + 真实 `DocSession` +
记录型假参与者 / 假 shell/端口）**11 例**：switch 的完整阶段顺序与 no-op、关活动 / 非活动 / 最后一个、确认拒绝、
force / missing、replace 不 archive、new-tab archive、首个文档 / 空工作区 replace、容量不足零副作用。
保留 `tab-view-state.test.ts` 21 例与 `onboarding-session.test.ts` 16 例；`npm run check` 72 套 / 1619 条全绿、
`smoke:workspace` 64/64；一次性 headless Chrome 另验编辑器切换/关闭/替换时关闭、搜索 debounce 不串标签、
关非活动标签后焦点回树与空态焦点（0 page 异常 / 0 console error，不入正式 smoke）。

**删除测试**：删掉 `TabTransition` → 四份清理 / 恢复清单重新散回 `switchTab`、`closeTab`、`onLoaded`、`enterEmptyState`；
加一个 per-tab 能力又要逐个回这些流程补 hook，顺序与异步竞态只能靠真实冒烟守。

## 6.12 view · 弹层生命周期（Overlay Lifecycle）

**位置**：`src/view/overlay.ts`（view 层 DOM chrome；两个 adapter：`view/about/about-modal`、
`view/panels/subtree-editor`）；领域名见 `CONTEXT.md`。ADR-0008 修订 2026-12-21；
**已实现（2026-12-21）**。ImportLayer 与 Onboarding tour 不在栈内。

```ts
// src/view/overlay.ts
export interface OverlayOptions {
  root: HTMLElement;                 // body 直接子节点；open 前已可见、close 前已 hidden
  backdrop: HTMLElement;             // root 内遮罩；点击请求关闭最上层
  initialFocus?: HTMLElement | (() => HTMLElement | null); // 缺省取首个可聚焦元素
  onDismiss(reason: 'escape' | 'backdrop'): void;           // adapter 自己 close → overlay.close()
}
export interface OverlayController {
  open(): void;                      // 入栈并聚焦；已打开时只重给初始焦点
  close(): void;                     // 出栈；仅栈顶关闭归还焦点，下层恢复可交互
  isOpen(): boolean;
  isTop(): boolean;
}
export function createOverlay(options: OverlayOptions): OverlayController;
export function hasOpenOverlay(doc?: Document): boolean;       // 主窗口快捷键守卫
```

**不变式**
- **一个 document 一个栈**：`WeakMap<Document, …>`；后打开的在上层。文档级**一个** capture keydown / click
  监听（栈空即移除）：Esc / 遮罩只调栈顶 `onDismiss`；Tab 只在栈顶的可见、可用、可 Tab 元素间循环，栈顶
  无焦点时拉回，首尾正反向回绕。`main.ts` 的窗口快捷键用 `hasOpenOverlay()` 守卫——About 打开时背景快捷键
  也不生效（此前只有编辑器被守卫）。
- **焦点归还**：`open` 记录 `document.activeElement`；栈顶关闭时，下面还有弹窗且 opener 在下层内就还给它，
  否则聚焦下层初始目标；清栈后才还原 opener（断连 / 被隐藏则跳过）。关非栈顶不抢焦点；重开会记新 opener；
  `SubtreeEditor` 的 CM6 异步就绪后仅在 `isTop()` 时聚焦编辑器。
- **inert 与 aria-modal**：`document.body` 直接子元素中保留栈顶 root、其余 `inert`；原本就 inert 的不动、
  只清本 module 从 false 改 true 的。`aria-modal="true"` 只在栈顶，关闭 / 下层摘除。`page.html` 的
  editModal 不再静态写 `aria-modal`；遮罩点击由栈接，× 按钮仍由 adapter 的 `[data-close]` 关闭。
- **adapter 边界**：About 保留内容 / 发布说明懒加载 / 缓存 / Tab 渲染；SubtreeEditor 保留 CM6 / apply /
  lint / 诊断。两者都在 `close()` 先 hide root 再 `overlay.close()`。不动 CSS、不改入场动效；
  导入层 / 导览层不加入栈（各自的状态机、110ms 出场、聚光灯与方向键仍归原 owner）。
- **预算与共享 chunk**：`page.js` 59,699 B gz / 预算 59KB 未动；esbuild 新拆出 overlay 共享 chunk
  （1.3KB gz，`page.js` 静态 import，实际首屏 +1.3KB），现有脚本把共享 chunk 记在 "lazy total"
  （156.0 → 157.2KB）而非 `page.js`；这只是如实记录，未改预算口径。

**测试面（已落地）**：`tests/unit/view/overlay.test.ts` **8 例**（node env，fake-dom 增加 document 级事件、
`inert` 与键盘 payload）：打开 / 关闭的 focus、aria、inert 与还原；替代初始焦点的可聚焦筛选；Tab 回绕与
窗外焦点；两层叠放的 Esc / 焦点 / aria；遮罩只命中栈顶；原有 inert；关下层不抢焦点 / 幂等 / 清监听；
重新打开记录新 opener。`npm run check` 73 套 / **1627 条**全绿；`smoke:workspace` 64/64、`smoke-edit` 全绿；
一次性 headless Chrome **33 项**全过（不入正式 smoke）。

**删除测试**：删掉 `view/overlay` → 两个 dialog 重新各写 Esc / 遮罩 / 焦点归还 / 焦点陷阱 / 背景 inert；
叠层时的栈顺序与主窗口快捷键守卫又散回各弹窗和 `main.ts`，焦点只能靠真实冒烟守。

## 6.13 app · 关于 / 更新说明会话（About / What's New Session）

**位置**：`src/app/about-whats-new.ts`（`AboutWhatsNewController`，零 DOM import）；纯只读判定与
SW 写入仍在 `src/app/whats-new.ts`。领域名见 `CONTEXT.md`；ADR-0008 修订 2026-12-21；
**已实现（2026-12-21）**。

```ts
// src/app/about-whats-new.ts
export interface AboutWhatsNewOptions {
  store: ViewStateStore;              // 只用于 pending 的读 / 清
  version: string;                    // 装配时注入当前版本
  hasReleaseNotes(version: string): boolean;
  isIncoming: boolean;                // 本次由 #incoming= 打开
  search?: string;                    // ?whatsnew=1 预览
  loadModal(version: string): Promise<AboutModalController>; // 懒加载 view adapter（单飞）
  presentUnread(unread: boolean): void;                       // i 按钮文案 / 圆点
}
export class AboutWhatsNewController {
  constructor(options: AboutWhatsNewOptions);
  start(): Promise<void>;             // 启动判定 + 打开 / 点亮 / 静默
  openFromButton(): Promise<void>;    // 未读 → 更新日志；否则 → 关于
  refreshLocale(): void;              // 重画按钮；已打开 modal 才 relabel
  isUnread(): boolean;
}
// src/app/whats-new.ts —— 只读判定，不写 store
export type StartupWhatsNewDecision =
  | { action: 'open'; consumePending: boolean }
  | { action: 'dot' }
  | { action: 'none'; clearPending: boolean };
export function decideStartupWhatsNew(opts: ResolveWhatsNewOptions): Promise<StartupWhatsNewDecision>;
```

**不变式**
- **唯一生命周期 owner**：pending 判定后的消费、未读态、modal 实例与懒加载、按钮路由与改语言重画都在
  `AboutWhatsNewController`；`main.ts` 只装配 presenter（i18n 文案 + `is-unread` class）与动态 import
  loader。`whats-new.ts` 只留只读判定 `decideStartupWhatsNew` 与 SW 写入 `recordInstallEvent` /
  `clearPendingWhatsNew`。
- **优先级不变**：`?whatsnew=1` > 匹配当前版本且有发布说明的 pending > 选区导入红点；debug 预览
  **不消费**真实 pending，`#incoming=` 的 dot **保留** pending 等点击 / 下次启动；热修 / 版本不匹配的
  pending 静默清除。
- **成功后才消费**：先 `loadModal` → `modal.open`，成功后才清 pending；自动打开失败保留 pending 并点亮
  未读红点（点击可重试）；未读点击打开失败保留未读 / pending。loader 并发单飞、失败清在途 promise
  可重试；成功复用同一 modal 实例。
- **按钮与重画**：未读 → 更新日志 + 高亮当前版本，成功清未读 / pending；否则关于页。
  `refreshLocale` 总是重画按钮文案（未读态不丢），只在 modal 已打开时 `relabel`。
- **预算**：`page.js` 59,699 → **59,967 B gz（58.3 → 58.6KB，预算 59 未动，余约 0.4KB）**；
  `page.css` 11.6 / `worker.js` 66.3 / about-modal chunk 2.5KB 不变；whats-new 共享 chunk 随代码
  变为 `chunk-YEXPO2O4`（0.4KB gz），lazy total 157.2KB 不变。候选 03 记的「静态共享 chunk 不进入
  page.js 预算」口径未变。

**测试面（已落地）**：`tests/unit/app/about-whats-new.test.ts` **8 例**（真实 store fake + 注入
modal / presenter）：启动打开成功后消费、选区导入红点与点击、debug 不消费、热修清理、未读点击失败 /
重试、启动自动打开失败回退红点、loader 失败重试 / 并发单飞、关于页路由 / 实例复用 / 改语言重画；
`tests/unit/view/about-modal.test.ts` **3 例**（fake DOM）：打开关闭焦点 / inert、更新日志高亮、
切 Tab 懒加载与 relabel 重画。纯规则用例 **14 例**（+1）。`npm run check` 75 套 / **1639 条**全绿；
一次性 headless Chrome **22 项**全过（seed pending 自动打开、debug 不消费、`#incoming=` 红点→点击消费、
关于页与关闭焦点；0 console error / 0 exception，不入正式 smoke）。

**删除测试**：删掉 `AboutWhatsNewController` → pending 判定后的消费、未读态、modal 懒加载、按钮路由与
改语言重画重新散回 `main.ts` 的 `aboutModal` / `aboutUnread` / `syncAboutBtnLabel` / `openAboutModal`
与启动分支；失败时序与并发加载只能靠真实浏览器重验。

## 6.14 view · 发布说明目录（Release Catalog）

**位置**：`src/view/about/release-catalog.ts`（零 DOM）；公共词汇 / 唯一版本清单在
`src/shared/release-notes.ts`；双语正文仍在 `src/i18n/messages/{en,zh-CN}/releases.ts` 的懒加载 chunk。
领域名见 `CONTEXT.md`；ADR-0008 修订 2026-12-21；**已实现（2026-12-21）**。

```ts
// src/shared/release-notes.ts —— 零依赖
export const RELEASE_VERSIONS = ['0.2.0', '0.1.0'] as const;
export type ReleaseVersion = (typeof RELEASE_VERSIONS)[number];
export interface ReleaseText { date; summary; highlights }
export interface ReleaseEntry extends ReleaseText { version: ReleaseVersion }

// src/view/about/release-catalog.ts
export interface ReleaseCatalog {
  readonly currentVersion: string;                 // 装配时注入
  hasReleaseNotes(version: string): version is ReleaseVersion;
  loadReleases(locale: string): Promise<readonly ReleaseEntry[]>; // 动态 import + 按清单排序
}
export function createReleaseCatalog(currentVersion: string,
  options?: { loadReleases?: (locale: string) => Promise<readonly ReleaseEntry[]> }): ReleaseCatalog;
```

**不变式**
- **版本知识一处回答**：当前版本由 main 注入；`hasReleaseNotes` 只读唯一清单 `RELEASE_VERSIONS`；
  `loadReleases(locale)` 动态 import 该 locale 的 release 数据（未知 locale 回退英文），按清单顺序
  拼出带 `version` 的 `ReleaseEntry[]`。正文不进 `pack.ts` / 首屏，仍只在打开更新日志时加载。
- **版本清单不再三份手对**：en / zh 的 release 文件是 `Record<ReleaseVersion, ReleaseText>`
  （`as const satisfies`），不写 version 字段；只 `import type` 自 shared，无运行时依赖、也不再
  import view。新增版本 = `RELEASE_VERSIONS` 加一项 + 两个 locale 补 key，缺 key 编译失败。
- **当前版本**：`readCurrentVersion` 优先 `chrome.runtime.getManifest().version`，回落 build 注入的
  `.brand__tag`；都没有返回 `null`（删除过期的 `0.1.0` 回退），main 在装配时缺版本即抛错。
  `build.mjs` 断言 `package.json.version === manifest.version`；brand 只是 manifest 的显示值。
- **adapter / controller**：`AboutModalOptions` 收 `{ catalog }`，不再有 `version` 或
  `defaultLoadReleases`；`AboutWhatsNewController` 通过 `catalog` 取 `currentVersion` /
  `hasReleaseNotes`，`loadModal` 不带版本参数。`ReleaseCatalog` 不读 DOM / manifest / chrome。
- **预算**：`page.js` 59,967 → **60,113 B gz（58.6 → 58.7KB；预算 59 未动，余约 0.3KB）**；
  `page.css` 11.6 / `worker.js` 66.3 不变；about-modal 2.5KB、release 正文 chunk 1.1 / 0.8KB 仍
  懒加载，lazy total 157.2KB 不变。候选 03 记的「静态共享 chunk 不计入 page.js 预算」口径未变。

**测试面（已落地）**：`tests/unit/view/release-catalog.test.ts` **4 例**：装配注入的 currentVersion /
可用版本；默认 loader 的 en / zh 与版本顺序（未知 locale 回退英文）；注入测试 loader；manifest /
package 同版本 + page.html 仍留构建占位符。`tests/unit/view/about-whats-new.test.ts` 改为 Record key
一致性 + `readCurrentVersion` 的 null 断言；about-modal / controller 单测改注入 catalog。
`npm run check` 76 套 / **1643 条**全绿；一次性 headless Chrome **15 项**全过（版本标签来自注入版本、
打开 About 前不加载 about-modal / releases chunk、切更新日志后才拉当前 locale 的 release chunk、
zh / en 均按 0.2.0, 0.1.0 顺序；0 console error / 0 exception，不入正式 smoke）；
候选 04 的 22 项验收复跑仍全过。

**删除测试**：删掉 `ReleaseCatalog` / 共享版本清单 → 版本可用性、currentVersion 注入、locale 懒加载
与发布说明数据又分成 `release-versions`、about-modal 的 default loader、main 的版本读取与 en / zh
三份列表；i18n 的类型方向重新指向 view，新增版本要四处对清单。

## 7. 删除测试汇总

- **S1 Worker 边界**：删掉 → 复杂度平移到每个 view + Worker 生命周期，`core` 只能靠真浏览器测。
- **S2 行窗口源**：删掉 → seq/合并/锚点/版本校验进入 DOM 层，滚动空白与错行只能浏览器测。
- **S3 行渲染器**：删掉 → 行复用与命中/选中态散在 `TreeView`，canvas 替换要重写整棵树。
- **S4 主题/token**：删掉 → 颜色/尺寸硬编码进组件，双主题与 Canvas 调色脱节。
- **S5 持久化/编辑器**：删掉 → 存储与编辑器直接耦合进组件，降级路径不可测。
- **app · 表达式工作区**：删掉 → 表达式会话规则散回 `main.ts`，两条进入路径各写一半，文档会话出现第二份副本。
- **app · 选区导入**：删掉 → 右键入口消失；或退回「SW 直连文档 / 页面读全局变量」，一次性 token 与刷新去重只能靠真机手测。
- **app · 新手首访会话**：删掉 → 欢迎条、样本身份、复用/上限与导览中断重新散回 `main.ts` 的多个转换与入口；
  在途纪律无从单测。
- **app · 标签转换**：删掉 → 切 / 关 / 替换 / 回空态重新各手写一份清理与恢复清单，新能力要回头补四处 hook。
- **view · 弹层生命周期**：删掉 → 两个居中 dialog 的 Esc / 遮罩 / 焦点 / inert 各自重写，叠层仲裁没有 owner。
- **app · 关于 / 更新说明会话**：删掉 → 启动消费、未读、modal 懒加载、按钮路由与改语言重画重新散回 main。
- **view · 发布说明目录**：删掉 → 版本清单 / locale 懒加载 / 当前版本注入 / i18n 类型方向重新散开。

## 8. 「逻辑不动调渲染」承诺边界

| 想改 | 可调？ | 改它要动哪一层 |
|---|---|---|
| 主题、语法色、命中色、圆角、动效 | ✅ | 只改 `tokens.css` |
| 行高 22–26 | ✅ | CSS + `RowMetrics`（S2 重取窗口） |
| 缩进 12/16、字体/字号、类型列 88、面板/地图尺寸、树阅读宽度（max 1280 居中） | ✅ | CSS/token；容器变化自动触发 `RowMetrics` |
| 单行 DOM 结构 / 渲染器实现（DOM→canvas） | ✅（新 adapter） | `view`（S3）；`viewmodel`/`core` 不动 |
| 存储后端（chrome.storage→memory）/ 编辑器（CM6→textarea） | ✅ | `app`（S5） |
| **可变行高 / 行内换行** | ❌ | 要改协议 `window(start,count)`+`RowModel`+滚动映射+overscan → `core`+`protocol`+`viewmodel` |
| **行模型（flatten 替代 Fenwick）** | ❌ | `core`（`RowModel` + `Row` 形状） |
| **协议形状（命令/回包字段）** | ❌ | `protocol`+`core`+`viewmodel` 同时改 |
| **消息时序（单飞/seq 语义）** | ❌（参数可调，语义不可换） | `viewmodel`（S2） |
| **文档常驻位置（A 换 B 整树）** | ❌ | `app`+`core`+`protocol`+`viewmodel` |

一句话：**「调渲染」= 改 CSS / 换 S3 adapter / 改单行结构**；可变行高、行模型、协议形状都不是调渲染，是改架构。

## 9. 错误模式归属层

| 错误码 | 产生层 | 传播 | 消费与展示 |
|---|---|---|---|
| `STALE_ROW` | `viewmodel`（S2） | 内部丢弃，不冒泡 | 保留上一帧快照、`stale=true`；不弹错 |
| `STALE_ROOT` | `core` 回包 | reply error | `viewmodel` 触发 `invalidate` 重取；用户无感 |
| `STALE_DOC` | `core`（`docRevision` 不匹配） | reply error | 表达式 stale banner「文档已修改，请重新执行」；搜索命中清空 |
| `TOO_LARGE` | `core`（`getNodeJson` >5MB / 文档上限） | reply error | 编辑器只读 +「请选择更小的子树」 |
| `TOO_MANY_ROWS` | `core`（`toggle` 触及 1,000,000 行软预算） | reply error（携带 `totalRows`） | `view` 拒绝展开 + 护栏提示「仅展开前 10 万项 / 先在表达式里过滤」 |
| `PARSE` | `core`（`load`/`replaceNode` 的 parse） | reply error（line/column/message） | 编辑器错误行 + Apply 禁用；`load` 时提示无法解析 |
| `TIMEOUT` / `WORKER_CRASH` | `app`（S1 `CoreTransport`/`onerror`） | 单请求 reject / 全部 pending reject | 超时：`window`/`getTrail` → S2 降级 stale，其余 toast；崩溃：重建 worker 并提示「查看器已恢复，请重新导入」 |
| `CANCELLED` | `core`/`app`（被新 `load` 抢占；`fidelity` 扫描中根被替换/关闭） | reply error | load 按 `loadId`、fidelity 按 `fidelitySeq`+rootId 静默丢弃，无 UI |
| `BAD_PATTERN` | `core`（`search` 的正则模式：语法错 / 超 `SEARCH_PATTERN_MAX` / 灾难性回溯筛查，ADR-0014） | reply error（`message` 已是面向用户的中文） | 搜索面板**内联错误行**（`role=alert` + 输入框 `aria-invalid`）+ 结果/树高亮清空；**不弹 toast**、不算「无命中」 |

原则：**错误在离真相最近的一层产生、在离用户最近的一层展示**——`core` 只说哪条规则不满足，`viewmodel` 决定丢弃还是降级，`view` 决定文案与可操作项；`window`/`getTrail` 超时降级为 stale 等下一次滚动，其余重试一律由用户显式触发（重搜/重跑/重新导入）。
