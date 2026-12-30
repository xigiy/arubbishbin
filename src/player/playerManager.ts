// 节目播放器（统一切换逻辑）：
//   - 节目音频/视频共用一个 <video> 元素，图片用 <img>，HTML/网页用同一个 <iframe>；
//     同一时刻只保留当前一个节目资源，切换前必须 pause、清空 src、revokeObjectURL。
//   - 音频/图片/HTML 以及中小视频：分片拼接 Blob → objectURL。
//   - 超过 64MB 且开启「流式播放」的视频：优先 MediaSource 分片流式；失败自动回退 Blob。
//   - 自动播放被拦截、解码失败都会进入明确状态（blocked / error），不会卡死。

import { MSE_MIN_BYTES } from '../constants';
import type { PlayerKind, PlayerSnapshot, Program } from '../types';
import { clamp, errMessage, isAbortError, isNotAllowedError, setMediaSink } from '../utils';
import { assembleBlobFromChunks } from '../storage/repository';
import { friendlyMediaError, probeMseMimeCandidates, isMseSupported } from '../importer/capability';
import { MseStream } from './mediaSourceStream';
import { isFFmpegSupported, terminateFFmpeg, transcodeWithFFmpeg } from './ffmpegFallback';

export interface PlayerCallbacks {
  onState: () => void;
  onTick: () => void;
  onEnded: (programId: string) => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  onPlaybackStarted: () => void;
}

export interface PlayOptions {
  startTime?: number;
  autoplay?: boolean;
  audioOnly?: boolean;
  useMSE?: boolean;
  outputId?: string;
  /** 视频原生播放失败时是否允许自动用 ffmpeg.wasm 兜底解析（默认允许） */
  ffmpegFallback?: boolean;
}

export class ProgramPlayer {
  private active: Program | null = null;
  private mode: PlayerKind = 'idle';
  private loading = false;
  private error: string | null = null;
  private blocked = false;
  private objectUrl: string | null = null;
  private mse: MseStream | null = null;
  private token = 0;
  private releasing = false;
  private mseTrial = false;
  private tickTimer: number | null = null;
  private audioOnly = false;
  private volume = 1;
  private muted = false;
  private outputId = '';

  // ffmpeg.wasm 兜底解析状态
  private allowFFmpeg = true;
  private fallbackTried = false;
  private fallbackActive = false;
  private fallbackProgress = -1;
  private fallbackLabel = '';
  private fallbackUsed = false;
  private fallbackRetryable = false;
  private fallbackAbort: AbortController | null = null;
  private nativeStartTime = 0;
  private nativeAutoplay = true;

  constructor(
    private readonly media: HTMLVideoElement,
    private readonly imageEl: HTMLImageElement,
    private readonly frameEl: HTMLIFrameElement,
    private readonly callbacks: PlayerCallbacks
  ) {
    this.bindMediaEvents();
  }

  // ---------------------------------------------------------------- 公共 API

  getSnapshot(): PlayerSnapshot {
    const program = this.active;
    const kind: PlayerKind = program ? program.type : 'idle';
    const mediaMode = kind === 'audio' || kind === 'video';
    const hasSrc = mediaMode && !!this.media.src;
    const duration = hasSrc && isFinite(this.media.duration) ? this.media.duration : NaN;
    return {
      programId: program ? program.id : null,
      kind,
      loading: this.loading,
      error: this.error,
      blocked: this.blocked,
      currentTime: hasSrc ? this.media.currentTime || 0 : 0,
      duration,
      paused: hasSrc ? this.media.paused : true,
      ended: hasSrc ? this.media.ended : false,
      muted: this.muted,
      volume: this.volume,
      audioOnly: this.audioOnly,
      seekLimited: !!this.mse,
      hasPrev: false,
      hasNext: false,
      fallbackActive: this.fallbackActive,
      fallbackProgress: this.fallbackProgress,
      fallbackLabel: this.fallbackLabel,
      fallbackUsed: this.fallbackUsed,
      fallbackRetryable: this.fallbackRetryable,
    };
  }

  getActiveProgram(): Program | null {
    return this.active;
  }

  isPlaying(): boolean {
    if (!this.active || this.loading || this.error) return false;
    if (this.mode !== 'audio' && this.mode !== 'video') return false;
    return !!this.media.src && !this.media.paused && !this.media.ended;
  }

  /**
   * 立即释放当前节目资源并进入「加载中」占位状态（用于淡出角色音乐前先展示加载画面）。
   * 会递增 token，使任何尚未完成的旧加载/播放流程失效。
   */
  prepareLoading(program: Program): void {
    this.token++;
    this.stopTick();
    this.cleanupCurrent();
    this.resetFallbackState();
    this.active = program;
    this.mode = program.type;
    this.loading = true;
    this.error = null;
    this.blocked = false;
    this.mseTrial = false;
    this.audioOnly = false;
    this.emitState();
  }

  /**
   * 开始加载并播放节目。若 active 不是该节目则会先清理旧节目。
   * 本方法不会抛出未捕获异常：所有失败都会进入 error 状态。
   */
  async start(program: Program, opts: PlayOptions = {}): Promise<void> {
    if (!this.active || this.active.id !== program.id) {
      this.prepareLoading(program);
    }
    const token = ++this.token;
    this.abortFallbackTask();
    this.mode = program.type;
    this.loading = true;
    this.error = null;
    this.blocked = false;
    this.mseTrial = false;
    this.audioOnly = !!opts.audioOnly;
    if (opts.outputId !== undefined) this.outputId = opts.outputId;
    const autoplay = opts.autoplay !== false;
    const startTime = opts.startTime && opts.startTime > 0 ? opts.startTime : 0;
    this.allowFFmpeg = opts.ffmpegFallback !== false;
    this.fallbackTried = false;
    this.fallbackUsed = false;
    this.fallbackActive = false;
    this.fallbackProgress = -1;
    this.fallbackLabel = '';
    this.fallbackRetryable = false;
    this.nativeStartTime = startTime;
    this.nativeAutoplay = autoplay;
    this.emitState();

    try {
      if (program.type === 'audio') {
        await this.startBlobMedia(program, token, startTime, autoplay);
      } else if (program.type === 'video') {
        const wantMse = !!opts.useMSE && program.size >= MSE_MIN_BYTES && isMseSupported();
        const mseMimes = wantMse ? await probeMseMimeCandidates(program) : [];
        if (token !== this.token) return;
        if (mseMimes.length) await this.startMseWithFallback(program, mseMimes, token, startTime, autoplay);
        else await this.startBlobMedia(program, token, startTime, autoplay);
      } else if (program.type === 'image') {
        await this.startImage(program, token);
      } else if (program.type === 'html') {
        await this.startHtml(program, token);
      } else if (program.type === 'web') {
        this.startWeb(program, token);
      }
    } catch (err) {
      if (token === this.token) {
        this.handleFatal(program, token, `无法加载节目「${program.name}」：${errMessage(err)}`);
      }
    }
  }

  /** 释放当前节目：暂停、清空 src、撤销 objectURL、清空 iframe/img，并递增 token */
  release(): void {
    this.token++;
    this.stopTick();
    this.cleanupCurrent();
    this.active = null;
    this.mode = 'idle';
    this.loading = false;
    this.error = null;
    this.blocked = false;
    this.audioOnly = false;
    this.mseTrial = false;
    this.resetFallbackState();
    this.emitState();
  }

  /** 仅在错误状态下由用户手动触发：跳过原生重试，直接用 ffmpeg 解析当前视频 */
  retryWithFFmpeg(): void {
    if (!this.active || this.active.type !== 'video' || this.fallbackActive || this.loading) return;
    if (!isFFmpegSupported()) return;
    const token = ++this.token;
    this.stopTick();
    const program = this.active;
    const startTime = this.nativeStartTime;
    const sourceError = this.error || '';
    this.error = null;
    this.emitState();
    void this.startFFmpegFallback(program, token, startTime, true, sourceError, true);
  }

  /** 切换播放/暂停；若处于自动播放被拦截状态则作为用户手势重试播放 */
  async togglePlay(): Promise<void> {
    if (!this.active || this.loading || this.error) return;
    if (this.mode !== 'audio' && this.mode !== 'video') return;
    if (!this.media.src) return;
    if (this.media.paused || this.media.ended) {
      const token = this.token;
      if (this.media.ended) {
        try { this.media.currentTime = 0; } catch (err) { /* ignore */ }
      }
      try {
        await this.media.play();
        if (token === this.token) {
          this.blocked = false;
          this.emitState();
        }
      } catch (err) {
        if (token !== this.token) return;
        if (isNotAllowedError(err)) {
          this.blocked = true;
          this.emitState();
        } else if (!isAbortError(err)) {
          if (!this.active) return;
          const resumeAt = this.media.currentTime > 1 ? this.media.currentTime : this.nativeStartTime;
          this.handleNativeFailure(
            this.active,
            token,
            friendlyMediaError(this.active, this.media.error ? this.media.error.code : undefined),
            resumeAt,
            true
          );
        }
      }
    } else {
      this.media.pause();
      this.emitState();
    }
  }

  /** 用户点击/按键后的自动播放恢复 */
  async retryIfBlocked(): Promise<boolean> {
    if (!this.blocked || !this.active || this.loading || this.error) return false;
    if (this.mode !== 'audio' && this.mode !== 'video') return false;
    if (!this.media.src || !this.media.paused) return false;
    const token = this.token;
    try {
      await this.media.play();
      if (token !== this.token) return false;
      this.blocked = false;
      this.emitState();
      return true;
    } catch (err) {
      return false;
    }
  }

  /**
   * 自然播放结束后回到 00:00 并保持暂停（用于默认「播完暂停」行为）。
   * MediaSource 流式播放因已清理前段缓冲无法直接回到 0，返回 false 由上层重新加载并暂停；
   * 其他本地 Blob / OPFS / 会话内存播放可直接复位进度条，不重新加载。
   */
  rewindToStart(): boolean {
    if (!this.active || this.loading || this.error) return false;
    if (this.mode !== 'audio' && this.mode !== 'video') return false;
    if (!this.media.src || this.mse) return false;
    try {
      this.media.pause();
      this.media.currentTime = 0;
    } catch (err) {
      return false;
    }
    this.stopTick();
    this.emitTick();
    this.emitState();
    return true;
  }

  /**
   * 跳转进度。返回 false 表示被拒绝（MediaSource 流式播放仅允许跳到已缓冲区间）。
   */
  seek(time: number): boolean {
    if (!this.active || this.loading || this.error) return false;
    if (this.mode !== 'audio' && this.mode !== 'video') return false;
    if (!this.media.src || !isFinite(time)) return false;
    let target = Math.max(0, time);
    if (this.mse) {
      // 流式模式下 SourceBuffer 已移除较早片段，且未缓冲区域尚无数据：仅允许在已缓冲范围内跳转
      const b = this.media.buffered;
      let allowed = false;
      if (b) {
        for (let i = 0; i < b.length; i++) {
          if (target >= b.start(i) - 0.15 && target <= b.end(i) + 0.15) {
            target = Math.min(Math.max(target, b.start(i)), b.end(i));
            allowed = true;
            break;
          }
        }
      }
      if (!allowed) return false;
    }
    if (isFinite(this.media.duration)) {
      target = clamp(target, 0, Math.max(0, this.media.duration));
    }
    try {
      this.media.currentTime = target;
    } catch (err) {
      return false;
    }
    this.emitTick();
    return true;
  }

  setVolume(v: number): void {
    this.volume = clamp(v, 0, 1);
    if (this.active && (this.mode === 'audio' || this.mode === 'video')) {
      try { this.media.volume = this.volume; } catch (err) { /* ignore */ }
    }
    this.emitState();
  }

  toggleMute(): void {
    this.muted = !this.muted;
    if (this.active && (this.mode === 'audio' || this.mode === 'video')) {
      try { this.media.muted = this.muted; } catch (err) { /* ignore */ }
    }
    this.emitState();
  }

  setAudioOnly(on: boolean): void {
    this.audioOnly = !!on;
    this.emitState();
  }

  /** 切换音频输出设备（仅当浏览器实现 HTMLMediaElement.setSinkId 时生效） */
  setOutputDevice(deviceId: string): Promise<void> {
    this.outputId = deviceId;
    if (!this.active || (this.mode !== 'audio' && this.mode !== 'video')) return Promise.resolve();
    return setMediaSink(this.media, deviceId);
  }

  // ---------------------------------------------------------------- 内部：加载

  private async startBlobMedia(program: Program, token: number, startTime: number, autoplay: boolean): Promise<void> {
    this.mode = program.type === 'audio' ? 'audio' : 'video';
    this.loading = true;
    this.error = null;
    this.blocked = false;
    this.emitState();

    let blob: Blob;
    try {
      blob = await assembleBlobFromChunks(program);
    } catch (err) {
      if (token === this.token) {
        this.handleFatal(program, token, `无法加载节目「${program.name}」：${errMessage(err)}`);
      }
      return;
    }
    if (token !== this.token) return;

    const url = URL.createObjectURL(blob);
    this.objectUrl = url;
    const media = this.media;
    this.applyMediaElementSettings(media);
    media.src = url;
    try { media.load(); } catch (err) { /* ignore */ }

    try {
      await this.waitForMetadata(media, 15000);
    } catch (err) {
      if (token !== this.token) return;
      const isTimeout = err instanceof Error && err.message === '__metadata_timeout__';
      const code = media.error ? media.error.code : undefined;
      const msg = isTimeout
        ? `无法播放「${program.name}」：媒体加载超时，文件可能损坏或编码不受支持。`
        : friendlyMediaError(program, code);
      this.handleNativeFailure(program, token, msg, startTime, autoplay);
      return;
    }
    if (token !== this.token) return;

    if (startTime > 0) {
      const dur = media.duration;
      const target = isFinite(dur) && dur > 0 ? Math.min(startTime, Math.max(0, dur - 0.05)) : startTime;
      try { media.currentTime = target; } catch (err) { /* ignore */ }
    }
    this.loading = false;
    this.emitState();
    if (autoplay) await this.tryPlay(token);
    else this.emitTick();
  }

  private async startMseWithFallback(
    program: Program,
    mimes: string[],
    token: number,
    startTime: number,
    autoplay: boolean
  ): Promise<void> {
    this.mode = 'video';
    this.error = null;
    this.blocked = false;
    const media = this.media;
    let lastError: unknown = null;

    // 逐个尝试 MIME 候选：不同的视频/音频编码组合（例如无音轨、VP8+Opus、VP9+Vorbis、
    // 仅视频等）需要匹配的 codecs 声明，声明不匹配时 SourceBuffer 会立刻报错，这里自动换下一个。
    for (let i = 0; i < mimes.length; i++) {
      if (token !== this.token) return;
      const mime = mimes[i];
      this.mseTrial = true;
      this.loading = true;
      this.error = null;
      this.blocked = false;
      this.emitState();
      this.applyMediaElementSettings(media);
      const stream = new MseStream(media, program, mime);
      this.mse = stream;
      try {
        await stream.start();
        if (token !== this.token) {
          if (this.mse === stream) { this.mse = null; }
          stream.destroy();
          return;
        }
        await this.waitForMsePlayable(media, 10000);
        if (token !== this.token) {
          if (this.mse === stream) { this.mse = null; }
          stream.destroy();
          return;
        }
        this.mseTrial = false;
        if (startTime > 0) {
          try { media.currentTime = startTime; } catch (err) { /* ignore */ }
        }
        this.loading = false;
        this.emitState();
        if (autoplay) await this.tryPlay(token);
        else this.emitTick();
        return;
      } catch (err) {
        lastError = err;
        if (token !== this.token) {
          if (this.mse === stream) { this.mse = null; }
          stream.destroy();
          return;
        }
        // 该 MIME 组合与文件实际轨道不匹配或无法解析：清理后尝试下一个候选
        this.mseTrial = false;
        this.releasing = true;
        this.destroyMse();
        this.cleanupMedia();
        this.releasing = false;
      }
    }

    if (token !== this.token) return;
    // 所有候选都失败：回退到「分片拼接 Blob + objectURL」完整缓存播放
    console.warn('[stage-player] MediaSource 流式加载失败，已回退完整缓存方式：', lastError);
    this.callbacks.onNotice(`「${program.name}」流式加载未成功，已切换为完整缓存方式播放`);
    this.loading = true;
    this.error = null;
    this.emitState();
    await this.startBlobMedia(program, token, startTime, autoplay);
  }

  private waitForMsePlayable(media: HTMLVideoElement, timeoutMs: number): Promise<void> {
    if (media.error) return Promise.reject(new Error('媒体解码失败'));
    if (media.readyState >= 2) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer = 0;
      const events = ['loadedmetadata', 'loadeddata', 'canplay', 'error', 'progress'];
      const cleanup = () => {
        window.clearTimeout(timer);
        for (let i = 0; i < events.length; i++) media.removeEventListener(events[i], check);
      };
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve();
      };
      const check = () => {
        if (media.error) { finish(new Error('媒体解码失败')); return; }
        if (media.readyState >= 2) finish();
      };
      for (let i = 0; i < events.length; i++) media.addEventListener(events[i], check);
      timer = window.setTimeout(() => finish(new Error('__mse_playable_timeout__')), timeoutMs);
      check();
    });
  }

  private async startImage(program: Program, token: number): Promise<void> {
    this.mode = 'image';
    this.loading = true;
    this.error = null;
    this.blocked = false;
    this.emitState();

    let blob: Blob;
    try {
      blob = await assembleBlobFromChunks(program);
    } catch (err) {
      if (token === this.token) this.handleFatal(program, token, `无法加载图片「${program.name}」：${errMessage(err)}`);
      return;
    }
    if (token !== this.token) return;
    const url = URL.createObjectURL(blob);
    this.objectUrl = url;
    try {
      await this.waitForImageLoad(this.imageEl, url, 15000);
    } catch (err) {
      if (token !== this.token) return;
      const isTimeout = err instanceof Error && err.message === '__image_timeout__';
      const msg = isTimeout
        ? `无法加载图片「${program.name}」：加载超时。`
        : `无法显示图片「${program.name}」：文件可能已损坏或格式不受支持（支持 jpg/png/gif/webp）。`;
      this.handleFatal(program, token, msg);
      return;
    }
    if (token !== this.token) return;
    this.loading = false;
    this.emitState();
  }

  private waitForImageLoad(img: HTMLImageElement, url: string, timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer = 0;
      const cleanup = () => {
        window.clearTimeout(timer);
        img.removeEventListener('load', onLoad);
        img.removeEventListener('error', onError);
      };
      const onLoad = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('__image_error__'));
      };
      img.addEventListener('load', onLoad);
      img.addEventListener('error', onError);
      timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('__image_timeout__'));
      }, timeoutMs);
      img.src = url;
    });
  }

  private async startHtml(program: Program, token: number): Promise<void> {
    this.mode = 'html';
    this.loading = true;
    this.error = null;
    this.blocked = false;
    this.emitState();

    let blob: Blob;
    try {
      blob = await assembleBlobFromChunks(program);
    } catch (err) {
      if (token === this.token) this.handleFatal(program, token, `无法加载 HTML「${program.name}」：${errMessage(err)}`);
      return;
    }
    if (token !== this.token) return;
    const url = URL.createObjectURL(blob);
    this.objectUrl = url;
    const frame = this.frameEl;
    // 沙箱隔离：允许脚本/表单/弹窗，但不给予同源权限，避免第三方 HTML 访问播放器的 IndexedDB
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-popups');
    frame.src = url;
    this.loading = false;
    this.emitState();
  }

  private startWeb(program: Program, token: number): void {
    this.mode = 'web';
    this.loading = true;
    this.error = null;
    this.blocked = false;
    this.emitState();
    const frame = this.frameEl;
    frame.removeAttribute('sandbox');
    const url = program.url || program.relativePath;
    if (token !== this.token) return;
    frame.src = url;
    this.loading = false;
    this.emitState();
  }

  private waitForMetadata(media: HTMLVideoElement, timeoutMs: number): Promise<void> {
    if (media.readyState >= 1) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer = 0;
      const cleanup = () => {
        window.clearTimeout(timer);
        media.removeEventListener('loadedmetadata', onOk);
        media.removeEventListener('error', onErr);
      };
      const onOk = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onErr = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('__metadata_error__'));
      };
      media.addEventListener('loadedmetadata', onOk);
      media.addEventListener('error', onErr);
      timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('__metadata_timeout__'));
      }, timeoutMs);
    });
  }

  private async tryPlay(token: number): Promise<void> {
    const program = this.active;
    if (!program) return;
    try {
      await this.media.play();
      if (token === this.token) {
        this.blocked = false;
        this.emitState();
      }
    } catch (err) {
      if (token !== this.token) return;
      if (isAbortError(err)) return;
      if (isNotAllowedError(err)) {
        // 浏览器自动播放策略拦截：保持当前进度暂停，等待用户点击/按键后重试
        this.blocked = true;
        this.loading = false;
        this.emitState();
        return;
      }
      this.handleNativeFailure(
        program,
        token,
        friendlyMediaError(program, this.media.error ? this.media.error.code : undefined),
        this.nativeStartTime,
        true
      );
    }
  }

  // ---------------------------------------------------------------- 内部：ffmpeg.wasm 兜底

  private resetFallbackState(): void {
    this.fallbackTried = false;
    this.fallbackActive = false;
    this.fallbackProgress = -1;
    this.fallbackLabel = '';
    this.fallbackUsed = false;
    this.fallbackRetryable = false;
  }

  private abortFallbackTask(): void {
    const controller = this.fallbackAbort;
    this.fallbackAbort = null;
    if (controller) {
      try { controller.abort(); } catch (err) { /* ignore */ }
      terminateFFmpeg();
    }
    this.fallbackActive = false;
  }

  /** 原生加载 / 解码失败：视频且允许兜底时自动转交 ffmpeg，否则进入明确的错误状态 */
  private handleNativeFailure(
    program: Program,
    token: number,
    message: string,
    startTime: number,
    autoplay: boolean
  ): void {
    if (token !== this.token) return;
    if (this.fallbackActive) return;
    if (program.type === 'video') this.nativeStartTime = startTime;
    if (program.type === 'video' && this.allowFFmpeg && !this.fallbackTried && isFFmpegSupported()) {
      void this.startFFmpegFallback(program, token, startTime, autoplay, message, false);
      return;
    }
    this.handleFatal(program, token, message);
  }

  private async startFFmpegFallback(
    program: Program,
    token: number,
    startTime: number,
    autoplay: boolean,
    sourceError: string,
    manual: boolean
  ): Promise<void> {
    this.fallbackTried = true;
    this.fallbackActive = true;
    this.fallbackUsed = false;
    this.fallbackProgress = -1;
    this.fallbackLabel = '正在加载 ffmpeg 解析器（首次约 31MB）…';
    this.fallbackRetryable = false;
    this.loading = true;
    this.error = null;
    this.blocked = false;
    this.mseTrial = false;
    this.nativeStartTime = startTime;
    this.nativeAutoplay = autoplay;

    // 清理原生播放失败时残留的媒体与 MSE（不改动 token，不中止即将开始的 ffmpeg 任务）
    this.releasing = true;
    this.destroyMse();
    this.cleanupMedia();
    if (this.objectUrl) {
      try { URL.revokeObjectURL(this.objectUrl); } catch (err) { /* ignore */ }
      this.objectUrl = null;
    }
    this.releasing = false;
    this.emitState();

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.fallbackAbort = controller;

    try {
      const result = await transcodeWithFFmpeg(program, {
        audioOnly: this.audioOnly,
        signal: controller ? controller.signal : undefined,
        onStage: (label: string, progress: number) => {
          if (token !== this.token) return;
          this.fallbackLabel = progress > 0 && progress < 1 ? `${label} ${Math.round(progress * 100)}%` : label;
          this.fallbackProgress = progress;
          this.emitState();
        },
      });
      if (token !== this.token) return;
      if (this.fallbackAbort === controller) this.fallbackAbort = null;
      this.fallbackActive = false;
      this.fallbackProgress = 1;
      this.fallbackUsed = true;
      this.loading = true;
      this.emitState();

      const url = URL.createObjectURL(result.blob);
      this.objectUrl = url;
      const media = this.media;
      this.applyMediaElementSettings(media);
      media.src = url;
      try { media.load(); } catch (err) { /* ignore */ }
      try {
        await this.waitForMetadata(media, 15000);
      } catch (err) {
        if (token !== this.token) return;
        const code = media.error ? media.error.code : 0;
        throw new Error('ffmpeg 已生成输出，但浏览器仍无法加载（' + (code ? '媒体错误码 ' + code : '元数据超时') + '）');
      }
      if (token !== this.token) return;
      if (startTime > 0) {
        const dur = media.duration;
        const target = isFinite(dur) && dur > 0 ? Math.min(startTime, Math.max(0, dur - 0.05)) : startTime;
        try { media.currentTime = target; } catch (err) { /* ignore */ }
      }
      this.loading = false;
      this.emitState();
      if (autoplay) await this.tryPlay(token);
      else this.emitTick();
    } catch (err) {
      if (token !== this.token) return;
      if (this.fallbackAbort === controller) this.fallbackAbort = null;
      this.fallbackActive = false;
      if (isAbortError(err)) return;
      const detail = errMessage(err);
      const prefix = manual ? 'ffmpeg 解析失败：' : 'ffmpeg 兜底解析失败：';
      let msg = prefix + detail;
      if (sourceError) msg += '（浏览器原生播放也无法完成：' + sourceError + '）';
      this.handleFatal(program, token, msg);
    }
  }

  // ---------------------------------------------------------------- 内部：错误与释放

  private handleFatal(program: Program, token: number, message: string): void {
    if (token !== this.token) return;
    const ffmpegOk = program.type === 'video' && !this.fallbackActive && isFFmpegSupported();
    let finalMessage = message;
    if (ffmpegOk && finalMessage.indexOf('「用 ffmpeg 解析播放」') === -1) {
      finalMessage += ' 可点击「用 ffmpeg 解析播放」在本机自动转码后再试。';
    }
    if (this.error === finalMessage) return;
    this.loading = false;
    this.blocked = false;
    this.error = finalMessage;
    this.fallbackRetryable = ffmpegOk;
    this.stopTick();
    this.callbacks.onError(finalMessage);
    this.emitState();
  }

  private cleanupCurrent(): void {
    this.stopTick();
    this.abortFallbackTask();
    this.releasing = true;
    try {
      this.destroyMse();
      this.cleanupMedia();
      this.cleanupImage();
      this.cleanupFrame();
      if (this.objectUrl) {
        try { URL.revokeObjectURL(this.objectUrl); } catch (err) { /* ignore */ }
        this.objectUrl = null;
      }
    } finally {
      this.releasing = false;
    }
  }

  private destroyMse(): void {
    if (!this.mse) return;
    const stream = this.mse;
    this.mse = null;
    try { stream.destroy(); } catch (err) { /* ignore */ }
  }

  private cleanupMedia(): void {
    const media = this.media;
    try { media.pause(); } catch (err) { /* ignore */ }
    try {
      media.removeAttribute('src');
      media.load();
    } catch (err) {
      /* ignore */
    }
  }

  private cleanupImage(): void {
    try { this.imageEl.removeAttribute('src'); } catch (err) { /* ignore */ }
  }

  private cleanupFrame(): void {
    try {
      // 仅 removeAttribute 不保证卸载当前文档，导航到 about:blank 才能真正停止页面脚本/音视频
      this.frameEl.src = 'about:blank';
    } catch (err) {
      /* ignore */
    }
  }

  private applyMediaElementSettings(media: HTMLVideoElement): void {
    try {
      media.volume = this.volume;
      media.muted = this.muted;
      media.defaultPlaybackRate = 1;
      media.playbackRate = 1;
    } catch (err) {
      /* ignore */
    }
    if (this.outputId) {
      setMediaSink(media, this.outputId).catch(() => { /* 设备切换失败时不影响播放 */ });
    }
  }

  // ---------------------------------------------------------------- 内部：事件与计时

  private bindMediaEvents(): void {
    const media = this.media;
    media.addEventListener('loadedmetadata', this.onLoadedMetadata);
    media.addEventListener('durationchange', this.onDurationChange);
    media.addEventListener('timeupdate', this.onTimeUpdate);
    media.addEventListener('play', this.onPlay);
    media.addEventListener('playing', this.onPlaying);
    media.addEventListener('pause', this.onPause);
    media.addEventListener('ended', this.onEnded);
    media.addEventListener('error', this.onMediaError);
  }

  private isCurrentMediaEvent(): boolean {
    return !!this.active && !this.releasing && (this.mode === 'audio' || this.mode === 'video');
  }

  private readonly onLoadedMetadata = (): void => {
    if (!this.isCurrentMediaEvent()) return;
    this.emitTick();
  };

  private readonly onDurationChange = (): void => {
    if (!this.isCurrentMediaEvent()) return;
    this.emitTick();
  };

  private readonly onTimeUpdate = (): void => {
    if (!this.isCurrentMediaEvent() || this.loading || this.error) return;
    this.emitTick();
  };

  private readonly onPlay = (): void => {
    if (!this.isCurrentMediaEvent()) return;
    this.blocked = false;
    this.ensureTick();
    this.callbacks.onPlaybackStarted();
    this.emitState();
  };

  private readonly onPlaying = (): void => {
    if (!this.isCurrentMediaEvent()) return;
    this.blocked = false;
    this.ensureTick();
    this.emitState();
  };

  private readonly onPause = (): void => {
    if (!this.isCurrentMediaEvent()) return;
    this.stopTick();
    this.emitTick();
    this.emitState();
  };

  private readonly onEnded = (): void => {
    if (!this.isCurrentMediaEvent() || !this.active) return;
    this.stopTick();
    this.emitTick();
    const id = this.active.id;
    this.callbacks.onEnded(id);
  };

  private readonly onMediaError = (): void => {
    if (this.releasing || this.mseTrial || !this.active) return;
    if (this.fallbackActive) return;
    if (this.loading || this.error) return; // 加载阶段由 waitForMetadata 统一报错
    const resumeAt = this.media.currentTime > 1 ? this.media.currentTime : this.nativeStartTime;
    this.handleNativeFailure(
      this.active,
      this.token,
      friendlyMediaError(this.active, this.media.error ? this.media.error.code : undefined),
      resumeAt,
      this.nativeAutoplay
    );
  };

  private ensureTick(): void {
    if (this.tickTimer !== null) return;
    this.tickTimer = window.setInterval(() => {
      if (this.isCurrentMediaEvent() && !this.loading && !this.error) this.emitTick();
    }, 250);
  }

  private stopTick(): void {
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private emitState(): void {
    this.callbacks.onState();
  }

  private emitTick(): void {
    this.callbacks.onTick();
  }
}
