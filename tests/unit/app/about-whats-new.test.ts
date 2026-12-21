/**
 * tests/unit/app/about-whats-new — About / What's New controller 的生命周期单测
 * （候选 04 / ADR-0008 修订 2026-12-21）。
 *
 * 穿过 app module 的 interface：真实 store fake、注入的 modal 与 presenter；
 * 不触 DOM、不引 jsdom。纯启动判定本身另在 tests/unit/view/about-whats-new.test.ts。
 */
import { describe, expect, it } from 'vitest';
import { AboutWhatsNewController } from '../../../src/app/about-whats-new';
import type { ViewStateStore } from '../../../src/app/storage';
import { WHATS_NEW_PENDING_KEY } from '../../../src/app/whats-new';
import type { AboutModalController, AboutOpenOptions } from '../../../src/view/about/about-modal';
import { createReleaseCatalog } from '../../../src/view/about/release-catalog';

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('condition was not met in time');
}

class FakeModal implements AboutModalController {
  opens: AboutOpenOptions[] = [];
  relabels = 0;
  failNextOpen = false;
  openGate: Promise<void> | null = null;
  private opened = false;

  async open(options: AboutOpenOptions = {}): Promise<void> {
    this.opens.push(options);
    if (this.openGate) await this.openGate;
    if (this.failNextOpen) {
      this.failNextOpen = false;
      throw new Error('open failed');
    }
    this.opened = true;
  }

  close(): void {
    this.opened = false;
  }

  isOpen(): boolean {
    return this.opened;
  }

  async relabel(): Promise<void> {
    this.relabels += 1;
  }

  destroy(): void {
    this.opened = false;
  }
}

interface Harness {
  controller: AboutWhatsNewController;
  bag: Map<string, unknown>;
  modal: FakeModal;
  loads: string[];
  unreadCalls: boolean[];
  failNextLoad(): void;
}

function makeHarness(
  init: {
    pending?: string;
    incoming?: boolean;
    search?: string;
    version?: string;
  } = {},
): Harness {
  const bag = new Map<string, unknown>();
  if (init.pending !== undefined) bag.set(WHATS_NEW_PENDING_KEY, init.pending);
  const store: ViewStateStore = {
    async get<T>(key: string): Promise<T | undefined> {
      return bag.get(key) as T | undefined;
    },
    async set<T>(key: string, value: T): Promise<void> {
      bag.set(key, value);
    },
    async remove(key: string): Promise<void> {
      bag.delete(key);
    },
  };
  const modal = new FakeModal();
  const loads: string[] = [];
  const unreadCalls: boolean[] = [];
  const version = init.version ?? '0.1.0';
  let loadError: Error | null = null;
  const controller = new AboutWhatsNewController({
    store,
    catalog: createReleaseCatalog(version),
    isIncoming: init.incoming ?? false,
    search: init.search ?? '',
    loadModal: async () => {
      loads.push(version);
      if (loadError) {
        const error = loadError;
        loadError = null;
        throw error;
      }
      return modal;
    },
    presentUnread: (unread) => unreadCalls.push(unread),
  });
  return {
    controller,
    bag,
    modal,
    loads,
    unreadCalls,
    failNextLoad() {
      loadError = new Error('chunk load failed');
    },
  };
}

describe('app/about-whats-new — About / What\'s New controller', () => {
  it('正常启动：modal 真正打开后才消费匹配的 pending，参数是更新日志 + 当前版本', async () => {
    const h = makeHarness({ pending: '0.1.0' });
    let release!: () => void;
    h.modal.openGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const task = h.controller.start();
    await until(() => h.modal.opens.length === 1);
    expect(h.loads).toEqual(['0.1.0']);
    expect(h.modal.opens).toEqual([{ tab: 'changelog', highlightVersion: '0.1.0' }]);
    expect(h.bag.get(WHATS_NEW_PENDING_KEY)).toBe('0.1.0');
    expect(h.controller.isUnread()).toBe(false);

    release();
    await task;
    expect(h.bag.has(WHATS_NEW_PENDING_KEY)).toBe(false);
    expect(h.unreadCalls).toEqual([]);
  });

  it('选区导入启动：不加载 modal，只点亮红点；点击后打开更新日志并消费 pending', async () => {
    const h = makeHarness({ pending: '0.1.0', incoming: true });
    await h.controller.start();
    expect(h.loads).toEqual([]);
    expect(h.modal.opens).toEqual([]);
    expect(h.controller.isUnread()).toBe(true);
    expect(h.unreadCalls).toEqual([true]);
    expect(h.bag.get(WHATS_NEW_PENDING_KEY)).toBe('0.1.0');

    await h.controller.openFromButton();
    expect(h.modal.opens).toEqual([{ tab: 'changelog', highlightVersion: '0.1.0' }]);
    expect(h.controller.isUnread()).toBe(false);
    expect(h.unreadCalls).toEqual([true, false]);
    expect(h.bag.has(WHATS_NEW_PENDING_KEY)).toBe(false);
  });

  it('?whatsnew=1：打开更新日志但保留真实 pending，下次正常启动仍会处理', async () => {
    const h = makeHarness({ pending: '0.1.0', search: '?whatsnew=1' });
    await h.controller.start();
    expect(h.modal.opens).toEqual([{ tab: 'changelog', highlightVersion: '0.1.0' }]);
    expect(h.bag.get(WHATS_NEW_PENDING_KEY)).toBe('0.1.0');
    expect(h.controller.isUnread()).toBe(false);
  });

  it('热修版本 / 不匹配的 pending：静默清除，不加载 modal、不亮红点', async () => {
    const h = makeHarness({ pending: '0.1.2', version: '0.1.0' });
    await h.controller.start();
    expect(h.bag.has(WHATS_NEW_PENDING_KEY)).toBe(false);
    expect(h.loads).toEqual([]);
    expect(h.unreadCalls).toEqual([]);
  });

  it('未读点击打开失败：未读与 pending 都保留；重试成功后才清掉', async () => {
    const h = makeHarness({ pending: '0.1.0', incoming: true });
    await h.controller.start();
    h.modal.failNextOpen = true;
    await h.controller.openFromButton();
    expect(h.controller.isUnread()).toBe(true);
    expect(h.bag.get(WHATS_NEW_PENDING_KEY)).toBe('0.1.0');
    expect(h.unreadCalls).toEqual([true]);

    await h.controller.openFromButton();
    expect(h.controller.isUnread()).toBe(false);
    expect(h.bag.has(WHATS_NEW_PENDING_KEY)).toBe(false);
    expect(h.unreadCalls).toEqual([true, false]);
  });

  it('启动自动打开失败：pending 保留并点亮红点；点击重试成功后清未读 / pending', async () => {
    const h = makeHarness({ pending: '0.1.0' });
    h.modal.failNextOpen = true;
    await h.controller.start();
    expect(h.bag.get(WHATS_NEW_PENDING_KEY)).toBe('0.1.0');
    expect(h.controller.isUnread()).toBe(true);
    expect(h.unreadCalls).toEqual([true]);

    await h.controller.openFromButton();
    expect(h.controller.isUnread()).toBe(false);
    expect(h.bag.has(WHATS_NEW_PENDING_KEY)).toBe(false);
  });

  it('modal chunk 加载失败：保留 pending 可重试；并发点击共用一个在途 loader', async () => {
    const h = makeHarness({ pending: '0.1.0' });
    h.failNextLoad();
    await h.controller.start();
    expect(h.loads).toEqual(['0.1.0']);
    expect(h.bag.get(WHATS_NEW_PENDING_KEY)).toBe('0.1.0');
    expect(h.controller.isUnread()).toBe(true);

    await Promise.all([h.controller.openFromButton(), h.controller.openFromButton()]);
    expect(h.loads).toEqual(['0.1.0', '0.1.0']);
    expect(h.controller.isUnread()).toBe(false);
    expect(h.bag.has(WHATS_NEW_PENDING_KEY)).toBe(false);
  });

  it('无未读点击走关于页；modal 实例复用；改语言重画按钮且只刷新已打开 modal', async () => {
    const h = makeHarness();
    await h.controller.openFromButton();
    await h.controller.openFromButton();
    expect(h.loads).toEqual(['0.1.0']);
    expect(h.modal.opens).toEqual([{ tab: 'about' }, { tab: 'about' }]);
    expect(h.unreadCalls).toEqual([]);

    h.controller.refreshLocale();
    expect(h.unreadCalls).toEqual([false]);
    expect(h.modal.relabels).toBe(1);

    h.modal.close();
    h.controller.refreshLocale();
    expect(h.unreadCalls).toEqual([false, false]);
    expect(h.modal.relabels).toBe(1);
  });
});
