// MediaSource 分片流式播放器：用于较大的视频文件，避免把整个文件读入内存再拼成 Blob。
//
// 工作方式：
//   - 从 IndexedDB 逐片（5MB）读取，按顺序 appendBuffer 到 SourceBuffer；
//   - 根据 buffered 区间做背压（领先 currentTime 太多就等待），并定期 remove 已播过的区间；
//   - 仅支持可顺序追加的媒体（如 faststart MP4 / WebM）。若初始化、追加或解码失败，
//     PlayerManager 会捕获异常并自动降级到「分片拼接 Blob」路径。
//
// 兼容性说明：不依赖任何 Chrome 专有 API，Firefox 90+ 的 MediaSource 也可用；
// 若浏览器没有 MediaSource，上层根本不会创建本类。

import { CHUNK_SIZE, blobMimeFor } from '../constants';
import type { Program } from '../types';
import { errMessage, isQuotaError } from '../utils';
import { chunkCountForSize, readChunk } from '../storage/repository';

interface Waiter {
  check: () => boolean;
  resolve: () => void;
  reject: (err: Error) => void;
  timer: number;
}

const WAKE_EVENTS = ['timeupdate', 'seeking', 'seeked', 'play', 'playing', 'pause', 'progress', 'durationchange'];
/** 播放中最多预读约 24 秒；暂停/启动阶段最多预读约 40 秒 */
const MAX_AHEAD_PLAYING = 24;
const MAX_AHEAD_PAUSED = 40;

export class MseStream {
  private ms: MediaSource | null = null;
  private sb: SourceBuffer | null = null;
  private objectUrl = '';
  private destroyed = false;
  private fatal: Error | null = null;
  private nextChunk = 0;
  private totalChunks: number;
  private waiters: Waiter[] = [];
  /** WebM 需要按 Cluster 对齐追加：上一片末尾尚未追加的字节留到这里，与下一片拼接 */
  private carry: Uint8Array | null = null;
  private appendedCount = 0;
  private readonly alignClusters: boolean;

  private readonly wakeHandler = (): void => {
    this.notify();
  };

  private readonly sbUpdateEndHandler = (): void => {
    this.notify();
  };

  private readonly sbErrorHandler = (): void => {
    this.fail(new Error('媒体缓冲区解析失败'));
  };

  constructor(
    private readonly media: HTMLVideoElement,
    private readonly program: Program,
    private readonly mime: string
  ) {
    this.totalChunks = chunkCountForSize(program.size);
    // WebM/Matroska 的 MSE 追加要求每次 appendBuffer 从 Cluster 边界开始；MP4 任意字节切分均可
    this.alignClusters = mime.indexOf('webm') !== -1 || program.ext === 'webm' || program.ext === 'mkv';
  }

  /**
   * 打开 MediaSource、创建 SourceBuffer 并开始后台追加分片。
   * resolve 表示首片已成功追加（可继续等待 canplay）；失败抛出异常由上层降级。
   */
  async start(): Promise<void> {
    if (typeof MediaSource === 'undefined' || typeof MediaSource.isTypeSupported !== 'function') {
      throw new Error('当前浏览器不支持 MediaSource');
    }
    if (this.totalChunks <= 0) throw new Error('视频文件为空');

    const ms = new MediaSource();
    this.ms = ms;
    this.objectUrl = URL.createObjectURL(ms);
    this.attachWakeEvents();
    // 注意：不设置 preload 之外的多余属性；MSE 由 SourceBuffer 驱动加载
    this.media.src = this.objectUrl;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer = 0;
      const cleanup = () => {
        window.clearTimeout(timer);
        ms.removeEventListener('sourceopen', onOpen);
        this.media.removeEventListener('error', onError);
      };
      const onOpen = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('媒体源打开失败'));
      };
      timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('MediaSource 打开超时'));
      }, 5000);
      ms.addEventListener('sourceopen', onOpen);
      this.media.addEventListener('error', onError);
    });

    if (this.destroyed) throw new Error('流式播放已取消');
    if (!this.ms || this.ms.readyState !== 'open') throw new Error('MediaSource 未就绪');

    let sb: SourceBuffer;
    try {
      sb = this.ms.addSourceBuffer(this.mime);
    } catch (err) {
      throw new Error('无法创建媒体缓冲区：' + errMessage(err));
    }
    this.sb = sb;
    try {
      sb.mode = 'segments';
    } catch (err) {
      /* 个别浏览器不允许修改 mode，保持默认即可 */
    }
    sb.addEventListener('updateend', this.sbUpdateEndHandler);
    sb.addEventListener('error', this.sbErrorHandler);

    const firstChunk = this.waitFor(() => this.appendedCount >= 1, 15000, '流式加载首片超时');
    // 后台持续追加；错误统一通过 fatal 传给 waiters 与上层
    void this.runPump();
    await firstChunk;
    if (this.destroyed) throw new Error('流式播放已取消');
    if (this.fatal) throw this.fatal;
  }

  private attachWakeEvents(): void {
    for (let i = 0; i < WAKE_EVENTS.length; i++) {
      this.media.addEventListener(WAKE_EVENTS[i], this.wakeHandler);
    }
  }

  private detachWakeEvents(): void {
    for (let i = 0; i < WAKE_EVENTS.length; i++) {
      this.media.removeEventListener(WAKE_EVENTS[i], this.wakeHandler);
    }
  }

  private async runPump(): Promise<void> {
    try {
      while (!this.destroyed && !this.fatal && this.nextChunk < this.totalChunks) {
        // 1) 背压：缓冲领先过多时等待播放消耗或用户跳转
        if (this.shouldThrottle()) {
          try {
            await this.waitFor(() => !this.shouldThrottle(), 1200, '__throttle__');
          } catch (err) {
            if (err instanceof Error && err.message === '__throttle__') continue;
            throw err;
          }
          continue;
        }
        // 2) 清理已播放区间，控制 SourceBuffer 占用
        if (this.shouldTrim()) {
          await this.trimBehind();
          if (this.destroyed || this.fatal) break;
        }
        // 3) 仅按需读取下一片
        const chunk = await readChunk(this.program.id, this.nextChunk);
        if (this.destroyed) return;
        if (!chunk) throw new Error(`本地缓存缺少第 ${this.nextChunk + 1}/${this.totalChunks} 片`);
        if (this.alignClusters) await this.appendAlignedChunk(chunk);
        else await this.appendChunk(chunk);
        if (this.destroyed || this.fatal) break;
        this.nextChunk++;
        this.notify();

        if (this.nextChunk >= this.totalChunks) {
          // 读完最后一片后，把 WebM 中剩余的尾部（最后一个 Cluster 起）追加完
          if (this.alignClusters && this.carry && this.carry.length && !this.destroyed && !this.fatal) {
            const tail = this.carry;
            this.carry = null;
            await this.appendChunk(this.copyToArrayBuffer(tail));
            if (this.destroyed || this.fatal) break;
          }
          if (!this.destroyed && !this.fatal && this.ms && this.ms.readyState === 'open' && this.sb && !this.sb.updating) {
            try {
              this.ms.endOfStream();
            } catch (err) {
              /* 忽略 endOfStream 的状态异常 */
            }
          }
          break;
        }
      }
    } catch (err) {
      if (!this.destroyed) this.fail(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /** 当前已缓冲到 currentTime 之后多少秒 */
  private bufferedAhead(): number {
    const b = this.media.buffered;
    if (!b || b.length === 0) return 0;
    const t = this.media.currentTime || 0;
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) <= t + 0.25 && b.end(i) >= t) {
        return Math.max(0, b.end(i) - t);
      }
    }
    const lastEnd = b.end(b.length - 1);
    return lastEnd > t ? lastEnd - t : 0;
  }

  private shouldThrottle(): boolean {
    if (!this.sb || this.media.ended) return false;
    const ahead = this.bufferedAhead();
    const limit = this.media.paused ? MAX_AHEAD_PAUSED : MAX_AHEAD_PLAYING;
    return ahead > limit;
  }

  private shouldTrim(): boolean {
    if (!this.sb || this.sb.updating || !this.ms || this.ms.readyState !== 'open') return false;
    const b = this.media.buffered;
    if (!b || b.length === 0) return false;
    const t = this.media.currentTime || 0;
    return b.start(0) < t - 20;
  }

  /** 移除 currentTime 之前约 10 秒以外的缓冲，释放解码/内存占用 */
  private async trimBehind(): Promise<void> {
    if (!this.sb || this.sb.updating || !this.ms || this.ms.readyState !== 'open') return;
    const b = this.media.buffered;
    if (!b || b.length === 0) return;
    const start = b.start(0);
    const t = this.media.currentTime || 0;
    const end = Math.min(t - 10, t - 2);
    if (end <= start + 1) return;
    try {
      this.sb.remove(start, end);
    } catch (err) {
      return;
    }
    try {
      await this.waitFor(() => !this.sb || !this.sb.updating, 5000, '__trim__');
    } catch (err) {
      if (err instanceof Error && err.message === '__trim__') return;
      // fatal / destroyed 由外层循环检查
    }
  }

  private copyToArrayBuffer(view: Uint8Array): ArrayBuffer {
    // 复制为独立的 ArrayBuffer，兼容只接受 ArrayBuffer 的旧版 appendBuffer 实现
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
  }

  /**
   * WebM：把本片与上一片残留拼接，只在最后一个 Cluster 起点处切开。
   * 追加 [0, 最后一个 Cluster 起点)，从该起点起的部分留给下一片，从而保证
   * 每次 appendBuffer 都以 Cluster 开头、以上一个 Cluster 结束（Chromium 的 MSE 硬性要求）。
   */
  private async appendAlignedChunk(raw: ArrayBuffer): Promise<void> {
    const incoming = new Uint8Array(raw);
    let merged: Uint8Array;
    if (this.carry && this.carry.length) {
      merged = new Uint8Array(this.carry.length + incoming.length);
      merged.set(this.carry, 0);
      merged.set(incoming, this.carry.length);
      this.carry = null;
    } else {
      merged = incoming;
    }
    const cut = findLastClusterStart(merged);
    if (cut > 0) {
      const piece = merged.subarray(0, cut);
      this.carry = merged.slice(cut);
      await this.appendChunk(this.copyToArrayBuffer(piece));
      return;
    }
    // 还没有可用的切分点（例如数据只含头部或单个未结束的 Cluster）：继续累积
    if (merged.length > 48 * 1024 * 1024) {
      throw new Error('WebM 数据中未找到可追加的簇边界');
    }
    this.carry = merged.slice();
  }

  private async appendChunk(data: ArrayBuffer): Promise<void> {
    if (!this.sb) throw new Error('媒体缓冲区不可用');
    await this.waitFor(() => !this.sb || !this.sb.updating, 6000, '等待媒体缓冲区超时');
    if (this.destroyed) return;
    if (this.fatal) throw this.fatal;
    if (!this.sb) throw new Error('媒体缓冲区不可用');

    let quotaRetries = 0;
    for (;;) {
      try {
        this.sb.appendBuffer(data);
      } catch (err) {
        if (isQuotaError(err) && quotaRetries < 2) {
          quotaRetries++;
          await this.trimBehind();
          if (this.destroyed) return;
          if (this.fatal) throw this.fatal;
          continue;
        }
        throw new Error('追加媒体数据失败：' + errMessage(err));
      }
      break;
    }
    await this.waitFor(() => !this.sb || !this.sb.updating, 10000, '媒体缓冲追加超时');
    if (this.fatal) throw this.fatal;
    this.appendedCount++;
  }

  private waitFor(check: () => boolean, timeoutMs: number, timeoutMessage: string): Promise<void> {
    if (this.destroyed) return Promise.reject(new Error('流式播放已释放'));
    if (this.fatal) return Promise.reject(this.fatal);
    let already = false;
    try {
      already = check();
    } catch (err) {
      already = false;
    }
    if (already) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { check, resolve, reject, timer: 0 };
      waiter.timer = window.setTimeout(() => {
        this.settle(waiter, new Error(timeoutMessage));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  private removeWaiter(waiter: Waiter): void {
    const idx = this.waiters.indexOf(waiter);
    if (idx !== -1) this.waiters.splice(idx, 1);
  }

  private settle(waiter: Waiter, err?: Error): void {
    window.clearTimeout(waiter.timer);
    this.removeWaiter(waiter);
    if (err) waiter.reject(err);
    else waiter.resolve();
  }

  private notify(): void {
    if (!this.waiters.length) return;
    const snapshot = this.waiters.slice();
    for (let i = 0; i < snapshot.length; i++) {
      const waiter = snapshot[i];
      if (this.waiters.indexOf(waiter) === -1) continue;
      if (this.fatal) {
        this.settle(waiter, this.fatal);
        continue;
      }
      if (this.destroyed) {
        this.settle(waiter, new Error('流式播放已释放'));
        continue;
      }
      let ok = false;
      try {
        ok = waiter.check();
      } catch (err) {
        ok = false;
      }
      if (ok) this.settle(waiter);
    }
  }

  private fail(err: Error): void {
    if (this.destroyed) return;
    if (!this.fatal) this.fatal = err;
    this.notify();
  }

  /** 释放所有资源：中止追加、断开监听、清空 media.src、撤销 objectURL */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.carry = null;
    this.detachWakeEvents();
    if (this.sb) {
      try {
        this.sb.removeEventListener('updateend', this.sbUpdateEndHandler);
        this.sb.removeEventListener('error', this.sbErrorHandler);
      } catch (err) {
        /* ignore */
      }
    }
    // 让所有等待中的 pump 立即退出
    const waiters = this.waiters.slice();
    this.waiters.length = 0;
    for (let i = 0; i < waiters.length; i++) {
      window.clearTimeout(waiters[i].timer);
      try {
        waiters[i].reject(new Error('流式播放已释放'));
      } catch (err) {
        /* ignore */
      }
    }
    if (this.media.src === this.objectUrl || (this.objectUrl && this.media.currentSrc === this.objectUrl)) {
      try { this.media.pause(); } catch (err) { /* ignore */ }
      try {
        this.media.removeAttribute('src');
        this.media.load();
      } catch (err) {
        /* ignore */
      }
    }
    if (this.objectUrl) {
      try { URL.revokeObjectURL(this.objectUrl); } catch (err) { /* ignore */ }
      this.objectUrl = '';
    }
    this.sb = null;
    this.ms = null;
  }
}

/** 供调试/校验使用：与 blobMimeFor 保持一致的分片 MIME 备忘 */
export function describeMseProgram(program: Program): string {
  return `${program.name} (${program.ext}, ${blobMimeFor(program.type, program.ext)}, ${CHUNK_SIZE} bytes/chunk)`;
}


/** 从后向前查找 WebM Cluster 元素 ID（1F 43 B6 75）的位置；找不到返回 -1 */
function findLastClusterStart(data: Uint8Array): number {
  for (let i = data.length - 4; i >= 0; i--) {
    if (data[i] === 0x1f && data[i + 1] === 0x43 && data[i + 2] === 0xb6 && data[i + 3] === 0x75) {
      return i;
    }
  }
  return -1;
}
