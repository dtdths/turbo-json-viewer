/**
 * i18n/messages/zh-CN/releases — 版本更新说明（简体中文，懒加载，ADR-0033 §2.4）。
 *
 *   与 `src/i18n/messages/en/releases.ts` 的 `ReleaseText` 按版本一一对应；
  新增版本时在 `src/shared/release-notes.ts` 的 RELEASE_VERSIONS 与 en / zh-CN 两个对象里补同名 key
  （Record 类型会强制补齐）。
 */
import type { ReleaseText, ReleaseVersion } from '../../../shared/release-notes';

export const releases = {
  '0.3.0': {
    date: '2026-12-23',
    summary: '节点检查器、路径面包屑与本地语义识别、内嵌 JSON 解包、NDJSON 导入导出，以及表达式能力增强。',
    highlights: [
      {
        title: '节点检查器、面包屑与本地语义识别',
        detail:
          '右栏完整查看标量值或容器紧凑摘要，点击祖先面包屑即可跳转；本地识别时间戳、颜色、JWT、Base64 文本、内嵌 JSON 与 http(s) 链接，打开外部链接前默认确认。',
      },
      {
        title: '内嵌转义 JSON 解包',
        detail:
          '从检查器、树行右键菜单或导入层显式提示，把转义字符串（含 Base64）中的 JSON 对象/数组打开为独立文档标签；顶层合法 JSON 字符串保持原样不静默改写。',
      },
      {
        title: 'NDJSON / JSONL 导入与导出',
        detail:
          '按行导入记录，中间坏行给出精确行列错误，末行截断可自动修复；原文只读查看，默认导出 .ndjson，也可导出标准 JSON 数组。',
      },
      {
        title: '表达式白名单增补与结果物化',
        detail:
          '表达式支持 Object.keys/values/entries/fromEntries、flatMap、toSorted、toReversed、findLast 与 findLastIndex，并可把结果打开为独立文档标签。',
      },
    ],
  },
  '0.2.0': {
    date: '2026-12-14',
    summary: '新增聚光灯新手导览、关于与问题反馈弹窗，以及版本升级自动更新说明。',
    highlights: [
      {
        title: '聚光灯新手导览与内置示例文档',
        detail: '首次打开空态可一键体验 5 步动态导览或加载示例 JSON，也可随时从活动栏左下角 ? 按钮重播。',
      },
      {
        title: '关于弹窗、问题反馈与版本更新说明',
        detail: '点击活动栏左下角 i 按钮可直达 GitHub Issues 反馈问题、查看作者与仓库信息，后续版本升级也会自动提示新功能。',
      },
    ],
  },
  '0.1.0': {
    date: '2026-12-14',
    summary: 'Turbo JSON Viewer 首个版本发布——专为超大本地 JSON 打造的极速工作台。',
    highlights: [
      {
        title: 'Worker 常驻与无损解析',
        detail: '50 MB+ 大文件丝滑行虚拟化展开，支持 64 位大整数无损显示与截断 JSON 自动修复。',
      },
      {
        title: '树视图与原文视图双向定位',
        detail: '随时切换只读原文视图，支持树 ↔ 原文精准互跳，并自动标出保真差异。',
      },
      {
        title: '全文、正则与规范路径搜索（⌘K）',
        detail: '跨折叠区瞬时检索键名、值与规范路径后缀，支持全字匹配与结果逐条隐藏。',
      },
      {
        title: 'JS 表达式过滤与临时编辑',
        detail: '用熟悉的 JS 表达式裁剪投影数据，支持 4 种格式复制、子键排序以及按 F2 非破坏性编辑子树。',
      },
      {
        title: '多标签工作区与网页选区右键导入',
        detail: '支持视图内直粘/拖入导入、最多 8 标签并行，以及在任意网页选中 JSON 右键一步打开。',
      },
    ],
  },
} as const satisfies Readonly<Record<ReleaseVersion, ReleaseText>>;
