// 全局反馈组件：Toast、确认框、输入框与网页编辑表单。
// 不使用浏览器原生 alert/confirm/prompt（样式不可控且在大屏上过小）。

import type { WebFormResult, WebOpenMode } from '../types';
import { normalizeHttpUrl } from '../utils';
import { E } from './dom';

// ------------------------------------------------------------------ Toast

const MAX_TOASTS = 4;

export function toast(message: string, kind: 'info' | 'success' | 'warn' | 'error' = 'info', durationMs?: number): void {
  const root = document.getElementById('toast-root');
  if (!root) return;
  while (root.children.length >= MAX_TOASTS && root.firstElementChild) {
    root.removeChild(root.firstElementChild);
  }
  const el = E('div', { class: 'toast toast-' + kind, role: kind === 'error' ? 'alert' : 'status' }, message);
  root.appendChild(el);
  window.requestAnimationFrame(() => {
    el.classList.add('is-visible');
  });
  const ms = durationMs !== undefined ? durationMs : kind === 'error' ? 7000 : kind === 'warn' ? 5200 : 3400;
  window.setTimeout(() => {
    el.classList.add('is-leaving');
    window.setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 280);
  }, ms);
}

// ------------------------------------------------------------------ 模态框基础设施

let activeModalCancel: (() => void) | null = null;
let modalDepth = 0;

export function isModalOpen(): boolean {
  return modalDepth > 0;
}

interface ModalOptions<T> {
  cancelValue: T;
  /** 在捕获阶段处理键盘事件；调用 finish 关闭。Escape 由基础设施统一处理为 cancelValue */
  onKey?: (ev: KeyboardEvent, finish: (value: T) => void) => void;
  initialFocus?: string | ((card: HTMLElement) => HTMLElement | null);
  onMount?: (card: HTMLElement, finish: (value: T) => void) => void;
}

function presentModal<T>(card: HTMLElement, options: ModalOptions<T>): Promise<T> {
  const root = document.getElementById('modal-root');
  if (!root) return Promise.resolve(options.cancelValue);
  // 同一时刻只允许一个模态框（按钮点击已被遮罩覆盖，正常不会并发）
  if (activeModalCancel) return Promise.resolve(options.cancelValue);

  return new Promise<T>((resolve) => {
    const backdrop = E('div', { class: 'modal-backdrop' });
    backdrop.appendChild(card);
    root.appendChild(backdrop);
    modalDepth = 1;
    let finished = false;

    const finish = (value: T) => {
      if (finished) return;
      finished = true;
      document.removeEventListener('keydown', onKeyDown, true);
      backdrop.removeEventListener('mousedown', onBackdrop);
      activeModalCancel = null;
      modalDepth = 0;
      if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
      resolve(value);
    };

    const onBackdrop = (ev: MouseEvent) => {
      if (ev.target === backdrop) finish(options.cancelValue);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        finish(options.cancelValue);
        return;
      }
      // 只做按键语义处理，不阻断事件到达输入框/按钮（主应用会检查 isModalOpen 忽略快捷键）
      if (options.onKey) options.onKey(ev, finish);
    };

    activeModalCancel = () => finish(options.cancelValue);
    document.addEventListener('keydown', onKeyDown, true);
    backdrop.addEventListener('mousedown', onBackdrop);

    window.requestAnimationFrame(() => {
      let target: HTMLElement | null = null;
      if (typeof options.initialFocus === 'function') target = options.initialFocus(card);
      else if (typeof options.initialFocus === 'string') target = card.querySelector(options.initialFocus) as HTMLElement | null;
      if (!target) target = card.querySelector('button, input, select, textarea') as HTMLElement | null;
      if (target) {
        try {
          target.focus();
          if (target instanceof HTMLInputElement && (target.type === 'text' || target.type === 'url')) target.select();
        } catch (err) { /* ignore */ }
      }
    });
    if (options.onMount) options.onMount(card, finish);
  });
}

function isImeEnter(ev: KeyboardEvent): boolean {
  return ev.key === 'Enter' && (ev.isComposing || (ev as any).keyCode === 229);
}

// ------------------------------------------------------------------ 确认框

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  let finishRef: (value: boolean) => void = () => {};
  const cancelBtn = E('button', {
    class: 'btn btn-ghost',
    type: 'button',
    'data-role': 'cancel',
    onClick: () => finishRef(false),
  }, options.cancelText || '取消');
  const confirmBtn = E('button', {
    class: 'btn ' + (options.danger ? 'btn-danger' : 'btn-primary'),
    type: 'button',
    'data-role': 'confirm',
    onClick: () => finishRef(true),
  }, options.confirmText || '确定');
  const card = E('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true' },
    E('div', { class: 'drawer-kicker', text: options.danger ? '请确认' : '提示' }),
    E('h2', { class: 'modal-title', text: options.title }),
    E('p', { class: 'modal-message', text: options.message }),
    E('div', { class: 'modal-actions' }, cancelBtn, confirmBtn)
  );
  return presentModal<boolean>(card, {
    cancelValue: false,
    initialFocus: options.danger ? '[data-role="cancel"]' : '[data-role="confirm"]',
    onKey: (ev, finish) => {
      if (ev.key === 'Enter' && !isImeEnter(ev)) {
        const active = document.activeElement as HTMLElement | null;
        // 焦点在按钮上时交给浏览器原生 click，避免重复触发
        if (active && active.tagName === 'BUTTON') return;
        ev.preventDefault();
        finish(true);
      }
    },
    onMount: (_card, finish) => { finishRef = finish; },
  });
}

// ------------------------------------------------------------------ 文本输入框

export interface PromptOptions {
  title: string;
  label: string;
  value?: string;
  placeholder?: string;
  confirmText?: string;
  hint?: string;
  maxLength?: number;
}

export function promptDialog(options: PromptOptions): Promise<string | null> {
  let finishRef: (value: string | null) => void = () => {};
  const input = E('input', {
    class: 'text-input',
    type: 'text',
    value: options.value || '',
    placeholder: options.placeholder || '',
    maxlength: options.maxLength || 80,
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': options.label,
  }) as HTMLInputElement;
  input.addEventListener('focus', () => {
    try { input.select(); } catch (err) { /* ignore */ }
  });
  const cancelBtn = E('button', { class: 'btn btn-ghost', type: 'button', onClick: () => finishRef(null) }, '取消');
  const saveBtn = E('button', { class: 'btn btn-primary', type: 'button', onClick: () => finishRef(input.value) }, options.confirmText || '保存');
  const card = E('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true' },
    E('div', { class: 'drawer-kicker', text: '编辑' }),
    E('h2', { class: 'modal-title', text: options.title }),
    E('label', { class: 'field-label', for: 'prompt-input', text: options.label }),
    input,
    options.hint ? E('div', { class: 'field-hint', text: options.hint }) : null,
    E('div', { class: 'modal-actions' }, cancelBtn, saveBtn)
  );
  input.id = 'prompt-input';
  return presentModal<string | null>(card, {
    cancelValue: null,
    initialFocus: () => input,
    onKey: (ev, finish) => {
      if (isImeEnter(ev)) return;
      if (ev.key === 'Enter') {
        const active = document.activeElement as HTMLElement | null;
        if (active && active.tagName === 'BUTTON') return;
        ev.preventDefault();
        finish(input.value);
      }
    },
    onMount: (_card, finish) => { finishRef = finish; },
  });
}

// ------------------------------------------------------------------ 添加 / 编辑网页

export interface WebDialogOptions {
  title?: string;
  initial?: Partial<WebFormResult>;
  isEdit?: boolean;
}

export function openWebDialog(options: WebDialogOptions = {}): Promise<WebFormResult | null> {
  const initial = options.initial || {};
  let finishRef: (value: WebFormResult | null) => void = () => {};

  const nameInput = E('input', {
    class: 'text-input',
    type: 'text',
    value: initial.name || '',
    placeholder: '例如：学校宣传片（留空则使用网站域名）',
    maxlength: 60,
    autocomplete: 'off',
    'aria-label': '显示名称',
  }) as HTMLInputElement;
  const urlInput = E('input', {
    class: 'text-input',
    type: 'text',
    inputmode: 'url',
    value: initial.url || '',
    placeholder: 'https://example.com/page',
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': '网页地址',
  }) as HTMLInputElement;
  const modeSelect = E('select', { class: 'select-input', 'aria-label': '打开方式' },
    E('option', { value: 'iframe' }, 'iframe 嵌入（在播放区显示）'),
    E('option', { value: 'window' }, '跳转新窗口（点击节目时打开）')
  ) as HTMLSelectElement;
  modeSelect.value = initial.openMode === 'window' ? 'window' : 'iframe';

  const errorEl = E('div', { class: 'form-error', role: 'alert' });
  errorEl.style.display = 'none';
  const showError = (msg: string) => {
    errorEl.textContent = msg;
    errorEl.style.display = 'block';
  };

  const submit = () => {
    const normalized = normalizeHttpUrl(urlInput.value);
    if (!normalized) {
      showError('请输入有效的 http(s) 网址，例如 https://example.com。');
      try { urlInput.focus(); } catch (err) { /* ignore */ }
      return;
    }
    let name = nameInput.value.trim();
    if (!name) {
      try { name = new URL(normalized).hostname; } catch (err) { name = '网页'; }
    }
    const openMode: WebOpenMode = modeSelect.value === 'window' ? 'window' : 'iframe';
    finishRef({ name: name.slice(0, 60), url: normalized, openMode });
  };
  urlInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !(ev as any).isComposing) {
      ev.preventDefault();
      submit();
    }
  });
  nameInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !(ev as any).isComposing) {
      ev.preventDefault();
      if (!urlInput.value.trim()) {
        try { urlInput.focus(); } catch (err) { /* ignore */ }
      } else {
        submit();
      }
    }
  });

  const cancelBtn = E('button', { class: 'btn btn-ghost', type: 'button', 'data-role': 'cancel', onClick: () => finishRef(null) }, '取消');
  const saveBtn = E('button', { class: 'btn btn-primary', type: 'button', 'data-role': 'confirm', onClick: submit }, options.isEdit ? '保存修改' : '添加网页');
  const card = E('div', { class: 'modal-card modal-card-wide', role: 'dialog', 'aria-modal': 'true' },
    E('div', { class: 'drawer-kicker', text: options.isEdit ? 'EDIT LINK' : 'ADD LINK' }),
    E('h2', { class: 'modal-title', text: options.title || (options.isEdit ? '编辑网页节目' : '添加网页节目') }),
    E('div', { class: 'field' },
      E('label', { class: 'field-label', for: 'web-name-input', text: '显示名称（可选）' }),
      nameInput
    ),
    E('div', { class: 'field' },
      E('label', { class: 'field-label', for: 'web-url-input', text: '网页地址' }),
      urlInput
    ),
    E('div', { class: 'field' },
      E('label', { class: 'field-label', for: 'web-mode-select', text: '打开方式' }),
      modeSelect
    ),
    E('div', { class: 'field-hint', text: '选择「iframe 嵌入」时，如果目标网站禁止被嵌入（X-Frame-Options / CSP），播放区可能空白，此时请改用「跳转新窗口」。' }),
    errorEl,
    E('div', { class: 'modal-actions' }, cancelBtn, saveBtn)
  );
  nameInput.id = 'web-name-input';
  urlInput.id = 'web-url-input';
  modeSelect.id = 'web-mode-select';

  return presentModal<WebFormResult | null>(card, {
    cancelValue: null,
    initialFocus: () => (options.isEdit && initial.name ? nameInput : urlInput),
    onMount: (_card, finish) => { finishRef = finish; },
  });
}
