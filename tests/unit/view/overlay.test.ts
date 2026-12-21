import { describe, expect, it } from 'vitest';
import {
  createOverlay,
  hasOpenOverlay,
  type OverlayController,
  type OverlayDismissReason,
} from '../../../src/view/overlay';
import { FakeDocument, type FakeElement } from './fake-dom';

const asHtml = (el: FakeElement): HTMLElement => el as unknown as HTMLElement;
const overlayOpen = (doc: FakeDocument): boolean => hasOpenOverlay(doc as unknown as Document);

function mountApp(doc: FakeDocument): { app: FakeElement; opener: FakeElement } {
  const app = doc.createElement('div');
  doc.body.appendChild(app);
  const opener = doc.createElement('button');
  app.appendChild(opener);
  opener.focus();
  return { app, opener };
}

interface Dialog {
  root: FakeElement;
  backdrop: FakeElement;
  panel: FakeElement;
  buttons: FakeElement[];
  overlay: OverlayController;
  reasons: OverlayDismissReason[];
  show(): void;
  hide(): void;
  close(): void;
}

function makeDialog(
  doc: FakeDocument,
  prefix: string,
  opts: { initialFocus?: boolean } = {},
): Dialog {
  const root = doc.createElement('div');
  root.id = prefix;
  root.hidden = true;
  doc.body.appendChild(root);
  const backdrop = doc.createElement('div');
  backdrop.className = 'modal__backdrop';
  root.appendChild(backdrop);
  const panel = doc.createElement('div');
  panel.tabIndex = -1;
  root.appendChild(panel);
  const buttons = ['first', 'middle', 'last'].map((name) => {
    const button = doc.createElement('button');
    button.id = `${prefix}-${name}`;
    panel.appendChild(button);
    return button;
  });
  const reasons: OverlayDismissReason[] = [];
  let overlay!: OverlayController;
  overlay = createOverlay({
    root: asHtml(root),
    backdrop: asHtml(backdrop),
    initialFocus: opts.initialFocus === false ? undefined : asHtml(panel),
    onDismiss: (reason) => {
      reasons.push(reason);
      overlay.close();
    },
  });
  return {
    root,
    backdrop,
    panel,
    buttons,
    overlay,
    reasons,
    show() {
      root.hidden = false;
      overlay.open();
    },
    hide() {
      root.hidden = true;
      overlay.close();
    },
    close() {
      overlay.close();
    },
  };
}

describe('view/overlay — 居中对齐 dialog 的共享生命周期', () => {
  it('open：聚焦初始目标、占 aria-modal、inert 背景；close：恢复焦点、inert 与 aria', () => {
    const doc = new FakeDocument();
    const { app, opener } = mountApp(doc);
    const dialog = makeDialog(doc, 'd1');

    expect(overlayOpen(doc)).toBe(false);
    dialog.show();
    expect(dialog.overlay.isOpen()).toBe(true);
    expect(dialog.overlay.isTop()).toBe(true);
    expect(overlayOpen(doc)).toBe(true);
    expect(doc.activeElement).toBe(dialog.panel);
    expect(app.inert).toBe(true);
    expect(dialog.root.inert).toBe(false);
    expect(dialog.root.getAttribute('aria-modal')).toBe('true');

    dialog.hide();
    expect(dialog.overlay.isOpen()).toBe(false);
    expect(overlayOpen(doc)).toBe(false);
    expect(doc.activeElement).toBe(opener);
    expect(app.inert).toBe(false);
    expect(dialog.root.getAttribute('aria-modal')).toBeNull();
  });

  it('无 initialFocus 时只取第一个可见、可用、可 Tab 的元素', () => {
    const doc = new FakeDocument();
    const root = doc.createElement('div');
    doc.body.appendChild(root);
    const hiddenWrap = doc.createElement('div');
    hiddenWrap.hidden = true;
    root.appendChild(hiddenWrap);
    const hiddenButton = doc.createElement('button');
    hiddenWrap.appendChild(hiddenButton);
    const disabled = doc.createElement('button');
    disabled.disabled = true;
    root.appendChild(disabled);
    const skipped = doc.createElement('button');
    skipped.tabIndex = -1;
    root.appendChild(skipped);
    const first = doc.createElement('button');
    const second = doc.createElement('button');
    root.appendChild(first);
    root.appendChild(second);
    const noHref = doc.createElement('a');
    root.appendChild(noHref);

    let overlay!: OverlayController;
    overlay = createOverlay({
      root: asHtml(root),
      backdrop: asHtml(root),
      onDismiss: () => overlay.close(),
    });
    root.hidden = false;
    overlay.open();
    expect(doc.activeElement).toBe(first);

    second.focus();
    const forward = doc.emit('keydown', { key: 'Tab' });
    expect(forward.defaultPrevented).toBe(true);
    expect(doc.activeElement).toBe(first);
    first.focus();
    const backward = doc.emit('keydown', { key: 'Tab', shiftKey: true });
    expect(backward.defaultPrevented).toBe(true);
    expect(doc.activeElement).toBe(second);
  });

  it('焦点陷阱：中间元素放行；焦点在弹窗外时拉回；反向从首项跳到末项', () => {
    const doc = new FakeDocument();
    const { app } = mountApp(doc);
    const dialog = makeDialog(doc, 'd1');
    dialog.show();

    dialog.buttons[2]!.focus();
    expect(doc.emit('keydown', { key: 'Tab' }).defaultPrevented).toBe(true);
    expect(doc.activeElement).toBe(dialog.buttons[0]);

    dialog.buttons[0]!.focus();
    expect(doc.emit('keydown', { key: 'Tab', shiftKey: true }).defaultPrevented).toBe(true);
    expect(doc.activeElement).toBe(dialog.buttons[2]);

    dialog.buttons[1]!.focus();
    expect(doc.emit('keydown', { key: 'Tab' }).defaultPrevented).toBe(false);
    expect(doc.activeElement).toBe(dialog.buttons[1]);

    app.focus();
    expect(doc.emit('keydown', { key: 'Tab' }).defaultPrevented).toBe(true);
    expect(doc.activeElement).toBe(dialog.buttons[0]);
  });

  it('两层叠放：只有顶层可交互、aria-modal 与焦点；Esc 只关顶层并逐层归还焦点', () => {
    const doc = new FakeDocument();
    const { app, opener } = mountApp(doc);
    const lower = makeDialog(doc, 'lower');
    lower.show();
    const fromLower = lower.buttons[0]!;
    fromLower.focus();
    const upper = makeDialog(doc, 'upper');
    upper.show();

    expect(app.inert).toBe(true);
    expect(lower.root.inert).toBe(true);
    expect(upper.root.inert).toBe(false);
    expect(lower.root.getAttribute('aria-modal')).toBeNull();
    expect(upper.root.getAttribute('aria-modal')).toBe('true');
    expect(doc.activeElement).toBe(upper.panel);

    const firstEsc = doc.emit('keydown', { key: 'Escape' });
    expect(firstEsc.defaultPrevented).toBe(true);
    expect(firstEsc.propagationStopped).toBe(true);
    expect(upper.reasons).toEqual(['escape']);
    expect(lower.reasons).toEqual([]);
    expect(upper.overlay.isOpen()).toBe(false);
    expect(lower.root.inert).toBe(false);
    expect(lower.root.getAttribute('aria-modal')).toBe('true');
    expect(doc.activeElement).toBe(fromLower);
    expect(app.inert).toBe(true);

    doc.emit('keydown', { key: 'Escape' });
    expect(lower.reasons).toEqual(['escape']);
    expect(doc.activeElement).toBe(opener);
    expect(app.inert).toBe(false);
    expect(overlayOpen(doc)).toBe(false);
  });

  it('遮罩只命中栈顶；弹窗内容与下层遮罩不触发关闭', () => {
    const doc = new FakeDocument();
    mountApp(doc);
    const lower = makeDialog(doc, 'lower');
    lower.show();
    const upper = makeDialog(doc, 'upper');
    upper.show();

    expect(doc.emit('click', { target: lower.backdrop }).defaultPrevented).toBe(false);
    expect(upper.reasons).toEqual([]);
    expect(lower.reasons).toEqual([]);

    expect(doc.emit('click', { target: upper.buttons[0]! }).defaultPrevented).toBe(false);
    expect(upper.reasons).toEqual([]);

    const click = doc.emit('click', { target: upper.backdrop });
    expect(click.defaultPrevented).toBe(true);
    expect(click.propagationStopped).toBe(true);
    expect(upper.reasons).toEqual(['backdrop']);
    expect(upper.overlay.isOpen()).toBe(false);
    expect(lower.overlay.isTop()).toBe(true);
    expect(lower.reasons).toEqual([]);
  });

  it('原有 inert 不被改写；只清本层加上的 inert', () => {
    const doc = new FakeDocument();
    const preInert = doc.createElement('div');
    preInert.inert = true;
    doc.body.appendChild(preInert);
    mountApp(doc);
    const dialog = makeDialog(doc, 'd1');
    dialog.show();
    expect(preInert.inert).toBe(true);
    dialog.hide();
    expect(preInert.inert).toBe(true);
  });

  it('关闭下层只移除自己、不抢顶层焦点；重复 open 不会重复入栈；清栈后移除监听', () => {
    const doc = new FakeDocument();
    mountApp(doc);
    const lower = makeDialog(doc, 'lower');
    lower.show();
    const upper = makeDialog(doc, 'upper');
    upper.show();
    const focused = upper.buttons[1]!;
    focused.focus();

    lower.close();
    expect(lower.overlay.isOpen()).toBe(false);
    expect(upper.overlay.isTop()).toBe(true);
    expect(doc.activeElement).toBe(focused);
    expect(upper.root.inert).toBe(false);

    upper.overlay.open();
    expect(doc.activeElement).toBe(upper.panel);
    doc.emit('keydown', { key: 'Escape' });
    expect(upper.reasons).toEqual(['escape']);
    expect(overlayOpen(doc)).toBe(false);

    const after = doc.emit('keydown', { key: 'Escape' });
    expect(after.defaultPrevented).toBe(false);
    expect(upper.reasons).toEqual(['escape']);
  });

  it('再次打开会记录新的归还目标，而不是沿用上一次的 opener', () => {
    const doc = new FakeDocument();
    const { app } = mountApp(doc);
    const dialog = makeDialog(doc, 'd1');
    dialog.show();
    dialog.hide();

    const laterOpener = doc.createElement('button');
    app.appendChild(laterOpener);
    laterOpener.focus();
    dialog.show();
    doc.emit('keydown', { key: 'Escape' });
    expect(doc.activeElement).toBe(laterOpener);
  });
});
