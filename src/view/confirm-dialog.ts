/**
 * view/confirm-dialog — 应用内统一确认弹窗（替代浏览器原生 window.confirm）。
 *
 * 复用 `view/overlay` 的居中 dialog 生命周期（同一 document 栈、Esc / 遮罩取消、
 * 焦点陷阱与归还、背景 inert）与 `.modal` 视觉；文案与按钮标签由 app 传入
 * （组件自身不 import i18n，切语言时重新调用 `confirm()` 即可）。
 *
 * 语义：`confirm(opts)` 返回 Promise<boolean>；确定 → true；取消 / Esc / 遮罩 → false。
 * 同一时刻只保留一个确认；重复打开会先以 false 结束前一个 resolve。
 */
import { createOverlay, type OverlayController } from './overlay';

export interface ConfirmDialogOptions {
  title: string;
  message: string;
  /** 确认按钮文案（如「确定」） */
  confirmLabel: string;
  /** 取消按钮文案（如「取消」） */
  cancelLabel: string;
}

export class ConfirmDialog {
  private readonly root: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly messageEl: HTMLElement;
  private readonly okBtn: HTMLButtonElement;
  private readonly cancelBtn: HTMLButtonElement;
  private readonly overlay: OverlayController;
  private resolver: ((ok: boolean) => void) | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    const byId = <T extends HTMLElement>(id: string): T => {
      const node = root.querySelector<T>(`#${id}`);
      if (!node) throw new Error(`confirm-dialog: missing #${id}`);
      return node;
    };
    this.titleEl = byId('confirmTitle');
    this.messageEl = byId('confirmMessage');
    this.okBtn = byId<HTMLButtonElement>('confirmOk');
    this.cancelBtn = byId<HTMLButtonElement>('confirmCancel');
    this.overlay = createOverlay({
      root,
      backdrop: byId('confirmBackdrop'),
      // 安全默认：初始焦点落在取消（破坏性操作如重置/替换不会一按 Enter 就生效）
      initialFocus: this.cancelBtn,
      onDismiss: () => this.finish(false),
    });
    this.okBtn.addEventListener('click', () => this.finish(true));
    this.cancelBtn.addEventListener('click', () => this.finish(false));
  }

  /** 打开并等待用户选择。 */
  confirm(opts: ConfirmDialogOptions): Promise<boolean> {
    if (this.resolver) this.finish(false);
    this.titleEl.textContent = opts.title;
    this.messageEl.textContent = opts.message;
    this.okBtn.textContent = opts.confirmLabel;
    this.cancelBtn.textContent = opts.cancelLabel;
    this.root.hidden = false;
    return new Promise<boolean>((resolve) => {
      this.resolver = resolve;
      this.overlay.open();
    });
  }

  isOpen(): boolean {
    return this.resolver !== null;
  }

  /** 程序化取消（等价 Esc / 取消）。 */
  close(): void {
    this.finish(false);
  }

  private finish(ok: boolean): void {
    const resolver = this.resolver;
    if (!resolver) return;
    this.resolver = null;
    this.overlay.close();
    this.root.hidden = true;
    resolver(ok);
  }
}
