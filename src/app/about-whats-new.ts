/**
 * app/about-whats-new — 关于 / 更新说明（About / What's New）的唯一生命周期 owner
 * （候选 04 / ADR-0008 修订 2026-12-21）。
 *
 * 收口 `pending` 判定后的消费、未读态、modal 懒加载、按钮路由与文案重画。
 * 纯启动判定留在 `whats-new.ts`（只读、不消费）；SW 的安装 / 更新写入仍走
 * `recordInstallEvent`。本模块零 DOM import，presenter 与 modal loader 由 main 注入。
 */
import type { AboutModalController, AboutOpenOptions } from '../view/about/about-modal';
import type { ReleaseCatalog } from '../view/about/release-catalog';
import type { ViewStateStore } from './storage';
import { clearPendingWhatsNew, decideStartupWhatsNew } from './whats-new';

export type AboutModalLoader = () => Promise<AboutModalController>;

export interface AboutWhatsNewOptions {
  store: ViewStateStore;
  /** 版本号 / 可用版本 / locale 加载的唯一来源；currentVersion 在装配时注入。 */
  catalog: Pick<ReleaseCatalog, 'currentVersion' | 'hasReleaseNotes'>;
  /** 本次是否由网页右键选区导入（#incoming=）打开。 */
  isIncoming: boolean;
  /** location.search；只用于 `?whatsnew=1` 本地预览。 */
  search?: string;
  /** 首次真正打开时才加载 view adapter（production 里是动态 import）。 */
  loadModal: AboutModalLoader;
  /** 活动栏 i 按钮的未读文案 / 圆点 presenter。 */
  presentUnread: (unread: boolean) => void;
}

export class AboutWhatsNewController {
  private readonly opts: AboutWhatsNewOptions;
  private modal: AboutModalController | null = null;
  private modalPromise: Promise<AboutModalController> | null = null;
  private unread = false;

  constructor(opts: AboutWhatsNewOptions) {
    this.opts = opts;
  }

  /**
   * 启动：按 `?whatsnew=1 > 匹配的 pending > 选区导入红点` 的优先级打开或点亮红点。
   * 只有 modal 真正打开成功之后才消费 `pending`；失败保留标记（并在来自 pending 时点亮红点，
   * 用户可点击重试，下次正常启动也仍会再次判定）。
   */
  async start(): Promise<void> {
    const decision = await decideStartupWhatsNew({
      store: this.opts.store,
      currentVersion: this.opts.catalog.currentVersion,
      hasReleaseNotes: this.opts.catalog.hasReleaseNotes,
      isIncoming: this.opts.isIncoming,
      search: this.opts.search,
    });
    if (decision.action === 'none') {
      if (decision.clearPending) await clearPendingWhatsNew(this.opts.store);
      return;
    }
    if (decision.action === 'dot') {
      this.setUnread(true);
      return;
    }
    const opened = await this.open({
      tab: 'changelog',
      highlightVersion: this.opts.catalog.currentVersion,
    });
    if (!opened) {
      if (decision.consumePending) this.setUnread(true);
      return;
    }
    if (decision.consumePending) await clearPendingWhatsNew(this.opts.store);
  }

  /**
   * 活动栏 i 按钮：有未读 → 更新日志（高亮当前版本）并在成功打开后清未读 / pending；
   * 无未读 → 普通关于页。打开失败不清任何标记。
   */
  async openFromButton(): Promise<void> {
    if (this.unread) {
      const opened = await this.open({
        tab: 'changelog',
        highlightVersion: this.opts.catalog.currentVersion,
      });
      if (!opened) return;
      this.setUnread(false);
      await clearPendingWhatsNew(this.opts.store);
      return;
    }
    await this.open({ tab: 'about' });
  }

  /** 全量改语言：重画按钮文案（未读状态不丢），已打开的 modal 刷新文案 / 发布说明。 */
  refreshLocale(): void {
    this.opts.presentUnread(this.unread);
    if (this.modal?.isOpen()) {
      void this.modal.relabel().catch(() => undefined);
    }
  }

  isUnread(): boolean {
    return this.unread;
  }

  private setUnread(unread: boolean): void {
    if (this.unread === unread) return;
    this.unread = unread;
    this.opts.presentUnread(unread);
  }

  private async open(options: AboutOpenOptions): Promise<boolean> {
    try {
      const modal = await this.ensureModal();
      await modal.open(options);
      return true;
    } catch {
      return false;
    }
  }

  /** modal 懒加载单飞；loader 失败后清掉在途 promise，下一次动作可重试。 */
  private async ensureModal(): Promise<AboutModalController> {
    if (this.modal) return this.modal;
    if (!this.modalPromise) {
      this.modalPromise = this.opts
        .loadModal()
        .then((modal) => {
          this.modal = modal;
          return modal;
        })
        .finally(() => {
          this.modalPromise = null;
        });
    }
    return this.modalPromise;
  }
}
