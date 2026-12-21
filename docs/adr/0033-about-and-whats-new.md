# ADR-0033：关于弹窗（About）与版本更新说明（What's New）

- **状态**：已接受（2026-12-14）
- **关联术语**：`CONTEXT.md`「关于」「更新说明」「活动栏」「新手导览」「选区导入」

## 1. 背景与目标

Turbo JSON Viewer 需要两个配套的产品信息面：
1. **关于（About）**：向用户表达感谢，展示当前版本号与作者信息，提供 GitHub Issues 问题反馈入口，并为后续赞助链接/收款二维码预留无侵入的本地化承载位。
2. **更新说明（What's New）**：每次功能升级后，在合适的时机向用户展示该版本的新增功能与亮点，同时允许用户随时回看历史更新日志。

## 2. 核心决策

### 2.1 入口与弹窗形态：活动栏 `i` 图标 + 单弹窗双标签页
- **入口**：在左侧活动栏底部 `?`（新手导览）旁新增 `i` 按钮（`#aboutBtn`），使活动栏顶部（树/搜索/大纲/表达式）与底部（导览/关于/设置/主题）形成 4+4 对称布局。遵守「同一命令只放一处」原则，左上角品牌 Logo 与版本号仍保持纯展示。
- **形态**：复用项目居中 `.modal` 视觉体系，「关于」与「更新日志」共用同一弹窗壳体、通过顶部双分段 Tab（`about` / `changelog`）切换：
  - 点击活动栏 `i` 时默认落在「关于」Tab（若有待读更新则优先切至「更新日志」并清除未读点）；
  - 升级后自动触发时默认落在「更新日志」Tab，顶部高亮当前版本 `NEW` 徽标；用户可顺手切到「关于」提交反馈或查看赞助信息。
- **为什么不采用 `onInstalled` 自动新开标签页**：Chrome 扩展在后台静默升级时强开新 tab 会打断用户当前浏览工作流；应用内弹窗在用户下次主动打开查看器时出现，克制且不抢焦点。

### 2.2 升级检测机制：SW `onInstalled` 作为真相源 + 页面消费
- **问题**：仅靠页面侧在 `tjv.ui.v1` 里对比 `lastSeenVersion`，会把「已安装旧版、从未写过 `lastSeenVersion` 的老用户升级」误判为全新安装。
- **方案**：复用 [sw.ts](../../src/app/sw.ts) 已有的 `chrome.runtime.onInstalled(details)`（无需新增任何扩展权限，`storage` 权限已存在）：
  - `details.reason === 'update'`：向 `chrome.storage.local` 写入待展示版本键 `tjv.whatsNew.pending = manifest.version`；
  - `details.reason === 'install'`：清除 `tjv.whatsNew.pending`（将首开舞台留给新手导览，二者不叠加弹窗）。
- **页面侧消费规则**（`src/app/whats-new.ts`）：
  1. 若 URL 含 `?whatsnew=1`（本地开发/预览调试）：直接打开「更新日志」Tab，高亮当前版本。
  2. 读取 `tjv.whatsNew.pending`：仅当其等于当前版本、且该版本在发布说明表（`RELEASE_VERSIONS`）中配置了亮点条目时才触发：
     - 正常打开查看器（非 `#incoming=` 选区导入）：自动弹出「更新日志」Tab，并立即清除 `tjv.whatsNew.pending`；
     - 通过网页右键选区导入（`#incoming=`）打开：不抢焦点弹窗，改为在活动栏 `i` 按钮上点亮小圆点（`.is-unread`），留待用户点击 `i` 或下次正常打开时消费。
  3. 若该版本不在发布说明表中（例如纯热修补丁版）：静默清除 `tjv.whatsNew.pending`，不弹窗打扰。

### 2.3 赞助位预留：配置驱动、零半成品占位、严守无外网请求
- `src/view/about/about-config.ts` 定义强类型 `SponsorConfig`（支持 `links` 外链按钮与 `qrCodes` 本地图片条目）。
- 当 `links` 与 `qrCodes` 均为空时，UI **不渲染**赞助区块（避免展示"即将开放"的半成品占位）；后续开放赞助时只需向配置填入链接或将二维码静态图片放入 `src/app/icons/`（或本地资源目录）随扩展打包，严守「零网络请求」承诺。

### 2.4 双语与体积预算：懒加载分块 + 独立多语言发布说明
- `about-modal.ts` 与发布说明数据（`src/i18n/messages/{en,zh-CN}/releases.ts`）通过动态 `import()` 懒加载，不进入首屏 `page.js`（首屏只增加事件绑定与极小的升级标记判断）。
- 发布说明放于 `src/i18n/messages/{en,zh-CN}/releases.ts` 而非首屏 `pack.ts`：既遵守 `tests/unit/i18n/messages.test.ts` 的「源码无内联 CJK」守护，又不膨胀首屏语言包体积；并由单测守护中英两份发布说明的版本列表与条目数严格一致。
- 样式 `src/view/about/about-modal.css` 静态导入进 `page.css`（与 `onboarding-tour.css` 同口径，满足 MV3 CSP 与 `visual-contract.test.ts` 审查）。

## 3. 备选方案与取舍

| 维度 | 备选方案 | 不选原因 |
|------|----------|----------|
| 「关于」入口 | 点击左上角品牌 Logo / 版本号 | 过于隐蔽，缺乏显式可发现性 |
| 升级通知形态 | `onInstalled` 强开 `whats-new.html` 标签页 | 后台静默升级时突然抢占浏览器焦点，体验侵扰 |
| 升级判定 | 仅在页面比对 `lastSeenVersion` | 无法区分首次安装与历史老用户首次升级 |
| 赞助位 | 显示「即将开放」占位卡 | 暴露未完成态，拉低工具完成度 |
| 发布说明存放 | 全部塞进 `src/i18n/messages/*/view.ts` | 随版本累积持续膨胀首屏语言包体积 |

## 4. 验收标准

- 活动栏底部显示 `i` 图标按钮，点击打开居中弹窗并落在「关于」Tab；弹窗包含致谢语、当前版本号、`dtdths` 作者链接、GitHub 仓库与 Issues 反馈链接。
- 弹窗顶部可在「关于」与「更新日志」间切换；支持 `Esc`、遮罩点击、关闭按钮关闭，关闭后焦点回到触发按钮；切换中英文时文案实时刷新。
- `SponsorConfig` 为空时不渲染赞助区块；注入非空配置时可正常渲染赞助链接与本地二维码卡片。
- `sw.ts` 在 `onInstalled(reason === 'update')` 写入待展示标记，页面在正常启动且版本有发布说明时自动弹出「更新日志」并清除标记；`#incoming=` 启动时不弹窗而显示未读红点；`?whatsnew=1` 可随时预览。
- `npm run check`（typecheck + vitest + build）全绿，`page.js` 与 `page.css` 符合体积与视觉契约。

## 修订（2026-12-21）：生命周期收成 AboutWhatsNewController；pending 打开成功后才消费

> 决策来源：ADR-0008「修订（2026-12-21）：关于 / 更新说明的生命周期收成一个 app controller（候选 04）」。
> 本修订只改 owner 与消费时机；§2.2 的 `?whatsnew=1` > 匹配 pending > 选区导入红点的优先级、
> SW 写入与「只持久化视图态」（ADR-0011）都不变。

- 启动判定改为只读的 `decideStartupWhatsNew`（`whats-new.ts`）：只返回
  `open + consumePending` / `dot` / `none + clearPending`，不写 store；SW 的 `recordInstallEvent`
  与 `clearPendingWhatsNew` 保持原样。
- 正常启动匹配到 pending 且该版本有发布说明：先打开更新日志（高亮当前版本），**打开成功之后**才清除
  pending（不再「立即清除」）。modal 或发布说明加载失败时保留 pending，并点亮活动栏 `i` 的未读红点，
  点击可重试；未读点击打开失败也保留未读 / pending，成功后才清。
- 选区导入启动仍是 dot 且保留 pending，用户点击 `i` 后才打开更新日志并消费；
  `?whatsnew=1` 仍直接打开且**不消费**真实 pending。热修 / 版本不匹配的 pending 仍静默清除。
- 启动、按钮点击、未读态、modal 懒加载（单飞、复用实例）与改语言重画统一由
  `src/app/about-whats-new.ts` 的 `AboutWhatsNewController` 持有；`main.ts` 只注入 i18n presenter
  与动态 import loader。测试面见 ADR-0008 候选 04 第 6 条。

## 修订（2026-12-21）：发布说明版本关系收成 Release catalog

> 决策来源：ADR-0008「修订（2026-12-21）：发布说明的版本关系收成 Release catalog（候选 05）」。
> 重开 §2.4 的文件布局与类型方向；「发布说明正文与 about-modal 仍动态 import、不进首屏」的约束不变。

- 唯一版本清单与共享类型移到零依赖的 `src/shared/release-notes.ts`：`RELEASE_VERSIONS` /
  `ReleaseVersion` / `ReleaseHighlight` / `ReleaseText` / `ReleaseEntry`；en / zh-CN 的 release 数据
  改为 `Record<ReleaseVersion, ReleaseText>`（`as const satisfies`），不再 import view 的类型。
- `src/view/about/release-catalog.ts` 收口「版本是否可提示」与 locale 懒加载：
  `createReleaseCatalog(currentVersion, { loadReleases? })` → `currentVersion` /
  `hasReleaseNotes(version)` / `loadReleases(locale)`；正文继续动态 import en / zh release chunk，
  未知 locale 回落英文。`about-modal.ts` 不再带 `defaultLoadReleases` 或 `version` 选项，改收 `{ catalog }`；
  `AboutWhatsNewController` 通过 catalog 取当前版本 / 可用版本。
- 当前版本在装配时注入：`readCurrentVersion` 取不到时返回 `null`（**删除过期的 `0.1.0` 回退**）；
  main 在版本缺失时抛装配错误；`build.mjs` 断言 `package.json.version === manifest.version`；
  brand 仍由 manifest 注入，只作为显示与 HTTP 冒烟的回退来源。
- 新增版本只需在 `RELEASE_VERSIONS` 加一项并补齐两个 locale 的 Record key（缺 key 编译失败）；
  `tests/unit/view/release-catalog.test.ts` 4 例 + 更新后的 about 测试守护。测试面与预算见
  ADR-0008 候选 05 第 5、6 条。
