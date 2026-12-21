/**
 * tests/unit/view/about-modal — 关于 / 更新日志弹窗 adapter 的最小 DOM 单测
 * （候选 04 / ADR-0008 修订 2026-12-21）。
 *
 * 用仓库的 fake DOM：守「打开 / 关闭 / 焦点 / 更新日志懒加载 / 切页 / 改语言重画」，
 * 真实布局、动效与 Tab 焦点环仍由一次性 headless Chrome 验证。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initI18n, setLocalePref, t } from '../../../src/i18n';
import type { ReleaseEntry } from '../../../src/shared/release-notes';
import { createAboutModal, type AboutModalController } from '../../../src/view/about/about-modal';
import { createReleaseCatalog } from '../../../src/view/about/release-catalog';
import { installFakeDom, type FakeDomHandle, type FakeElement } from './fake-dom';

const RELEASES: ReleaseEntry[] = [
  {
    version: '0.2.0',
    date: '2026-12-14',
    summary: 'What is new',
    highlights: [{ title: 'About', detail: 'About dialog' }],
  },
  {
    version: '0.1.0',
    date: '2026-10-28',
    summary: 'Initial',
    highlights: [{ title: 'Start', detail: 'First version' }],
  },
];

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('condition was not met in time');
}

let dom: FakeDomHandle;

beforeAll(async () => {
  await initI18n('en-US');
});

beforeEach(() => {
  dom = installFakeDom();
});

afterEach(async () => {
  await setLocalePref('en-US');
  dom.restore();
});

function setup(): {
  app: FakeElement;
  opener: FakeElement;
  loaded: string[];
  modal: AboutModalController;
  onClose: () => void;
} {
  const app = dom.document.createElement('div');
  dom.document.body.appendChild(app);
  const opener = dom.document.createElement('button');
  app.appendChild(opener);
  opener.focus();
  const loaded: string[] = [];
  let closed = 0;
  const catalog = createReleaseCatalog('0.2.0', {
    loadReleases: async (locale) => {
      loaded.push(locale);
      return RELEASES;
    },
  });
  const modal = createAboutModal({
    catalog,
    onClose: () => {
      closed += 1;
    },
  });
  return { app, opener, loaded, modal, onClose: () => closed };
}

describe('view/about/about-modal — About / What\'s New adapter', () => {
  it('open：追加 root、显示关于页、聚焦面板并把背景 inert；close：隐藏、还焦点、摘 aria-modal', async () => {
    const { app, opener, modal, onClose } = setup();
    await modal.open({ tab: 'about' });
    const root = dom.document.body.querySelector('#aboutModal')!;
    expect(root.isConnected).toBe(true);
    expect(root.hidden).toBe(false);
    expect(modal.isOpen()).toBe(true);
    expect(root.getAttribute('aria-modal')).toBe('true');
    expect(root.getAttribute('role')).toBe('dialog');
    expect(app.inert).toBe(true);
    expect(dom.document.activeElement).toBe(root.querySelector('.about-modal__panel'));

    modal.close();
    expect(root.hidden).toBe(true);
    expect(root.getAttribute('aria-modal')).toBeNull();
    expect(app.inert).toBe(false);
    expect(dom.document.activeElement).toBe(opener);
    expect(onClose()).toBe(1);
  });

  it('changelog：按当前 locale 懒加载发布说明，标题含高亮版本，当前版本卡片有 NEW 徽标', async () => {
    const { loaded, modal } = setup();
    await modal.open({ tab: 'changelog', highlightVersion: '0.2.0' });
    const root = dom.document.body.querySelector('#aboutModal')!;
    expect(loaded).toEqual(['en-US']);
    const cards = root.querySelectorAll('.release-card');
    expect(cards.map((card) => card.dataset.version)).toEqual(['0.2.0', '0.1.0']);
    const highlighted = cards.filter((card) => card.classList.contains('is-highlighted'));
    expect(highlighted.map((card) => card.dataset.version)).toEqual(['0.2.0']);
    expect(root.querySelector('.about-modal__title')?.textContent).toContain('0.2.0');
    expect(root.querySelector('.release-card__badge')?.textContent).toBe(t('view.about.newBadge'));
  });

  it('切换 Tab 时才加载发布说明；改语言 relabel 会按新 locale 重新加载并重画', async () => {
    const { loaded, modal } = setup();
    await modal.open({ tab: 'about' });
    expect(loaded).toEqual([]);
    const root = dom.document.body.querySelector('#aboutModal')!;
    root.querySelector('[data-about-tab="changelog"]')!.click();
    await until(() => root.querySelector('.release-card') !== null);
    expect(loaded).toEqual(['en-US']);

    await setLocalePref('zh-CN');
    await modal.relabel();
    expect(loaded).toEqual(['en-US', 'zh-CN']);
    expect(root.querySelector('.about-modal__title')?.textContent).toBe(t('view.about.dialogLabel'));
    expect(root.querySelector('[data-about-tab="changelog"]')?.getAttribute('aria-selected')).toBe('true');
  });
});
