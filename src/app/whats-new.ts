/**
 * app/whats-new — 升级更新说明的判定与消费规则（ADR-0033 §2.2）。
 *
 * SW 侧 `onInstalled` 作为升级真相源（区分 install / update，避免误伤老用户）；
 * 页面侧按「?whatsnew=1 调试 > 升级待读标记 > 选区导入退让为小红点」消费。
 */
import type { ViewStateStore } from './storage';

export const WHATS_NEW_PENDING_KEY = 'tjv.whatsNew.pending';

export interface WhatsNewLocalStorage {
  set(items: Record<string, unknown>): Promise<void> | void;
  remove(key: string): Promise<void> | void;
}

/**
 * Service Worker `chrome.runtime.onInstalled` 钩子：
 * - `update`：写入待展示版本号，等用户下次正常打开查看器时弹出一次；
 * - `install`：清除可能残留的标记，把首次体验留给新手导览。
 */
export async function recordInstallEvent(
  storage: WhatsNewLocalStorage | undefined,
  reason: string | undefined,
  currentVersion: string | undefined,
): Promise<void> {
  if (!storage) return;
  try {
    if (reason === 'update' && currentVersion) {
      await storage.set({ [WHATS_NEW_PENDING_KEY]: currentVersion });
    } else if (reason === 'install') {
      await storage.remove(WHATS_NEW_PENDING_KEY);
    }
  } catch {
    // storage 失败不阻塞扩展安装/菜单注册
  }
}

export type StartupWhatsNewDecision =
  | { action: 'open'; consumePending: boolean }
  | { action: 'dot' }
  | { action: 'none'; clearPending: boolean };

export interface ResolveWhatsNewOptions {
  store: ViewStateStore;
  currentVersion: string;
  hasReleaseNotes: (version: string) => boolean;
  /** 本次是否由网页右键选区导入（#incoming=）打开 */
  isIncoming: boolean;
  /** location.search（支持 ?whatsnew=1 本地预览） */
  search?: string;
}

/**
 * 启动时判定是否弹出「更新说明」、显示活动栏小红点，或静默跳过。
 *
 * **只读、不消费**：把「要不要清 pending」与「这次 open 是否来自 pending」交给
 * `AboutWhatsNewController` 执行——只有 modal 真打开成功之后才清标记（失败可重试）。
 */
export async function decideStartupWhatsNew(
  opts: ResolveWhatsNewOptions,
): Promise<StartupWhatsNewDecision> {
  if (opts.search) {
    const params = new URLSearchParams(opts.search);
    if (params.get('whatsnew') === '1') return { action: 'open', consumePending: false };
  }

  let pending: string | undefined;
  try {
    pending = await opts.store.get<string>(WHATS_NEW_PENDING_KEY);
  } catch {
    return { action: 'none', clearPending: false };
  }
  if (!pending) return { action: 'none', clearPending: false };

  // 版本不匹配或纯热修（无发布说明条目）→ 静默清理，不打扰用户
  if (pending !== opts.currentVersion || !opts.hasReleaseNotes(opts.currentVersion)) {
    return { action: 'none', clearPending: true };
  }

  // 选区导入不抢焦点：保留待读标记，先在活动栏 i 图标亮小红点
  if (opts.isIncoming) return { action: 'dot' };

  return { action: 'open', consumePending: true };
}

export async function clearPendingWhatsNew(store: ViewStateStore): Promise<void> {
  try {
    await store.remove(WHATS_NEW_PENDING_KEY);
  } catch {
    // 忽略配额/隐私模式写盘失败
  }
}

/**
 * 读取当前扩展版本号：优先 chrome.runtime.getManifest()，回落 build 注入的 `.brand__tag`。
 * 两者都没有时返回 null（**不再**回退到过期的 0.1.0）；由装配处决定如何处理。
 */
export function readCurrentVersion(brandTagText?: string | null): string | null {
  const chromeApi = (
    globalThis as unknown as {
      chrome?: { runtime?: { getManifest?: () => { version?: string } } };
    }
  ).chrome;
  const manifestVersion = chromeApi?.runtime?.getManifest?.()?.version;
  if (manifestVersion) return manifestVersion;
  const raw = (brandTagText ?? '').trim().replace(/^v/i, '');
  if (raw && raw !== '{{TJV_VERSION}}') return raw;
  return null;
}
