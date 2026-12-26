// 悬浮窗拖动与位置记忆（触屏优先）。
// 只有按住标题栏 / 拖动把手才会发起拖动；其中的按钮保持正常点击。
// 位置保存在 localStorage（与 IndexedDB 的节目缓存无关），窗口重新显示时恢复并自动限制在视口内。
// 另外提供「收起贴边」把手：可上下 / 左右拖动，松手自动吸附到最近的左或右屏幕边缘。

export interface FloatWindowHandle {
  /** 窗口变为可见后调用：恢复上次记住的位置（没有则保持 CSS 默认停靠角落），并限制在视口内 */
  applyStored(): void;
  /** 窗口尺寸 / 内容变化后调用：把已用内联坐标定位的窗口重新拉回视口内 */
  clamp(): void;
  /** 清除记住的位置，恢复默认停靠 */
  reset(): void;
}

interface StoredPosition {
  left: number;
  top: number;
}

const EDGE_PX = 8;

export function bindFloatWindow(win: HTMLElement, handle: HTMLElement, storageKey: string): FloatWindowHandle {
  let dragging = false;
  let moved = false;
  let pointerId = -1;
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startTop = 0;

  const readStored = (): StoredPosition | null => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<StoredPosition>;
      if (typeof parsed.left !== 'number' || typeof parsed.top !== 'number') return null;
      if (!isFinite(parsed.left) || !isFinite(parsed.top)) return null;
      return { left: parsed.left, top: parsed.top };
    } catch (err) {
      return null;
    }
  };

  const saveStored = (pos: StoredPosition): void => {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(pos));
    } catch (err) {
      /* 隐私模式或存储被禁用时忽略位置记忆 */
    }
  };

  const clearInlinePosition = (): void => {
    win.style.left = '';
    win.style.top = '';
    win.style.right = '';
    win.style.bottom = '';
  };

  const isRendered = (): boolean => win.getClientRects().length > 0;

  const clampToViewport = (left: number, top: number): StoredPosition => {
    const rect = win.getBoundingClientRect();
    const maxLeft = Math.max(EDGE_PX, window.innerWidth - rect.width - EDGE_PX);
    const maxTop = Math.max(EDGE_PX, window.innerHeight - rect.height - EDGE_PX);
    return {
      left: Math.round(Math.min(Math.max(EDGE_PX, left), maxLeft)),
      top: Math.round(Math.min(Math.max(EDGE_PX, top), maxTop)),
    };
  };

  const applyPosition = (pos: StoredPosition): void => {
    win.style.left = pos.left + 'px';
    win.style.top = pos.top + 'px';
    win.style.right = 'auto';
    win.style.bottom = 'auto';
  };

  const applyStored = (): void => {
    clearInlinePosition();
    if (!isRendered()) return;
    const stored = readStored();
    if (!stored) return;
    applyPosition(clampToViewport(stored.left, stored.top));
  };

  const onPointerDown = (ev: PointerEvent): void => {
    if (!ev.isPrimary) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    const target = ev.target instanceof Element ? ev.target : null;
    // 标题栏里的按钮/输入控件不参与拖动
    if (target && target.closest('button, a, input, select, textarea, label')) return;
    const rect = win.getBoundingClientRect();
    dragging = true;
    moved = false;
    pointerId = ev.pointerId;
    startX = ev.clientX;
    startY = ev.clientY;
    startLeft = rect.left;
    startTop = rect.top;
    try {
      handle.setPointerCapture(ev.pointerId);
    } catch (err) {
      /* 某些环境不支持指针捕获，继续使用普通事件即可 */
    }
    win.classList.add('is-dragging');
  };

  const onPointerMove = (ev: PointerEvent): void => {
    if (!dragging || ev.pointerId !== pointerId) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    // 触屏点按会有几像素抖动，超过阈值才视为拖动
    if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
    moved = true;
    ev.preventDefault();
    applyPosition(clampToViewport(startLeft + dx, startTop + dy));
  };

  const finishDrag = (ev: PointerEvent): void => {
    if (!dragging || ev.pointerId !== pointerId) return;
    dragging = false;
    win.classList.remove('is-dragging');
    try {
      handle.releasePointerCapture(pointerId);
    } catch (err) {
      /* ignore */
    }
    pointerId = -1;
    if (!moved) return;
    moved = false;
    const rect = win.getBoundingClientRect();
    const pos = clampToViewport(rect.left, rect.top);
    applyPosition(pos);
    saveStored(pos);
  };

  handle.addEventListener('pointerdown', onPointerDown);
  handle.addEventListener('pointermove', onPointerMove);
  handle.addEventListener('pointerup', finishDrag);
  handle.addEventListener('pointercancel', finishDrag);

  // 视口尺寸变化时，把已定位的窗口重新拉回可视范围
  window.addEventListener('resize', () => {
    if (!isRendered()) return;
    if (!win.style.left && !win.style.top) return;
    const rect = win.getBoundingClientRect();
    applyPosition(clampToViewport(rect.left, rect.top));
  });

  const clampCurrent = (): void => {
    if (!isRendered()) return;
    if (!win.style.left && !win.style.top) return;
    const rect = win.getBoundingClientRect();
    applyPosition(clampToViewport(rect.left, rect.top));
  };

  return {
    applyStored,
    clamp: clampCurrent,
    reset(): void {
      try {
        window.localStorage.removeItem(storageKey);
      } catch (err) {
        /* ignore */
      }
      clearInlinePosition();
    },
  };
}


// ------------------------------------------------------------------ 收起（贴边）把手

export interface EdgeHandleOptions {
  storageKey: string;
  /** 没有记住位置时贴在左侧还是右侧（默认右侧） */
  defaultSide?: 'left' | 'right';
  /** 点击（非拖动）时触发：用于展开悬浮窗 */
  onActivate: () => void;
}

export interface EdgeHandle {
  /** 显示后调用：恢复上次贴边位置并限制在视口内 */
  applyStored(): void;
  /** 清除记住的位置，回到默认贴边位置 */
  reset(): void;
}

interface StoredEdgePosition {
  side: 'left' | 'right';
  top: number;
}

/**
 * 贴边把手：按钮本身可拖动，按住拖动超过 4px 视为拖动，松手吸附到最近的左 / 右边缘并记住位置；
 * 没有拖动则视为点击，调用 onActivate 展开悬浮窗。触摸与鼠标统一使用 Pointer Events。
 */
export function bindEdgeHandle(el: HTMLElement, opts: EdgeHandleOptions): EdgeHandle {
  const defaultSide: 'left' | 'right' = opts.defaultSide || 'right';
  let side: 'left' | 'right' = defaultSide;
  let top = -1;
  /** 在此时间之前忽略浏览器合成的 click（拖动结束或 pointerup 已触发展开时避免重复触发） */
  let ignoreClickUntil = 0;
  let dragging = false;
  let moved = false;
  let pointerId = -1;
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startTop = 0;

  const isRendered = (): boolean => el.getClientRects().length > 0;

  const readStored = (): StoredEdgePosition | null => {
    try {
      const raw = window.localStorage.getItem(opts.storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<StoredEdgePosition>;
      if (parsed.side !== 'left' && parsed.side !== 'right') return null;
      if (typeof parsed.top !== 'number' || !isFinite(parsed.top)) return null;
      return { side: parsed.side, top: parsed.top };
    } catch (err) {
      return null;
    }
  };

  const saveStored = (pos: StoredEdgePosition): void => {
    try {
      window.localStorage.setItem(opts.storageKey, JSON.stringify(pos));
    } catch (err) {
      /* 隐私模式或存储被禁用时忽略位置记忆 */
    }
  };

  const clampTop = (value: number): number => {
    const rect = el.getBoundingClientRect();
    const height = rect.height || 96;
    return Math.round(Math.min(Math.max(EDGE_PX, value), Math.max(EDGE_PX, window.innerHeight - height - EDGE_PX)));
  };

  const apply = (nextSide: 'left' | 'right', nextTop: number): void => {
    side = nextSide;
    top = clampTop(nextTop);
    el.dataset.side = side;
    el.style.top = top + 'px';
    el.style.bottom = 'auto';
    el.style.left = side === 'left' ? '0px' : 'auto';
    el.style.right = side === 'right' ? '0px' : 'auto';
  };

  const applyStored = (): void => {
    if (!isRendered()) return;
    const stored = readStored();
    const rect = el.getBoundingClientRect();
    if (stored) {
      apply(stored.side, stored.top);
    } else {
      // 默认贴在右侧垂直居中
      apply(defaultSide, Math.round((window.innerHeight - rect.height) / 2));
    }
  };

  const onPointerDown = (ev: PointerEvent): void => {
    if (!ev.isPrimary) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    const rect = el.getBoundingClientRect();
    dragging = true;
    moved = false;
    ignoreClickUntil = 0;
    pointerId = ev.pointerId;
    startX = ev.clientX;
    startY = ev.clientY;
    startLeft = rect.left;
    startTop = rect.top;
    try {
      el.setPointerCapture(ev.pointerId);
    } catch (err) {
      /* 某些环境不支持指针捕获，继续使用普通事件即可 */
    }
    el.classList.add('is-dragging');
  };

  const onPointerMove = (ev: PointerEvent): void => {
    if (!dragging || ev.pointerId !== pointerId) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
    moved = true;
    ev.preventDefault();
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(0, window.innerWidth - rect.width);
    const minTop = EDGE_PX;
    const maxTop = Math.max(EDGE_PX, window.innerHeight - rect.height - EDGE_PX);
    const left = Math.round(Math.min(Math.max(0, startLeft + dx), maxLeft));
    const nextTop = Math.round(Math.min(Math.max(minTop, startTop + dy), maxTop));
    el.dataset.side = 'free';
    el.style.left = left + 'px';
    el.style.right = 'auto';
    el.style.top = nextTop + 'px';
    el.style.bottom = 'auto';
  };

  const finishDrag = (ev: PointerEvent, cancelled: boolean): void => {
    if (!dragging || ev.pointerId !== pointerId) return;
    dragging = false;
    el.classList.remove('is-dragging');
    try {
      el.releasePointerCapture(pointerId);
    } catch (err) {
      /* ignore */
    }
    pointerId = -1;
    // 浏览器会在 pointerup 之后合成 click；无论点击还是拖动都由这里统一处理，避免依赖 click 的兼容性差异
    ignoreClickUntil = Date.now() + 450;
    if (cancelled) {
      // 触摸被系统手势打断：恢复贴边位置（按当前吸附侧）
      const rect = el.getBoundingClientRect();
      apply(rect.left + rect.width / 2 < window.innerWidth / 2 ? 'left' : 'right', rect.top);
      return;
    }
    if (!moved) {
      // 没有拖动：视为点击，直接展开悬浮窗
      opts.onActivate();
      return;
    }
    moved = false;
    const rect = el.getBoundingClientRect();
    const nextSide: 'left' | 'right' = rect.left + rect.width / 2 < window.innerWidth / 2 ? 'left' : 'right';
    apply(nextSide, rect.top);
    saveStored({ side, top });
  };

  el.addEventListener('pointerdown', onPointerDown);
  el.addEventListener('pointermove', onPointerMove);
  el.addEventListener('pointerup', (ev) => finishDrag(ev, false));
  el.addEventListener('pointercancel', (ev) => finishDrag(ev, true));
  el.addEventListener('click', (ev) => {
    // pointerup 已经触发过展开，或拖动结束后的合成 click：忽略；
    // 键盘触发的 click（detail === 0）没有 pointer 事件，直接展开。
    if (ev.detail !== 0 && Date.now() < ignoreClickUntil) {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    if (Date.now() < ignoreClickUntil) return;
    opts.onActivate();
  });

  window.addEventListener('resize', () => {
    if (!isRendered()) return;
    apply(side, top < 0 ? el.getBoundingClientRect().top : top);
  });

  return {
    applyStored,
    reset(): void {
      try {
        window.localStorage.removeItem(opts.storageKey);
      } catch (err) {
        /* ignore */
      }
      applyStored();
    },
  };
}
