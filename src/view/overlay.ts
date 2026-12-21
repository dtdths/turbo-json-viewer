/**
 * view/overlay — 居中 dialog 共用的弹层生命周期（候选 03 / ADR-0008 修订）。
 *
 * 只拥有 chrome：同一 document 的单一栈、Esc 仲裁、遮罩点击、焦点陷阱 / 归还、
 * 背景 `inert` 与 `aria-modal`。内容、懒加载与提交规则留在各自的 adapter
 * （about-modal / subtree-editor）；ImportLayer 与 Onboarding tour 保留自己的
 * 状态机、出场动效与聚光灯，不在这套栈里。
 *
 * 契约：
 * - `root` 是 `document.body` 的直接子节点；adapter 在 `open()` 前把 root 设为可见，
 *   在 `close()` 前把 root 设为 `hidden`（焦点归还发生在 root 隐藏之后）。
 * - 后打开的弹窗在上层；下层 root 与背景一起 `inert`。Esc / 遮罩只调用最上层的
 *   `onDismiss`，adapter 在自己的 `close()` 里再调 `overlay.close()`。
 * - Tab 只在最上层的可见可聚焦元素间循环；初始焦点由 adapter 给，缺省取第一个。
 */

export type OverlayDismissReason = 'escape' | 'backdrop';

export interface OverlayOptions {
  root: HTMLElement;
  /** 遮罩元素（在 root 内）；点击时请求关闭最上层。 */
  backdrop: HTMLElement;
  /** 打开后的初始焦点；缺省取 root 内第一个可聚焦元素。 */
  initialFocus?: HTMLElement | (() => HTMLElement | null);
  /** Esc / 遮罩：adapter 负责真正的关闭（hide → overlay.close()）。 */
  onDismiss: (reason: OverlayDismissReason) => void;
}

export interface OverlayController {
  /** 入栈并聚焦；已打开时只把初始焦点还给最上层（幂等）。 */
  open(): void;
  /** 出栈；只有位于栈顶的关闭才归还焦点，下层随即恢复可交互。 */
  close(): void;
  isOpen(): boolean;
  isTop(): boolean;
}

interface OverlayEntry {
  root: HTMLElement;
  backdrop: HTMLElement;
  initialFocus?: HTMLElement | (() => HTMLElement | null);
  onDismiss: (reason: OverlayDismissReason) => void;
  /** 打开时的焦点归属；在栈顶关闭后还给它（或栈内下一层的初始焦点）。 */
  opener: HTMLElement | null;
}

class DocumentOverlays {
  private readonly entries: OverlayEntry[] = [];
  /** 只记账本 module 从 false 改成 true 的元素；原本就 inert 的不碰。 */
  private readonly inerted = new Set<HTMLElement>();
  private listening = false;

  constructor(private readonly doc: Document) {}

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const top = this.top();
    if (!top) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      top.onDismiss('escape');
      return;
    }
    if (event.key === 'Tab') this.trapTab(event, top);
  };

  private readonly onClick = (event: MouseEvent): void => {
    const top = this.top();
    const target = event.target as Node | null;
    if (!top || !target || !top.backdrop.contains(target)) return;
    event.preventDefault();
    event.stopPropagation();
    top.onDismiss('backdrop');
  };

  top(): OverlayEntry | null {
    return this.entries[this.entries.length - 1] ?? null;
  }

  contains(entry: OverlayEntry): boolean {
    return this.entries.includes(entry);
  }

  open(entry: OverlayEntry): void {
    const existing = this.entries.indexOf(entry);
    if (existing >= 0) {
      if (existing === this.entries.length - 1) this.focusInitial(entry);
      return;
    }
    entry.opener = this.doc.activeElement as HTMLElement | null;
    this.entries.push(entry);
    this.attach();
    this.sync();
    this.focusInitial(entry);
  }

  close(entry: OverlayEntry): void {
    const index = this.entries.indexOf(entry);
    if (index < 0) return;
    const wasTop = index === this.entries.length - 1;
    const opener = entry.opener;
    entry.opener = null;
    this.entries.splice(index, 1);
    entry.root.removeAttribute('aria-modal');
    this.sync();
    if (this.entries.length === 0) this.detach();
    if (wasTop) this.restoreFocus(opener);
  }

  private attach(): void {
    if (this.listening) return;
    this.listening = true;
    this.doc.addEventListener('keydown', this.onKeyDown, true);
    this.doc.addEventListener('click', this.onClick, true);
  }

  private detach(): void {
    if (!this.listening) return;
    this.listening = false;
    this.doc.removeEventListener('keydown', this.onKeyDown, true);
    this.doc.removeEventListener('click', this.onClick, true);
  }

  private sync(): void {
    const top = this.top();
    if (!top) {
      for (const el of this.inerted) el.inert = false;
      this.inerted.clear();
      return;
    }
    this.applyInert(top.root);
    for (const entry of this.entries) {
      if (entry === top) entry.root.setAttribute('aria-modal', 'true');
      else entry.root.removeAttribute('aria-modal');
    }
  }

  private applyInert(root: HTMLElement): void {
    const keep = topLevelOf(root, this.doc);
    const desired = new Set<HTMLElement>();
    for (const child of Array.from(this.doc.body.children)) {
      if (child !== keep) desired.add(child as HTMLElement);
    }
    for (const el of desired) {
      if (!this.inerted.has(el) && !el.inert) {
        el.inert = true;
        this.inerted.add(el);
      }
    }
    for (const el of Array.from(this.inerted)) {
      if (!desired.has(el)) {
        el.inert = false;
        this.inerted.delete(el);
      }
    }
  }

  private focusInitial(entry: OverlayEntry): void {
    const configured =
      typeof entry.initialFocus === 'function' ? entry.initialFocus() : entry.initialFocus;
    const target = configured ?? focusableWithin(entry.root)[0] ?? entry.root;
    target.focus();
  }

  private restoreFocus(opener: HTMLElement | null): void {
    const next = this.top();
    if (next) {
      if (opener && next.root.contains(opener) && isVisible(opener)) opener.focus();
      else this.focusInitial(next);
      return;
    }
    if (opener && this.doc.body.contains(opener) && isVisible(opener)) opener.focus();
  }

  private trapTab(event: KeyboardEvent, top: OverlayEntry): void {
    const items = focusableWithin(top.root);
    if (items.length === 0) {
      event.preventDefault();
      this.focusInitial(top);
      return;
    }
    const active = this.doc.activeElement as HTMLElement | null;
    const index = active ? items.indexOf(active) : -1;
    let target: HTMLElement | null = null;
    if (index < 0) target = event.shiftKey ? items[items.length - 1] : items[0];
    else if (event.shiftKey && index === 0) target = items[items.length - 1];
    else if (!event.shiftKey && index === items.length - 1) target = items[0];
    if (!target) return;
    event.preventDefault();
    target.focus();
  }
}

const stacks = new WeakMap<Document, DocumentOverlays>();

function stackFor(doc: Document): DocumentOverlays {
  let stack = stacks.get(doc);
  if (!stack) {
    stack = new DocumentOverlays(doc);
    stacks.set(doc, stack);
  }
  return stack;
}

/** 主窗口快捷键守卫用：是否有任一共有弹层处于打开状态。 */
export function hasOpenOverlay(doc: Document = document): boolean {
  return (stacks.get(doc)?.top() ?? null) !== null;
}

export function createOverlay(options: OverlayOptions): OverlayController {
  const stack = stackFor(options.root.ownerDocument);
  const entry: OverlayEntry = {
    root: options.root,
    backdrop: options.backdrop,
    initialFocus: options.initialFocus,
    onDismiss: options.onDismiss,
    opener: null,
  };
  return {
    open: () => stack.open(entry),
    close: () => stack.close(entry),
    isOpen: () => stack.contains(entry),
    isTop: () => stack.top() === entry,
  };
}

function topLevelOf(root: HTMLElement, doc: Document): HTMLElement {
  let node = root;
  while (node.parentNode && node.parentNode !== doc.body) node = node.parentNode as HTMLElement;
  return node;
}

/** 归还目标还必须没有被隐藏（例如作为下层的弹窗先被关掉了）；inert 已在 sync 后解除。 */
function isVisible(el: HTMLElement): boolean {
  for (let node: HTMLElement | null = el; node; node = node.parentNode as HTMLElement | null) {
    if (node.hidden) return false;
  }
  return true;
}

/** DOM 顺序、跳过 hidden / aria-hidden 的子树与 disabled / tabindex=-1 的控件。 */
function focusableWithin(root: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  const visit = (el: HTMLElement): void => {
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return;
    if (el !== root && isFocusable(el)) found.push(el);
    for (const child of Array.from(el.children)) visit(child as HTMLElement);
  };
  visit(root);
  return found;
}

function isFocusable(el: HTMLElement): boolean {
  const tabIndex = el.tabIndex;
  if (tabIndex < 0) return false;
  switch (el.tagName) {
    case 'A':
      return el.hasAttribute('href');
    case 'BUTTON':
    case 'SELECT':
    case 'TEXTAREA':
      return !(el as HTMLButtonElement).disabled;
    case 'INPUT': {
      const input = el as HTMLInputElement;
      return !input.disabled && input.type !== 'hidden';
    }
    default:
      return (
        el.getAttribute('contenteditable') === 'true' || el.hasAttribute('tabindex')
      );
  }
}
