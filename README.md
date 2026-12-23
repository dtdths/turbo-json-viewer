# Turbo JSON Viewer

本地只读 JSON 查看器（Chrome MV3）。文档常驻 Worker、主线程只取视口行窗口、固定行高虚拟化；搜索 / 表达式 / 临时子树编辑全部在本地完成，无网络请求。

## 开发

```bash
npm install
npm run build        # esbuild → dist/（page / worker / sw 三入口）
npm run watch        # 监听重建（改完在 chrome://extensions 点刷新）
npm run check        # typecheck + 单测 + build
npm run smoke        # 真机冒烟：导入 → 首帧 → 展开 → 滚动（headless CfT）
npm run smoke:ext    # 以真实 unpacked 扩展跑同一套冒烟
```

冒烟样本默认用 `.spike/samples/10mb.json`（`.spike/` 已 gitignore）；没有的话用 `.spike/gen-samples.js` 生成，或 `node scripts/smoke.mjs <任意样本路径>`。

## 在 Chrome 里加载

1. `npm run build`
2. `chrome://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `dist/`
3. 点扩展图标打开查看页；初始页可拖入 / 选择文件 / 直接 `⌘V` 粘贴
4. 已打开文档后，页面上的 `⌘V` / 拖放**不会直接替换文档**：点「导入」或按 `⌘O` 打开**导入层**，在层内粘贴 / 拖放 / 选择文件替换（会提示将替换的文档；原文件不受影响）
5. **编辑**：双击节点 / 右键「编辑此节点 JSON」/ 选中后按 `F2` 打开子树 JSON 编辑器（CM6；`⌘↵` 应用、`Esc` 取消、上限 5MB）；Apply 只改当前会话内存，不写原文件
6. **撤销 / 重做 / 导出**：`⌘Z` / `⇧⌘Z`；点工具栏「已修改 N 处」徽标可重置全部；导出为 `原名-edited.json`（唯一落盘动作）

品牌版 Chrome（≥137）会忽略 `--load-extension`，自动化验证请用 Chrome for Testing（见 `prototype/p1/README.md`）。

## 目录

- `src/{app,view,viewmodel,core,protocol,shared}` — 分层与依赖方向见 `docs/architecture/README.md`
- `docs/adr/` — 架构决策（0001–0036）；`CONTEXT.md` — 领域词汇
- `prototype/` — 视觉方向（A/B/C）与性能 spike，不发布
- `scripts/smoke*.mjs` — 真机冒烟
- `tests/unit/` — vitest 纯逻辑测试

## 状态

slice 1–5 + v1 已可跑：导入 → Worker 解析 → 行窗口 → 树虚拟化 / 展开折叠 / 滚动；**搜索**（两行虚拟结果列表 + 树命中/当前命中高亮 + 上下条 / Enter / ⌘G / F3 + `docRevision` 过期逻辑 + 键名/值/路径四档过滤）；**全部展开 / 全部收起 + 小文档自适应 + 子树批量展开/收起**；**临时子树编辑 + 撤销/重做/重置 + 导出**（CM6 懒加载；#16 / ADR-0006）；**原文视图 + 双向定位**（#30 / ADR-0019）；**文档概要采样 + 类型感知补全**（#43 / ADR-0025）；**表达式视图**（JS 子集过滤/投影 → 结果根、点结果行跳回原文档、预算三刹车；#27 / ADR-0018）；**多文档标签**（#18 / ADR-0009）；**显示排序 / 单节点覆盖**（#40 / #41 / ADR-0024）；**界面国际化（简体中文 + 英文，ADR-0026）**；**v0.3.0**：**节点检查器**（完整标量/紧凑容器摘要、交互式路径面包屑、6 类本地语义识别、外部链接确认弹窗、设置第 16 项 `confirmExternalLink`；#67 / ADR-0034）、**内嵌转义 JSON 解包**（检查器 / 树行右键 / 导入层场景 A·B；#68 / ADR-0035）、**NDJSON / JSONL**（逐行导入、精确行列错误、末行修复、原文只读、默认 .ndjson 导出；#69 / ADR-0035）、**表达式增强**（Object.* 与 flatMap/toSorted/toReversed/findLast/findLastIndex、结果物化为独立标签；#70 / ADR-0036）；**统一应用内确认弹窗**（替代 `window.confirm`，复用 overlay 生命周期，覆盖重置临时修改 / 替换丢弃 / 关闭未导出的标签）。性能实测与进度见 `docs/architecture/README.md` §11。

体积（minify gz，2026-12-23）：`page.js` **62.6KB**（预算 **63**，ADR-0034 §2.5）、**语言包 en 8.1 / zh-CN 9.2KB**（每语言预算 **10.0**，验收放宽避免硬编码英文）、`worker.js` **72.2KB**（无硬预算；inspect + NDJSON + 表达式白名单）、`page.css` **12.4KB**、懒加载 chunk 合计 **158.6KB**（ADR-0018 原预算 146，但 v0.2.0 基线实测已 157.2；本轮新增 0.3.0 发布说明与懒加载块 +1.4，预算口径未改）、`sw.js` **0.9KB**。测试：**1853 单测全绿（81 文件）**、**18 套真机冒烟全绿**（新增 `smoke-v030` **39/39**；含 `smoke-i18n` 22/22、`smoke-workspace` 64/64、`smoke-extension-search` 62/62）。
红线：仅 `storage` + `contextMenus` 权限（均无商店警告、不注入页面）、无网络、禁 eval、文档不落盘、不改原文件。
