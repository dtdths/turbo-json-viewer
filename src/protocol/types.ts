/**
 * protocol/types — 跨线程共享的数据形状。
 * 零依赖；只放 structured-clone-safe 的普通对象类型。
 */

export type RootId = string;
/** docRevision / rowVersion / seq 都是单调整数 */
export type Rev = number;
/** 规范路径：根 `$`；对象 `.key` 或 `['non ident']`；数组 `[i]` */
export type Path = string;

export type JsonKind = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';

/**
 * 子键显示顺序（#40 / ADR-0024 §3）：全局设置，只改对象成员的**显示** slot 序。
 *   - `raw`：值图键序（默认，行为与此前一致）
 *   - `key-asc`：键名自然序升序（数字段按数值、非数字段忽略大小写、平局码元序）
 *   - `key-desc`：键名自然序降序
 * 数组恒索引序；值图 / 路径 / 复制 / 导出 / 编辑 / 搜索全部不变。
 */
export type SortOrder = 'raw' | 'key-asc' | 'key-desc';

/**
 * 复制格式（ADR-0010 §2–§5）：子树 JSON / 规范路径 / 标量原始值 / 键名。
 * 四值即协议值，UI 菜单项 `data-act` 与 dev hook 也用它。
 */
export type CopyFormat = 'subtree' | 'path' | 'value' | 'key';

/** 一行可见数据。行窗口协议的最小载荷（40 行 ≈3.1KB）。 */
export interface Row {
  /** 该行的完整规范路径（根为 `$`） */
  path: Path;
  /** 缩进层级，根 = 0 */
  depth: number;
  /** 显示用键：对象键名，或数组下标（含方括号） */
  key: string;
  /** true = 数组下标样式（用 --syntax-index 着色） */
  idx: boolean;
  kind: JsonKind;
  /** 标量原文 / 折叠容器预览（单行、已截断） */
  preview: string;
  /** 容器子项数；标量为 0 */
  count: number;
  /** 容器是否展开 */
  open: boolean;
  hasChildren: boolean;
  /**
   * **只有 expression 结果根的行带这个字段**（doc / repaired 根不出现，字段是否存在即「这是表达式结果」的判据）：
   * 该行对应到原文档的规范路径；`null` = 计算值，没有文档来源（如 `map(x => ({...}))` 产出的对象）。
   *
   * 映射走 `core/expression/locate.ts`（最深已知容器 + 相对后缀，ADR-0018 §4 / ADR-0027），
   * 不做逐节点精确：来源映射是 worker 内的 WeakMap，只在 worker 求，页面不解算（ADR-0018 否决过页面侧路径表）。
   */
  originPath?: Path | null;
}

export interface RowWindow {
  rootId: RootId;
  rowVersion: Rev;
  seq: number;
  start: number;
  count: number;
  rows: Row[];
  totalRows: number;
}

export interface Hit {
  path: Path;
  key: string;
  kind: JsonKind;
  preview: string;
  /** 命中目标：键名 / 值显示文本 / 规范路径后缀（ADR-0014 / ADR-0023） */
  field: 'key' | 'value' | 'path';
  /** 行号提示：命中已知可见行时给出（可选） */
  row?: number;
}

export interface SearchOpts {
  caseSensitive?: boolean;
  /** 正则模式：query 按 ECMAScript RegExp 解释；`Aa` 只决定 `i` flag（ADR-0014） */
  regex?: boolean;
  /**
   * 全字匹配（#53 / ADR-0014 修订）：词 = ASCII `[A-Za-z0-9_]`，边界只在查询首/尾是词字符时
   * 强制那一侧（中文查询退化为包含匹配）；与正则叠加走匹配后置边界检查；路径模式忽略。
   */
  wholeWord?: boolean;
  keysOnly?: boolean;
  /** 命中上限，默认 50,000（超过则 truncated） */
  limit?: number;
}

export interface SearchResult {
  docRevision: Rev;
  hits: Hit[];
  total: number;
  truncated: boolean;
}

/* ------------------- 文档概要采样（#43 / ADR-0025 §5） ------------------- */

/** 字段统计项（#28 / ADR-0025 §5）。 */
export interface FieldStat {
  name: string;
  /** 该路径容器实例中含此成员的个数（对象路径通常 1；数组路径 = 取样元素数） */
  freq: number;
  /** 多类型混用 → 'mixed' */
  kind: JsonKind | 'mixed';
}

/** 路径样本：根 → 容器的键路径（数组下标不参与，根 = []）及其成员字段（ADR-0025 §5）。 */
export interface PathSample {
  /** 根 → 容器的键路径（数组下标不参与；根 = []） */
  segments: string[];
  kind: 'object' | 'array';
  /** 采样到的该路径容器实例数（对象路径通常 1；数组路径 = 取样元素个数） */
  samples: number;
  /** freq 降序、同频首次出现序 */
  members: FieldStat[];
}

/**
 * 文档概要采样结果（`profile` 命令回包；worker 侧 `buildDocumentProfile` 产出，ADR-0025 §5）。
 *
 * 一次采样两处消费：右栏「文档概要」（Slice B）与表达式补全（`complete` 在 worker 内查缓存）。
 */
export interface DocumentProfile {
  rootKind: JsonKind;
  /** 精确节点数（口径 = countDocumentNodes：`{a:1}`=2、`[1,2,3]`=4） */
  nodeCount: number;
  /** 最大嵌套深度（根 = 1；`{a:1}` → 2） */
  maxDepth: number;
  /** 字段收集是否只覆盖了一部分节点（>50k 节点 / 数组取样） */
  sampled: boolean;
  /** 实际参与字段收集的节点数（≤ PROFILE_NODE_BUDGET） */
  sampledNodes: number;
  /** 路径 / 字段条目是否被上限截断 */
  truncated: boolean;
  /** 至少一条：根（segments = []）；按路径首次出现序 */
  paths: PathSample[];
}

/* ------------------------- 表达式视图（#12 / #27 / ADR-0018） ------------------------- */

/** 高级预算档位（设置面板第 11 项，ADR-0018 §6）；标准为默认。 */
export type ExprBudgetLevel = 'loose' | 'standard' | 'strict';

/**
 * 表达式引擎错误码（ADR-0018 §2 / §5）。**引擎只给 code + params**，文案在外层
 * （`view/expression-copy.ts`），中英对照表见 #12 spec §7。
 */
export type ExprErrorCode =
  | 'PARSE_ERR_SYNTAX'
  | 'PARSE_ERR_ROOT_SHAPE'
  | 'STATIC_ERR_NODE'
  | 'STATIC_ERR_CALL'
  | 'EVAL_SHAPE_ERROR'
  | 'EVAL_UNKNOWN_FIELD'
  | 'EVAL_STEP_LIMIT'
  | 'EVAL_TIME_LIMIT'
  | 'EVAL_ILLEGAL_CALL'
  /** 超大整数（BigInt）与普通数字混算 / Math.* 收到 BigInt（ADR-0020；对齐原生 TypeError） */
  | 'EVAL_MIXED_NUMBER'
  /** BigInt 除以/模零（原生 RangeError；ADR-0020 §6） */
  | 'EVAL_DIV_BY_ZERO'
  | 'RESULT_TRUNCATED';

/** 引擎错误（用户可改表达式重试 → 走**正常回包**，不是 CoreError）。 */
export interface ExprError {
  code: ExprErrorCode;
  /** 文案参数（节点类型 / 方法名 / 字段名 / 预算数值等；约定见 ADR-0018 §5.3） */
  params?: (string | number)[];
  /** 表达式文本内的 1-based 行列（parse 错误取 acorn loc；运行时取当前 AST 节点 loc） */
  line?: number;
  column?: number;
  /** `EVAL_UNKNOWN_FIELD` 的拼写纠错候选（最多 3 条） */
  candidates?: string[];
}

/**
 * 求值成功回包：结果是一个新的视图根 `expr:N`（元素**引用**原文档节点，不复制；ADR-0018 §4）。
 * 页面拿 `rootId + rowVersion + totalRows` 直接 `rowSource.setRoot()`。
 */
export interface EvalSuccess {
  ok: true;
  rootId: RootId;
  /** 执行时的文档版本；与当前 docRevision 不一致 = stale（不自动重跑） */
  docRevision: Rev;
  rowVersion: Rev;
  totalRows: number;
  /** 结果顶层子项数（标量 = 0） */
  count: number;
  kind: JsonKind;
  /** 求值耗时（worker 内 ms：parse + validate + walk） */
  ms: number;
  steps: number;
  /** true = 结果（或中间容器）被预算截断；导出/复制带标记 */
  truncated: boolean;
  /** 严格模式关闭时，元素内部缺字段被跳过（省略）的条数；严格模式恒 0 */
  skipped: number;
}

/** 求值回包（`eval`）。引擎级失败是正常回包；根不存在等协议错误仍抛 CoreError。 */
export type EvalReply = EvalSuccess | { ok: false; error: ExprError };

/**
 * 补全项右侧说明的**结构化形状**（#45 / ADR-0026 §4）：worker 不拼语言，只给语义。
 * 页面按当前界面语言格式化成 CM6 的 `detail` 字符串（`i18n/format.ts`）。
 */
export type CompletionDetail =
  | { scope: 'root-field'; kind: JsonKind }
  | { scope: 'root-field-plain' }
  | { scope: 'sampled-field'; kind: JsonKind | 'mixed'; freq: number; samples: number }
  | { scope: 'global' }
  | { scope: 'math-method' }
  | { scope: 'array-method' }
  | { scope: 'string-method' }
  | { scope: 'json-method' }
  | { scope: 'property' };

/** 静态补全项（CM6 `@codemirror/autocomplete` 形态；数据源在 worker）。 */
export interface ExprCompletion {
  label: string;
  kind: 'field' | 'method' | 'global' | 'keyword';
  /** 插入文本；缺省 = label */
  insertText?: string;
  /** 右侧说明（结构化，由页面本地化） */
  detail?: CompletionDetail;
}

/** 补全回包（`complete`）。 */
export interface CompleteReply {
  items: ExprCompletion[];
}

/**
 * 结果行 → 原文档路径（`exprLocate`）：映射只在 worker 保留，按需查询。
 * `null` = 该行是计算值（无来源）或在结果中不可定位。
 */
export interface ExprLocateReply {
  path: Path | null;
}

/** 修复状态（ADR-0004 §6 / 修订 2026-11-03）：none=原文本可解析、repaired=已语法闭合、unrepairable=非 EOF 形态 */
export type RepairStatus = 'none' | 'repaired' | 'unrepairable';

/** 修复计数（摘要用；零项省略） */
export interface RepairCounts {
  /** 补的 `}` / `]` 个数 */
  brackets: number;
  /** 补的结束引号个数 */
  quotes: number;
  /** 删掉的尾逗号个数 */
  commas: number;
  /** 删掉的字符总数（含尾逗号；即所有 delete op 的 text.length 之和） */
  deletedChars: number;
}

/**
 * 一条修复说明的**结构化形状**（#45 / ADR-0026 §4）：worker 只给语义，页面按界面语言格式化。
 * 与旧中文 note 逐条一一对应（见 `core/repair.ts` 的 note 生成点）。
 */
export type RepairNote =
  | { code: 'trailing-comma' }
  | { code: 'member-no-value' }
  | { code: 'escape-half' }
  | { code: 'string-unclosed' }
  | { code: 'literal-partial'; literal: string }
  | { code: 'number-dropped'; literal: string }
  | { code: 'number-prefix'; literal: string; keep: string }
  | { code: 'key-no-value' }
  | { code: 'dangling-key' }
  | { code: 'closers'; count: number; closers: string; where: string };

/** 一条修复操作；`at` 指向**原文本**偏移（insert 的 at = 原文本长度） */
export interface RepairOp {
  at: number;
  op: 'insert' | 'delete';
  text: string;
  scope: 'container' | 'string' | 'token' | 'member' | 'comma';
  /** 摘要列表逐条展示的说明（结构化，由页面本地化） */
  note: RepairNote;
}

/** 修复 provenance（ADR-0004 §6.3）：挂在 DocumentMeta 上，不随视图切换丢失 */
export interface RepairProvenance {
  status: RepairStatus;
  /** 触发修复的 EOF 位置（= 原文本长度） */
  truncatedAt?: number;
  /** 原 JSON.parse 错误信息 */
  parseError?: string;
  counts?: RepairCounts;
  ops?: RepairOp[];
  /** unrepairable 的原因：not-eof=错误不在末尾 / still-invalid=修复后仍不可解析 */
  unrepairableReason?: 'not-eof' | 'still-invalid';
}

export interface DocumentMeta {
  name: string;
  bytes: number;
  source: 'paste' | 'file' | 'clipboard';
  repair?: RepairProvenance;
  /** 导入格式（ADR-0035）：缺省/`json` = 单值 JSON；`ndjson` = 按行记录数组 */
  format?: 'json' | 'ndjson';
  /** NDJSON 记录数（= 有效记录行数；仅 format='ndjson'） */
  ndjsonLines?: number;
}

/* ------------------------- 节点检查器（ADR-0034） ------------------------- */

/** 面包屑一层：根 → 当前节点；`index` 是它在父容器中的 0-based 位置，`count` = 父容器子项数（根为 0）。 */
export interface BreadcrumbLevel {
  path: Path;
  key: string;
  kind: JsonKind;
  index: number;
  count: number;
}

/** 标量完整显示文本（≤ INSPECT_SCALAR_MAX_CHARS）；容器紧凑截断摘要（≤ INSPECT_CONTAINER_MAX_CHARS）。 */
export type InspectValue =
  | {
      form: 'scalar';
      text: string;
      truncated: boolean;
      charLength: number;
      byteLength: number;
      hasControlBreaks: boolean;
    }
  | { form: 'container'; summary: string; truncated: boolean };

/** 本地语义识别（ADR-0034 §2.2）：Worker 只产出结构化字段，文案由页面按语言格式化。 */
export type ValueRecognition =
  | { kind: 'timestamp'; epochMs: number; unit: 's' | 'ms'; ambiguous: boolean }
  | { kind: 'color'; format: 'hex' | 'rgb' | 'rgba' | 'hsl' | 'hsla'; value: string }
  | {
      kind: 'jwt';
      header: Record<string, unknown>;
      payload: Record<string, unknown>;
      headerText: string;
      payloadText: string;
      timestamps: { claim: 'exp' | 'iat' | 'nbf'; epochMs: number }[];
    }
  | {
      kind: 'base64';
      text: string;
      truncated: boolean;
      byteLength: number;
      embeddedJson?: { rootKind: 'object' | 'array'; count: number };
    }
  | { kind: 'embedded-json'; rootKind: 'object' | 'array'; count: number }
  | { kind: 'url'; url: string; protocol: 'http:' | 'https:'; hostname: string; origin: string };

/** 节点检查器回包（ADR-0034 §2.1）：只读、不推版本；页面按 seq + rootId 丢弃迟到回包。 */
export interface InspectNodeReply {
  rootId: RootId;
  seq: number;
  path: Path;
  kind: JsonKind;
  count: number;
  breadcrumb: BreadcrumbLevel[];
  value: InspectValue;
  recognitions: ValueRecognition[];
}

/** JSON 地图 trail（v1.1） */
export interface MapLevel {
  key: string;
  kind: JsonKind;
  index: number;
  count: number;
  siblings: { key: string; index: number; kind: JsonKind }[];
}

export interface MapTrail {
  rootKind: JsonKind;
  levels: MapLevel[];
  current: { key: string | null; kind: JsonKind; preview: string; path: Path };
  depth: number;
}

export interface NodeStats {
  totalRows: number;
  docRevision: Rev;
  rowVersion: Rev;
}

/* ------------------------- 大纲面板（ADR-0013） ------------------------- */

/** 大纲行：容器的一个子项（键 + 类型 + 项数 + 完整规范路径）。 */
export interface OutlineChild {
  /** 对象键原文 / 数组下标（含方括号，如 `[12]`） */
  key: string;
  /** true = 数组下标样式（与 Row.idx 同口径） */
  idx: boolean;
  kind: JsonKind;
  /** 容器子项数；标量为 0 */
  count: number;
  path: Path;
}

/**
 * 大纲页回包（`outline` 命令）：按容器**分页**返回子项；只读、不推任何版本。
 * 语义：`start`/`count` 夹取；标量路径回 `total: 0`；路径不存在由 core 抛 `BAD_COMMAND`。
 */
export interface OutlineReply {
  rootId: RootId;
  /** 被查询容器自身 */
  path: Path;
  kind: JsonKind;
  /** 该容器子项总数（分页依据） */
  total: number;
  /** 实际生效的起始下标（夹取后） */
  start: number;
  children: OutlineChild[];
}

/* ------------------------- 原始文本视图（ADR-0003 修订） ------------------------- */

/**
 * 原文行布局模式：
 *   - `source`：源码行虚拟化（源文本已有可用行，保留用户原始格式）；
 *   - `pretty`：源文本是 minified / 超长行 → 检查点 pretty 行走器合成规范布局；
 *   - `plain`：源文本非法（截断修复后的文档）→ 按 `\n` 分行 + 每行硬切，纯文本。
 */
export type RawMode = 'source' | 'pretty' | 'plain';

/** 原文行索引元信息（`rawOpen` 回包；不含行文本） */
export interface RawMeta {
  mode: RawMode;
  /** 总行数（滚动条唯一需要的数量） */
  totalLines: number;
  /** 源文本字符数（UTF-16 code unit） */
  chars: number;
  /** 源文本最长行（字符；形状探测结果） */
  maxLineLength: number;
  /** 索引构建耗时（Worker 内 ms；惰性构建，诊断/验收用） */
  buildMs?: number;
  /** true = 源文本非法（修复后的文档），只能按纯文本展示 */
  damaged?: boolean;
}

/** 原文窗口：只回行文本，不物化全文 */
export interface RawWindow {
  rootId: RootId;
  seq: number;
  start: number;
  /** 每行显示文本（≤ RAW_LINE_DISPLAY_MAX 字符；超长行截断显示） */
  lines: string[];
  /** 与 lines 对齐：该行被截掉的字符数（0 / 缺省 = 完整） */
  truncated?: number[];
  totalLines: number;
  mode: RawMode;
}

/** 源文本偏移 → 1-based 源行号（修复摘要 `at` 跳行用） */
export interface RawLocateReply {
  /** 1-based 行号 */
  line: number;
  totalLines: number;
}

/**
 * 原文行 → 树节点（#30 / ADR-0019 双向定位）。
 *
 * `line` 是 1-based **显示行号**（夹取到 `[1, totalLines]` 后的回显）。`path=null` = 该行
 * 没有节点锚点（结构行 `}`/`]`/`,`、空行，或 plain 模式）；`exact=false` = 命中的是容器
 * 开括号（源码行模式下键在上一行、`{`/`[` 单独一行），path 仍是该容器节点。
 * 只读、不推任何版本；plain 模式（截断修复后的源文本）没有可靠的路径映射 → `path=null`。
 */
export interface RawPathAtReply {
  rootId: RootId;
  line: number;
  path: Path | null;
  exact: boolean;
}

/**
 * 树节点 → 原文行（#30 / ADR-0019 双向定位）。
 *
 * `offset` 是节点**锚点**的源文本 UTF-16 偏移：对象成员 = 键起点，数组元素 / 根 = 值起点。
 * `line` 由行索引反查（1-based）。`offset=null` = 源文本里没有这个路径（临时修改新增的节点，
 * 或 plain 模式）。重复键（`JSON.parse` 只留最后一个）取**最后一个**源位置。
 * 只读、不推任何版本。
 */
export interface RawOffsetOfReply {
  rootId: RootId;
  path: Path;
  offset: number | null;
  line: number | null;
}

/** 整份源文本（原文视图「复制原文」用；超 maxBytes 由 core 抛 TOO_LARGE） */
export interface RawSourceReply {
  text: string;
  /** UTF-8 字节数 */
  bytes: number;
}

/* --------------------------- 保真提示（#23 / ADR-0003 修订 2026-11-09） --------------------------- */

/**
 * 一条失真命中（ADR-0003 修订 §3）。
 *
 * `offset` 是**源文本 UTF-16 偏移**，可直接喂 `rawLocate`（跳原文行）。
 * 命中顺序由 core 按源文本出现顺序排好（同源顺序，非字典序）。
 */
export interface FidelityHit {
  kind: 'number' | 'key-order';
  /** 源文本 UTF-16 偏移（数字字面量起点 / 对象 `{` 的位置） */
  offset: number;
  /** ≤48 字符的异常片段（超长截断 + 省略号） */
  snippet: string;
  /** kind==='number' 时的失真类别（整数精度流失已退场，ADR-0020） */
  reason?: 'overflow' | 'underflow';
  /** 「原文 vs 解析后」对照（各自 ≤48 字符；kind==='number'） */
  literal?: string;
  parsed?: string;
}

/**
 * 保真统计（ADR-0003 §4 / ADR-0020 §7）：`number` 是数字类总量，但**必须能按类别分别展示**。
 * 整数精度流失（原 `precision`）已退场——无损 parser 保证整数精确；只剩上溢/下溢两类数字失真。
 */
export interface FidelityCounts {
  /** 数字类失真总量 = overflow + underflow */
  number: number;
  /** 数字上溢（整数超展开位数上限 / 非整数小数上溢 → `Infinity`） */
  overflow: number;
  /** 数字下溢（非整数小数 → `0`，如 `1e-400`） */
  underflow: number;
  /** 整数样式键重排（每对象最多 1 处） */
  keyOrder: number;
  /** = number + keyOrder */
  total: number;
}

/**
 * 保真报告（ADR-0003 修订 §3）：`hits` 只留**源文本顺序最靠前**的 `FIDELITY_MAX_HITS` 条片段，
 * `counts` 始终是**全量**统计（提示文案用精确数量，不能被截断误导）。
 *
 * 取消没有第三种状态：扫描中根被替换/关闭时命令回 `CANCELLED`，app 静默丢弃（ADR 修订 §6）。
 */
export interface FidelityReport {
  status: 'none' | 'found';
  counts: FidelityCounts;
  /** 源文本顺序最靠前的 ≤`FIDELITY_MAX_HITS` 条（截断时 `truncated=true`） */
  hits: FidelityHit[];
  /** true = 命中数超过 hits 长度（被截断） */
  truncated: boolean;
  /** 扫描耗时（Worker 内 ms，诊断/验收用；不进常驻 UI） */
  scanMs: number;
}
