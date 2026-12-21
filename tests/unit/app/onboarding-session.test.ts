/**
 * tests/unit/app/onboarding-session — 新手首访会话（Onboarding Session）的单测。
 *
 * 穿过 app module 的 interface（命令 / 生命周期信号 / 注入端口）测策略；不触真实 DOM、不引 jsdom。
 */
import { describe, expect, it } from 'vitest';
import {
  OnboardingSession,
  type OnboardingSampleDocument,
  type OnboardingSessionPorts,
} from '../../../src/app/onboarding-session';
import {
  SAMPLE_DOC_NAME,
} from '../../../src/view/onboarding/sample-doc';
import type {
  OnboardingTourController,
  TourEndReason,
  TourHost,
} from '../../../src/view/onboarding/onboarding-tour';

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('condition was not met in time');
}

interface FakeTour extends OnboardingTourController {
  starts: number[];
  stops: TourEndReason[];
  refreshes: number;
}

function makeFakeTour(host: TourHost): FakeTour {
  let active = false;
  return {
    starts: [],
    stops: [],
    refreshes: 0,
    start(index = 0): void {
      this.starts.push(index);
      active = true;
    },
    stop(reason: TourEndReason = 'skip'): void {
      if (!active) return;
      active = false;
      this.stops.push(reason);
      host.onEnd(reason);
    },
    isActive: () => active,
    refreshLocale(): void {
      this.refreshes += 1;
    },
  };
}

interface HarnessOptions {
  initialTabs?: readonly string[];
  activeId?: string | null;
  maxTabs?: number;
  done?: boolean;
  openSample?: (
    document: OnboardingSampleDocument,
    h: Harness,
  ) => Promise<string | null>;
  loadTour?: (host: TourHost) => Promise<OnboardingTourController>;
}

interface Harness {
  session: OnboardingSession;
  calls: {
    opened: OnboardingSampleDocument[];
    switches: string[];
    limits: number[];
    panels: string[];
    viewModes: string[];
    tourLoads: number;
    welcome: boolean[];
    markDone: number;
    focusTree: number;
  };
  tours: FakeTour[];
  hosts: TourHost[];
  addTab(id: string): void;
  removeTab(id: string): void;
  replaceTab(id: string): void;
  activate(id: string): void;
  switchTab(id: string): void;
  active(): string | null;
  welcome(): boolean;
  isDone(): boolean;
}

function makeHarness(options: HarnessOptions = {}): Harness {
  const tabs = new Map<string, string>();
  for (const id of options.initialTabs ?? []) tabs.set(id, id);
  let activeId: string | null = options.activeId ?? null;
  let done = options.done ?? false;
  let welcomeVisible = false;
  let sampleSeq = 0;
  const maxTabs = options.maxTabs ?? 8;

  let session!: OnboardingSession;
  const calls: Harness['calls'] = {
    opened: [],
    switches: [],
    limits: [],
    panels: [],
    viewModes: [],
    tourLoads: 0,
    welcome: [],
    markDone: 0,
    focusTree: 0,
  };
  const tours: FakeTour[] = [];
  const hosts: TourHost[] = [];

  const h: Harness = {
    session,
    calls,
    tours,
    hosts,
    addTab(id: string): void {
      tabs.set(id, id);
    },
    removeTab(id: string): void {
      tabs.delete(id);
      if (activeId === id) activeId = null;
    },
    replaceTab(id: string): void {
      tabs.set(id, `${tabs.get(id) ?? id}:replaced`);
    },
    activate(id: string): void {
      if (!tabs.has(id)) throw new Error(`unknown tab: ${id}`);
      activeId = id;
      session.tabChanged(id);
    },
    switchTab(id: string): void {
      calls.switches.push(id);
      if (!tabs.has(id) || activeId === id) return;
      activeId = id;
      session.tabChanged(id);
    },
    active: () => activeId,
    welcome: () => welcomeVisible,
    isDone: () => done,
  };

  const openSample = async (document: OnboardingSampleDocument): Promise<string | null> => {
    if (options.openSample) return options.openSample(document, h);
    calls.opened.push(document);
    const id = `tab:s${++sampleSeq}`;
    tabs.set(id, document.name);
    activeId = id;
    session.tabChanged(id);
    return id;
  };

  const ports: OnboardingSessionPorts = {
    workspace: {
      activeTabId: () => activeId,
      tabIds: () => [...tabs.keys()],
      hasTab: (id) => tabs.has(id),
      canOpenTab: () => activeId === null || tabs.size < maxTabs,
      maxTabs: () => maxTabs,
    },
    settings: {
      onboardingDone: () => done,
      markOnboardingDone: () => {
        calls.markDone += 1;
        done = true;
      },
    },
    welcome: {
      setVisible: (visible) => {
        welcomeVisible = visible;
        calls.welcome.push(visible);
      },
    },
    openSample,
    switchTab: (id) => h.switchTab(id),
    showTabLimit: (n) => calls.limits.push(n),
    setPanel: (panel) => calls.panels.push(panel),
    setViewMode: (mode) => calls.viewModes.push(mode),
    focusTree: () => {
      calls.focusTree += 1;
    },
    loadTour: async (host) => {
      calls.tourLoads += 1;
      hosts.push(host);
      const tour = options.loadTour ? await options.loadTour(host) : makeFakeTour(host);
      tours.push(tour as FakeTour);
      return tour;
    },
  };

  session = new OnboardingSession(ports);
  h.session = session;
  return h;
}

describe('OnboardingSession — welcome strip', () => {
  it('shows the welcome strip only for a fresh, non-incoming, empty workspace', () => {
    const fresh = makeHarness();
    fresh.session.start();
    expect(fresh.welcome()).toBe(true);
    expect(fresh.calls.welcome).toEqual([true]);

    const done = makeHarness({ done: true });
    done.session.start();
    expect(done.welcome()).toBe(false);
    expect(done.calls.welcome).toEqual([]);

    const incoming = makeHarness();
    incoming.session.start({ incoming: true });
    expect(incoming.welcome()).toBe(false);
    // 后续没有文档落地时不因一次空态同步就露出欢迎条
    incoming.session.tabChanged(null);
    expect(incoming.welcome()).toBe(false);
  });

  it('dismiss hides the strip and writes onboardingDone only once', () => {
    const h = makeHarness();
    h.session.start();
    h.session.dismissWelcome();
    expect(h.welcome()).toBe(false);
    expect(h.isDone()).toBe(true);
    expect(h.calls.markDone).toBe(1);
    expect(h.calls.welcome.at(-1)).toBe(false);

    h.session.dismissWelcome();
    expect(h.calls.markDone).toBe(1);
    // 已有 done 后，回空态也不重新提示
    h.session.tabChanged(null);
    expect(h.welcome()).toBe(false);
  });

  it('a first document with a visible strip marks it done; an incoming document does not', () => {
    const normal = makeHarness();
    normal.session.start();
    normal.addTab('tab:doc');
    normal.activate('tab:doc');
    expect(normal.isDone()).toBe(true);
    expect(normal.welcome()).toBe(false);

    const incoming = makeHarness();
    incoming.session.start({ incoming: true });
    incoming.addTab('tab:doc');
    incoming.activate('tab:doc');
    expect(incoming.isDone()).toBe(false);
    expect(incoming.welcome()).toBe(false);
    // 文档关闭回空态后，选区导入的退让只作用于首开；欢迎条此时才出现
    incoming.session.tabRemoved('tab:doc');
    incoming.removeTab('tab:doc');
    incoming.session.tabChanged(null);
    expect(incoming.welcome()).toBe(true);
    expect(incoming.isDone()).toBe(false);
  });
});

describe('OnboardingSession — sample tab and tour', () => {
  it('startTour opens the lazy sample once, marks done, and starts the tour at step 0', async () => {
    const h = makeHarness();
    h.session.start();
    await h.session.startTour();

    expect(h.calls.markDone).toBe(1);
    expect(h.calls.opened).toHaveLength(1);
    expect(h.calls.opened[0]?.name).toBe(SAMPLE_DOC_NAME);
    expect(h.calls.opened[0]?.target).toBe('new-tab');
    expect(h.calls.opened[0]?.data.length).toBeGreaterThan(0);
    expect(h.calls.tourLoads).toBe(1);
    expect(h.calls.limits).toEqual([]);
    expect(h.tours[0]?.starts).toEqual([0]);
    expect(h.tours[0]?.isActive()).toBe(true);
    expect(h.welcome()).toBe(false);
  });

  it('openSample loads the sample without starting the tour; repeats reuse it', async () => {
    const h = makeHarness();
    h.session.start();
    await expect(h.session.openSample()).resolves.toBe(true);
    expect(h.calls.opened).toHaveLength(1);
    expect(h.calls.tourLoads).toBe(0);
    expect(h.tours).toHaveLength(0);

    const sampleId = h.active();
    expect(sampleId).not.toBeNull();
    await expect(h.session.openSample()).resolves.toBe(true);
    expect(h.calls.opened).toHaveLength(1);
    expect(h.calls.switches).toContain(sampleId);
    expect(h.calls.tourLoads).toBe(0);
  });

  it('reuses the sample tab and restarts the tour for replay', async () => {
    const h = makeHarness();
    h.session.start();
    await h.session.startTour();
    const sampleId = h.active()!;
    const tour = h.tours[0]!;

    // 用户切到另一文档：导览中止，但示例标签仍属于首访会话
    h.addTab('tab:doc');
    h.activate('tab:doc');
    expect(tour.stops).toEqual(['abort']);
    expect(tour.isActive()).toBe(false);

    await h.session.startTour();
    expect(h.calls.opened).toHaveLength(1);
    expect(h.calls.switches).toContain(sampleId);
    expect(h.active()).toBe(sampleId);
    expect(tour.starts).toEqual([0, 0]);
    expect(tour.isActive()).toBe(true);
  });

  it('refuses sample open at the 8-tab cap with the existing limit notification', async () => {
    const ids = ['tab:1', 'tab:2', 'tab:3', 'tab:4', 'tab:5', 'tab:6', 'tab:7', 'tab:8'];
    const h = makeHarness({ initialTabs: ids, activeId: 'tab:1', maxTabs: 8 });
    h.session.start();
    await expect(h.session.openSample()).resolves.toBe(false);
    expect(h.calls.opened).toEqual([]);
    expect(h.calls.limits).toEqual([8]);
    expect(h.calls.tourLoads).toBe(0);
    expect(h.isDone()).toBe(true);
  });

  it('does not start the tour or keep a sample identity when opening fails', async () => {
    let opens = 0;
    const h = makeHarness({
      openSample: async (document, g) => {
        opens += 1;
        g.calls.opened.push(document);
        if (opens === 1) return null;
        g.addTab('tab:s2');
        g.activate('tab:s2');
        return 'tab:s2';
      },
    });
    h.session.start();
    await h.session.startTour();
    expect(h.calls.tourLoads).toBe(0);
    expect(h.tours).toHaveLength(0);

    // 失败不留下身份：下一次仍走真实打开，而不是误复用不存在的示例
    await h.session.startTour();
    expect(h.calls.opened).toHaveLength(2);
    expect(h.calls.switches).toEqual([]);
    expect(h.calls.tourLoads).toBe(1);
    expect(h.tours[0]?.starts).toEqual([0]);
  });

  it('forwards the tour host actions and locale refresh, and returns focus on any end reason', async () => {
    const h = makeHarness();
    h.session.start();
    await h.session.startTour();
    const host = h.hosts[0]!;
    const tour = h.tours[0]!;

    host.setPanel('search');
    host.setViewMode('raw');
    h.session.refreshLocale();
    expect(h.calls.panels).toEqual(['search']);
    expect(h.calls.viewModes).toEqual(['raw']);
    expect(tour.refreshes).toBe(1);

    tour.stop('done');
    expect(tour.stops).toEqual(['done']);
    expect(h.calls.focusTree).toBe(1);
    h.session.refreshLocale();
    expect(tour.refreshes).toBe(2);
  });
});

describe('OnboardingSession — identity, interruption and stale attempts', () => {
  it('clears sample identity on tab removal and replacement, and stops an active tour', async () => {
    const removed = makeHarness();
    removed.session.start();
    await removed.session.startTour();
    const sampleId = removed.active()!;
    removed.removeTab(sampleId);
    removed.session.tabRemoved(sampleId);
    expect(removed.tours[0]?.stops).toEqual(['abort']);
    expect(removed.calls.focusTree).toBe(1);
    await removed.session.openSample();
    expect(removed.calls.opened).toHaveLength(2);

    const replaced = makeHarness();
    replaced.session.start();
    await replaced.session.startTour();
    const oldSample = replaced.active()!;
    replaced.replaceTab(oldSample);
    replaced.session.tabReplaced(oldSample);
    expect(replaced.tours[0]?.stops).toEqual(['abort']);
    await replaced.session.openSample();
    expect(replaced.calls.opened).toHaveLength(2);
  });

  it('userImportStarted stops the tour but keeps the sample tab reusable', async () => {
    const h = makeHarness();
    h.session.start();
    await h.session.startTour();
    const sampleId = h.active()!;
    h.session.userImportStarted();
    expect(h.tours[0]?.stops).toEqual(['abort']);
    expect(h.tours[0]?.isActive()).toBe(false);
    expect(h.calls.focusTree).toBe(1);

    await h.session.openSample();
    expect(h.calls.opened).toHaveLength(1);
    expect(h.calls.switches).toContain(sampleId);
  });

  it('coalesces concurrent startTour calls into one sample open and one tour start', async () => {
    const gate = deferred<string | null>();
    const h = makeHarness({
      openSample: async (document, g) => {
        g.calls.opened.push(document);
        g.addTab('tab:s1');
        g.activate('tab:s1');
        return gate.promise;
      },
    });
    h.session.start();
    const first = h.session.startTour();
    const second = h.session.startTour();
    expect(first).toBe(second);
    await until(() => h.calls.opened.length === 1);
    gate.resolve('tab:s1');
    await first;
    expect(h.calls.opened).toHaveLength(1);
    expect(h.calls.tourLoads).toBe(1);
    expect(h.tours[0]?.starts).toEqual([0]);
  });

  it('an external import during a pending sample open invalidates the late result', async () => {
    const gate = deferred<string | null>();
    let opens = 0;
    const h = makeHarness({
      openSample: async (document, g) => {
        opens += 1;
        g.calls.opened.push(document);
        const id = `tab:s${opens}`;
        g.addTab(id);
        g.activate(id);
        if (opens === 1) return gate.promise;
        return id;
      },
    });
    h.session.start();
    const first = h.session.startTour();
    await until(() => h.calls.opened.length === 1);
    h.session.userImportStarted();
    gate.resolve('tab:s1');
    await first;
    expect(h.tours).toHaveLength(0);
    expect(h.calls.tourLoads).toBe(0);

    // 迟到的标签留在工作区，但不再被认作示例；下一次启动必须重新打开
    await h.session.startTour();
    expect(h.calls.opened).toHaveLength(2);
    expect(h.calls.switches).not.toContain('tab:s1');
    expect(h.tours[0]?.starts).toEqual([0]);
  });

  it('switching to an existing tab during a pending sample open invalidates the attempt', async () => {
    const gate = deferred<string | null>();
    const h = makeHarness({
      initialTabs: ['tab:a', 'tab:b'],
      activeId: 'tab:a',
      openSample: async (document, g) => {
        g.calls.opened.push(document);
        g.addTab('tab:s1');
        g.activate('tab:s1');
        return gate.promise;
      },
    });
    h.session.start();
    const run = h.session.startTour();
    await until(() => h.calls.opened.length === 1);
    h.activate('tab:b');
    gate.resolve('tab:s1');
    await run;
    expect(h.calls.tourLoads).toBe(0);
    expect(h.tours).toHaveLength(0);
  });

  it('removing or replacing a tab during a pending sample open invalidates the attempt', async () => {
    for (const kind of ['remove', 'replace'] as const) {
      const gate = deferred<string | null>();
      const h = makeHarness({
        openSample: async (document, g) => {
          g.calls.opened.push(document);
          g.addTab('tab:s1');
          g.activate('tab:s1');
          return gate.promise;
        },
      });
      h.session.start();
      const run = h.session.startTour();
      await until(() => h.calls.opened.length === 1);
      if (kind === 'remove') {
        h.removeTab('tab:s1');
        h.session.tabRemoved('tab:s1');
      } else {
        h.replaceTab('tab:s1');
        h.session.tabReplaced('tab:s1');
      }
      gate.resolve('tab:s1');
      await run;
      expect(h.calls.tourLoads, kind).toBe(0);
      expect(h.tours, kind).toHaveLength(0);
    }
  });

  it('a tab change while the tour module is lazily loading prevents a late start', async () => {
    const gate = deferred<OnboardingTourController>();
    let host!: TourHost;
    const h = makeHarness({
      loadTour: async (tourHost) => {
        host = tourHost;
        return gate.promise;
      },
    });
    h.session.start();
    const run = h.session.startTour();
    await until(() => h.calls.tourLoads === 1);
    h.addTab('tab:other');
    h.activate('tab:other');
    const fake = makeFakeTour(host);
    gate.resolve(fake);
    await run;
    expect(fake.starts).toEqual([]);
    expect(fake.isActive()).toBe(false);
  });
});
