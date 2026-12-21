/**
 * tests/unit/view/about-whats-new — 关于弹窗配置、发布说明双语一致性与升级触发规则（ADR-0033）。
 */
import { describe, expect, it } from 'vitest';
import {
  WHATS_NEW_PENDING_KEY,
  decideStartupWhatsNew,
  readCurrentVersion,
  recordInstallEvent,
  type WhatsNewLocalStorage,
} from '../../../src/app/whats-new';
import type { ViewStateStore } from '../../../src/app/storage';
import { DEFAULT_ABOUT_CONFIG, hasSponsorContent } from '../../../src/view/about/about-config';
import { RELEASE_VERSIONS, hasReleaseNotes } from '../../../src/view/about/release-catalog';
import { releases as enReleases } from '../../../src/i18n/messages/en/releases';
import { releases as zhReleases } from '../../../src/i18n/messages/zh-CN/releases';

function makeMemoryStore(initial: Record<string, unknown> = {}): {
  store: ViewStateStore;
  local: WhatsNewLocalStorage;
  bag: Map<string, unknown>;
} {
  const bag = new Map<string, unknown>(Object.entries(initial));
  return {
    bag,
    store: {
      async get<T>(key: string): Promise<T | undefined> {
        return bag.get(key) as T | undefined;
      },
      async set<T>(key: string, value: T): Promise<void> {
        bag.set(key, value);
      },
      async remove(key: string): Promise<void> {
        bag.delete(key);
      },
    },
    local: {
      async set(items: Record<string, unknown>): Promise<void> {
        for (const [k, v] of Object.entries(items)) bag.set(k, v);
      },
      async remove(key: string): Promise<void> {
        bag.delete(key);
      },
    },
  };
}

describe('发布说明双语一致性', () => {
  it('RELEASE_VERSIONS 与 en / zh-CN 的 Record key、日期、条目数一致', () => {
    expect(Object.keys(enReleases)).toEqual([...RELEASE_VERSIONS]);
    expect(Object.keys(zhReleases)).toEqual([...RELEASE_VERSIONS]);

    for (const version of RELEASE_VERSIONS) {
      const en = enReleases[version];
      const zh = zhReleases[version];
      expect(zh.date).toBe(en.date);
      expect(en.summary.length).toBeGreaterThan(0);
      expect(zh.summary.length).toBeGreaterThan(0);
      expect(zh.highlights.length).toBe(en.highlights.length);
      expect(en.highlights.length).toBeGreaterThan(0);
      for (let j = 0; j < en.highlights.length; j++) {
        expect(en.highlights[j].title.length).toBeGreaterThan(0);
        expect(en.highlights[j].detail.length).toBeGreaterThan(0);
        expect(zh.highlights[j].title.length).toBeGreaterThan(0);
        expect(zh.highlights[j].detail.length).toBeGreaterThan(0);
      }
    }
  });

  it('hasReleaseNotes 仅对已配置版本返回 true', () => {
    expect(hasReleaseNotes('0.2.0')).toBe(true);
    expect(hasReleaseNotes('0.1.0')).toBe(true);
    expect(hasReleaseNotes('0.2.1-hotfix')).toBe(false);
  });
});

describe('SW onInstalled 升级标记（recordInstallEvent）', () => {
  it('reason=update 写入当前版本待读标记', async () => {
    const { local, bag } = makeMemoryStore();
    await recordInstallEvent(local, 'update', '0.2.0');
    expect(bag.get(WHATS_NEW_PENDING_KEY)).toBe('0.2.0');
  });

  it('reason=install 清除待读标记，避免与新手导览冲突', async () => {
    const { local, bag } = makeMemoryStore({ [WHATS_NEW_PENDING_KEY]: '0.1.0' });
    await recordInstallEvent(local, 'install', '0.2.0');
    expect(bag.has(WHATS_NEW_PENDING_KEY)).toBe(false);
  });

  it('chrome_update 等其他原因不改动标记', async () => {
    const { local, bag } = makeMemoryStore({ [WHATS_NEW_PENDING_KEY]: '0.2.0' });
    await recordInstallEvent(local, 'chrome_update', '0.2.0');
    expect(bag.get(WHATS_NEW_PENDING_KEY)).toBe('0.2.0');
  });
});

describe('启动期更新说明判定（decideStartupWhatsNew：只判定、不消费）', () => {
  it('无待读标记且无调试参数 → none', async () => {
    const { store } = makeMemoryStore();
    const action = await decideStartupWhatsNew({
      store,
      currentVersion: '0.1.0',
      hasReleaseNotes,
      isIncoming: false,
    });
    expect(action).toEqual({ action: 'none', clearPending: false });
  });

  it('URL 带 ?whatsnew=1 调试参数 → 直接 open，且不动待读标记', async () => {
    const { store, bag } = makeMemoryStore({ [WHATS_NEW_PENDING_KEY]: '0.1.0' });
    const action = await decideStartupWhatsNew({
      store,
      currentVersion: '0.1.0',
      hasReleaseNotes,
      isIncoming: false,
      search: '?whatsnew=1',
    });
    expect(action).toEqual({ action: 'open', consumePending: false });
    expect(bag.get(WHATS_NEW_PENDING_KEY)).toBe('0.1.0');
  });

  it('升级后正常打开且该版本有发布说明 → open 等 controller 消费标记（本函数不写）', async () => {
    const { store, bag } = makeMemoryStore({ [WHATS_NEW_PENDING_KEY]: '0.1.0' });
    const action = await decideStartupWhatsNew({
      store,
      currentVersion: '0.1.0',
      hasReleaseNotes,
      isIncoming: false,
    });
    expect(action).toEqual({ action: 'open', consumePending: true });
    expect(bag.get(WHATS_NEW_PENDING_KEY)).toBe('0.1.0');
  });

  it('升级后经选区右键导入打开（#incoming=）→ dot 且保留标记留待下次消费', async () => {
    const { store, bag } = makeMemoryStore({ [WHATS_NEW_PENDING_KEY]: '0.1.0' });
    const action = await decideStartupWhatsNew({
      store,
      currentVersion: '0.1.0',
      hasReleaseNotes,
      isIncoming: true,
    });
    expect(action).toEqual({ action: 'dot' });
    expect(bag.get(WHATS_NEW_PENDING_KEY)).toBe('0.1.0');
  });

  it('纯热修版本无发布说明条目 → none 且交 controller 静默清除标记', async () => {
    const { store, bag } = makeMemoryStore({ [WHATS_NEW_PENDING_KEY]: '0.1.2' });
    const action = await decideStartupWhatsNew({
      store,
      currentVersion: '0.1.2',
      hasReleaseNotes,
      isIncoming: false,
    });
    expect(action).toEqual({ action: 'none', clearPending: true });
    expect(bag.get(WHATS_NEW_PENDING_KEY)).toBe('0.1.2');
  });

  it('版本不匹配的旧标记 → none 且交 controller 静默清除，不弹旧版本说明', async () => {
    const { store, bag } = makeMemoryStore({ [WHATS_NEW_PENDING_KEY]: '0.1.2' });
    const action = await decideStartupWhatsNew({
      store,
      currentVersion: '0.1.0',
      hasReleaseNotes,
      isIncoming: false,
    });
    expect(action).toEqual({ action: 'none', clearPending: true });
    expect(bag.get(WHATS_NEW_PENDING_KEY)).toBe('0.1.2');
  });
});

describe('关于配置与赞助预留位', () => {
  it('默认配置指向 dtdths 仓库与 Issues，且赞助区默认隐藏', () => {
    expect(DEFAULT_ABOUT_CONFIG.authorName).toBe('dtdths');
    expect(DEFAULT_ABOUT_CONFIG.issuesUrl).toBe('https://github.com/dtdths/turbo-json-viewer/issues');
    expect(hasSponsorContent(DEFAULT_ABOUT_CONFIG.sponsor)).toBe(false);
  });

  it('配置了外链或本地二维码时启用赞助区', () => {
    expect(
      hasSponsorContent({
        links: [{ label: 'GitHub Sponsors', url: 'https://github.com/sponsors/dtdths' }],
        qrCodes: [],
      }),
    ).toBe(true);
    expect(
      hasSponsorContent({
        links: [],
        qrCodes: [{ label: 'WeChat', imageSrc: './icons/sponsor-wechat.png', alt: 'WeChat QR' }],
      }),
    ).toBe(true);
  });

  it('readCurrentVersion 从 brand__tag 提取版本号；未替换占位符 / 缺失时返回 null（无过期回退）', () => {
    expect(readCurrentVersion('v0.2.0')).toBe('0.2.0');
    expect(readCurrentVersion('0.3.1')).toBe('0.3.1');
    expect(readCurrentVersion('{{TJV_VERSION}}')).toBeNull();
    expect(readCurrentVersion(null)).toBeNull();
  });
});
