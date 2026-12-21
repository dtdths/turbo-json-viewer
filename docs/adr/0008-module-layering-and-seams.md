# ADR-0008：分层与 seam —— core / viewmodel / view + 行渲染适配器

- 状态：Accepted
- 日期：2026-10-28
- 依据：`docs/architecture/README.md`（蓝图）、`seams.md`（接口草案）、`build-and-test.md`（工程/测试）；ADR-0001/0002/0005
- 相关票：#13（模块架构/seam）、#7（IR/Worker 管线）、#5（P-1 渲染基线）

## 背景

#13 要求给出「渲染/逻辑分离」的模块架构：核心层（IR、解析/搜索/求值、Worker 协议）→ 视图模型（展开/过滤/选区）→ 视图（树/表达式/原始文本），并明确**渲染深度调优口**、仓库布局与测试策略。前置票 #5（渲染基线）与 #7（IR spec）已完成，技术栈在 ADR-0005 定稿（原生 TS、esbuild、CM6 仅输入框、DOM 行池 + textContent）。

剩余的设计问题不是「用什么」，而是**边界画在哪**：

1. 主线程与 Worker 之间，除了消息协议，还需不需要一层门面？
2. 行窗口状态机（单飞/合并/seq/版本/预取/锚点）放 core、viewmodel 还是 view？
3. 「换渲染器 / 调主题 / 改行高」的承诺边界到哪里为止？
4. 逻辑层如何在没有 DOM、没有 Worker 的情况下被单测？

## 决策

### 1. 四层 + 一个共享协议层，依赖单向

`app → view → viewmodel → protocol ← core`，另有零依赖的 `shared`。`view` 不 import `core`；`core` 不 import DOM/viewmodel；`protocol` 不 import 任何层；`app` 是唯一装配点。落地时用 import 边界规则（eslint `no-restricted-imports` 或 dependency-cruiser）在 CI 强制。

### 2. Worker seam = `CoreApi` 门面 + `CoreTransport`，协议是判别联合

- `CoreApi`：领域方法门面（load/window/toggle/replaceNode/getNodeJson/getTrail/search/cancelSearch/eval/copy/undo/redo/reset/profile/cancelLoad），是**调用方与测试共同面对的 interface**。
- `CoreTransport`：`request<C extends Command>(cmd): Promise<ReplyOf<C>>` + `on(event)` + `close()`，是**线上唯一的跨线程 surface**。
- 适配器：`WorkerTransport`（MessageChannel，v1）、`InProcessCore`（`src/app/transport/in-process-core.ts`，直接调 `DocService.dispatch`）、`FakeWorker`（`tests/contract/fake-worker.ts`，跑真实 `DocService` 的假 worker，可 `hold` 复现超时/崩溃/关闭）。
- 契约测试已落地（2026-11-09）：`tests/contract/core-transport.cases.ts` 是**唯一一份**共享用例，分别打在 in-process 与 `createWorkerCore(FakeWorker)` 上，保证「线上一套、测试一套」不漂移。

### 3. 行窗口状态机放 viewmodel，不放 view、不放 core

`core` 只回答「第 start 行起 count 行是什么、当前版本号多少」；单飞/合并/`seq` 丢弃/`rowVersion` 校验/overscan 8/方向预取/滚动锚点换算属于**主线程视图状态**，由 `RowWindowSource` 承担（2026-11-09 修订：该职责收口为一个 `WindowMachine` module，`RowWindowSource` / `RawWindowSource` 退化为 adapter，见文末「修订（2026-11-09）」）。视图只消费 `WindowSnapshot { rows, totalRows, start, version, stale }`，不知道请求时序的存在。这样滚动策略可以独立单测，且换渲染器时协议不变。

### 4. 行渲染 = `RowRenderer` 适配器 + 固定行高契约

- `TreeView` 管容器（行池、滚动、选中、命中、a11y、锚定）；`RowRenderer` 管单行 DOM（`create/update/setSelected/destroy`；命中态走 `RowContext.hit`，2026-11-09 删掉从未调用的 `setHit`）。v1 适配器 = DOM 行节点池 + `textContent`（ADR-0005 实测：1000 帧 31.2ms）。
- **固定行高是不可调契约**：滚动映射 `contentPx = totalRows × rowH` 与行窗口坐标都建立在它上面（ADR-0001）。可调的是行高**取值**（22–26px），不是「可变行高」。
- 主题/字体/行高/缩进/类型列/面板宽度/地图尺寸一律走 CSS 变量（`tokens.css` + `--row-h` 等）；唯一进入逻辑层的视觉参数是 `RowMetrics { rowHeight, viewportRows }`。
- 结论：**换渲染器（DOM→canvas）只写一个 `RowRenderer` 适配器；调视觉只改 CSS；两者都不动行模型、状态机与协议。** 可变行高/换行明确排除（需改 ADR-0001 的行模型与滚动映射，属架构变更）。

### 5. 持久化与编辑器各自成 seam

- `ViewStateStore`（`get/set/remove`）：chrome.storage.local 适配器 + memory fake。只存视图状态、主题、面板开合、最近文件名/大小；**文档内容永不落盘**（红线）。
- `CodeEditor`（`setValue/getValue/focus/onChange/setDiagnostics/destroy`）：CM6 适配器 + textarea 兜底。CM6 走动态 `import()` 懒加载，不进首屏预算（ADR-0005 体积：最小集 99.4KB gz）。

### 6. 工程与测试按层落地

esbuild 三入口（page/worker/sw）+ code splitting；vitest 单测覆盖 core/viewmodel/protocol/shared；`CoreTransport` 契约测试双适配器跑同一套；真机 harness（`prototype/p1`）负责 DOM/长任务/滚动/DPR 与性能基准；`prototype/visual/shots/c-*.png` 作为视觉基线。

## 后果

- **正面**：核心逻辑可脱离 DOM/Worker 单测；滚动状态机与渲染器可独立替换；「调渲染」的成本被压到 CSS 与单行渲染函数；协议集中在一处，版本语义可校验。
- **代价**：多一层 `CoreApi` 门面与传输适配器（约 200–300 行胶水）；必须用契约测试防止「InProcess 过了、Worker 挂了」；每加一条协议要同时改 `protocol`、`core`、`viewmodel` 三处（这是有意的摩擦，防止视图层绕过状态机）。
- **约束仍在**：固定行高、文档常驻 Worker、主线程零文档、源文本解析后释放（ADR-0001/0003）不因分层改变。
- **新增守则**：import 边界进 CI；`protocol` 变更需同时更新契约测试；`RowMetrics` 是唯一允许进入逻辑层的视觉参数，发现第二个就说明 seam 画错了。

## 被否决的替代

| 方案 | 否决理由 |
|---|---|
| 视图层直接 `postMessage`（无门面/无传输适配器） | 协议散落在 UI 事件里；无法单测、无法换传输；版本/取消语义会被复制到每个调用点 |
| 行窗口状态机放 `view`（跟着滚动事件走） | 无法脱离 DOM 单测；换渲染器即重写状态机 |
| 行窗口状态机放 `core`（Worker 内做单飞/预取） | 预取与锚点依赖主线程滚动意图；Worker 无法感知合成器时序 |
| 单一 monolith 包，不分层 | 依赖方向不可校验；渲染调优会牵动行模型 |
| 引入框架/虚拟滚动库替代自研行池 | ADR-0005 已否决：几十个行节点 + textContent 已 0.03–0.09ms/帧，框架 diff 无收益且增加体积 |
| 把 CM6 打进首屏 | 首屏预算从 ~45KB 涨到 ~190KB gz，与「极速首帧」定位冲突 |
| 用 Service Worker 承载文档状态 | SW 可被浏览器随时终止；文档必须在页面创建的 module worker 内（生命周期与页面一致） |
| 可变行高（用换行解决长值） | 破坏 `totalRows × rowH` 滚动映射与行窗口坐标（ADR-0001）；长值改在「选中节点」面板换行展示（C 定稿） |

## 修订（2026-11-09）：S2 收口为一台窗口状态机 + 两个 adapter

> 决策来源：`improve-codebase-architecture` 走查（2026-11-09，候选 1）+ `grilling` 拍板（Q1–Q11）。
> 术语见 `CONTEXT.md`「窗口状态机（Window Machine）」。

1. **一台深 module**：`WindowMachine<P>` 收口 S2 的窗口规则——几何（overscan、方向预取、单屏上限，per-adapter 配置）、单飞 + 合并、`epoch`、`seq` 丢弃、stale 帧、空窗口帧、滚动锚点、过期重试上限。`RowWindowSource` / `RawWindowSource` 保留现有类与 interface、内部组合它；调用方（`app` / `view`）不改。
2. **两个 adapter**：adapter 只供四个能力——`fetchWindow(target, ctx)` 发请求、`validate(reply, sent)` 判迟到/错根、`toSnapshot(reply)` 拼不可变快照、`emptySnapshot()` 给空窗口帧。差异用配置与映射表达，不是第二份状态机：row 开方向预取与 3 屏上限、有 `rowVersion` 校验与锚点；raw 全关、无 `rowVersion`，`open()` 的异步两拍 + `ready` 门与 `alignTruncated` 留在 raw adapter。
3. **统一过期策略（本修订唯一行为变更）**：`STALE_ROW` / `STALE_ROOT` / `STALE_DOC` 一律当作迟到竞争 → 自动重取，**上限 3 次**，成功后清零、换根/换 `epoch` 时重置；超限或普通错误 → 保留上一帧 + `stale: true` + `lastError`，不自动重试；`CANCELLED` / `CLOSED` 不标 stale。row 从「`STALE_DOC` 永久 stale」改为「3 次后 stale」。
4. **空窗口帧**：目标 `totalRows` / `totalLines = 0` 时统一为「当前帧是 stale 或带 payload → 发空且非 stale 的帧」，消除两处隐式差异。
5. **契约测试替两套**：一份共享用例打在 adapter interface 上、对 `RowWindowSource` / `RawWindowSource` 各跑一遍；旧的两套重复 describe（单飞 + 合并 / 过期回包 / 失败降级 / metrics）删除，adapter 专有行为（raw `open` / `ready` / `alignTruncated`；row 预取配置 / 锚点 / 闪帧回归）留在各自测试。
6. **范围**：只收 row + raw。`OutlineState`（按容器分页的缓存与单飞）与 `SearchState`（无几何 / 滚动）状态形状不同，不并入；它们与 S2 只共享词汇。
7. **被否决**：只抽共享策略函数、保留两个 class（interface 不变，重复只是搬家）；合并成一个 class + `mode` 分支（两套快照挤进一个 interface）；把 raw 也统一成 row 的几何 / 锚点（行为变化、无收益）。

## 修订（2026-11-09）：app 的回包落地收成一个文档会话 + 单一执行器

> 决策来源：`improve-codebase-architecture` 走查（2026-11-09，候选 2）+ `grilling` 拍板（Q1–Q5）。
> 术语见 `CONTEXT.md`「回包落地（Reply Landing）」。

1. **一个新 module**：`src/app/doc-session.ts`（纯 TS、零 DOM）持有四个会话字段 `rootId` / `docRevision` /
   `rowVersion` / `totalRows`（唯一真相源），`land(reply, intent, ctx)` 更新它们并返回纯数据 `LandingPlan`。
   §1「app 是唯一装配点」不变——本修订只是把 app 内 6 个浅回包站点收成一个深 module + 一个执行器。
2. **意图只有 6 种**：`document`（load）、`toggle`、`subtree`、`expandAll`、`edit`（replaceNode / undo / redo /
   reset）、`jump`（expandTo）。handler 只回答「哪种落地」；重推命中、回顶、居中、锚点换算、大纲刷新、
   搜索 stale、选中与闪改全部由意图决定（矩阵与旧实现逐条一致）。
3. **纯 plan + 单一执行器**：`land()` 不做副作用；`main.ts` 的 `applyLanding(plan)` 是唯一副作用点
   （`setRoot` / 回顶 / 居中 / `restoreAnchor` / `requestWindow` / 重推命中 / 大纲刷新 / 搜索 stale / 选中 /
   闪改 / 状态栏）。否决「注入 8 个回调端口」：接口浅、测试要 mock 一片。
4. **字段归属**：只搬四个版本 / 根字段；`meta` / 选中 / 编辑目标 / 滚动锚点留在 app——锚点作为 `ctx.anchor`
   传入，plan 回算好的目标 px（`shift-anchor`）。
5. **no-op 检测统一**：`plan.changed`（`rowVersion` 是否真的推进）取代 toggleSubtree / expandAll 两处手抄的
   `rowVersionBefore`；toast 文案不变。
6. **onLoaded 边界**：换文档只把「换版本 → `setRoot` → 回顶 → `requestWindow` → 清选中 → 状态栏」交给
   landing；文档切换专属步骤（编辑态清空 / 保真重扫 / 原文索引丢弃 / 搜索重置 / 大纲开根 / 面板与焦点 /
   恢复视图模式）留在 handler——那是导入管线，不是回包落地。
7. **测试面**：`tests/unit/app/doc-session.test.ts`（6 意图矩阵 + no-op + 锚点换算 + 居中 + snapshot 副本），
   会话可脱 DOM 测；`main.ts` 只剩一个执行器，不再是 6 份手抄仪式。
8. **被否决**：(a) 放 `viewmodel/`（它是 app 编排与装配契约，不是 core→view 的派生状态）；(b) 继续留在
   `main.ts` 私有（不可测，等于没抽）；(c) 把 `onLoaded` 整段搬进 module（导入管线是另一件事）。
9. **净行为**：用户可见行为不变；唯一内部差异是 load 的回顶改走 `setRoot({ scrollTopPx: 0 })`（与
   expandAll 同款，少一次在途请求），由 13 套冒烟验收。

## 修订（2026-11-09）：测试钩子从 main.ts 移出为 dev-hook 模块

> 决策来源：`improve-codebase-architecture` 走查（2026-11-09，候选 3）+ `grilling` 拍板（Q1–Q5）。
> §6「工程与测试按层落地」不变——DOM / 长任务 / 滚动 / 布局仍归真机冒烟；本修订只移走 main.ts 里的测试 adapter。

1. **一个新 module**：`src/app/dev-hook.ts` 导出 `createDevHook(deps): DevHook`（纯工厂，import 期零副作用）
   + `installDevHook(deps)`；`main.ts` 尾部只剩装配表 `buildDevHookDeps()` 与
   `if (!isExtension) installDevHook(...)`。`main.ts` 2321 → 1979 行，hook 从「第二套 app」变成
   「转发 + 组装快照」。
2. **依赖形态**：结构化句柄分组（`session` / `core` / `tree` / `search` / `outline` / `edit` / `raw` /
   `settings` / `ui` + `entries` 真实入口）；`meta` / `editingPath` / `selected` / `exportLastAction` 这类
   app 可变状态用 getter/setter 暴露，避免第二真相源。否决「逐个注入 ~58 个散回调」：接口更浅、
   测试要 mock 一片。
3. **状态归属**：hook 不再从**全局 DOM 反推模块真值**——`TreeView` 自报 `currentRowRendered()` /
   `typeColumnVisible()` / `spacerHeight()`；`SearchPanel.state()` 报渲染数 / 滚动几何 / 计数与页脚文本；
   `RawView` 报 `renderedLines()` / `flashedLine()`；大纲面板开合问 `settings.uiState().panel`。
   保留真正的视觉/布局探针（`getComputedStyle` 的 `--row-h` / 行高 / `--row-indent`）在装配表里——
   那是浏览器 harness 的分工。
4. **API 兼容（硬约束）**：58 个成员名 / 参数 / 返回形状逐字保持；`DevHook` interface 把成员表钉进类型；
   13 套冒烟脚本零改动；安装条件仍 `!isExtension`（`smoke-extension` 断言 `window.__tjv` 不存在）。
   动态探测点已核对：`smoke-search` 的 required 函数清单、`smoke-fidelity` 的 hooks/missingHooks、
   `smoke-copy` 的 `ctxOpen` typeof 检查。
5. **测试面**：`tests/unit/app/dev-hook.test.ts`（node env、fake deps）：成员表逐字（`Object.keys`）、
   `state()` / `searchPanel()` / `repairState()` / `fidelityState()` / `settingsState()` 快照、
   `copyResolve` / `exportDocText` 错误路径、纯转发；不引入 jsdom（DOM/布局仍由冒烟兜底）。
   钩子从「不可测」变成「构造时注入依赖即可在 node 里测」。
6. **被否决**：(a) 按功能拆 5 个文件（过度，成员之间共享快照语境）；(b) 继续留在 `main.ts`（现状 =
   第二套 app）；(c) 给 hook 注入 58 个散回调（见 2）。
7. **净行为**：用户可见行为不变；唯一内部变化是 3 处「纯 DOM 反推」改为模块自报（值逐字一致，由 13 套
   冒烟验收）。体积：`page.js` 31.9 → **33.0KB gz**（+1.1：hook 工厂与依赖表；预算 45 未动）。
   **已知可优化**：hook 仍静态打进生产 `page.js`（运行时 `isExtension` 守卫），后续可用动态 import
   拆成仅 HTTP harness 加载的 chunk。

## 修订（2026-11-19）：导入入口层收成一个状态机 + 一个 adapter

> 决策来源：`improve-codebase-architecture` 走查（2026-11-19，候选 1）+ `grilling` 拍板（Q1–Q12）。
> §1「app 是唯一装配点」不变——本修订把 app 内的入口层从「16 个共享 DOM 常量的函数」收成一个
> 纯状态机 + 一个 adapter，外部输入路由（paste / 拖放 / 文件选择 / 快捷键）仍留在 app。

1. **一个纯状态机**：`src/app/import/layer-state.ts`——四形态（initial / replace / new-tab / pending）、
   落点解析（设置默认 / 显式覆盖 / 默认新标签满 8 自动降为替换 / 显式新标签满 8 拒绝）、替换前的
   「丢弃临时修改」确认、pending 两个落点、busy / error 生命周期、`close()` → `settle()` 两个时点。
   零 DOM、零 i18n：输出 `LayerView`（文案是 key）+ `OpenResult` / `ChooseResult`。
2. **副作用出栈为意图**：满 8 的显式拒绝、替换前的确认都作为结果返回，由 app 执行
   （`showToast` / `window.confirm`）；状态机自己不调外部动作——这是它能被 node 单测的前提。
3. **一个 DOM adapter**：`src/app/import/layer.ts`——把 `LayerView` 写成 DOM（文案 key → 当前语言、
   可见性、禁用态、aria、待确认条目）、管 110ms 出场（`.is-leaving` + `inert` + 计时器 /
   `animationend` 兜底）与焦点（打开进卡片 / pending 进非破坏性按钮 / 关闭归还工具栏），
   并接线层内交互（关闭 / 遮罩点击 / 落点 radio / pending 两按钮）。外部输入路由不搬：它们还要管
   「初始空态直接导入」「标签条空白 = 新标签」这些不属于层的事。
4. **待确认载荷归状态机**：`File` / 粘贴文本是「待确认的导入」这个概念的一部分；留在 app 的会话态里
   会造出第二个「哪份 pending」真相源（与 §3「一个概念一个 module」冲突）。
5. **依赖形态**：adapter 的 deps 分三组——`dom`（元素引用）/ `env`（`t` / `formatBytes` /
   `formatError` / 打开时的环境快照 `context()`）/ `actions`（`onImport` / `confirmDiscard` /
   `onLimitDenied` / `onBeforeClose`）。否决「adapter 自己 `document.getElementById`」：
   违背 §2「accept dependencies, don't create them」，也让 iframe / 测试复用变脆。
6. **兼容（硬约束）**：`#empty` 的 id / class / `data-mode` / `aria-*` 一个不改；17 套冒烟断言零改动；
   `dev-hook` 的 `layer` 快照 5 个字段名与取值逐字不变（改读 `hookState()`）；出场 110ms 时序不变。
7. **测试面**：`tests/unit/app/import-layer-state.test.ts` 29 例（node env）——落点矩阵、满 8 降级与拒绝、
   丢弃确认、pending 两落点、busy 清载荷、关闭与收尾时点。DOM 形状 / 动效 / 焦点仍归真机冒烟。
   入口层的策略改动第一次不再只靠 17 套 HTTP 冒烟兜底。
8. **代价与预算**：`main.ts` 4197 → 3914 行；单测 1385 → 1414。**`page.js` 53.8 → 55.0KB gz（+1.2：
   状态机 seam +0.8、adapter 拆分 +0.4），预算 54 → 56，经用户 2026-11-19 拍板。**
   被否决的更便宜方案：只抽纯策略（`resolveTarget`）——60 行、省 1KB，但 7 个入口的规则仍散在 main.ts，
   且 DOM 与策略继续同函数（深度是假的）。
9. **已知可优化（未做）**：`app/dev-hook.ts` 仍静态打进生产 `page.js`（12.5KB raw，运行时
   `isExtension` 守卫）。改成动态 import 可回收数 KB，但它会落进**懒加载**预算（145.9 / 146，余 0.1），
   需要同时处理两个预算口径；本修订只记录，不并入。

## 修订（2026-11-19）：根级派生状态收成一个 module + 根死亡统一释放

> 决策来源：`improve-codebase-architecture` 走查（2026-11-19，候选 3）+ `grilling` 拍板（Q1–Q9）。
> §3「一个概念一个 module」与 §1 的分层不变——本修订把 core 内五种「由根派生」的数据收进一个
> module，并把「根死亡要清什么」从两处手工清单收成一条回调链。

1. **一个 module**：`src/core/root-derived.ts` 的 `RootDerived`。五种数据——保真报告、path↔offset
   索引、单路径偏移、节点数、文档概要——原来各写一套「查 → 校验 → 算 → 存」，并存三种失效方言。
   现在失效键由 `DERIVED_SLOTS` 一张表声明：`identity`（WeakMap 跟随根对象，文档替换 / 根被淘汰
   自动回收：源文本类）与 `docRevision`（版本推进即失效、必须显式释放：值图类）。
2. **接口 6 个方法**：`get`（miss 算一次）/ `peek`（异步派生先查、`await` 后 `set`；对 docRevision
   槽同时做版本判定）/ `set`（一次采样喂两个槽——`profile` 回填 `nodeCount`）/ `getAt`（子键槽 +
   per-root LRU：命中挪队尾、超容量淘汰、`null` 也算命中）/ `release(rootId)` / `clear()`。
   新增一种派生数据 = `DERIVED_SLOTS` 加一行 + 调用点用槽名，接口不动。
3. **根死亡只有一个 owner**：`RootStore` 增 `onRelease(rootId)` 选项，`close` / LRU 淘汰 / `clear`
   三处根死亡都回调，同一根只触发一次；`DocService.releaseRootState`（派生缓存 / 编辑历史 /
   搜索抢占 seq）成为唯一调用方。`closeRoot` 不再显式释放。
4. **顺带修一个真漏洞**：表达式根被 LRU 淘汰时原来只 `emit(stale)`，不释放旁路状态——被淘汰的
   表达式根若曾跑过搜索，`latestSearchSeq` 条目会残留到服务关闭。现在淘汰也走 `onRelease`。
5. **不搬的东西**：`histories`（可变 undo 栈）与 `latestSearchSeq`（单调 seq）不是派生数据，
   留在 `DocService`，但和 `RootDerived` 一起由 `releaseRootState` 这一处释放——模块名因此不必
   扩张成「什么都装的根附属状态」。
6. **被否决**：(a) 每槽一个方法（`fidelityOf` / `nodeCountOf` …）——接口从 6 涨到 10，新增缓存
   要改接口；(b) `map(root, slot)` 返回受容量约束的 Map——把 LRU 纪律又交回调用点；
   (c) 只抽失效纪律、缓存本体留在 DocService——「查→算→存」的 5 份样板正是重复来源；
   (d) 让 `RootStore` 直接持有 `RootDerived`——容器只该认 `Root`，用回调保持解耦。
7. **测试面**：`tests/unit/core/root-derived.test.ts` 13 例（identity / docRevision 失效矩阵、
   `peek` 版本判定、`set` 落值、子键 LRU 与 `null` 命中、换根对象重算、纪律表）；
   `root-store` +4（`onRelease`：close 幂等 / LRU 淘汰 / clear 逐个 / 未注册时不变）；
   `doc-service` +1（表达式根被 LRU 淘汰后 `latestSearchSeq` 不残留）。旧的白盒用例
   （直读 `profileCache`）改为断言 `release` 被触发。单测 1414 → 1432。
8. **代价**：`worker.js` 65.9 → **66.2KB gz**（+0.3；worker 自 ADR-0020 起无硬预算、只记录）；
   `page.js` / 懒加载 / 语言包不受影响（core 只进 worker）。

## 修订（2026-11-19）：每标签视图态收成 `TabViewData` + 一个搬运模块

> 决策来源：`improve-codebase-architecture` 走查（2026-11-19，候选 2）+ `grilling` 两轮拍板（Q1–Q10），
> 实现票 **#58**。§1「app 是唯一装配点」、§2「accept dependencies, don't create them」、
> §3「一个概念一个 module」不变——本修订把「每标签视图态」从**四份表示**收成「一份存档 + 一份活动镜像」，
> 并把两者之间的搬运收成**一张表**。

1. **问题**：同一份 per-tab 状态有四种表示——`TabExtras`（7 字段，`main.ts` 里的第二张 `Map`）、
   模块级镜像 `let`（51 个）、`WorkspaceState.TabState`（10 字段）、`DocSession.SessionState`（活动会话
   镜像）。三张手写清单（`saveActiveSession` / `bindTab` / `restoreActiveTabView`）各抄一遍字段名，
   `resetTabStateForNewDoc` 再清一遍，`applyRootVersions` 把同一版本扇给 5 类持有者。**加一个 per-tab
   字段最少要改 6 处**（类型 / 默认值 / let / save / bind / reset），渲染型 7 处，版本型或 hook 暴露型 8–10 处。
2. **存档只留一份**：`TabViewData`（`src/viewmodel/tab-view-data.ts`，**新建**）装 12 个字段（原 7 个
   extras + 本轮补的 5 个串味字段），住在 `WorkspaceState.TabState.view`——它**随标签一起生灭**：
   `add` 建默认、`replace` 换文档就地复位、`remove` 随标签丢弃。`tabExtras` 这张以 tabId 为键的
   第二张 `Map` 被删除。版本字段 / `selected` / `meta` **不进** `view`：它们本来就住在 `TabState` 顶层，
   存一份就够，`capture` 走 `workspace.update` 写。
3. **镜像留在 app**：51 个模块级 `let` 继续当活动标签的实时镜像，**读点零改动**（这是与「句柄式全量迁移」
   的关键取舍，见第 9 条）。镜像由 `app/tab-view-state.ts` 的 `TabViewState` 管理，**四个方法**：
   `capture()`（切走：镜像→存档）/ `restore(tab)`（切回：存档→镜像，顺带表达式视图瞬时复位）/
   `clear()`（回空态：没有标签可存档，但镜像必须复位）+ `syncVersions(roots)`。
   **换文档的存档复位不归它**：`WorkspaceState.replace` 就地写默认值，单一 owner（曾写过一个
   `reset(tab)` 薄包装，与 `replace` 重复，双轴审查时删掉）。
4. **一张 accessor 表**：`VIEW_FIELD_KEYS` + `TabViewAccessors`（`get`/`set` 闭包由 `main.ts` 注入，
   因为 `scrollTopPx` 要读 DOM）。`capture`/`restore`/`clear` 全循环这张表。加一个 per-tab 字段 =
   `TabViewData` 1 行 + `defaultTabViewData()` 1 行 + `VIEW_FIELD_KEYS` 1 行 + 表 1 行 + 镜像 `let` 1 行
   ——**4–5 处，但都在两个文件的相邻块里**（对照：改前是 6–7 处、散在 4 个函数 + 类型 + 默认值）。
   编译期守卫 `VIEW_FIELDS_ALL_CLASSIFIED: UnclassifiedViewField extends never ? true : false = true`：
   新增字段忘了归类时该类型不再是 `never`，这行就赋不过去 → **构建直接红**（实测：加一个探针字段，
   `tsc` 报 `Type 'true' is not assignable to type 'false'`）。这是本轮唯一「类型能替人守纪律」的地方。
5. **两个滚动位置没有镜像**：`scrollTopPx` / `rawScrollTopPx` 只存在于存档里，`restoreActiveTabView`
   从 `tab.view` 直读。给它们造镜像会多两个 `let` 且没有第二个读者；accessor 表里把它们归为
   `DirectReadViewField`，并由同一个守卫检查。
6. **版本扇出的归属**：活状态问 `DocSession`（`syncRootVersion`），存档问 `TabViewState.syncVersions`。
   `applyRootVersions` 从「一个循环喂 5 类持有者」缩成两处调用，与 §7 的「根死亡只有一个 owner」同构。
7. **顺带修 5 个串味**（行为变化，独立成一提交，可单独回滚）：`exprErrorState` / `exprStatusState`
   （切换后行内错误与状态行残留）、`searchPatternCore`（正则解析错误贴到新标签的 `SearchState`）、
   `fidelityIndex`（两标签都 ≥2 命中时 `1/N` 下标串）、`rawTreeAnchor`（关掉最后一个标签后空态仍能读到
   旧锚点——由 `clear()` 收口）、`exprLastText`（「重新执行」的回退文本）。前两者在
   `restoreActiveTabView` 里追加一次「先清后填」（面板是单实例，光恢复镜像不会重画那一行）。
   **`exprLastText` 只是部分修复**：文本本身按标签存档了，但表达式面板的**草稿文本**仍是单实例、
   切标签不清空，而 `rerun` 用的是 `panelText || exprLastText`——草稿非空时仍会跑上一个标签留在框里的
   文本。草稿文本归 `ExpressionPanel`（见「未做」），不在本修订范围，别把这条读成「rerun 已完全隔离」。
8. **被否决**：(a) **把 `let` 全删、读点改 `view.xxx`**（真·单份表示）——`session.` 104 处 + 读点数百处
   全要动，等于把一次可回滚的重构变成全文件迁移，「冒烟断言零改动」几乎不可能同时成立；
   (b) **新建第二张以 tabId 为键的 map**（`app/tab-view-state.ts` 自己存）——`TabState.docRevision` 与
   新 map 的存档值仍会分叉，等于把要消灭的第二份表示换个位置；(c) **双写过渡**（`view` 与 `tabExtras`
   同时维护再删旧）——双写期本身就是新的两份表示；(d) **只用一次性 plan（仿 `DocSession.land()`）**——
   不持有存档，解决不了四份表示；(e) **`let` 数强压到 ≤30**——与 (a) 同义，读点迁移换来的只是数字好看。
9. **兼容（硬约束）**：`h.state()` 仍取活动实时会话（`bindTab` 后更新）；`workspaceHookState()` 的
   `live ? session.docRevision : tab.docRevision` / `totalRows` 口径与 `TabHookState` 8 个字段名**逐字不变**；
   `exprViewActive` 仍让 `live=false`；**`smoke-workspace` 62/62 断言零改动**，17 套冒烟全绿。
   **本轮没有新增冒烟断言**：5 个修复的「存档语义」由 binder 单测覆盖（每类一条「A 有 / B 没有」矩阵），
   但 `restoreActiveTabView` 的面板重画与 `enterEmptyState` 的 `clear()` 调用属于 DOM 路径，
   要断言就得改 `smoke-workspace` 的阶段驱动（加一个锚点/错误状态的前置动作）；先记为测试缺口。
10. **测试面**：`tests/unit/app/tab-view-state.test.ts` **21 例**（node env，假 workspace + 假 accessor）：
    字段归类守卫、capture/restore 往返、滚动位置由注入读法决定、版本扇出、换文档复位、回空态全复位、
    以及 5 个串味字段各自「A 有 / B 没有」的矩阵。DOM 形状 / 焦点 / 动效仍归真机冒烟。
11. **代价**：单测 1432 → **1453**（+21）；`page.js` 54.9 → **55.3KB gz**（+0.5：存档类型与默认值 +0.1、
    访问器表与绑定器 +0.4；预算仍 56 未动）；懒加载 145.9 / 语言包 / `worker.js` 不变；`main.ts`
    3914 → **3850 行**（管道区净减，但 accessor 表 + ③ 的行内反馈重画又把数字抬回去——
   **比 Q9 定的 ≤3830 多 20 行**；验收口径以「加字段 4–5 处且相邻、漏了编译不过」为主，行数只是旁证）；
   `^let ` 仍 **51**。

## 修订（2026-11-19）：搜索结果与大纲共用 `view/virtual-list`；树与原文判定不值得合

> 决策来源：`improve-codebase-architecture` 走查（2026-11-19，候选 5）+ `grilling` 两轮（Q1–Q10），
> 实现票 **#61**。§3「一个概念一个 module」不变；本修订把**两份几乎逐行相同**的虚拟列表收成一份，
> 并**否决**了「四份都合」的原始设想——理由在下面第 5、6 条，都是逐行拆开后才看见的。

1. **问题**：`search-panel.ts`（915 行）与 `outline-panel.ts`（626 行）各自手写 scroller + spacer、
   槽位池的增删、越界槽位隐藏、复用时的清理纪律、ResizeObserver、`rendered` 计数；`ensurePool` /
   `hideSlotsFrom` / `drawWindow` 三对函数几乎逐行同构。唯一共用的只有 `shared/window.ts` 的 33 行窗口数学。
2. **一个模块**：`src/view/virtual-list.ts` 的 `VirtualList`——只收**纯几何 + 池化**（滚动容器、spacer、
   槽位池、隐藏、复用清理、RO、计数）。行内容、锚点、gutter、隐藏过滤、load more 一概不进。
3. **接口窄、DOM 归属清**：模块**只碰槽位的 `style.top` 与 `hidden`**；槽位元素由面板 `createSlot()`
   造，内容由 `paint(ctx)` 填，被淘汰时模块调 `clearSlot(el)`——**清理的时机**归模块、**清什么**归面板。
   冒烟读的是 class / 子节点 / `top` / `hidden` 这些形状，模块不该有意见。
4. **模块只认 `size`（个数）与 `paint(index)`**，`index → 数据` 的映射归面板，模块永不读数据数组。
   注：今天 `search-state` 的 `size` 恒等于 `hits.length`（过滤与隐藏已经体现在数组里），
   这条边界是为「显示条数 ≠ 数组长度」的将来留的，不是现状——初稿把它当成现状写过，已更正。
5. **树不接（否决）**：拆开后才看清——树**不在 view 里算窗口**，窗口来自 `WindowMachine`
   （`viewportRows + 1 + 2×overscan` + 预取 + 3 屏上限），与 `computeVirtualWindow` 不是同一个公式；
   树的槽位是 `RowRenderer`/`DomRowPool` 的句柄（`setTop`/`setVisible`），**已经有自己的 seam**（S3）。
   硬合要给模块加一层槽位适配器，而树恰恰是几何断言最密的地方（`smoke-settings` 的 `spacerHeight`、
   `smoke-expand` 的 `scrollHeight`、`smoke-order` 的内联 `top`）。
6. **原文接了一次又回退（实测负收益）**：原文的窗口同样由 viewmodel 给（`smoke-raw` 断言了那个 `+1`），
   池化只有约 90 行且形状不同（gutter / 行号 / locate chip / flash）。为它给模块加
   `windowMode: 'external'` + `renderWindow` 后：`raw-view.ts` 461 → **477 行**、`page.js` 55.8 → **56.0**
   （顶到预算）。已回退，模块回到只服务自算窗口的两个面板。
7. **被否决**：(a) 四份全合（第 5、6 条的实测）；(b) 让模块持 `items` 数组、`size` 从长度来
   （搜索的隐藏过滤要造平行数组，等于把视图语义搬进模块）；(c) 把 `reveal()` 这类「定位到第 N 条」收进模块
   （四者定位后的选中 / 展开 / 高亮语义各不相同）；(d) 把 dev hook 探针改成读模块实例
   （探针继续读 DOM，是「冒烟验真 DOM」的前提）。
8. **代价**：单测 1515 → **1532**（+17，`tests/unit/view/virtual-list.test.ts`，仓库自带的 fake-dom，
   **没有引 jsdom**——Q6 的「jsdom 单测」前提不成立）；`search-panel.ts` 915 → 893、`outline-panel.ts`
   626 → 607；**`page.js` 55.3 → 55.8KB gz（+0.5，余 0.2）**——这次重构**没有**省字节：
   ~150 行同构骨架被删掉，但 options / 回调分发 / 池管理搬进模块后净增；懒加载 145.9 / css 9.2 / 语言包不变。
   17 套冒烟断言零改动。
9. **口径修正**：走查报告说「四份 ensurePool/hideSlotsFrom 同构」只对 search + outline 成立；
   树与原文的「虚拟列表」其实早已分家（几何在 viewmodel、渲染在 `RowRenderer` / 自己的槽位形状）。

## 修订（2026-11-20）：表达式工作区收成一个 module（`app/expression-workspace`）

> 决策来源：`improve-codebase-architecture` 走查（2026-11-19，候选 6）+ `grilling` 两轮（Q1–Q5），
> 实现票 **#62**。§1「app 是唯一装配点」与 §3「一个概念一个 module」不变——本修订把散在 `main.ts`
> 里的**表达式会话规则**收进一个模块，并把「文档会话存档」从两处读点收成一处口径。

1. **问题**：表达式区约 380 行（结果视图态 / 在途闸门 / watchdog / stale / 补全 / 示例 / 原路径缓存 /
   LRU 恢复），`expr*` 符号在 `main.ts` 出现 **161 次**。其中两处是真的结构问题：
   (a) 表达式视图激活时 `session.*` 是 expr 根，「当前文档根 / 文档版本」由另一个模块级 `let`
   （`docSessionBeforeExpr`）回答——它就是文档会话的第二份副本；
   (b) **进入结果视图有两条路径**（`run()` 成功、`setPanel('expression')` 恢复 LRU），规则各写一半。
   走查报告说这是「两条绕过 session 的口径」，核对后更准确：不是新存储，是同一份存档的两个读点；
   报告说的「`backToDocTree` 对 doc-session 半写」也不成立——它是完整 `session.restore(saved)`，
   回顶 + 清选中是 ADR-0018 的既定语义（是否要恢复进入前的滚动/选中是另一个决定，本票不碰）。
2. **一个模块**：`src/app/expression-workspace.ts` 的 `ExpressionWorkspace`——持结果视图态、文档会话存档、
   `seq`/`running`、行内错误/状态行、原路径缓存；对外 `run` / `rerun` / `back` / `enterFromArchive` /
   `cancel` / `resetTransient` / `clear` / `syncVersions` / `syncLandedRoot` / `stale()` /
   `documentRootId()` / `documentRevision()` / `mirror` 等。零 DOM import。
3. **端口窄、装配归 app**：面板 / 结果条 / 会话 / 行窗口 / 树 / core / 视图动作（landing、选中、状态栏、
   定位开关、视图模式、面板切换、跳转）/ 预算 / watchdog 终止 / 重载 / toast / 错误 —— 全部注入。
   与 `app/import/layer.ts`（deps 分 dom/env/actions）同构；`main.ts` 只留端口装配与 dev hook 转发。
4. **文档口径唯一入口**：`documentRootId()` / `documentRevision()` 成为「表达式视图下文档是谁」的唯一实现
   （profile 采样、补全、eval 输入都走它）。**没有**改成 `DocSession.suspend/resume`：存档仍是一份，
   只是 owner 从 `main.ts` 换成了本模块；`DocSession` 继续只回答「当前显示根」。等出现第三种临时视图根
   再考虑把它下移。
5. **行为差异（三处，都是同一不变量的收口）**：
   (a) 结果视图**已激活**时 `setPanel('expression')` 现在是 **no-op**——此前会把文档会话存档覆盖成
   expr 会话，返回文档树时停在 expr 根（当时只有 dev hook 的 `expressionOpen()` 能踩到）；
   (b) 重进结果视图补 `syncLocateRaw()`——此前这条路径漏了，结果行的行尾「在原文中定位」仍显示；
   (c) 重进的 stale 用 `documentRevision()` 计算（与旧代码同值，口径统一，不再依赖调用时机）。
   冒烟 `smoke-expression` **61/61 断言零改动**。真机实测（headless Chrome，同一脚本跑新旧两版）：
   旧版「结果视图激活时再 `expressionOpen()` → back」停在 `expr:1`（`totalRows=3`），新版回到 `doc:1`
   （`totalRows=9`）；旧版「back 后从面板重进」结果行的行尾定位按钮仍可见（`hidden=false`），新版隐藏。
6. **被否决**：(a) **plan 式**（仿 `DocSession.land()`，每个方法返回计划、app 执行）——回顶/清选中/切视图
   又摊回 `main.ts` 的百行执行器，等于没搬；(b) **事件式订阅**——表达式视图只有一个消费者，订阅只增加时序；
   (c) **只收状态、把 watchdog/补全/示例留在 main**——它们在同一个「在途生命周期」上，切开会让「取消」与
   「停止等待」分家；(d) **`DocSession.suspend/resume`**（见第 4 条）；(e) **改回顶/清选中语义**——另一个决定。
7. **兼容（硬约束）**：dev hook 的 `expression` 命名空间（`view/active/stale/budget/statusState` +
   9 个入口）形状与语义逐字不变；`TabViewState` 的四个表达式字段仍经 accessor 表搬运（`mirror` 由本模块提供，
   存档仍归标签）；**17 套冒烟断言零改动**（`git diff -- scripts/` 为空）。
8. **代价**：`main.ts` 3850 → **3499 行**、`^let ` 51 → **42**；新增模块 653 行（含端口与注释）。
   单测 1532 → **1557**（+25：stale / 取消迟到回包 / running 闸门 / watchdog 假时钟 + 标记存储 / 幂等进入 /
   LRU 恢复 / 版本扇出 / 原路径 / 跳转 / 补全降级 / 示例）；DOM 形状 / 焦点仍归 `smoke-expression`。
9. **预算**：`page.js` 55.8 → **56.7KB gz（预算 56 → 57，用户 2026-11-20 拍板，余 0.3）**。
   **这次重构没有省字节**：+0.9 全部来自 class 边界、端口对象与 accessor 间接层（评审收口把新增的公开 getter 去掉后又回到 56.7），零新能力；
   `worker.js` 66.3 / `page.css` 9.2 / 语言包 6.4·7.2 / 懒加载 145.9 不变。
10. **已知偶发**：`smoke-export` 的 `menu:select-restores-focus` 在本机偶发红（本次三轮里两红一绿）；
    已用同一插桩在干净 `97f065c` worktree 复现（选完导出项后焦点落在 `body`、按钮可聚焦），
    **与本修改无关**，属既有环境级偶发。

## 修订（2026-12-21）：新手首访会话收成一个 app module（`onboarding-session`）

> 决策来源：`improve-codebase-architecture` 走查（2026-12-21，候选 01）+ `grilling` 三轮（Q1–Q13）。
> **已实现（2026-12-21）**；本修订固定 owner、seam 形态与验收边界，落地结果见第 11 条。
> §1「app 是唯一装配点」与 §3「一个概念一个 module」不变。

1. **问题**：`main.ts` 是最近 80 次提交里最高频的源码文件（29 次）；2026-12-14 的新手导览只新增了一个 feature，
   却在 `main.ts` 落下了约十个接线点——`sampleTabId`、`tour`、欢迎条可见性、`onboardingDone` 写入、示例加载与
   8 标签上限检查、切/关/替换标签时的中断、导入入口前的手工 `tour?.stop('abort')`、语言重画。规则与接线分居，
   且只有 view 的步骤/布局有单测；controller、复用与中断规则无 runtime 测试。
2. **一个 module**：`src/app/onboarding-session.ts` 的 `OnboardingSession`，领域名**新手首访会话（Onboarding Session）**
   （`CONTEXT.md`）。它独占欢迎条的显隐决策、`onboardingDone` 的写入、示例标签的身份/复用/重播/上限、导览 controller
   的启动/停止/被中断，以及示例 JSON 的选择与懒加载。新手导览的聚光灯 DOM 仍是 `view/onboarding/onboarding-tour`
   的 view adapter；欢迎条留在 `page.html`，其 DOM 读写与按钮转发是 `main.ts` 里的一层薄 presenter，不再另造 view module。
3. **seam 形态**：app 层**注入式 controller**，零 DOM import。用户动作走按领域语义命名的小命令；app 的导入入口与
   标签转换走生命周期信号。示例/导览的懒加载依赖、打开文档动作（适配现有 `importBuffer`）、切换面板/视图模式、
   焦点归还、设置查询与写入、欢迎条 presenter 全部由装配处注入；session 不接触 Worker、`WorkspaceState` 内部或 DOM。
   不暴露通用 `dispatch(event)`，也不把整块 `main` / `WorkspaceState` 当依赖传进去。
4. **示例标签身份**：由 session 私有持有（页面侧 tab id），**不写进 `WorkspaceState` / `TabState`，不持久化**。
   示例被用户改名或编辑后仍认这个标签；只有关闭它或用别的文档替换它时才清掉。示例以普通标签打开，仍走现有
   导入管线与「新标签」落点（不受设置 `importTarget` 影响）；8 标签上限拒绝仍沿用既有 toast。
5. **中断信号**：外部导入入口（粘贴 / 拖放 / 导入按钮 / ⌘O）、标签切换/关闭、示例标签被替换、回到空态，由 app
   向 session 发语义信号；session 决定取消导览、清示例身份或同步欢迎条。**不订阅 `WorkspaceState`**——订阅既看不到
   「导入层已打开但文档尚未变」，也会在将来抽 tab transition module 时形成第二套时序。session 自己发起的示例打开
   不算「用户导入中断」。
6. **在途与迟到**：示例打开同一时刻只允许一次在途；重复触发合并到同一次尝试。中断或标签变化使在途尝试失效，
   迟到结果不得再认领示例标签或启动导览。这个不变式由 controller 内部消化；调用方不持有 `seq`/版本号来防守。
7. **行为基线**：普通流程的用户可见行为与时机不变（Q3-A）；竞态语义按第 6 条收口（Q10-A，不再复刻快速连点可能开两份
   示例的旧行为）。以下粗糙点本轮**保留**并记为已知差距：欢迎条/`onboardingDone` 仍可能在示例成功打开前就被 dismiss；
   选区导入打开的页面仍不提前写 `onboardingDone`；真实聚光灯 DOM、焦点与动效仍不在单测里。
8. **测试面**：新增 `tests/unit/app/onboarding-session.test.ts`（node env，注入假 workspace / opener / presenter /
   tour factory）：首次欢迎条、示例加载成功/失败、8 标签上限、复用与重播、改名/编辑后身份保留、切/关/替换/导入入口
   中断、`onboardingDone` 写入、单飞与迟到结果作废。现有 `tests/unit/view/onboarding-tour.test.ts` 继续守 view 的步骤、
   布局、SVG 与示例解析。本轮**不新增**浏览器 smoke（不扩 dev hook）；留待真实 DOM/焦点验证任务。
9. **预算与懒加载红线**：`page.js` 仍守 **58KB gz** 上限；导览 UI / SVG 与示例 JSON 继续走动态 import，不挪回首帧，
   不改 CSS。新增 module 若把 `page.js` 顶过预算，先停下来单独决定，不静默抬预算。
10. **被否决**：(a) 只管示例标签与导览、欢迎条判断继续留 `main.ts`（同一套首访规则两个 owner）；
    (b) 纯 `Plan` 状态机让 main 执行（懒加载、controller 身份与异步顺序又流回 main）；
    (c) 并进 `viewmodel/WorkspaceState`（导览、DOM、懒加载与 stored preference 不属于纯工作区数据）；
    (d) 让 session 直接碰 DOM 或订阅 `WorkspaceState`（见第 3、5 条）；
    (e) 由 main 注入「完整打开示例」动作、连示例资源都给 main 知道（示例选择是首访知识，应留在 session）；
    (f) 单一通用 `dispatch(event)`（事件词汇更大、返回值不一致，调用端更难读）。

**删除测试**：删掉 `OnboardingSession` → 样本身份、欢迎条规则、中断时机与在途纪律重新散回 `switchTab` / `closeTab` /
`onLoaded` / `enterEmptyState` / 每个导入入口与启动尾部，只剩浏览器手测或真实冒烟能守；这正是本修订前的状态。

11. **实现结果（2026-12-21）**：新增 `src/app/onboarding-session.ts`（275 行）的 `OnboardingSession` 与注入端口；
    `main.ts` 删除 `sampleTabId` / `tour` / `dismissOnboarding` / `syncWelcomeStrip` / `loadSampleTab` /
    `startOnboardingTour` 与旧 `onLoaded` 手写分支，改为装配端口 + 发语义信号。所有外部导入入口
    （含 tab strip 的 `+`、空白落点拖放、空态粘贴 / 选文件）先发 `userImportStarted()`；
    标签激活 / 关闭 / 替换 / 回空态分别发 `tabChanged` / `tabRemoved` / `tabReplaced`。
    - **测试**：新增 `tests/unit/app/onboarding-session.test.ts`（node env，16 例：欢迎条、首次文档写入、
      示例复用与上限、打开失败、身份清除、导览 host、单飞合并、用户导入 / 标签切换 / 关闭 / 替换 /
      导览懒加载期间的迟到结果作废）；单测 **1592 → 1608**（71 套）。`npm run check` 全绿。
    - **真实浏览器验证（一次性，不入仓库 smoke）**：headless Chrome 下快速连点 `#tourBtn` 只开 1 个
      `sample-orders.json` 标签并进入第 1/5 步；`Esc` 退出后仍保留示例；导览激活时点示例标签 `×`
      会中止导览并回空态；`onboardingDone` 已持久化；0 page 异常 / 0 console error。未新增 dev hook 探针。
      既有 `npm run smoke` 与 `smoke:workspace` **64/64** 通过。
    - **体积**：`page.js` **57.1 → 57.9KB gz（预算 58，未抬）**；`page.css` 11.6 / `worker.js` 66.3 不变；
      `onboarding-tour` 3.3 / `sample-doc` 0.7KB gz 懒加载 chunk 不变；懒加载总计 156.0KB 与基线相同
      （该数字在本次前已高于脚本打印的 146KB，不归因于本修订）。
    - `main.ts` **3697 → 3688 行**；行数不是目标——本次收益是 owner、退出规则与竞态纪律进入可单测的 module。

## 修订（2026-12-21）：标签转换（Tab Transition）收成一个 app coordinator（候选 02）

> 决策来源：`improve-codebase-architecture` 走查（2026-12-21，候选 02）+ `grilling` 三轮（Q1–Q16）。
> **已实现（2026-12-21）**；本修订固定 owner、interface、阶段顺序与验收边界，落地结果见第 10 条。
> §1「app 是唯一装配点」、§3「一个概念一个 module」与候选 01 的 `OnboardingSession` owner 不变。

1. **问题**：切换、关闭、替换 / 新标签落地、回空态四类文档转换各自在 `main.ts` 手写一份清理 / 恢复清单；
   加一个 per-tab 能力（最近是新手首访）就要回 `switchTab` / `closeTab` / `onLoaded` / `enterEmptyState`
   逐处补 hook。`TabViewState` 已经把字段搬运收成一张表，但「谁先离开、谁后存档、何时通知、何时绑定、何时重画」
   仍没有 owner。
2. **一个 module**：`src/app/tab-transition.ts` 的 `TabTransition`，领域名**标签转换（Tab Transition）**
   （`CONTEXT.md`）。它只承接会改变活动标签或文档组成的生命周期：切到已有标签、关闭任意标签（含关最后一个）、
   新文档落地（replace / 新标签 / 首个文档）。改名、拖拽排序、标签条渲染、导入层本身仍归原 owner。
3. **seam 形态**：app 层**零 DOM import 的同步 coordinator**；构造注入
   `{ workspace, session, participants, shell, confirmClose, releaseRoot }`。`WorkspaceState` 仍是纯数据状态机，
   由 coordinator 在正确阶段调用 `activate / add / replace / remove`；`session` 只用于 `documentLoaded` 的
   `DocSession.land`。`shell` 是 main 的薄 presenter 端口：`bind(tab)`、`present(tab, ctx)`、`presentEmpty()`、
   `focusTree()`、`rejectLoaded()`。公开命令只有
   `switchTab(id): boolean`、`closeTab(id, {force?}): 'closed' | 'declined' | 'missing'`、
   `documentLoaded(reply, target): boolean`；不公开 `enterEmptyState`，空态只作为关闭最后一个标签的结果发生。
4. **阶段化参与者**：各 owner 在 main 的**同一注册点**声明可选同步 hooks；同一阶段内按注册顺序执行：
   `leave`（旧活动标签仍活跃，清瞬时 UI / 在途）→ `archive`（仅标签保留并切走时）→ workspace 变更 →
   `removed` / `replaced` → `bind` → `enter`（绑定后恢复本参与者状态）→ `present` → `focusTree`。
   `leave` 是独立阶段而不是与 `archive` 混排：`ExpressionWorkspace.leave` 必须先退回文档会话并取消在途，
   `TabViewState.archive = capture` 再存；不依赖参与者凑巧排在前面。每个参与者只关心自己的阶段，不 import 其他参与者。
5. **注册顺序与舞台**：`TabViewState → ExpressionWorkspace → SubtreeEditor → Search → Outline → OnboardingSession`。
   `TabViewState` 提供 `archive = capture` / `enter = restore` / `empty = clear`；`ExpressionWorkspace` 离开时
   `back({silent:true})`（仅激活时）+ 总是 `cancel()`、enter 时重画结果条 / 行内反馈、empty 时 `clear()`；
   `SubtreeEditor` 及其 `editingPath/editingRootId` 簿记在离开 / 空态时关闭；Search / Outline 只在同一注册点
   提供薄适配器（不新造状态机）；`OnboardingSession` 不变，只适配阶段 hooks。
6. **存档、删除与统一离开规则**：只有切换已有标签或开新标签时旧活动标签才 `archive`；关闭和替换会丢弃旧标签 /
   旧文档，不再做无用 capture。关闭活动标签也走同一个 `leave`：关闭子树编辑器并清簿记、取消表达式在途并回文档树。
   未保存修改由注入的 `confirmClose(tab)` 回答；`declined` 在 `leave` 之前返回、零副作用；`force` 跳过确认。
   `releaseRoot(rootId)` 保持 fire-and-forget。关闭 / 移除的 `tabRemoved`、替换的 `tabReplaced`、进入 / 空态的
   `tabChanged` 仍由 `OnboardingSession` 的现有公开 API 接住；`userImportStarted` 仍由导入入口直接发。
7. **新文档落地顺序与失败回退**：`core.load`、`loadSeq` 竞态、`CANCELLED` / `PARSE`、导入层错误仍留 main 的
   `importBuffer`；回包被接受后由 `documentLoaded` 完成剩余编排。先判 `add` 容量（放不下时不产生任何
   `leave` / `archive` / `replace` 副作用，只释放新根并 `rejectLoaded`，`DocSession` 不落到失败的新根；
   `importBuffer` 按 `documentLoaded` 的返回值回 `'ok'` / `'failed'`，`openSample` 不再可能把旧活动标签认成示例）；
   replace 走 `replace → replaced → session.land → 释放旧根（新根已成功）`，new-tab / 首个文档走 `add →
   session.land`，随后统一 `bind → enter → present`。旧 `onLoaded` 对 replace 的 capture 与对空工作区的强制
   `activate` 都不再需要。
8. **焦点与 Search debounce**：任何成功关闭后，若仍有标签，`shell.focusTree()`；空态由 `presentEmpty()` 聚焦
   空态入口。修复旧的「3→2 关非活动标签时焦点没人接」缺口，普通关活动标签的行为不变。`searchTimer` 是 main 级
   单例，`Search.leave` 清掉未触发的 debounce；切标签时上一标签未提交的输入不再落到新标签，已经 `begin` 的
   pending 查询仍随标签存档在切回时重跑。
9. **预算与红线**：实现移动现有代码、不复制清单；删除四份旧清单与 `restoreActiveTabView` 中重复的搜索 / 大纲恢复
   并压缩实现后，`page.js` 仍为 **58.3KB gz（精确 59,674 字节）**，比候选 01 的 57.9KB 净增约 0.4KB，超原
   58KB 上限约 0.3KB。按 Q7 暂停交给用户后，**用户 2026-12-21 明确选择 1：预算 58 → 59KB gz**；归因见第 10 条，
   没有静默抬价。导览 / 示例仍动态 import，不改 CSS；既有懒加载总计高于脚本打印的 146KB 是历史项，不归因于本修订。
10. **实现结果（2026-12-21）**：新增 `src/app/tab-transition.ts`（208 行，纯 TS、零 DOM import）的
    `TabTransition`、六个阶段 hooks、`TabTransitionDeps` / `TabTransitionShell`；`main.ts` 删除旧
    `switchTab` / `closeTab` / `onLoaded` / `enterEmptyState` / `resetTabStateForNewDoc` 实现与四份清理清单，
    改为同一注册点 + `shell` presenter（`main.ts` 3688 → **3655 行**）；Search / Outline / SubtreeEditor /
    ExpressionWorkspace / TabViewState / OnboardingSession 通过薄适配器参与。
    - **测试**：新增 `tests/unit/app/tab-transition.test.ts`（node env，真实 `WorkspaceState` + 真实 `DocSession` +
      记录型假参与者 / 假 shell / 端口）**11 例**：switch 的 leave→archive→activate→bind→enter→present→focus
      全顺序与同标签 / 未知标签 no-op；关活动 / 非活动 / 最后一个标签；确认拒绝零副作用；force 与 missing；
      replace 不 archive 且先 land 后释放旧根；new-tab 先 archive 旧标签；空工作区 replace 按首个文档；
      容量不足零副作用。保留 `tab-view-state.test.ts` 21 例与 `onboarding-session.test.ts` 16 例；
      单测 **1608 → 1619**（71 → 72 套），`npm run check` 全绿（typecheck + vitest + build）。
    - **真实浏览器验证**：`npm run smoke:workspace` **64/64 OK**；一次性 headless Chrome（不入仓库 smoke、不扩 dev hook）
      另验：切标签 / 关活动标签 / 替换当前文档都会关闭子树编辑器并清编辑簿记；输入未提交的搜索后 250ms 内切标签，
      旧查询不会落到新标签；关非活动标签（3→2）后焦点回树，关最后标签后焦点回 `emptyInner`；对手册里的
      两个首访一次性检查复跑仍 OK；0 page exception / 0 console error。
    - **行为差异（统一规则修正，已测）**：关活动标签现在也关闭子树编辑器并 `expression.back + cancel`；replace 不再
      capture 旧存档；关非活动标签只要还剩标签就把焦点放回树；Search debounce 在离开活动标签时清除。
    - **体积**：`page.js` 57.9 → **58.3KB gz（预算 58 → 59 经用户 2026-12-21 拍板；精确 59,674 B）**；
      实测归因：新增 `TabTransition` 本体约 +0.46KB gz、单一注册点 / 适配约 +0.33KB gz，删除旧清单与重复
      restore 逻辑抵消约 0.40KB；`page.css` 11.6 / `worker.js` 66.3 不变；`onboarding-tour` 3.3 /
      `sample-doc` 0.7 仍懒加载，懒加载总计 156.0KB 不变；`build.mjs` 的打印预算同步为 59KB。
    - **被否决**：让 main 保留四类转换、只抽参与者接口（顺序知识仍散在四处）；事件总线 / 订阅 `WorkspaceState`
      （顺序回到隐式时序，且有「导入层已打开但文档未变」盲区）；把 coordinator 并进 `WorkspaceState` 或
      `TabViewState`（一个管纯数据，一个管字段存档，均不是跨模块流程 owner）；把 `OnboardingSession` 拆回 main。

## 修订（2026-12-21）：两个居中对齐 dialog 共用一套 overlay 生命周期（候选 03）

> 决策来源：2026-12-21 架构走查（候选 03）。**已实现（2026-12-21）**。
> §1「app 是唯一装配点」、§3「一个概念一个 module」不变；本轮只收 view 层 dialog chrome，
> 不把 ImportLayer 的入场层状态机 / 110ms 出场与 Onboarding tour 的聚光灯、方向键、步骤控场并进来。

1. **问题**：About modal 与 SubtreeEditor 各自保存/归还焦点、各自监听 Esc、各自处理遮罩；
   About 没有焦点陷阱与背景 `inert`，SubtreeEditor 只在元素上监听 keydown，且 `main.ts` 的全局快捷键守卫
   只认 `subtreeEditor.isOpen()`。叠层时只能靠 `stopPropagation` 与 DOM 顺序，焦点与 `aria-modal` 没有 owner。
2. **一个 module**：`src/view/overlay.ts` 的 `createOverlay(options)`，领域名**弹层生命周期（Overlay Lifecycle）**
   （`CONTEXT.md`）。公开 `open / close / isOpen / isTop`，另有 `hasOpenOverlay(doc?)` 给主窗口快捷键守卫。
   接口参数只有 `{ root, backdrop, initialFocus?, onDismiss(reason) }`：内容、懒加载、Apply / 诊断、
   取消确认都留在两个 adapter（`view/about/about-modal.ts`、`view/panels/subtree-editor.ts`）。
3. **单一栈与 Esc 仲裁**：同一 `Document` 一个栈（`WeakMap<Document, …>`），后打开的弹窗在上层。
   文档级**一个** capture keydown / click 监听：Esc 与遮罩只调用栈顶的 `onDismiss('escape' | 'backdrop')`；
   adapter 的 `onDismiss` 调自己的 `close()`（先 hide root，再 `overlay.close()`）。`Tab` 只让栈顶的
   可见、可用、可 Tab 元素循环；栈顶无焦点时拉回、首尾反向回绕。下层 root 与背景一起 `inert`，
   `aria-modal` 只标在栈顶，关闭时摘除。`main.ts` 的全局快捷键守卫改用 `hasOpenOverlay()`，About 打开时
   也不再让撤销 / 搜索 / 导入等窗口快捷键落到背景（这是统一后的行为修正）。
4. **焦点与归还**：`open()` 记录当前 `document.activeElement` 为 opener，并把焦点放到 adapter 给的
   `initialFocus`（缺省为 root 内第一个可聚焦元素）。栈顶关闭时：若下面还有弹窗且 opener 在下层内，还给它；
   否则把焦点放到下层初始目标；全栈关闭后还给原 opener（断连 / 被隐藏则跳过）。关闭**非栈顶**不抢焦点。
   重新打开会重新记录 opener。焦点归还目标还会排除被隐藏的祖先（如下层弹窗先被关闭）。
5. **背景 inert 的边界**：只看 `document.body` 的直接子元素，保留栈顶 root，其余全部 `inert`；
   原本就 `inert` 的元素不记账、不改写，只清本 module 从 false 改 true 的那些。这要求两个 root 都是 body 的直接
   子节点（About 动态 append、editModal 静态在 page.html）。`page.html` 的 editModal 去掉静态 `aria-modal`
   与遮罩上的 `data-close`：由生命周期统一给最上层标 `aria-modal`、统一接遮罩点击；× 按钮仍走自己的
   `[data-close]` 与 adapter 的关闭。导入层 / 导览层不在这套栈里，仍保留自己的状态机、出场与聚光灯。
6. **边界与装配**：`SubtreeEditor` 删除 `previousFocus`、元素级 Esc 监听与遮罩分支；`About` 删除 `lastFocused`、
   document Esc 监听与遮罩分支；两者都在 `close()` 里先置 `hidden` 再 `overlay.close()`。`SubtreeEditor` 的
   CM6 异步就绪后只在 `overlay.isTop()` 时聚焦编辑器，避免盖过后来打开的弹窗。`main.ts` 只多一行 import 与
   `hasOpenOverlay()` 守卫；`page.html` 仅删两个由 module 拥有的属性 / 标记，不动 CSS 与视觉。
7. **被否决**：让两个弹窗继续各自处理 chrome、只抽几个焦点小函数（栈顺序与 inert 仍各写一份）；
   把 ImportLayer / Tour 也塞进同一栈（它们分别有 110ms 出场状态机与 spotlight 几何 / 方向键 / 步骤控场，
   见 ADR-0030、ADR-0032）；新造一层包装 DOM 或改手写 `<dialog>.showModal()`（两套既有根节点、动效与
   CM6 宿主都要换，且本轮不需要改视觉）；把栈和 inert 放在 app 层（纯 view chrome，放 app 会把 DOM 知识
   搬进装配层）。

**删除测试**：删掉 `view/overlay` → 两个 dialog 重新各写一遍 Esc / 遮罩 / 焦点归还 / 焦点陷阱 / 背景 inert，
叠层时「谁在最上面、Esc 关谁、焦点还到哪」没有共同 owner，并且主窗口快捷键守卫又回到只看编辑器。

8. **测试面（已落地）**：新增 `tests/unit/view/overlay.test.ts`（node env，`tests/unit/view/fake-dom.ts`
   扩展 document 级事件、`inert` 与键盘 payload）**8 例**：打开 / 关闭的 focus、`aria-modal`、背景 inert 与还原；
   无 initialFocus 时跳过 hidden / disabled / tabindex=-1；Tab 正反向回绕与窗外焦点拉回；两层叠放的
   Esc 逐层关闭 / 焦点归还 / aria 状态；遮罩只命中栈顶（下层遮罩与内容不触发）；原有 inert 不被改写；
   关闭下层不抢焦点、重复 open 不重复入栈、清栈后移除监听；关闭后重新打开记录新的 opener。
   单测 **1619 → 1627**（72 → 73 套）；`npm run check` 全绿（typecheck + vitest + build）。
   既有 `smoke:workspace` **64/64** 与 `node scripts/smoke-edit.mjs` 全绿。
   一次性 headless Chrome（不入仓库 smoke、不扩 dev hook）33 项检查全过：About 的 `aria-modal` / 背景 inert /
   Tab 回绕 / Esc 关闭与焦点归还、两层弹窗的 Esc 与 aria / inert 恢复、遮罩关闭、About 打开时 ⌘K 被拦、
   SubtreeEditor 的 `aria-modal` / inert / 焦点在 CM6 内 / Esc 后归还；0 page exception / 0 console error。
9. **预算与共享 chunk 口径**：`page.js` 59,674 → **59,699 B gz（58.3KB；预算仍 59KB，未动）**，
   `page.css` 11.6 / `worker.js` 66.3 不变，about-modal chunk 2.6 → 2.5KB gz。
   但 esbuild 因为 About 懒 chunk 与 page 入口共用 overlay 模块，新拆出 `chunks/chunk-CNN5LYX5.js`
   （3,322 B raw / **1,311 B gz**）：它被 `page.js` 静态 import，**实际首屏静态 JS 净增约 1.3KB**；
   而仓库现有 `build.mjs` 口径只把 `page.js` 计首屏、把该共享 chunk 归入 "lazy chunks total"（156.0 → 157.2KB），
   所以 59KB 预算形式上未破。本轮没有擅自改口径或抬预算，把这一口径盲区如实记在这里；
   是否把静态共享 chunk 纳入首屏预算留给后续独立决定。导览 / 示例仍动态 import，不改 CSS。

## 修订（2026-12-21）：关于 / 更新说明的生命周期收成一个 app controller（候选 04）

> 决策来源：2026-12-21 架构走查（候选 04）。**已实现（2026-12-21）**。
> 本修订只移动 owner 与消费时机：`?whatsnew=1` > 匹配 pending + 有发布说明 > 选区导入红点的优先级、
> SW 写入与「只持久化视图态」都不变（ADR-0033 §2.2 / ADR-0011）。

1. **问题**：`whats-new.ts` 只回答 open / dot / none（并且已经先把 pending 清了）；`main.ts` 再解释结果、
   维护 `aboutUnread`、懒加载 modal、在启动自动打开与按钮点击两处各拼一次 `highlightVersion` 参数，
   `rerenderChrome` 还要分别调 `syncAboutBtnLabel` / `aboutModal.relabel`。`openAboutModal` 的懒加载没有
   单飞；更关键的是 `resolveStartupWhatsNew` 在 modal 打开**之前**就清掉 pending，打开失败（懒加载 /
   发布说明加载）时标记已经丢了。
2. **一个 module**：`src/app/about-whats-new.ts` 的 `AboutWhatsNewController`，领域名**关于 / 更新说明会话**
   （`CONTEXT.md`）。零 DOM import，注入
   `{ store, version, hasReleaseNotes, isIncoming, search?, loadModal, presentUnread }`；
   公开 `start()`、`openFromButton()`、`refreshLocale()`、`isUnread()`。它独占 pending 判定后的消费、
   未读态、modal 实例与懒加载、打开路由与文案重画；`main.ts` 只剩装配（i18n + class presenter、
   动态 import loader、按钮事件）。
3. **纯规则与 SW 写入留在旁边**：`whats-new.ts` 的 `decideStartupWhatsNew` 改成**只读判定**，返回
   `{ action: 'open'; consumePending } | { action: 'dot' } | { action: 'none'; clearPending }`；
   `recordInstallEvent`、`clearPendingWhatsNew` 不变。`?whatsnew=1` 仍最先、且不消费 pending；
   匹配 pending 且该版本有发布说明时，正常启动进入 open；选区导入进入 dot 并保留 pending；
   热修 / 版本不匹配的 pending 交给 controller 静默清除。
4. **打开成功后才消费**：controller 先 `loadModal(version)` → `modal.open(...)`，解析成功后才
   `clearPendingWhatsNew`。`?whatsnew=1` 的 open 不消费 pending。启动自动打开失败时保留 pending 并
   点亮未读红点（与选区导入红点同形），点击可重试；未读点击打开失败同样保留未读 / pending，成功后才清。
   `loadModal` 单飞（并发只加载一次），失败清在途 promise 以便重试；成功后复用同一 modal 实例。
5. **按钮与重画**：`openFromButton` 统一路由——未读 → 更新日志 + 高亮当前版本，成功清未读 / pending；
   否则普通关于页。`refreshLocale` 重画按钮未读文案，并只在 modal 已打开时调 `relabel`；
   `main.ts` 的 `rerenderChrome` 不再直接碰 `aboutModal` / `aboutUnread`。
6. **测试面（已落地）**：新增 `tests/unit/app/about-whats-new.test.ts` **8 例**（真实 store fake +
   注入 modal / presenter）：启动打开成功后消费、选区导入红点与点击、`?whatsnew=1` 不消费、
   热修不匹配清理、未读点击失败保留后重试、启动自动打开失败回退红点、loader 失败重试与并发单飞、
   无未读走关于页 / 实例复用 / 改语言重画。新增 `tests/unit/view/about-modal.test.ts` **3 例**
   （fake DOM）：打开关闭焦点与背景 inert、更新日志高亮、切 Tab 懒加载与 relabel 重画。
   `tests/unit/view/about-whats-new.test.ts` 的纯规则断言改为判定（+1），共 **14 例**。
   单测 **1627 → 1639**（73 → 75 套）；`npm run check` 全绿；一次性 headless Chrome **22 项**检查全过
   （seed pending → 自动打开高亮并清除；`?whatsnew=1` 保留 pending；`#incoming=` 只亮红点、点击消费；
   无 pending 点击走关于页；关闭后焦点回 `aboutBtn`、0 console error / 0 exception，不入正式 smoke）。
7. **预算**：`page.js` 59,699 → **59,967 B gz（58.3 → 58.6KB，预算 59KB 未动，余约 0.4KB）**；
   `page.css` 11.6 / `worker.js` 66.3 / about-modal chunk 2.5KB 不变；原 whats-new 的共享 chunk
   随代码变为 `chunk-YEXPO2O4`（0.8KB raw / 0.4KB gz），`lazy chunks total` 仍 **157.2KB**。
   候选 03 记录的「静态共享 chunk 不计入 page.js 预算」口径未变。
8. **被否决**：把生命周期留在 `main.ts`、只把纯判定函数改名（规则与动作仍分居，失败清标记的时序仍在
   main）；把 modal 的懒加载与未读状态并进 `whats-new.ts`（SW 会 import 含 DOM / 懒加载的模块）；
   在 `whats-new.ts` 里先清再让 controller 打开（就是本轮要修的「失败先丢标记」）；把发布说明目录搬进
   controller（候选 05 的 release catalog 单独处理）。

**删除测试**：删掉 `AboutWhatsNewController` → pending 判定后的消费、未读态、modal 懒加载、按钮路由与
改语言重画重新散回 `main.ts` 的 `aboutModal` / `aboutUnread` / `syncAboutBtnLabel` / `openAboutModal` 与
启动 `.then` 分支；失败时序与并发加载只能靠真实浏览器重验。

## 修订（2026-12-21）：发布说明的版本关系收成 Release catalog（候选 05）

> 决策来源：2026-12-21 架构走查（候选 05）。**已实现（2026-12-21）**。
> 重开 ADR-0033 §2.4 与 ADR-0026 的发布说明文件布局：保留「正文懒加载、不进首屏」约束，
> 只收版本关系与类型方向；app / view → i18n 的主方向不变。

1. **问题**：版本知识散在 5 处——`manifest.json`、`package.json`、build 注入的 `.brand__tag`、
   `view/about/release-versions.ts` 的 `RELEASE_VERSIONS`、en / zh 两份 release 数组；
   `readCurrentVersion` 在取不到版本时回退到过期的 `0.1.0`。同时 `i18n/messages/en/releases.ts` import type
   自 `view/about/release-versions.ts`，是 i18n 对 view 的反向依赖；`about-modal.ts` 里还住着一份
   `defaultLoadReleases` 的 locale 分支。回答「当前版本是谁、这个版本有没有更新说明、按 locale 去哪取」
   需要读四处代码。
2. **一个 module**：`src/view/about/release-catalog.ts` 的 `ReleaseCatalog`（工厂
   `createReleaseCatalog(currentVersion, { loadReleases? })`）：`currentVersion` 由 main 装配时注入
   （不读 DOM / manifest），`hasReleaseNotes(version)` 同步判断，`loadReleases(locale)` 按 locale
   懒加载正文并按版本清单顺序拼成 `ReleaseEntry[]`；未知 locale 回落英文。零 DOM、无新的首屏文本。
3. **公共词汇与唯一清单**：新增零依赖 `src/shared/release-notes.ts`：`RELEASE_VERSIONS`
   （唯一版本清单）、`ReleaseVersion`、`ReleaseHighlight`、`ReleaseText`、`ReleaseEntry`。
   en / zh 的 release 数据从「带 version 的数组」改成
   `Record<ReleaseVersion, ReleaseText>`（`as const satisfies`）：locale 文件不再 import view，
   只 import type 共享词汇（零运行时）；新增版本时只在 `RELEASE_VERSIONS` 加一项，两个 locale 缺 key
   会编译失败。`ReleaseCatalog.loadReleases` 负责 key → `ReleaseEntry`（带 version、按清单排序）。
4. **adapter / controller 接线**：`AboutModalOptions` 从 `{ version, loadReleases? }` 改成
   `{ catalog }`，`about-modal.ts` 删除 `defaultLoadReleases`，版本标签与 locale 加载都来自 catalog；
   `AboutWhatsNewOptions` 的 `version` / `hasReleaseNotes` 合并成 `catalog`，`loadModal` 不带版本参数；
   main 只读一次当前版本、创建 catalog 并注入 modal / controller。`readCurrentVersion` 不再回退
   `0.1.0`（取不到返回 `null`，main 立即抛装配错误）；`build.mjs` 在拷贝前断言
   `package.json.version === manifest.version`，brand 仍由 manifest 注入，只是显示。
5. **测试面（已落地）**：新增 `tests/unit/view/release-catalog.test.ts` **4 例**：装配注入的
   currentVersion / 可用版本；默认 loader 的 en / zh 数据与版本顺序（未知 locale 回退英文）；
   注入测试 loader；manifest / package 同版本 + page.html 仍留构建占位符。
   `tests/unit/view/about-whats-new.test.ts` 的 release 一致性改为 Record key / 日期 / 条目数，并改
   `readCurrentVersion` 的 null 断言；about-modal / controller 单测改用 catalog 注入。
   单测 **1639 → 1643**（75 → 76 套）；`npm run check` 全绿（含 build 的版本一致性断言）。
   一次性 headless Chrome（不入正式 smoke）**15 项**：版本标签来自注入版本、打开 About 前不加载
   about-modal / releases chunk、切更新日志后才加载当前 locale 的 release chunk、zh / en 均按
   `0.2.0, 0.1.0` 顺序且正文对应 locale；0 console error / 0 exception。候选 04 的 22 项验收复跑仍全过。
6. **预算**：`page.js` 59,967 → **60,113 B gz（58.6 → 58.7KB；预算 59KB 未动，余约 0.3KB）**；
   `page.css` 11.6 / `worker.js` 66.3 不变；about-modal chunk 2.5KB、两份 release 正文 chunk
   （1.1 / 0.8KB gz）仍懒加载，`lazy chunks total` 157.2KB 不变。候选 03 记的「静态共享 chunk 不进入
   page.js 预算」口径未变；本轮未增加 release 文本进首屏。
7. **被否决**：只把 `release-versions.ts` 改名为 catalog、版本清单仍和 en / zh 数组三处手对；
   让 i18n 数据继续 import view 的类型（反向依赖仍在）；让 catalog / main 自己读 DOM 或 manifest
   决定当前版本（不可注入、又多一个来源）；把发布说明正文挪进 `page.js` / 首屏（破预算红线）；
   在启动时先加载正文来判断有没有说明（把懒加载 chunk 提前拉进首屏）。

**删除测试**：删掉 `ReleaseCatalog` + 共享版本清单 → 版本可用性、locale 懒加载、currentVersion 注入与
发布说明数据又分成 `release-versions`、about-modal 的 default loader、main 的版本读取与 en / zh 三份列表；
i18n 的类型方向重新指向 view，新增版本要四处对清单。
