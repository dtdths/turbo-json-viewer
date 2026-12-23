/**
 * scripts/smoke-v030.mjs — v0.3.0 四 Slice 真机冒烟（ADR-0034 ~ ADR-0036）。
 *
 *   node build.mjs && node scripts/smoke-v030.mjs
 *
 * 覆盖：Node Inspector / 面包屑 / 6 类本地识别 / URL 确认（取消不改设置、打开才持久化）、
 * 内嵌 JSON 解包（Inspector 按钮 + 导入层场景 A/B）、NDJSON 状态栏/导出/原文禁用定位、
 * 表达式结果物化独立标签与满 8 标签禁用。
 */
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { launchChrome, REPO_ROOT } from '../prototype/p1/lib/chrome.mjs';
import { startStaticServer } from '../prototype/p1/lib/http.mjs';

const SHOTS = path.join(REPO_ROOT, '.spike', 'smoke');
await mkdir(SHOTS, { recursive: true });

const JWT_BIGINT_PAYLOAD = '{"uid":297532588187238660,"exp":1700000000,"sub":"u"}';
const JWT_TOKEN = `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JWT_BIGINT_PAYLOAD).toString('base64url')}.c2ln`;
const FIXTURE = {
  s: '{"a":1}',
  ts: 1700000000,
  color: '#ff0000',
  url: 'https://example.com/path?q=1',
  b64: 'eyJhIjoxLCJwYWQiOiJ4eHh4eHh4eCJ9',
  jwt: JWT_TOKEN,
  arr: [1, 2],
};
const JWT_TEXT = FIXTURE.jwt;
/** Scene A：合法 JSON 字符串（根=string）；Scene B：无外层引号的转义文本（标准解析必失败）。 */
const SCENE_A_TEXT = JSON.stringify('{"a":1}');
const SCENE_B_TEXT = '{\\"a\\":1}';
if (JSON.parse(SCENE_A_TEXT) !== '{"a":1}') throw new Error('scene A fixture');
if (JSON.parse(SCENE_B_TEXT.replace(/\\/g, ''))?.a !== 1) throw new Error('scene B fixture');

const server = await startStaticServer(REPO_ROOT);
const chrome = await launchChrome({ windowSize: '1440,900' });
const report = {};
const url = `${server.base}/dist/page.html?lang=en-US`;

try {
  const page = await chrome.openPage();
  const errorsBefore = page.exceptions.length;
  await page.setViewport(1440, 900);
  await page.goto(url, { timeoutMs: 20000 });
  await page.waitFor('document.readyState === "complete"', { timeoutMs: 20000 });
  await new Promise((r) => setTimeout(r, 600));

  const phase = async (name, body) => {
    try {
      Object.assign(report, (await page.eval(body)) ?? {});
    } catch (error) {
      if (!report.errors) report.errors = {};
      report.errors[name] = String(error?.message ?? error);
      console.warn(`phase ${name} failed: ${String(error?.message ?? error)}`);
    }
  };

  await phase(
    'main',
    `(async () => {
      const out = {};
      const h = window.__tjv;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const text = (id) => document.getElementById(id)?.textContent ?? '';
      const recOf = (path) => [...document.querySelectorAll('#selRecognitions .recognition')].map((n) => n.dataset.kind);
      window.open = (...args) => { window.__opened = args; return null; };
      // 原生 window.confirm 不应再被调用（统一确认弹窗替代）
      window.confirm = () => { window.__nativeConfirm = true; return false; };

      await h.loadText(${JSON.stringify(JSON.stringify(FIXTURE))}, 'fixture.json');
      await sleep(500);

      // ---- Slice 1：Inspector / 面包屑 / 识别 ----
      const jumped = await h.outlineJump('$.ts');
      await sleep(250);
      out.ts = {
        jumped,
        meta: text('selMeta'),
        copyLabel: text('selCopyValue'),
        value: document.querySelector('#selValue pre')?.textContent ?? '',
        recKinds: recOf(),
        recText: text('selRecognitions'),
        crumbs: [...document.querySelectorAll('#selBreadcrumb .inspector__crumb')].map((b) => b.textContent),
      };
      document.querySelector('#selBreadcrumb .inspector__crumb')?.click();
      await sleep(250);
      out.crumbRoot = {
        path: text('selPath'),
        selected: h.state().selected,
        copyLabel: text('selCopyValue'),
        summary: document.querySelector('#selValue pre')?.textContent ?? '',
        crumbs: [...document.querySelectorAll('#selBreadcrumb .inspector__crumb')].length,
      };
      const probe = async (path) => {
        await h.outlineJump(path);
        await sleep(220);
        return {
          meta: text('selMeta'),
          value: document.querySelector('#selValue pre')?.textContent ?? '',
          recKinds: recOf(),
          recText: text('selRecognitions'),
        };
      };
      out.color = await probe('$.color');
      out.url = await probe('$.url');
      out.b64 = await probe('$.b64');
      out.jwt = await probe('$.jwt');
      const jwtDetails = document.querySelector('#selRecognitions .recognition[data-kind="jwt"] details.recognition__details');
      out.jwtCollapse = {
        hasDetails: Boolean(jwtDetails),
        initialOpen: jwtDetails ? jwtDetails.open : null,
      };
      if (jwtDetails) {
        jwtDetails.querySelector('summary')?.click();
        await sleep(50);
        out.jwtCollapse.afterToggleOpen = jwtDetails.open;
        out.jwtCollapse.text = jwtDetails.textContent ?? '';
      }
      out.s = await probe('$.s');
      const ctxJson = h.ctxOpen('$.s');
      out.ctxJson = {
        item: (ctxJson.items ?? []).find((i) => i.act === 'unpack-json') ?? null,
        hasLead: Boolean(document.querySelector('[data-act="unpack-json"] .ctxmenu__lead')),
      };
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(100);

      // ---- URL 确认：取消/Esc 不改设置；勾选 + 打开才持久化 false；之后直接打开 ----
      await h.outlineJump('$.url');
      await sleep(250);
      const ctxNon = h.ctxOpen('$.url');
      out.ctxNonJson = {
        item: (ctxNon.items ?? []).find((i) => i.act === 'unpack-json') ?? null,
      };
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(100);
      document.querySelector('#selRecognitions .recognition[data-kind="url"] .recognition__link')?.click();
      await sleep(120);
      out.confirmOpen = {
        hidden: document.getElementById('urlConfirm').hidden,
        host: text('urlConfirmHost'),
        fullUrl: text('urlConfirmUrl'),
        labels: [...document.querySelectorAll('#urlConfirm .urlconfirm__label')].map((n) => n.textContent),
        dontAskLabel: document.querySelector('#urlConfirm .urlconfirm__check span')?.textContent ?? '',
        checkbox: document.getElementById('urlConfirmDontAsk').checked,
        setting: h.settingsState().confirmExternalLink,
      };
      document.getElementById('urlConfirmCancel').click();
      await sleep(80);
      out.confirmCancel = {
        hidden: document.getElementById('urlConfirm').hidden,
        opened: window.__opened ?? null,
        setting: h.settingsState().confirmExternalLink,
      };
      document.querySelector('#selRecognitions .recognition[data-kind="url"] .recognition__link')?.click();
      await sleep(80);
      document.getElementById('urlConfirmDontAsk').checked = true;
      document.getElementById('urlConfirmOpen').click();
      await sleep(100);
      out.confirmOpened = {
        hidden: document.getElementById('urlConfirm').hidden,
        opened: window.__opened ?? null,
        setting: h.settingsState().confirmExternalLink,
      };
      window.__opened = null;
      document.querySelector('#selRecognitions .recognition[data-kind="url"] .recognition__link')?.click();
      await sleep(100);
      out.autoOpen = {
        modalHidden: document.getElementById('urlConfirm').hidden,
        opened: window.__opened ?? null,
      };

      // ---- 统一确认弹窗（替代 window.confirm）：已修改按钮重置 ----
      // 等右栏文档概要采样完成（首帧后 requestIdleCallback）
      for (let i = 0; i < 30; i++) {
        const current = text('profilePanel');
        if (current && !current.includes('Sampling')) break;
        await sleep(100);
      }
      out.profileBeforeEdit = text('profilePanel');
      await h.outlineJump('$.arr[0]');
      await sleep(150);
      await h.editOpen('$.arr[0]');
      await sleep(150);
      const visibleModals = () =>
        [...document.querySelectorAll('.modal')].filter((n) => !n.hidden).map((n) => n.id);
      // 回归：编辑弹层打开时，页面级粘贴 / 拖放导入必须让路，不能叠加导入确认层
      const pasteData = new DataTransfer();
      pasteData.setData('text/plain', '{"evil":1}');
      document.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: pasteData, bubbles: true, cancelable: true }),
      );
      await sleep(150);
      out.editPasteGuard = {
        editOpen: !document.getElementById('editModal').hidden,
        layerHidden: document.getElementById('empty').classList.contains('is-hidden'),
        modals: visibleModals(),
      };
      const dropData = new DataTransfer();
      dropData.items.add(new File(['{"evil":2}'], 'evil.json', { type: 'application/json' }));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: dropData, bubbles: true, cancelable: true }));
      await sleep(150);
      out.editDropGuard = {
        editOpen: !document.getElementById('editModal').hidden,
        layerHidden: document.getElementById('empty').classList.contains('is-hidden'),
        modals: visibleModals(),
      };
      await h.editApplyText('9');
      await sleep(200);
      out.profileAfterEdit = text('profilePanel');
      document.getElementById('editBadge').click();
      await sleep(160);
      out.resetDialog = {
        hidden: document.getElementById('confirmDialog').hidden,
        title: text('confirmTitle'),
        message: text('confirmMessage'),
        okLabel: text('confirmOk'),
        cancelLabel: text('confirmCancel'),
        role: document.getElementById('confirmDialog').getAttribute('role'),
        ariaModal: document.getElementById('confirmDialog').getAttribute('aria-modal'),
        activeId: document.activeElement?.id ?? null,
        editCount: h.state().editCount,
      };
      document.getElementById('confirmCancel').click();
      await sleep(120);
      out.resetCancel = {
        hidden: document.getElementById('confirmDialog').hidden,
        editCount: h.state().editCount,
        badgeHidden: h.editBadgeText().hidden,
        profile: text('profilePanel'),
      };
      document.getElementById('editBadge').click();
      await sleep(160);
      document.getElementById('confirmOk').click();
      await sleep(250);
      await sleep(500);
      out.resetOk = {
        hidden: document.getElementById('confirmDialog').hidden,
        editCount: h.state().editCount,
        badgeHidden: h.editBadgeText().hidden,
        nativeConfirm: window.__nativeConfirm ?? null,
        profile: text('profilePanel'),
      };

      // ---- Slice 2：Inspector 按钮解包 $.s → 新标签 ----
      await h.outlineJump('$.s');
      await sleep(250);
      const beforeUnpack = h.workspaceState().tabs.length;
      document.querySelector('#selRecognitions .recognition__actions button')?.click();
      await sleep(500);
      out.unpack = {
        before: beforeUnpack,
        after: h.workspaceState().tabs.length,
        tabs: h.workspaceState().tabs.map((t) => t.name),
        activeName: h.workspaceState().tabs.find((t) => t.id === h.workspaceState().activeId)?.name,
        rootId: h.state().rootId,
      };

      // 回第一个标签
      const tabsNow = h.workspaceState().tabs;
      if (tabsNow[0]) {
        await h.tabSwitch(tabsNow[0].id);
        await sleep(300);
      }

      // ---- Scene A：顶层合法 JSON 字符串 → 提示条；点击新标签解析 ----
      await h.loadText(${JSON.stringify(SCENE_A_TEXT)}, 'scene-a.json');
      await sleep(500);
      out.sceneA = {
        barHidden: document.getElementById('escapedBar').hidden,
        barText: text('escapedBarText'),
        rootId: h.state().rootId,
      };
      const tabsBeforeA = h.workspaceState().tabs.length;
      document.getElementById('escapedNewTab').click();
      await sleep(500);
      out.sceneATab = {
        before: tabsBeforeA,
        after: h.workspaceState().tabs.length,
        tabs: h.workspaceState().tabs.map((t) => t.name),
        activeName: h.workspaceState().tabs.find((t) => t.id === h.workspaceState().activeId)?.name,
      };

      // ---- Scene B：打开完整导入层后粘贴明文转义 JSON → 错误区显式按钮 ----
      document.getElementById('importBtn').click();
      await sleep(180);
      const layerOpen = !document.getElementById('empty').classList.contains('is-hidden');
      const dt = new DataTransfer();
      dt.setData('text/plain', ${JSON.stringify(SCENE_B_TEXT)});
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      await sleep(500);
      out.sceneB = {
        layerOpen,
        errorHidden: document.getElementById('emptyError').hidden,
        errorText: text('emptyError'),
        hasButton: Boolean(document.querySelector('#emptyError .empty__unescape')),
        stillInLayer: !document.getElementById('empty').classList.contains('is-hidden'),
      };
      document.querySelector('#emptyError .empty__unescape')?.click();
      await sleep(600);
      out.sceneBDone = {
        layerHidden: document.getElementById('empty').classList.contains('is-hidden'),
        statusPath: text('statusPath'),
        rows: [...document.querySelectorAll('.row[data-path]')].slice(0, 8).map((n) => n.dataset.path),
      };

      // ---- Slice 3：NDJSON 导入 / 状态栏 / 导出 / 原文禁用定位 ----
      await h.loadText('{"a":1}\\n{"a":2}', 'events.ndjson');
      await sleep(500);
      out.ndjson = {
        statusFormat: text('statusFormat'),
        statusFormatHidden: document.getElementById('statusFormat').hidden,
        statusRows: text('statusRows'),
      };
      window.__save = null;
      window.showSaveFilePicker = async (opts) => {
        window.__save = { name: opts.suggestedName };
        return {
          name: opts.suggestedName,
          createWritable: async () => ({
            write: async (t) => { window.__save.text = t; },
            close: async () => {},
          }),
        };
      };
      document.getElementById('exportBtn').click();
      await sleep(500);
      out.ndjsonExport = { save: window.__save, last: h.exportState().lastAction };
      document.getElementById('exportMenuBtn').click();
      await sleep(120);
      out.ndjsonMenu = {
        open: !document.getElementById('exportMenu').hidden,
        itemHidden: document.getElementById('exportNdjsonJson').hidden,
        itemText: document.getElementById('exportNdjsonJson').textContent.trim(),
      };
      document.getElementById('exportNdjsonJson').click();
      await sleep(500);
      out.ndjsonExportJson = { save: window.__save, last: h.exportState().lastAction };

      await h.setViewMode('raw');
      await sleep(350);
      out.ndjsonRaw = {
        notice: text('rawNotice'),
        visibleLocateButtons: [...document.querySelectorAll('.raw-row__locate')].filter((n) => !n.hidden).length,
      };
      await h.setViewMode('tree');
      await sleep(150);
      const ctx = h.ctxOpen('$.a');
      out.ndjsonCtx = {
        locate: (ctx.items ?? []).find((i) => i.act === 'locate-raw') ?? null,
        unpack: (ctx.items ?? []).find((i) => i.act === 'unpack-json') ?? null,
      };

      // ---- Slice 4：表达式结果物化独立标签 ----
      await h.loadText('{"items":[{"v":1},{"v":2}],"big":5}', 'expr-doc.json');
      await sleep(450);
      await h.expressionOpen();
      await sleep(120);
      await h.expressionRunText('$.items');
      await sleep(400);
      const promoteBtn = document.getElementById('exprBarPromote');
      out.promoteBefore = {
        hidden: document.getElementById('exprBar').hidden,
        btnHidden: promoteBtn.hidden,
        btnDisabled: promoteBtn.disabled,
        tabs: h.workspaceState().tabs.length,
      };
      const tabsBeforePromote = h.workspaceState().tabs.length;
      promoteBtn.click();
      await sleep(550);
      out.promote = {
        before: tabsBeforePromote,
        after: h.workspaceState().tabs.length,
        tabs: h.workspaceState().tabs.map((t) => t.name),
        activeName: h.workspaceState().tabs.find((t) => t.id === h.workspaceState().activeId)?.name,
        rootId: h.state().rootId,
      };
      await h.setViewMode('raw');
      await sleep(350);
      out.promoteRaw = {
        notice: text('rawNotice'),
        rawMode: text('rawModeLabel'),
        hasRows: document.querySelectorAll('.raw-row').length > 0,
      };
      await h.setViewMode('tree');
      await sleep(120);

      // ---- 满 8 标签：物化按钮禁用并带原因 ----
      let guard = 0;
      while (h.workspaceState().tabs.length < h.workspaceState().max && guard < 12) {
        guard += 1;
        await h.tabImportText('{"fill":' + guard + '}', 'fill' + guard + '.json');
        await sleep(120);
      }
      await h.loadText('{"items":[1,2]}', 'limit.json');
      await sleep(400);
      await h.expressionRunText('$.items');
      await sleep(400);
      const limitBtn = document.getElementById('exprBarPromote');
      out.promoteLimit = {
        tabs: h.workspaceState().tabs.length,
        max: h.workspaceState().max,
        disabled: limitBtn.disabled,
        title: limitBtn.title,
      };
      return out;
    })()`,
  );

  // 中文界面验收（确认 P1 硬编码英文已清零）
  await page.goto(`${server.base}/dist/page.html?lang=zh-CN`, { timeoutMs: 20000 });
  await page.waitFor('document.readyState === "complete"', { timeoutMs: 20000 });
  await new Promise((r) => setTimeout(r, 600));
  await phase(
    'zh',
    `(async () => {
      const h = window.__tjv;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const text = (id) => document.getElementById(id)?.textContent ?? '';
      await h.loadText(${JSON.stringify(JSON.stringify(FIXTURE))}, 'zh.json');
      await sleep(450);
      await h.outlineJump('$.color');
      await sleep(220);
      const colorText = text('selRecognitions');
      await h.outlineJump('$.s');
      await sleep(220);
      const embeddedText = text('selRecognitions');
      await h.outlineJump('$.url');
      await sleep(220);
      document.querySelector('#selRecognitions .recognition[data-kind="url"] .recognition__link')?.click();
      await sleep(100);
      const urlLabels = [...document.querySelectorAll('#urlConfirm .urlconfirm__label')].map((n) => n.textContent);
      const urlDontAsk = document.querySelector('#urlConfirm .urlconfirm__check span')?.textContent ?? '';
      document.getElementById('urlConfirmCancel').click();
      return {
        zh: { colorText, embeddedText, urlLabels, urlDontAsk },
      };
    })()`,
  );

  // Fallback screenshot/main phase actually cannot reference `page` inside page.eval — take after phase below.
  await page.screenshot(path.join(SHOTS, 'v030-main.png'));

  report.consoleErrors = page.exceptions.slice(errorsBefore);
  report.consoleErrorLogs = page.logs.filter((entry) => entry.type === 'error').map((entry) => entry.text);
} finally {
  await chrome.close();
  await server.close();
}

console.log(JSON.stringify(report, null, 2));

const ts = report.ts ?? {};
const color = report.color ?? {};
const urlRec = report.url ?? {};
const b64 = report.b64 ?? {};
const jwt = report.jwt ?? {};
const s = report.s ?? {};
const checks = {
  'inspect:timestamp': ts.meta?.startsWith('number · 10 chars') && ts.copyLabel === 'Copy raw value' &&
    ts.value === '1700000000' && ts.recKinds?.includes('timestamp') && /2023|2024/.test(ts.recText ?? ''),
  'inspect:breadcrumb': (ts.crumbs?.length ?? 0) === 2 && ts.crumbs?.[1]?.includes('[2/7]') &&
    report.crumbRoot?.selected === '$' && report.crumbRoot?.copyLabel === 'Copy subtree JSON' &&
    report.crumbRoot?.summary === JSON.stringify(FIXTURE),
  'inspect:root-container': report.crumbRoot?.crumbs === 1 && typeof report.crumbRoot?.summary === 'string' && report.crumbRoot.summary.startsWith('{'),
  'recognition:color': color.recKinds?.includes('color') && color.recText?.includes('#ff0000'),
  'recognition:url': urlRec.recKinds?.includes('url') && urlRec.recText?.includes('https://example.com/path?q=1'),
  'recognition:base64-embedded': b64.recKinds?.includes('base64') && b64.recText?.includes('Embedded JSON object · 2 items'),
  'recognition:jwt-claims': jwt.recKinds?.includes('jwt') && jwt.recText?.includes('JWT') && jwt.recText?.includes('exp') && jwt.recText?.includes('2023'),
  'recognition:jwt-bigint-collapsible': report.jwtCollapse?.hasDetails === true &&
    report.jwtCollapse?.initialOpen === false &&
    report.jwtCollapse?.afterToggleOpen === true &&
    (report.jwtCollapse?.text ?? '').includes('297532588187238660'),
  'recognition:embedded-json': s.recKinds?.includes('embedded-json') && s.recText?.includes('Embedded JSON object · 1 item'),
  'url-confirm:open': report.confirmOpen?.hidden === false && report.confirmOpen?.host === 'example.com' &&
    report.confirmOpen?.fullUrl === FIXTURE.url && report.confirmOpen?.checkbox === false && report.confirmOpen?.setting === true &&
    JSON.stringify(report.confirmOpen?.labels) === JSON.stringify(['Host', 'Full URL']) &&
    report.confirmOpen?.dontAskLabel === "Don't ask again",
  'i18n:zh-inspector': (report.zh?.colorText ?? '').includes('颜色') &&
    !(report.zh?.colorText ?? '').includes('Color') &&
    (report.zh?.embeddedText ?? '').includes('内嵌 JSON 对象 · 1 项') &&
    !(report.zh?.embeddedText ?? '').includes('Embedded JSON') &&
    JSON.stringify(report.zh?.urlLabels) === JSON.stringify(['域名', '完整链接']) &&
    report.zh?.urlDontAsk === '不再提示',
  'url-confirm:cancel-no-setting': report.confirmCancel?.hidden === true && report.confirmCancel?.opened === null && report.confirmCancel?.setting === true,
  'url-confirm:mnemonic-persists': report.confirmOpened?.hidden === true &&
    JSON.stringify(report.confirmOpened?.opened) === JSON.stringify([FIXTURE.url, '_blank', 'noopener,noreferrer']) &&
    report.confirmOpened?.setting === false,
  'url-confirm:off-direct': report.autoOpen?.modalHidden === true &&
    JSON.stringify(report.autoOpen?.opened) === JSON.stringify([FIXTURE.url, '_blank', 'noopener,noreferrer']),
  'confirm-dialog:open': report.resetDialog?.hidden === false && report.resetDialog?.title === 'Confirm' &&
    report.resetDialog?.message === 'Reset the 1 temporary edit? The source file is untouched.' &&
    report.resetDialog?.okLabel === 'Confirm' && report.resetDialog?.cancelLabel === 'Cancel' &&
    report.resetDialog?.role === 'dialog' && report.resetDialog?.ariaModal === 'true' &&
    report.resetDialog?.activeId === 'confirmCancel' && report.resetDialog?.editCount === 1,
  'confirm-dialog:cancel-keeps-edit': report.resetCancel?.hidden === true && report.resetCancel?.editCount === 1 &&
    report.resetCancel?.badgeHidden === false,
  'confirm-dialog:confirm-resets': report.resetOk?.hidden === true && report.resetOk?.editCount === 0 &&
    report.resetOk?.badgeHidden === true && report.resetOk?.nativeConfirm === null,
  'edit-modal:paste-does-not-stack-import': report.editPasteGuard?.editOpen === true &&
    report.editPasteGuard?.layerHidden === true &&
    JSON.stringify(report.editPasteGuard?.modals) === JSON.stringify(['editModal']),
  'edit-modal:drop-does-not-stack-import': report.editDropGuard?.editOpen === true &&
    report.editDropGuard?.layerHidden === true &&
    JSON.stringify(report.editDropGuard?.modals) === JSON.stringify(['editModal']),
  'profile:ready-before-edit': (report.profileBeforeEdit ?? '').includes('nodes') &&
    !(report.profileBeforeEdit ?? '').includes('out of date'),
  'profile:stale-while-edited': (report.profileAfterEdit ?? '').includes('out of date') &&
    (report.resetCancel?.profile ?? '').includes('out of date'),
  'profile:refreshes-after-reset': (report.resetOk?.profile ?? '').includes('nodes') &&
    !(report.resetOk?.profile ?? '').includes('out of date') &&
    !(report.resetOk?.profile ?? '').includes('Sampling'),
  'unpack:new-tab': report.unpack?.after === (report.unpack?.before ?? 0) + 1 && report.unpack?.activeName === 'fixture-s.json',
  'scene-a:notice': report.sceneA?.barHidden === false && report.sceneA?.barText?.includes('Escaped JSON'),
  'scene-a:new-tab': report.sceneATab?.after === (report.sceneATab?.before ?? 0) + 1 &&
    (report.sceneATab?.tabs ?? []).some((n) => n.includes('scene-a-root')),
  'scene-b:explicit-button': report.sceneB?.layerOpen === true && report.sceneB?.errorHidden === false &&
    report.sceneB?.hasButton === true && report.sceneB?.stillInLayer === true,
  'scene-b:unescape-import': report.sceneBDone?.layerHidden === true && (report.sceneBDone?.rows ?? []).includes('$.a'),
  'ndjson:status': report.ndjson?.statusFormat === 'NDJSON · 2 lines' && report.ndjson?.statusFormatHidden === false,
  'ndjson:default-export': report.ndjsonExport?.save?.name === 'events.ndjson' &&
    report.ndjsonExport?.save?.text === '{"a":1}\n{"a":2}' && report.ndjsonExport?.last?.mode === 'file',
  'ndjson:menu-json-option': report.ndjsonMenu?.open === true && report.ndjsonMenu?.itemHidden === false &&
    report.ndjsonMenu?.itemText?.includes('JSON array'),
  'ndjson:json-export': report.ndjsonExportJson?.save?.name === 'events.json' &&
    JSON.stringify(JSON.parse(report.ndjsonExportJson?.save?.text ?? 'null')) === JSON.stringify([{ a: 1 }, { a: 2 }]),
  'ndjson:raw-disabled-locate': (report.ndjsonRaw?.notice ?? '').includes('NDJSON') && report.ndjsonRaw?.visibleLocateButtons === 0 &&
    report.ndjsonCtx?.locate?.disabled === true,
  'context-menu:json-string-shown': report.ctxJson?.item != null && report.ctxJson.item.disabled === false &&
    report.ctxJson.item.label === 'Open as JSON' && report.ctxJson.hasLead === true,
  'context-menu:non-json-hidden': report.ctxNonJson?.item == null,
  'promote:button-visible': report.promoteBefore?.hidden === false && report.promoteBefore?.btnHidden === false && report.promoteBefore?.btnDisabled === false,
  'promote:new-independent-tab': report.promote?.after === (report.promote?.before ?? 0) + 1 &&
    report.promote?.activeName === 'expr-doc-expr.json',
  'promote:source-view': report.promoteRaw?.hasRows === true,
  'promote:limit-disabled': report.promoteLimit?.tabs >= report.promoteLimit?.max &&
    report.promoteLimit?.disabled === true && (report.promoteLimit?.title ?? '').includes('8'),
  'console:clean': report.consoleErrors?.length === 0 && report.consoleErrorLogs?.length === 0,
};

if (report.errors) console.log(`\nphase errors: ${JSON.stringify(report.errors, null, 2)}`);
for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
const passed = Object.values(checks).filter(Boolean).length;
const total = Object.keys(checks).length;
console.log(`\nsmoke-v030: ${passed}/${total} ${passed === total ? 'OK' : 'FAILED'}`);
process.exitCode = passed === total ? 0 : 1;
