// 悬浮窗拖动与位置记忆（触屏优先）。
// 只有按住标题栏空白处才会发起拖动；标题栏里的按钮保持正常点击。
// 位置保存在 localStorage（与 IndexedDB 的节目缓存无关），窗口重新显示时恢复并自动限制在视口内。

export interface FloatWindowHandle {
  /** 窗口变为可见后调用：恢复上次记住的位置（没有则保持 CSS 默认停靠角落），并限制在视口内 */
  applyStored(): void;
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

  return {
    applyStored,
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
