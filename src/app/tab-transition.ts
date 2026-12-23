/**
 * app/tab-transition — 标签转换（Tab Transition）的唯一顺序 owner（候选 02 / ADR-0008 修订 2026-12-21）。
 *
 * 文档标签的生命周期（切换 / 关闭 / 替换 / 新标签落地 / 回空态）在这里排成一条流程：
 * 先让相关 module 离开旧活动标签，再保存仍要保留的标签存档，然后改 WorkspaceState、绑定并恢复
 * 新活动标签，最后交给 shell presenter 重画。各参与者在 main 的同一处注册，只声明自己关心的阶段；
 * WorkspaceState 仍只做纯数据状态机，TabViewState 仍只管每标签视图存档的搬运。
 *
 * 纯 TS、零 DOM import：workspace / DocSession / shell 全部注入；单测用真实 WorkspaceState 与
 * 假参与者 / 假端口即可钉住顺序、无操作守卫、确认拒绝与落地失败回退。
 */
import type { LoadReply } from '../protocol/messages';
import type { DocSession, LandingPlan } from './doc-session';
import type { TabInput, TabState, WorkspaceState } from '../viewmodel/workspace-state';

/** 旧活动标签为什么离开（仅活动标签会收到 leave）。 */
export type TabLeaveKind = 'switch' | 'close' | 'replace' | 'open-new';

/** 新活动标签是怎样进入的。 */
export type TabEnterKind = 'switch' | 'close-neighbor' | 'replace' | 'open-new';

export type CloseTabResult = 'closed' | 'declined' | 'missing';

export interface TabLeaveContext {
  readonly tab: TabState;
  readonly kind: TabLeaveKind;
}

export interface TabEnterContext {
  readonly kind: TabEnterKind;
  /** 仅 replace / open-new 有值（DocSession.land 的落地计划）。 */
  readonly plan: LandingPlan | null;
}

/**
 * 参与一次标签转换的模块适配器。所有 hook 都是同步的；同一阶段内按注册顺序调用。
 * - leave：旧活动标签仍活跃，清掉瞬时 UI / 在途工作；
 * - archive：仅切到另一个保留标签或开新标签时，保存旧活动标签的视图存档；
 * - removed / replaced：WorkspaceState 已变更后的按标签通知；
 * - enter：新活动标签已由 shell.bind 绑定，恢复本参与者的每标签状态；
 * - empty：工作区已空，清空/关闭本参与者的状态。
 */
export interface TabTransitionParticipant {
  leave?(ctx: TabLeaveContext): void;
  archive?(tab: TabState): void;
  removed?(tabId: string): void;
  replaced?(tabId: string): void;
  enter?(tab: TabState, ctx: TabEnterContext): void;
  empty?(): void;
}

/** main 的薄 presenter 端口：只做固定绑定与 DOM 重画，不再决定转换顺序。 */
export interface TabTransitionShell {
  /** 固定绑定：runtime 引用、DocSession 恢复、meta / selected 等。 */
  bind(tab: TabState): void;
  /** 渲染新活动标签（ctx.kind 区分恢复已有标签还是新文档落地）。 */
  present(tab: TabState, ctx: TabEnterContext): void;
  /** 渲染空态（含空态焦点）。 */
  presentEmpty(): void;
  focusTree(): void;
  /** 新标签放不下：沿用既有导入层隐藏 + 上限 toast，不碰当前活动标签。 */
  rejectLoaded(): void;
}

export interface TabTransitionDeps {
  /** 窄工作区端口（真实对象是 WorkspaceState）。 */
  workspace: Pick<
    WorkspaceState,
    'active' | 'activeId' | 'size' | 'max' | 'get' | 'add' | 'activate' | 'replace' | 'remove'
  >;
  /** 只用于新文档落地的 DocSession.land；其余绑定由 shell.bind 负责。 */
  session: Pick<DocSession, 'land'>;
  /** 同一注册点；同一阶段内按数组顺序执行。 */
  participants: readonly TabTransitionParticipant[];
  shell: TabTransitionShell;
  /** 未保存修改确认（force 时绕过）；返回 false 时不得产生任何转换副作用。 */
  confirmClose(tab: TabState): boolean | Promise<boolean>;
  /** closeRoot 释放（fire-and-forget；失败不影响转换）。 */
  releaseRoot(rootId: string): void;
}

type Phase = 'leave' | 'archive' | 'removed' | 'replaced' | 'enter' | 'empty';

export class TabTransition {
  private readonly d: TabTransitionDeps;

  constructor(deps: TabTransitionDeps) {
    this.d = deps;
  }

  /**
   * 切到已有标签：离开旧标签 → 存档旧标签 → 激活 → 绑定/恢复/呈现新标签。
   * 同标签或未知标签是无操作，返回 false。
   */
  switchTab(tabId: string): boolean {
    const w = this.d.workspace;
    if (tabId === w.activeId || !w.get(tabId)) return false;
    const old = w.active();
    if (old) {
      this.run('leave', { tab: old, kind: 'switch' });
      this.run('archive', old);
    }
    w.activate(tabId);
    this.enter(w.active()!, 'switch');
    return true;
  }

  /**
   * 关闭标签。主动关闭先离开旧标签（不存档——标签即将消失），然后移除、通知、释放根；
   * 关到空态走 empty 阶段，关的是活动标签且还有标签则恢复相邻标签；关非活动标签不触发视图转换。
   */
  async closeTab(tabId: string, opts: { force?: boolean } = {}): Promise<CloseTabResult> {
    const w = this.d.workspace;
    const tab = w.get(tabId);
    if (!tab) return 'missing';
    if (!opts.force && !(await this.d.confirmClose(tab))) return 'declined';

    const wasActive = w.activeId === tabId;
    if (wasActive) this.run('leave', { tab, kind: 'close' });
    const removed = w.remove(tabId)!;
    this.run('removed', tabId);
    this.d.releaseRoot(removed.removed.rootId);

    if (w.size === 0) {
      this.run('empty');
      this.d.shell.presentEmpty();
      return 'closed';
    }
    if (!wasActive) {
      this.d.shell.focusTree();
    } else {
      this.enter(w.active()!, 'close-neighbor');
    }
    return 'closed';
  }

  /**
   * 一次 load 回包落地（已在 main 等完 core.load）。顺序：
   * 容量预检 →（必要时）离开 + 存档旧标签 → add/replace →（replace）通知 replaced → land
   * →（replace）释放旧根 → bind → enter → present → focus。容量不足时不产生 leave/archive/replace 副作用。
   */
  documentLoaded(reply: LoadReply, target: 'replace' | 'new-tab'): boolean {
    const w = this.d.workspace;
    const active = w.active();
    const replace = target === 'replace' && active !== null;

    // 新标签/首个文档先判容量：放不下就在任何离开、存档、替换之前退出。
    if (!replace && w.size >= w.max) {
      this.reject(reply.rootId);
      return false;
    }

    if (active) {
      this.run('leave', { tab: active, kind: replace ? 'replace' : 'open-new' });
      if (!replace) this.run('archive', active);
    }

    const input: TabInput = {
      rootId: reply.rootId,
      name: reply.meta.name,
      bytes: reply.meta.bytes,
      meta: reply.meta,
      docRevision: reply.docRevision,
      rowVersion: reply.rowVersion,
      totalRows: reply.totalRows,
    };
    const oldRootId = replace ? active.rootId : null;
    const tab = replace ? w.replace(active.id, input) : w.add(input);
    if (!tab) {
      this.reject(reply.rootId);
      return false;
    }
    if (replace) this.run('replaced', tab.id);
    const plan = this.d.session.land(reply, { kind: 'document' });
    if (oldRootId !== null && oldRootId !== reply.rootId) this.d.releaseRoot(oldRootId);
    this.enter(tab, replace ? 'replace' : 'open-new', plan);
    return true;
  }

  /* ------------------------------- internals ------------------------------- */

  private reject(rootId: string): void {
    this.d.releaseRoot(rootId);
    this.d.shell.rejectLoaded();
  }

  /** 同一阶段按注册顺序调用参与者 hook；类型由 scheduler 调用点自己约束。 */
  private run<K extends Phase>(
    hook: K,
    ...args: Parameters<NonNullable<TabTransitionParticipant[K]>>
  ): void {
    for (const participant of this.d.participants) {
      const handler = participant[hook] as
        | ((...a: Parameters<NonNullable<TabTransitionParticipant[K]>>) => void)
        | undefined;
      handler?.(...args);
    }
  }

  /** 绑定 → restore 参与者 → 呈现 → 焦点。 */
  private enter(tab: TabState, kind: TabEnterKind, plan: LandingPlan | null = null): void {
    const ctx: TabEnterContext = { kind, plan };
    this.d.shell.bind(tab);
    this.run('enter', tab, ctx);
    this.d.shell.present(tab, ctx);
    this.d.shell.focusTree();
  }
}
