/**
 * tests/unit/view/confirm-dialog — 统一确认弹窗（替代 window.confirm）的 Promise 语义与 overlay 契约。
 */
import { describe, expect, it } from 'vitest';
import { ConfirmDialog } from '../../../src/view/confirm-dialog';
import { FakeDocument, type FakeElement } from './fake-dom';

const asHtml = (el: FakeElement): HTMLElement => el as unknown as HTMLElement;

function setup(): {
  doc: FakeDocument;
  app: FakeElement;
  opener: FakeElement;
  root: FakeElement;
  title: FakeElement;
  message: FakeElement;
  cancel: FakeElement;
  ok: FakeElement;
  backdrop: FakeElement;
  dialog: ConfirmDialog;
} {
  const doc = new FakeDocument();
  const app = doc.createElement('div');
  doc.body.appendChild(app);
  const opener = doc.createElement('button');
  app.appendChild(opener);
  opener.focus();

  const root = doc.createElement('div');
  root.id = 'confirmDialog';
  root.hidden = true;
  const backdrop = doc.createElement('div');
  backdrop.id = 'confirmBackdrop';
  const panel = doc.createElement('div');
  const title = doc.createElement('h2');
  title.id = 'confirmTitle';
  const message = doc.createElement('p');
  message.id = 'confirmMessage';
  const cancel = doc.createElement('button');
  cancel.id = 'confirmCancel';
  const ok = doc.createElement('button');
  ok.id = 'confirmOk';
  panel.append(title, message, cancel, ok);
  root.append(backdrop, panel);
  doc.body.appendChild(root);

  const dialog = new ConfirmDialog(asHtml(root));
  return { doc, app, opener, root, title, message, cancel, ok, backdrop, dialog };
}

const OPTS = { title: 'Please confirm', message: 'Reset?', confirmLabel: 'Confirm', cancelLabel: 'Cancel' };

describe('view/confirm-dialog — 应用内统一确认弹窗', () => {
  it('confirm：填文案/按钮、走 overlay（aria-modal + 背景 inert）、初始焦点落取消', () => {
    const { doc, app, title, message, cancel, ok, root, backdrop, dialog } = setup();
    const pending = dialog.confirm(OPTS);
    expect(dialog.isOpen()).toBe(true);
    expect(root.hidden).toBe(false);
    expect(root.getAttribute('aria-modal')).toBe('true');
    expect(app.inert).toBe(true);
    expect(title.textContent).toBe('Please confirm');
    expect(message.textContent).toBe('Reset?');
    expect(ok.textContent).toBe('Confirm');
    expect(cancel.textContent).toBe('Cancel');
    expect(doc.activeElement).toBe(cancel);
    expect(backdrop.hidden).toBe(false);

    ok.click();
    return expect(pending).resolves.toBe(true).then(() => {
      expect(dialog.isOpen()).toBe(false);
      expect(root.hidden).toBe(true);
      expect(root.getAttribute('aria-modal')).toBeNull();
    });
  });

  it('取消按钮 / Esc / 遮罩都 resolve false，不改结果且归还焦点', async () => {
    const { doc, opener, cancel, backdrop, root, dialog } = setup();

    const byCancel = dialog.confirm(OPTS);
    cancel.click();
    await expect(byCancel).resolves.toBe(false);
    expect(root.hidden).toBe(true);
    expect(doc.activeElement).toBe(opener);

    const byEsc = dialog.confirm(OPTS);
    doc.emit('keydown', { key: 'Escape' });
    await expect(byEsc).resolves.toBe(false);

    const byBackdrop = dialog.confirm(OPTS);
    doc.emit('click', { target: backdrop });
    await expect(byBackdrop).resolves.toBe(false);
    expect(doc.activeElement).toBe(opener);
  });

  it('重复 confirm 先以 false 结束前一个，只保留最新 resolve；close 幂等', async () => {
    const { dialog, ok, root } = setup();
    const first = dialog.confirm(OPTS);
    const second = dialog.confirm({ ...OPTS, message: 'Second?' });
    await expect(first).resolves.toBe(false);
    expect(dialog.isOpen()).toBe(true);
    expect(root.hidden).toBe(false);

    dialog.close();
    await expect(second).resolves.toBe(false);
    dialog.close();
    expect(dialog.isOpen()).toBe(false);
  });
});
