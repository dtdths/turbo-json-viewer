# ADR-0034：节点检查器（Node Inspector）、交互式路径面包屑与本地语义识别

- **状态**：Accepted（2026-12-23，已实现）
- **关联术语**：`CONTEXT.md`「节点检查器」「本地语义识别」「路径面包屑」「设置」「弹层生命周期」
- **相关 ADR**：ADR-0001（Worker 常驻 + 固定行高行窗口）、ADR-0007（JSON 地图占位与深层定位）、ADR-0008（分层与 seam）、ADR-0011（设置与本地持久化）、ADR-0016（视觉 token 与组件）、ADR-0026（i18n 与结构化诊断）

## 1. 背景与目标

树视图因固定行高约束（ADR-0001）必须单行省略显示，导致长字符串、报错堆栈、多行文本在只读查看时无法读全，用户被迫按 `F2` 打开子树编辑弹层。同时，Canvas 形态的 JSON 地图（ADR-0007 / `#42`）仍未定稿，深层节点仍缺少「当前位于第几项 / 共几项」与祖先快速跳转能力；右侧「选中节点」区域目前仅展示规范路径与一句编辑提示。

v0.3.0 通过升级右侧「选中节点」为**节点检查器（Node Inspector）**，一次解决三个痛点：
1. 在不破坏固定行高与零大子树搬运的前提下，提供选中节点的完整标量值预览 / 容器紧凑摘要与快捷操作；
2. 以交互式**路径面包屑**（含 `[i/N]`）替代尚未定稿的 Canvas JSON 地图，补齐深层定位；
3. 提供纯本地、零网络的**本地语义识别**（时间戳、颜色值、JWT、Base64 文本、内嵌转义 JSON、HTTP/HTTPS 外部链接）。

## 2. 核心决策

### 2.1 协议：Worker 只读单点查询 `inspectNode`

- 新增命令：
  ```ts
  { t: 'inspectNode'; rootId: RootId; path: Path; seq: number }
  ```
- **通道与丢弃策略**：走 `win` 快通道（与 `window` / `getTrail` 同口径，2s 超时）；只读、不推进 `docRevision` 或 `rowVersion`。页面侧按 `seq` + `rootId` 丢弃迟到回包。
- 回包 `InspectNodeReply` 结构：
  - `path` / `kind` / `count`（容器子项数，标量恒 0）；
  - `breadcrumb`：从根到当前节点的祖先层级链，每层 `{ path, key, kind, index, count }`（O(depth) 成本，直接回应 ADR-0007 深层定位 `[i/N]` 需求；Worker 侧 `getTrail` 骨架暂不移除，保留给后续 `#42`）；
  - `value`：
    - **标量**：返回完整显示文本，上限 `INSPECT_SCALAR_MAX_CHARS = 65_536`（64KB 字符），附 `truncated: boolean`、`charLength`、`byteLength`、`hasControlBreaks: boolean`；
    - **容器**：返回紧凑截断摘要，上限 `INSPECT_CONTAINER_MAX_CHARS = 4_096`（4KB 字符），**严禁序列化整棵大子树**；
  - `recognitions`：结构化只读识别结果数组。**Worker 只产出结构化字段，不拼自然语言文案**，由页面按当前语言格式化（严格遵守 ADR-0026 分层纪律）。

### 2.2 6 类纯本地、零网络语义识别器

识别逻辑置于纯函数模块 `src/core/inspect.ts`（零 DOM、可独立单测），仅对选中标量值执行：

1. **`timestamp`**：仅 10 位（秒）或 13 位（毫秒）且落入 `[0, 4102444800]` 秒（1970–2100）的整数（`number` / `BigInt`）或纯数字字符串（字符串附 `ambiguous: true` 标注「疑似时间戳」）。结构化输出 `{ kind: 'timestamp', epochMs, unit: 's' | 'ms', ambiguous: boolean }`；页面侧用 `Intl` / ISO 格式化展示本地时间、UTC 与相对时间。
2. **`color`**：匹配标准 `#RGB` / `#RGBA` / `#RRGGBB` / `#RRGGBBAA` / `rgb(...)` / `rgba(...)` / `hsl(...)` / `hsla(...)`，展示色块预览与原值。
3. **`jwt`**：严格三段 `base64url.base64url.base64url`，前两段经 UTF-8 解码后均能被 `parseLossless` 解析为对象。折叠卡片展示格式化 Header 与 Payload（自动提取 `exp` / `iat` / `nbf` 时间戳可读展示），并显式标注「仅本地解码，未验签」。
4. **`base64`**（非 JWT 命中时触发）：原串长度 ≥ 16、合法 Base64 字符、大小守卫（如原串 ≤ 128KB，防 OOM）、解码字节为有效可打印 UTF-8 文本 → 展示解码预览（上限 16KB）。若解码文本以 `{` / `[` 开头且可被无损解析为对象/数组，附 `embeddedJson: { rootKind, count }` 标志以联动「作为 JSON 在新标签打开」。
5. **`embedded-json`**：标量字符串 trim 后以 `{` 或 `[` 开头且可被 `parseLossless` 解析为对象/数组（带长度守卫，如 ≤ 20MB 或交由解包入口复核）→ 返回 `{ kind: 'embedded-json', rootKind, count }`，UI 展示结构摘要与「作为 JSON 在新标签打开」按钮（与 ADR-0035 共用解包链路）。
6. **`url`**：**严格白名单仅允许 `http://` 与 `https://` 协议**，且能被 `new URL()` 解析出非空 `hostname`；**严禁识别 `javascript:`、`data:`、`file:`、`vbscript:`、`blob:` 等协议**。扩展本身永不发任何后台网络请求（不抓标题、不预览图片）。

### 2.3 外部链接安全确认弹窗与设置项第 16 项

- 点击识别出的 URL 时：
  - 若 `settings.confirmExternalLink === true`（默认开启），弹出复用 `view/overlay`（`createOverlay`）的居中确认弹窗（支持 `Esc` / 遮罩取消、焦点陷阱与归还）。
  - 弹窗内明文展示**完整 URL**（突出显示 `origin` / `hostname` 以防长链接伪装）+ 外部跳转风险提示 + 「不再提示」复选框 + 「取消 / 在新标签打开」按钮。
  - **仅当用户勾选「不再提示」并点击「打开链接」时**才将 `confirmExternalLink` 设为 `false` 并持久化；点击「取消」、`Esc` 或遮罩绝不修改设置。
- 实际跳转一律走 `window.open(url, '_blank', 'noopener,noreferrer')`（或等价 `<a target="_blank" rel="noopener noreferrer">`）。
- 设置面板新增第 16 项：`confirmExternalLink: boolean`（默认 `true`，持久化在 `tjv.settings.v1`），用户可随时重新开启确认提示。

### 2.4 右栏 Inspector 交互与防抖

- **触发时机**：仅选中节点变更、或当前选中节点被编辑/撤销/重做后请求 `inspectNode`；树滚动不触发。
- **换行与转义切换**：标量 `hasControlBreaks === true`（含 `\n` / `\t`）时提供「渲染换行（默认）/ 转义原文」切换。
- **快捷动作**：提供复制原值（容器为复制子树 JSON）、复制路径、编辑（表达式结果根隐藏编辑入口）。
- **面包屑导航**：点击任意祖先层即复用 `jumpToPath` 选中并滚至该节点，同时保留完整规范路径一键复制。

### 2.5 v0.3.0 包体预算拍板（适用 ADR-0034 至 ADR-0036）

- 解析、语义识别、NDJSON、表达式扩展等重逻辑一律留在 `worker.js`，不污染主线程首屏。
- 当前 `page.js` 约 58.3KB gz（预算 59KB）、`zh-CN` 语言包约 7.4KB gz（预算 7.5KB）。为避免常驻右栏拆分异步 chunk 造成闪烁，预授权 v0.3.0 阶段性上调：
  - **`page.js`**：`59KB → 63KB gz`（各 slice 递增验收，禁止无节制膨胀）；
  - **单语言包（en / zh-CN）**：`7.5KB → 10.0KB gz`（2026-12-23 验收放宽：原预授权 9.0KB 导致为贴线省字节出现错复用 key 与硬编码英文，且 Chrome 商店无此包体限制）；
  - **懒加载 chunk 合计**：维持 `146KB gz` 不变。

## 3. 备选方案与取舍

| 维度 | 备选方案 | 不选原因 |
|------|----------|----------|
| URL 语义增强 | 远程抓取标题 / 图片缩略图预览 | 违反「零网络请求」隐私红线 |
| 日期识别 | 模糊自然语言日期解析 | 误报率高、逻辑重、收益低 |
| 路径导航 | 立即删除 `getTrail` 骨架 | 保留给形态待定的 `#42` Canvas JSON 地图 |
| 容器详情 | 完整序列化选中子树到右栏 | 大容器会造成 Worker/主线程搬运与 DOM 卡顿 |
| 右栏 Inspector 加载 | 整栏拆成动态 `import()` chunk | 右栏是常驻核心区域，异步拆包会引入首点闪烁与状态复杂度 |

## 4. 验收标准

- 选中标量时右栏完整换行展示（≤64KB 字符，超限截断并提示），含 `\n`/`\t` 可切换「渲染换行 / 转义原文」；选中容器只展示类型、项数与 ≤4KB 紧凑摘要。
- 路径面包屑正确显示祖先链与每层 `[i/N]`，点击任意祖先跳转并选中；树滚动不触发 `inspectNode`；快速切换选中能按 `seq` 正确丢弃过期回包。
- 6 类识别器单测全覆盖（含 `javascript:`/`data:`/`file:` 拒绝、1970–2100 边界、JWT 三段校验与 `exp`/`iat`/`nbf` 提取、Base64 超限拒绝、嵌入 JSON 识别）。
- URL 跳转确认弹窗遵循 `view/overlay` 焦点与 `Esc` 契约；勾选「不再提示」后点取消不改设置，点打开才持久化为 `false`；设置面板第 16 项可重新打开。
- `npm run check` 全绿，满足 `page.js ≤ 63KB gz`、单语言包 `≤ 10.0KB gz` 与视觉/i18n 守卫测试。
