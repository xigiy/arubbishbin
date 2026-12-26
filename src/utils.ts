// 通用小工具：格式化、兼容性检测与媒体输出设备支持。不依赖任何第三方库。

export function clamp(value: number, min: number, max: number): number {
  if (!isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

/** 秒 → mm:ss 或 h:mm:ss；未知时长返回 --:-- */
export function formatTime(seconds: number): string {
  if (typeof seconds !== 'number' || !isFinite(seconds) || seconds < 0) return '--:--';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${pad2(m)}:${pad2(s)}`;
  return `${pad2(m)}:${pad2(s)}`;
}

/** 字节数 → 人类可读字符串 */
export function formatBytes(bytes: number): string {
  if (typeof bytes !== 'number' || !isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  const digits = i === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[i]}`;
}

export function errMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message?: unknown }).message || err);
  }
  return String(err);
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name;
  return name === 'AbortError';
}

export function isNotAllowedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name;
  return name === 'NotAllowedError';
}

export function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number };
  return e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014;
}

/** 让出主线程一帧，避免大量同步任务造成卡顿 */
export function yieldToUi(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

export function toggleClass(el: Element, className: string, force: boolean): void {
  if (force) el.classList.add(className);
  else el.classList.remove(className);
}

export function setText(el: Element | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

export function setHidden(el: HTMLElement | null, hidden: boolean): void {
  if (!el) return;
  if (hidden) el.classList.add('hide');
  else el.classList.remove('hide');
}

export function isTextInputTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return true;
  if ((target as HTMLElement).isContentEditable) return true;
  return false;
}

/** 是否正在文本类输入控件中（用于避免全局快捷键打断输入） */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) {
    const type = (target.type || 'text').toLowerCase();
    // range / checkbox / radio 等非文本输入不应吞掉空格等快捷键
    const nonText = ['range', 'checkbox', 'radio', 'color', 'file', 'button', 'submit', 'reset', 'image'];
    if (nonText.indexOf(type) === -1) return true;
    return false;
  }
  return (target as HTMLElement).isContentEditable === true;
}

/** 是否是可交互元素（用于全局快捷键避免误触） */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (isTextInputTarget(target)) return true;
  return !!target.closest('button, a, [contenteditable="true"]');
}

/** HTMLMediaElement.prototype.setSinkId 特性检测（Chrome 110+，Firefox 不支持） */
export function canUseSetSinkId(): boolean {
  if (typeof HTMLMediaElement === 'undefined') return false;
  return typeof (HTMLMediaElement.prototype as any).setSinkId === 'function';
}

export function mediaHasSinkId(el: HTMLMediaElement): boolean {
  return typeof (el as any).setSinkId === 'function';
}

/** 切换媒体输出设备；空字符串表示系统默认。浏览器不支持时安全跳过 */
export function setMediaSink(el: HTMLMediaElement, deviceId: string): Promise<void> {
  if (!mediaHasSinkId(el)) return Promise.resolve();
  try {
    const ret = (el as any).setSinkId(deviceId || '');
    if (ret && typeof ret.then === 'function') {
      return ret.then(() => undefined).catch((err: unknown) => {
        throw err;
      });
    }
    return Promise.resolve();
  } catch (err) {
    return Promise.reject(err);
  }
}

/** 列出音频输出设备；API 不可用时返回 [] */
export async function listAudioOutputs(): Promise<MediaDeviceInfo[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
    return [];
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const result: MediaDeviceInfo[] = [];
    for (let i = 0; i < devices.length; i++) {
      if (devices[i].kind === 'audiooutput') result.push(devices[i]);
    }
    return result;
  } catch (err) {
    return [];
  }
}

/** 将输入网址规范化；仅允许 http/https，返回 null 表示无效 */
export function normalizeHttpUrl(raw: string): string | null {
  let s = (raw || '').trim();
  if (!s) return null;
  if (s.indexOf('://') === -1) s = 'https://' + s;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    return u.href;
  } catch (err) {
    return null;
  }
}

export function nowSeconds(): number {
  return Date.now() / 1000;
}
