/**
 * protocol/messages — 主线程 ↔ Worker 的判别联合。
 * Command 是唯一跨线程写入口；CoreApi 是同一批操作的领域门面。
 */
import type {
  CompleteReply,
  CopyFormat,
  DocumentMeta,
  DocumentProfile,
  EvalReply,
  ExprBudgetLevel,
  ExprLocateReply,
  FidelityReport,
  Hit,
  InspectNodeReply,
  JsonKind,
  MapTrail,
  OutlineReply,
  Path,
  RawLocateReply,
  RawMeta,
  RawOffsetOfReply,
  RawPathAtReply,
  RawSourceReply,
  RawWindow,
  RepairProvenance,
  Rev,
  RootId,
  RowWindow,
  SearchOpts,
  SearchResult,
  SortOrder,
} from './types';
import type { CoreErrorShape } from './errors';

export type LoadSource = 'paste' | 'file' | 'clipboard';

/** 导入选项（ADR-0011 §5）：缺省 = 全开（保持既有行为）；设置面板落地后按偏好传入 */
export interface LoadOptions {
  /** false = 关闭截断自动修复（截断文本直接 PARSE） */
  repair?: boolean;
  /** false = 关闭小文档自适应展开（一律默认折叠） */
  adaptiveExpand?: boolean;
  /** 导入层场景 B（ADR-0035 §2.2）：把全文视作转义 JSON 字符串内容解包后解析（显式触发） */
  unescape?: boolean;
}

export type Command =
  | {
      t: 'load';
      loadId: number;
      source: LoadSource;
      data: ArrayBuffer | string;
      name?: string;
      opts?: LoadOptions;
    }
  | { t: 'cancelLoad'; loadId: number }
  /* 关闭根（#18 / ADR-0009 §2）：显式释放一个视图根（标签 × → 页面关 doc 根）。
   * 对未知根**幂等**回包（closed:false），不抛错；在途窗口/搜索回包由页面按 rootId 丢弃。 */
  | { t: 'closeRoot'; rootId: RootId }
  | { t: 'window'; rootId: RootId; rowVersion: Rev; seq: number; start: number; count: number }
  | { t: 'toggle'; rootId: RootId; path: Path; open: boolean }
  /* 子树批量展开/收起（#22 / ADR-0002 修订 2026-11-09）：作用域限定在该容器子树内，原子 + 预算护栏 */
  | { t: 'toggleSubtree'; rootId: RootId; path: Path; open: boolean }
  | { t: 'expandTo'; rootId: RootId; path: Path }
  | { t: 'expandAll'; rootId: RootId }
  | { t: 'collapseAll'; rootId: RootId }
  | { t: 'search'; rootId: RootId; seq: number; query: string; opts?: SearchOpts }
  | { t: 'cancelSearch'; seq: number }
  | { t: 'getNodeJson'; rootId: RootId; path: Path }
  | { t: 'copyNode'; rootId: RootId; path: Path; format: CopyFormat; indent?: number }
  | { t: 'replaceNode'; rootId: RootId; path: Path; docRevision: Rev; jsonText: string }
  | { t: 'undo'; rootId: RootId }
  | { t: 'redo'; rootId: RootId }
  | { t: 'reset'; rootId: RootId }
  /* 导出（ADR-0022 §2）：indent 0 = 紧凑；escapeUnicode = 非 ASCII → \uXXXX（默认关） */
  | { t: 'exportDoc'; rootId: RootId; indent?: number; escapeUnicode?: boolean; format?: 'json' | 'ndjson' }
  | { t: 'getTrail'; rootId: RootId; path: Path | null }
  /* 节点检查器（ADR-0034 §2.1）：只读单点查询，不推任何版本 */
  | { t: 'inspectNode'; rootId: RootId; path: Path; seq: number }
  /* 内嵌转义 JSON 解包（ADR-0035 §2.2）：成功返回新分配的独立 doc:M 根（LoadReply） */
  | { t: 'unpackNodeJson'; rootId: RootId; path: Path; sourceKind?: 'raw' | 'base64'; name?: string }
  /* 表达式结果物化为独立 doc:M 标签（ADR-0036 §2.2）：先做 20MB 守卫，序列化后重新解析 */
  | { t: 'promoteExprRoot'; exprRootId: RootId; name?: string }
  | { t: 'profile'; rootId: RootId }
  | { t: 'stats'; rootId: RootId }
  /* 大纲面板（ADR-0013）：按容器分页取子项；只读、不推任何版本 */
  | { t: 'outline'; rootId: RootId; path: Path; start: number; count: number }
  /* 原始文本视图（ADR-0003 修订 2026-11-03）：只读、不推任何版本 */
  | { t: 'rawOpen'; rootId: RootId }
  | { t: 'rawWindow'; rootId: RootId; seq: number; start: number; count: number }
  | { t: 'rawLocate'; rootId: RootId; offset: number }
  | { t: 'rawSource'; rootId: RootId; maxBytes?: number }
  /* 双向定位（#30 / ADR-0019）：原文行 ↔ 树节点。只读、不推版本；plain 模式回 null。 */
  | { t: 'rawPathAt'; rootId: RootId; line: number }
  | { t: 'rawOffsetOf'; rootId: RootId; path: Path }
  /* 保真提示（#23 / ADR-0003 修订 2026-11-09）：只读、不推版本，首帧后由 app 显式调用 */
  | { t: 'fidelity'; rootId: RootId }
  /* 表达式视图（#12 / #27 / ADR-0018）：求值 / 静态补全 / 结果行定位回原文档。
   * eval 是**唯一**会创建视图根（expr:N）的命令；complete / exprLocate 只读。 */
  | {
      t: 'eval';
      rootId: RootId;
      /** 页面侧序号：只用于丢弃迟到回包（eval 同步执行，core 只回显） */
      seq: number;
      text: string;
      strict: boolean;
      budget: ExprBudgetLevel;
    }
  | { t: 'complete'; rootId: RootId; text: string; pos: number }
  | { t: 'exprLocate'; rootId: RootId; path: Path }
  /* 显示排序（#40 / ADR-0024）：全局唯一档位，对**全部活根**生效并各自 rowVersion++。
   * 无变化时 changed=false，但 roots 仍回全量快照（页面照样刷新标签会话）。 */
  | { t: 'setOrder'; order: SortOrder }
  /* 路径 → 可见行号（切档后的视口锚点换算）：只读，不推任何版本；
   * 祖先折叠 → row=-1；路径不存在 → BAD_COMMAND（与 valueAt 同口径）。 */
  | { t: 'rowOfPath'; rootId: RootId; path: Path }
  /* 单节点子键排序覆盖（#41 / ADR-0024 修订 2026-11-13）：`order=null` = 恢复全局排序。
   * 只排该节点的**直接子键**（不向下继承）；目标必须是对象容器（数组 / 标量 / 路径不存在 →
   * BAD_COMMAND）。回包复用 `EditReply`；覆盖变化才推 rowVersion，无变化零抖动。 */
  | { t: 'setNodeOrder'; rootId: RootId; path: Path; order: SortOrder | null };

export interface LoadReply {
  rootId: RootId;
  docRevision: Rev;
  rowVersion: Rev;
  totalRows: number;
  meta: DocumentMeta;
}

/**
 * 关闭根回包（#18 / ADR-0009 §2）：`closed:false` = 该根本就不存在（幂等，不抛错）。
 * 页面据此从工作区移除标签；已关闭根的迟到回包按 rootId 丢弃。
 */
export interface CloseRootReply {
  rootId: RootId;
  closed: boolean;
}

/** 编辑历史状态（undo/redo/reset 与「已临时修改 N 处」徽标共用，见 #16 / ADR-0006） */
export interface EditHistoryState {
  /** 当前生效的编辑步数（撤销后减少，redo 后回增） */
  applied: number;
  canUndo: boolean;
  canRedo: boolean;
}

export interface EditReply {
  rootId: RootId;
  docRevision: Rev;
  rowVersion: Rev;
  totalRows: number;
  changedRow?: number;
  changedPath?: Path;
  /**
   * 编辑历史状态：**恒定必填**（ADR-0002 修订 2026-11-09）。
   * 展开态命令（toggle/toggleSubtree/expandAll/collapseAll）也带——回包形状恒定，
   * 消费方无需按命令判空（否则展开回包会把「已修改 N 处」清零）。
   */
  history: EditHistoryState;
}

/** 导出当前值图的 JSON 文本（`-edited` 下载用；不受编辑器 5MB 限制） */
export interface ExportReply {
  text: string;
  bytes: number;
  /** 实际输出格式（ADR-0035 §2.4）：仅 NDJSON 时回 'ndjson'；缺省 = 标准 JSON */
  format?: 'ndjson';
}

export interface ExpandReply {
  rootId: RootId;
  rowVersion: Rev;
  row: number;
  totalRows: number;
}

export interface NodeJsonReply {
  text: string;
  bytes: number;
  /** 节点类型（编辑弹层标题用；见 #16） */
  kind?: JsonKind;
}

/** 复制回包（ADR-0010 §6）：文本在 core 侧生成，主线程只负责写剪贴板与反馈。 */
export interface CopyReply {
  text: string;
  /** UTF-8 字节数 */
  bytes: number;
  format: CopyFormat;
}

export interface TrailReply {
  trail: MapTrail;
}

/** 一个活根的版本快照（#40 / ADR-0024 §6）：多根回包与页面回填的最小字段簇。 */
export interface RootVersion {
  rootId: RootId;
  rowVersion: Rev;
  totalRows: number;
}

/**
 * 切档回包（#40 / ADR-0024 §6）：`changed` = 与服务级当前档位相比是否真的换了挡。
 * `roots` 是**全部活根**的版本快照（顺序无关）：页面按 rootId 回填标签会话 / 表达式视图坐标。
 */
export interface SetOrderReply {
  order: SortOrder;
  changed: boolean;
  roots: RootVersion[];
}

/** 路径 → 可见行号（只读；祖先折叠 → -1，路径不存在 → BAD_COMMAND）。 */
export interface RowOfPathReply {
  rootId: RootId;
  row: number;
  totalRows: number;
}

export interface StatsReply {
  rootId: RootId;
  docRevision: Rev;
  rowVersion: Rev;
  totalRows: number;
}

export interface SearchReply extends SearchResult {
  seq: number;
  rootId: RootId;
}

/**
 * 保真回包（#23）：`report` 只描述**源文本**（临时修改不重扫）。
 * `docRevision` 只作诊断/兜底用途——**不要**用它判回包过期：编辑会推进 `docRevision`，
 * 但源文本不变、报告仍有效；app 用 `fidelitySeq` + `rootId` 丢弃迟到回包（见 `main.ts`）。
 */
export interface FidelityReply {
  rootId: RootId;
  docRevision: Rev;
  report: FidelityReport;
}

export interface ReplyByKind {
  load: LoadReply;
  cancelLoad: void;
  closeRoot: CloseRootReply;
  window: RowWindow;
  toggle: EditReply;
  toggleSubtree: EditReply;
  expandTo: ExpandReply;
  expandAll: EditReply;
  collapseAll: EditReply;
  search: SearchReply;
  cancelSearch: void;
  getNodeJson: NodeJsonReply;
  copyNode: CopyReply;
  replaceNode: EditReply;
  undo: EditReply;
  redo: EditReply;
  reset: EditReply;
  exportDoc: ExportReply;
  getTrail: TrailReply;
  inspectNode: InspectNodeReply;
  unpackNodeJson: LoadReply;
  promoteExprRoot: LoadReply;
  profile: DocumentProfile;
  stats: StatsReply;
  outline: OutlineReply;
  rawOpen: RawMeta;
  rawWindow: RawWindow;
  rawLocate: RawLocateReply;
  rawSource: RawSourceReply;
  rawPathAt: RawPathAtReply;
  rawOffsetOf: RawOffsetOfReply;
  fidelity: FidelityReply;
  eval: EvalReply;
  complete: CompleteReply;
  exprLocate: ExprLocateReply;
  setOrder: SetOrderReply;
  rowOfPath: RowOfPathReply;
  /* 单节点覆盖（#41）：回包复用 EditReply（不新增回包类型） */
  setNodeOrder: EditReply;
}

export type ReplyOf<C extends Command> = ReplyByKind[C['t']];

/** Worker → 主线程的异步事件（与 reply 无序）。 */
export type CoreEvent =
  | { t: 'load-progress'; loadId: number; phase: 'decode' | 'parse' | 'model' }
  | { t: 'repair'; repair: RepairProvenance }
  | { t: 'stale'; rootId: RootId; why: string }
  | { t: 'error'; error: CoreErrorShape };

/** 线上信封（structured-clone-safe） */
export type WireCommand = { kind: 'cmd'; id: number; cmd: Command };
export type WireReply =
  | { kind: 'reply'; id: number; ok: true; value: unknown }
  | { kind: 'reply'; id: number; ok: false; error: CoreErrorShape }
  | { kind: 'event'; event: CoreEvent };
export type WireConnect = { kind: 'connect'; ctrl: MessagePort; win: MessagePort };

/** 搜索命中最小形状（worker 内 walk 时复用） */
export type HitDraft = Omit<Hit, 'row'> & { kind: JsonKind };
