import { describe, expect, it } from 'vitest';
import type { LoadReply } from '../../../src/protocol/messages';
import type { DocumentMeta } from '../../../src/protocol/types';
import { DocSession } from '../../../src/app/doc-session';
import {
  TabTransition,
  type TabTransitionParticipant,
  type TabTransitionShell,
} from '../../../src/app/tab-transition';
import {
  WorkspaceState,
  type TabInput,
  type TabRuntime,
  type TabState,
} from '../../../src/viewmodel/workspace-state';

/** WorkspaceState 只搬运 runtime，不调用里面的方法；空对象即可。 */
function fakeRuntime(): TabRuntime {
  return {
    rowSource: {} as never,
    searchState: {} as never,
    editState: {} as never,
    rawSource: {} as never,
  };
}

function docMeta(name: string): DocumentMeta {
  return { name, bytes: 64, source: 'paste' };
}

function tabInput(overrides: Partial<TabInput> = {}): TabInput {
  const name = overrides.name ?? 'a.json';
  return {
    rootId: 'doc:1',
    name,
    bytes: 64,
    meta: docMeta(name),
    docRevision: 1,
    rowVersion: 1,
    totalRows: 10,
    ...overrides,
  };
}

function loadReply(overrides: Partial<LoadReply> = {}): LoadReply {
  const name = overrides.meta?.name ?? 'next.json';
  return {
    rootId: 'doc:9',
    docRevision: 2,
    rowVersion: 7,
    totalRows: 30,
    meta: docMeta(name),
    ...overrides,
  };
}

/** 记录每个阶段由谁在什么活动标签下被调用；实际应用里的参与者按自己的 owner 实现。 */
function loggingParticipant(
  name: string,
  ws: WorkspaceState,
  log: string[],
): TabTransitionParticipant {
  const at = (): string => ws.activeId ?? 'none';
  return {
    leave: (ctx) => {
      log.push(`${name}.leave:${ctx.kind}:${ctx.tab.id}@${at()}`);
    },
    archive: (tab) => {
      log.push(`${name}.archive:${tab.id}@${at()}`);
    },
    removed: (tabId) => {
      log.push(`${name}.removed:${tabId}@${at()}`);
    },
    replaced: (tabId) => {
      log.push(`${name}.replaced:${tabId}@${at()}`);
    },
    enter: (tab, ctx) => {
      log.push(`${name}.enter:${ctx.kind}:${tab.id}@${at()}${ctx.plan ? ':plan' : ''}`);
    },
    empty: () => {
      log.push(`${name}.empty@${at()}`);
    },
  };
}

interface Harness {
  ws: WorkspaceState;
  session: DocSession;
  transition: TabTransition;
  log: string[];
  addTab: (rootId?: string, name?: string) => TabState;
  setConfirm: (answer: boolean) => void;
}

function makeHarness(max?: number): Harness {
  const log: string[] = [];
  const ws = new WorkspaceState({ max, createRuntime: fakeRuntime });
  const session = new DocSession();
  let confirmAnswer = true;

  const sessionPort: Pick<DocSession, 'land'> = {
    land(reply, intent) {
      log.push(`session.land@${ws.activeId ?? 'none'}`);
      return session.land(reply, intent);
    },
  };
  const shell: TabTransitionShell = {
    bind: (tab) => {
      log.push(`shell.bind:${tab.id}`);
    },
    present: (tab, ctx) => {
      log.push(`shell.present:${ctx.kind}:${tab.id}${ctx.plan ? ':plan' : ''}`);
    },
    presentEmpty: () => {
      log.push('shell.presentEmpty');
    },
    focusTree: () => {
      log.push('shell.focusTree');
    },
    rejectLoaded: () => {
      log.push('shell.rejectLoaded');
    },
  };

  const transition = new TabTransition({
    workspace: ws,
    session: sessionPort,
    participants: [loggingParticipant('p1', ws, log), loggingParticipant('p2', ws, log)],
    shell,
    confirmClose: (tab) => {
      log.push(`confirm:${tab.id}`);
      return confirmAnswer;
    },
    releaseRoot: (rootId) => {
      log.push(`release:${rootId}`);
    },
  });
  ws.subscribe(() => {
    log.push(`ws.changed@${ws.activeId ?? 'none'}`);
  });

  return {
    ws,
    session,
    transition,
    log,
    addTab: (rootId = 'doc:1', name = 'a.json') => {
      const tab = ws.add(tabInput({ rootId, name }));
      if (!tab) throw new Error('test setup: workspace.add returned null');
      return tab;
    },
    setConfirm: (answer) => {
      confirmAnswer = answer;
    },
  };
}

describe('TabTransition · switchTab', () => {
  it('按 leave → archive → activate/bind → enter → present → focus 执行，阶段内按注册顺序', () => {
    const h = makeHarness();
    h.addTab('doc:1', 'a.json');
    h.addTab('doc:2', 'b.json');
    h.log.length = 0;

    expect(h.transition.switchTab('tab:1')).toBe(true);
    expect(h.ws.activeId).toBe('tab:1');
    expect(h.log).toEqual([
      'p1.leave:switch:tab:2@tab:2',
      'p2.leave:switch:tab:2@tab:2',
      'p1.archive:tab:2@tab:2',
      'p2.archive:tab:2@tab:2',
      'ws.changed@tab:1',
      'shell.bind:tab:1',
      'p1.enter:switch:tab:1@tab:1',
      'p2.enter:switch:tab:1@tab:1',
      'shell.present:switch:tab:1',
      'shell.focusTree',
    ]);
  });

  it('同标签与未知标签是无操作', () => {
    const h = makeHarness();
    h.addTab('doc:1', 'a.json');
    h.log.length = 0;

    expect(h.transition.switchTab('tab:1')).toBe(false);
    expect(h.transition.switchTab('tab:99')).toBe(false);
    expect(h.log).toEqual([]);
    expect(h.ws.activeId).toBe('tab:1');
  });
});

describe('TabTransition · closeTab', () => {
  it('关活动标签：先确认，再 leave（不 archive）→ remove → 通知 → 释放旧根 → 恢复右邻/左邻', async () => {
    const h = makeHarness();
    h.addTab('doc:1', 'a.json');
    h.addTab('doc:2', 'b.json');
    h.addTab('doc:3', 'c.json');
    h.log.length = 0;

    expect(await h.transition.closeTab('tab:3')).toBe('closed');
    expect(h.ws.activeId).toBe('tab:2');
    expect(h.ws.size).toBe(2);
    expect(h.log).toEqual([
      'confirm:tab:3',
      'p1.leave:close:tab:3@tab:3',
      'p2.leave:close:tab:3@tab:3',
      'ws.changed@tab:2',
      'p1.removed:tab:3@tab:2',
      'p2.removed:tab:3@tab:2',
      'release:doc:3',
      'shell.bind:tab:2',
      'p1.enter:close-neighbor:tab:2@tab:2',
      'p2.enter:close-neighbor:tab:2@tab:2',
      'shell.present:close-neighbor:tab:2',
      'shell.focusTree',
    ]);
  });

  it('关最后一个：leave 后 remove/通知/释放，再 empty → presentEmpty，不触达 focusTree', async () => {
    const h = makeHarness();
    h.addTab('doc:1', 'a.json');
    h.log.length = 0;

    expect(await h.transition.closeTab('tab:1')).toBe('closed');
    expect(h.ws.size).toBe(0);
    expect(h.ws.activeId).toBeNull();
    expect(h.log).toEqual([
      'confirm:tab:1',
      'p1.leave:close:tab:1@tab:1',
      'p2.leave:close:tab:1@tab:1',
      'ws.changed@none',
      'p1.removed:tab:1@none',
      'p2.removed:tab:1@none',
      'release:doc:1',
      'p1.empty@none',
      'p2.empty@none',
      'shell.presentEmpty',
    ]);
  });

  it('关非活动标签：不触发 leave/archive/enter，只通知移除、释放旧根并保持焦点回树', async () => {
    const h = makeHarness();
    h.addTab('doc:1', 'a.json');
    h.addTab('doc:2', 'b.json');
    h.addTab('doc:3', 'c.json');
    h.log.length = 0;

    expect(await h.transition.closeTab('tab:1')).toBe('closed');
    expect(h.ws.activeId).toBe('tab:3');
    expect(h.ws.size).toBe(2);
    expect(h.log).toEqual([
      'confirm:tab:1',
      'ws.changed@tab:3',
      'p1.removed:tab:1@tab:3',
      'p2.removed:tab:1@tab:3',
      'release:doc:1',
      'shell.focusTree',
    ]);
  });

  it('确认拒绝：在 leave 之前返回 declined，不改变工作区、不释放根', async () => {
    const h = makeHarness();
    h.addTab('doc:1', 'a.json');
    h.addTab('doc:2', 'b.json');
    h.setConfirm(false);
    h.log.length = 0;

    expect(await h.transition.closeTab('tab:2')).toBe('declined');
    expect(h.ws.size).toBe(2);
    expect(h.ws.activeId).toBe('tab:2');
    expect(h.log).toEqual(['confirm:tab:2']);
  });

  it('force 跳过确认；未知标签返回 missing 且无副作用', async () => {
    const h = makeHarness();
    h.addTab('doc:1', 'a.json');
    h.log.length = 0;

    expect(await h.transition.closeTab('tab:99')).toBe('missing');
    expect(h.log).toEqual([]);
    expect(await h.transition.closeTab('tab:1', { force: true })).toBe('closed');
    expect(h.log).not.toContain('confirm:tab:1');
    expect(h.log[0]).toBe('p1.leave:close:tab:1@tab:1');
  });
});

describe('TabTransition · documentLoaded', () => {
  it('replace：不 archive；replace → replaced → land → 释放旧根 → bind/enter(plan) → present', () => {
    const h = makeHarness();
    h.addTab('doc:1', 'a.json');
    h.addTab('doc:2', 'b.json');
    h.ws.activate('tab:1');
    h.log.length = 0;

    expect(h.transition.documentLoaded(loadReply(), 'replace')).toBe(true);
    expect(h.ws.size).toBe(2);
    expect(h.ws.activeId).toBe('tab:1');
    expect(h.ws.get('tab:1')?.rootId).toBe('doc:9');
    expect(h.ws.get('tab:1')?.name).toBe('next.json');
    expect(h.session.rootId).toBe('doc:9');
    expect(h.log).toEqual([
      'p1.leave:replace:tab:1@tab:1',
      'p2.leave:replace:tab:1@tab:1',
      'ws.changed@tab:1',
      'p1.replaced:tab:1@tab:1',
      'p2.replaced:tab:1@tab:1',
      'session.land@tab:1',
      'release:doc:1',
      'shell.bind:tab:1',
      'p1.enter:replace:tab:1@tab:1:plan',
      'p2.enter:replace:tab:1@tab:1:plan',
      'shell.present:replace:tab:1:plan',
      'shell.focusTree',
    ]);
  });

  it('new-tab（已有活动标签）：先离开并 archive 旧标签，add 新标签后 land/bind/enter(plan)', () => {
    const h = makeHarness();
    h.addTab('doc:1', 'a.json');
    h.log.length = 0;

    expect(h.transition.documentLoaded(loadReply(), 'new-tab')).toBe(true);
    expect(h.ws.size).toBe(2);
    expect(h.ws.activeId).toBe('tab:2');
    expect(h.ws.get('tab:1')?.rootId).toBe('doc:1');
    expect(h.log).toEqual([
      'p1.leave:open-new:tab:1@tab:1',
      'p2.leave:open-new:tab:1@tab:1',
      'p1.archive:tab:1@tab:1',
      'p2.archive:tab:1@tab:1',
      'ws.changed@tab:2',
      'session.land@tab:2',
      'shell.bind:tab:2',
      'p1.enter:open-new:tab:2@tab:2:plan',
      'p2.enter:open-new:tab:2@tab:2:plan',
      'shell.present:open-new:tab:2:plan',
      'shell.focusTree',
    ]);
  });

  it('首个文档 / 空工作区上的 replace：无 leave/archive，直接 add → land → bind → enter → present', () => {
    const h = makeHarness();
    const expected = [
      'ws.changed@tab:1',
      'session.land@tab:1',
      'shell.bind:tab:1',
      'p1.enter:open-new:tab:1@tab:1:plan',
      'p2.enter:open-new:tab:1@tab:1:plan',
      'shell.present:open-new:tab:1:plan',
      'shell.focusTree',
    ];

    expect(h.transition.documentLoaded(loadReply({ rootId: 'doc:1' }), 'replace')).toBe(true);
    expect(h.log).toEqual(expected);
    expect(h.ws.activeId).toBe('tab:1');

    const h2 = makeHarness();
    expect(h2.transition.documentLoaded(loadReply({ rootId: 'doc:1' }), 'new-tab')).toBe(true);
    expect(h2.log).toEqual(expected);
  });

  it('新标签容量不足：在任何 leave/archive/land 前退出，只释放新根并让 shell 拒绝', () => {
    const h = makeHarness(1);
    h.addTab('doc:1', 'a.json');
    const before = h.session.snapshot;
    h.log.length = 0;

    expect(h.transition.documentLoaded(loadReply(), 'new-tab')).toBe(false);
    expect(h.ws.size).toBe(1);
    expect(h.ws.activeId).toBe('tab:1');
    expect(h.ws.get('tab:1')?.rootId).toBe('doc:1');
    expect(h.session.snapshot).toEqual(before);
    expect(h.log).toEqual(['release:doc:9', 'shell.rejectLoaded']);
  });
});
