/**
 * app/onboarding-session — 新手首访会话（Onboarding Session）的唯一 owner。
 *
 * 职责（ADR-0008 修订 2026-12-21）：
 * - 欢迎条显隐、`onboardingDone` 写入；
 * - 示例标签的私有身份（不写 WorkspaceState / TabState）、复用、重播与 8 标签上限；
 * - 新手导览 controller 的懒加载、启动、停止与中断；
 * - 示例 JSON 的选择与懒加载；实际打开文档仍经注入的 `openSample` 端口走现有导入管线。
 *
 * 边界：零 DOM import，不 import core，不订阅 WorkspaceState。外部入口与标签转换向本模块发
 * 语义信号；本模块通过端口写 DOM / 切面板 / 开文档，main.ts 只做装配。
 */
import type {
  OnboardingTourController,
  TourEndReason,
  TourHost,
} from '../view/onboarding/onboarding-tour';

/** 只读的工作区查询端口（不把 WorkspaceState 整块交出去）。 */
export interface OnboardingWorkspacePort {
  activeTabId(): string | null;
  tabIds(): readonly string[];
  hasTab(tabId: string): boolean;
  /** 空工作区也允许建第一个标签。 */
  canOpenTab(): boolean;
  maxTabs(): number;
}

export interface OnboardingSettingsPort {
  onboardingDone(): boolean;
  markOnboardingDone(): void;
}

export interface OnboardingWelcomePort {
  setVisible(visible: boolean): void;
}

export interface OnboardingSampleDocument {
  data: string;
  name: string;
  target: 'new-tab';
}

export interface OnboardingSessionPorts {
  workspace: OnboardingWorkspacePort;
  settings: OnboardingSettingsPort;
  welcome: OnboardingWelcomePort;
  /** 打开示例文档并返回落地的标签 id；失败返回 null。装配处适配现有 importBuffer。 */
  openSample(document: OnboardingSampleDocument): Promise<string | null>;
  switchTab(tabId: string): void;
  showTabLimit(maxTabs: number): void;
  setPanel: TourHost['setPanel'];
  setViewMode: TourHost['setViewMode'];
  focusTree(): void;
  loadTour(host: TourHost): Promise<OnboardingTourController>;
}

export interface OnboardingStartOptions {
  /** 页面由网页选区导入打开：首次欢迎条退让，但不算 onboardingDone（ADR-0032）。 */
  incoming?: boolean;
}

interface SampleAttempt {
  readonly seq: number;
  readonly knownTabIds: ReadonlySet<string>;
  readonly promise: Promise<boolean>;
}

export class OnboardingSession {
  private readonly ports: OnboardingSessionPorts;
  /** 示例标签的页面侧身份；只活在本会话，不持久化、不进 WorkspaceState。 */
  private sampleTabId: string | null = null;
  private tour: OnboardingTourController | null = null;
  private tourLoading: Promise<OnboardingTourController> | null = null;
  private welcomeVisible = false;
  private incomingSuppressed = false;
  /** 在途示例打开；同时只有一个。 */
  private sampleAttempt: SampleAttempt | null = null;
  /** 示例/导览启动尝试的代次；用户导入、标签移除/替换或切走标签会作废旧代次。 */
  private attemptSeq = 0;
  private tourStart: Promise<void> | null = null;

  constructor(ports: OnboardingSessionPorts) {
    this.ports = ports;
  }

  /**
   * 启动首访会话：只决定欢迎条显隐，不主动播导览。
   * `incoming` 隐藏首次欢迎条，但保留 onboardingDone=false；等首访提示真正被消费再写。
   */
  start(opts: OnboardingStartOptions = {}): void {
    this.incomingSuppressed = opts.incoming === true;
    this.syncWelcome(this.ports.workspace.activeTabId());
  }

  /** 欢迎条「忽略」：隐藏并记为已看过（保留示例与活动栏重播入口）。 */
  dismissWelcome(): void {
    this.markDone();
  }

  /** 空态「加载示例」：隐藏欢迎条、打开/复用示例标签，但不自动开始导览。 */
  openSample(): Promise<boolean> {
    this.dismissWelcome();
    return this.ensureSample();
  }

  /**
   * 开始或重播导览。重复触发共享同一次在途启动（示例打开 + 导览懒加载）；
   * 若在途尝试被中断，迟到结果不会 start 导览。
   */
  startTour(): Promise<void> {
    if (this.tourStart) return this.tourStart;
    const task = this.runStartTour().finally(() => {
      this.tourStart = null;
    });
    this.tourStart = task;
    return task;
  }

  /** 导览刷新到当前语言（由 app 的全量重渲染调用；未加载导览时 no-op）。 */
  refreshLocale(): void {
    this.tour?.refreshLocale();
  }

  /** 用户开始一次外部导入（粘贴/拖放/导入按钮/⌘O）：立即停导览并作废在途首访尝试。 */
  userImportStarted(): void {
    this.attemptSeq += 1;
    this.stopTour();
  }

  /** 活动标签变了（切换 / 新文档落地 / 回空态）。session 自己打开示例产生的激活会被识别。 */
  tabChanged(activeTabId: string | null): void {
    const attempt = this.sampleAttempt;
    if (attempt) {
      const expectedNewSampleTab =
        activeTabId !== null &&
        activeTabId !== this.sampleTabId &&
        !attempt.knownTabIds.has(activeTabId);
      const internalSwitchToSample = activeTabId !== null && activeTabId === this.sampleTabId;
      if (!expectedNewSampleTab && !internalSwitchToSample) this.attemptSeq += 1;
    } else if (this.tourStart) {
      // 示例已打开、导览还在懒加载：此时任何标签变化都不是本次启动的预期激活。
      this.attemptSeq += 1;
    }

    if (activeTabId !== null) this.incomingSuppressed = false;
    if (this.tour?.isActive() && activeTabId !== this.sampleTabId) this.stopTour();
    // 现有行为：首次文档落地时若欢迎条还可见，导入动作等同于 dismiss（写 onboardingDone）。
    if (activeTabId !== null && this.welcomeVisible) this.markDone();
    this.syncWelcome(activeTabId);
  }

  /** 一个标签被关闭：示例身份清掉；在途尝试作废。导览若还开着则停。 */
  tabRemoved(tabId: string): void {
    if (this.sampleAttempt || this.tourStart) this.attemptSeq += 1;
    if (tabId === this.sampleTabId) {
      this.sampleTabId = null;
      this.stopTour();
    }
  }

  /** 一个标签的文档被替换：示例身份清掉；在途尝试作废。导览若还开着则停。 */
  tabReplaced(tabId: string): void {
    if (this.sampleAttempt || this.tourStart) this.attemptSeq += 1;
    if (tabId === this.sampleTabId) {
      this.sampleTabId = null;
      this.stopTour();
    }
  }

  /* ------------------------------- internals ------------------------------- */

  private async runStartTour(): Promise<void> {
    this.dismissWelcome();
    const ready = await this.ensureSample();
    if (!ready) return;
    const seq = this.attemptSeq;
    const tour = await this.loadTour();
    // 导览懒加载期间用户已开始导入/切走标签：迟到导览不得再出现。
    if (seq !== this.attemptSeq) return;
    tour.start(0);
  }

  /** 示例打开单飞：同一时刻只发一次；重复触发共享同一个 promise。 */
  private ensureSample(): Promise<boolean> {
    if (this.sampleAttempt) return this.sampleAttempt.promise;
    const seq = ++this.attemptSeq;
    const knownTabIds = new Set(this.ports.workspace.tabIds());
    const promise = this.performSampleOpen(seq).finally(() => {
      if (this.sampleAttempt?.seq === seq) this.sampleAttempt = null;
    });
    this.sampleAttempt = { seq, knownTabIds, promise };
    return promise;
  }

  private async performSampleOpen(seq: number): Promise<boolean> {
    // 1) 复用已有示例标签（重播/再次点「加载示例」）；切回它不算用户导入中断。
    if (this.sampleTabId && this.ports.workspace.hasTab(this.sampleTabId)) {
      const tabId = this.sampleTabId;
      this.ports.switchTab(tabId);
      return seq === this.attemptSeq && this.ports.workspace.activeTabId() === tabId;
    }

    // 2) 8 标签软上限：空工作区由 canOpenTab() 放行；满额沿用现有 toast，不先解析示例。
    if (!this.ports.workspace.canOpenTab()) {
      this.ports.showTabLimit(this.ports.workspace.maxTabs());
      return false;
    }

    // 3) 示例 JSON 继续走动态 import，保住首帧预算（ADR-0032 §5）。
    const { SAMPLE_DOC_JSON, SAMPLE_DOC_NAME } = await import('../view/onboarding/sample-doc');
    if (seq !== this.attemptSeq) return false;

    // 4) 实际打开走装配处注入的现有导入管线；它返回新标签 id 或 null。
    const openedTabId = await this.ports.openSample({
      data: SAMPLE_DOC_JSON,
      name: SAMPLE_DOC_NAME,
      target: 'new-tab',
    });
    if (seq !== this.attemptSeq || openedTabId === null) return false;
    if (!this.ports.workspace.hasTab(openedTabId)) return false;
    // 被中断后打开出来的孤儿标签仍可作为普通文档，但不再被认作示例。
    this.sampleTabId = openedTabId;
    return true;
  }

  private loadTour(): Promise<OnboardingTourController> {
    if (this.tour) return Promise.resolve(this.tour);
    if (!this.tourLoading) {
      const host: TourHost = {
        setPanel: (panel) => this.ports.setPanel(panel),
        setViewMode: (mode) => this.ports.setViewMode(mode),
        onEnd: (reason: TourEndReason) => this.handleTourEnd(reason),
      };
      const loading = this.ports
        .loadTour(host)
        .then((tour) => {
          this.tour = tour;
          return tour;
        })
        .finally(() => {
          this.tourLoading = null;
        });
      this.tourLoading = loading;
    }
    return this.tourLoading;
  }

  private handleTourEnd(_reason: TourEndReason): void {
    this.ports.focusTree();
  }

  private stopTour(): void {
    this.tour?.stop('abort');
  }

  private markDone(): void {
    if (!this.ports.settings.onboardingDone()) this.ports.settings.markOnboardingDone();
    this.setWelcomeVisible(false);
  }

  private syncWelcome(activeTabId: string | null): void {
    const visible =
      activeTabId === null &&
      !this.ports.settings.onboardingDone() &&
      !this.incomingSuppressed;
    this.setWelcomeVisible(visible);
  }

  private setWelcomeVisible(visible: boolean): void {
    if (this.welcomeVisible === visible) return;
    this.welcomeVisible = visible;
    this.ports.welcome.setVisible(visible);
  }
}
