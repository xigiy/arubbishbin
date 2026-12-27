// 角色音乐播放器：开场 / 过场 / 结束三种角色共用一个独立的 <audio> 元素。
// 与节目播放器相互独立，但由 App 的阶段状态机保证「同一时刻最多只有一路在出声」；
// 切换时先淡出旧角色（约 50ms 步进修改 volume），再 pause、清空 src、revokeObjectURL，最后加载新角色。
// 淡出过渡期间允许极短暂的音量重叠，随后立即释放。

import type { Program, RoleName } from '../types';
import { clamp, errMessage, isAbortError, isNotAllowedError, setMediaSink } from '../utils';
import { assembleBlobFromChunks } from '../storage/repository';

export interface RoleAudioCallbacks {
  /** 阻塞状态（自动播放被拦截）或加载状态变化时触发，用于刷新「点击任意处开启声音」提示 */
  onBlockedChange: () => void;
  onError: (message: string) => void;
  /** 正式角色曲目自然播放结束（未开启循环时触发；试听结束不走此回调） */
  onRoleEnded?: (role: RoleName) => void;
}

export interface RolePlayOptions {
  loop: boolean;
  /** 0–100 */
  volume: number;
  outputId: string;
}

const FADE_STEP_MS = 50;

export class RoleAudioPlayer {
  private readonly el: HTMLAudioElement;
  private currentRole: RoleName | null = null;
  private currentProgramId: string | null = null;
  private objectUrl: string | null = null;
  /** 每次切歌/停止递增；异步加载回来若 generation 不匹配则丢弃结果，防止旧曲目抢占 */
  private generation = 0;
  private targetVolume = 1;
  private fadeFactor = 0;
  private fadeTimer: number | null = null;
  private fadeResolve: (() => void) | null = null;
  private blocked = false;
  private muted = false;
  private outputId = '';

  private previewing = false;
  private previewLoaded = false;
  private previewOnEnded: (() => void) | null = null;

  constructor(private readonly callbacks: RoleAudioCallbacks) {
    this.el = document.createElement('audio');
    this.el.preload = 'auto';
    this.el.setAttribute('data-role-audio', 'true');
    this.el.style.display = 'none';
    document.body.appendChild(this.el);
    this.el.addEventListener('ended', this.onEnded);
  }

  getCurrentRole(): RoleName | null {
    return this.currentRole;
  }

  isBlocked(): boolean {
    return this.blocked;
  }

  isBlockedFor(role: RoleName): boolean {
    return this.blocked && this.currentRole === role;
  }

  isPreviewing(): boolean {
    return this.previewing;
  }

  isMuted(): boolean {
    return this.muted;
  }

  toggleMuted(): boolean {
    this.muted = !this.muted;
    try { this.el.muted = this.muted; } catch (err) { /* ignore */ }
    return this.muted;
  }

  /** 用户主动切换输出设备（可传空字符串恢复系统默认）；当前没有音源时只记录，下次加载生效 */
  setOutputDevice(deviceId: string): Promise<void> {
    this.outputId = deviceId;
    if (!this.el.src) return Promise.resolve();
    return setMediaSink(this.el, deviceId);
  }

  // ---------------------------------------------------------------- 正式角色

  /**
   * 设置当前应播放的角色音乐。
   * - role/program/options 为空：淡出并停止当前角色；
   * - 同一曲目：只原地更新循环/音量/输出设备，不重新加载；
   * - 不同曲目：淡出旧曲目 → 清理 → 分片读取新曲目 → 播放并淡入。
   */
  async setRole(role: RoleName | null, program: Program | null, options: RolePlayOptions | null): Promise<void> {
    // 正式角色接管时，静默丢弃尚未结束的试听（App 会在调用前清空 previewRole）
    if (this.previewing || this.previewOnEnded) {
      this.previewing = false;
      this.previewLoaded = false;
      this.previewOnEnded = null;
    }

    if (!role || !program || !options) {
      const gen = ++this.generation;
      const hadBlocked = this.blocked;
      if (!this.el.src && !this.objectUrl && this.currentRole === null) {
        this.cancelFade();
        this.fadeFactor = 0;
        this.currentRole = null;
        this.currentProgramId = null;
        this.blocked = false;
        if (hadBlocked) this.callbacks.onBlockedChange();
        return;
      }
      if (!this.el.paused) {
        await this.fadeTo(0, 450);
        if (gen !== this.generation) return;
      }
      const wasBlocked = this.blocked;
      this.cleanupElement();
      this.currentRole = null;
      this.currentProgramId = null;
      if (wasBlocked) this.callbacks.onBlockedChange();
      return;
    }

    // 同一角色、同一曲目：原地更新参数
    if (this.currentRole === role && this.currentProgramId === program.id && this.el.src) {
      this.el.loop = options.loop;
      this.outputId = options.outputId;
      this.targetVolume = clamp(options.volume / 100, 0, 1);
      if (this.outputId) this.applySinkSilently();
      if (!this.blocked) this.applyVolume();
      return;
    }

    const gen = ++this.generation;
    const wasBlocked = this.blocked;
    if (this.el.src && !this.el.paused) {
      await this.fadeTo(0, 450);
      if (gen !== this.generation) return;
    }
    this.cleanupElement();
    this.currentRole = null;
    this.currentProgramId = null;
    if (wasBlocked) this.callbacks.onBlockedChange();

    this.targetVolume = clamp(options.volume / 100, 0, 1);
    this.outputId = options.outputId;
    this.fadeFactor = 0;
    this.applyVolume();

    let blob: Blob;
    try {
      blob = await assembleBlobFromChunks(program);
    } catch (err) {
      if (gen === this.generation) {
        this.callbacks.onError(`无法加载角色音乐「${program.name}」：${errMessage(err)}`);
      }
      return;
    }
    if (gen !== this.generation) return;

    const url = URL.createObjectURL(blob);
    this.objectUrl = url;
    this.currentRole = role;
    this.currentProgramId = program.id;
    this.el.src = url;
    this.el.loop = options.loop;
    this.el.muted = false;
    this.muted = false;
    if (this.outputId) this.applySinkSilently();
    this.applyVolume();

    try {
      await this.el.play();
      if (gen !== this.generation) return;
      this.blocked = false;
      this.callbacks.onBlockedChange();
      // 播放成功后从 0 淡入到配置音量
      void this.fadeTo(1, 320);
    } catch (err) {
      if (gen !== this.generation) return;
      if (isNotAllowedError(err)) {
        // 自动播放限制：保持音源与 0 音量，等待首次用户点击后重试
        this.blocked = true;
        this.fadeFactor = 0;
        this.applyVolume();
        this.callbacks.onBlockedChange();
      } else if (!isAbortError(err)) {
        this.callbacks.onError(`角色音乐「${program.name}」播放失败：${errMessage(err)}`);
        this.cleanupElement();
        this.currentRole = null;
        this.currentProgramId = null;
        this.callbacks.onBlockedChange();
      }
    }
  }

  /** 当前是否有音源且处于暂停（例如暖场倒计时结束暂停） */
  isMediaPaused(): boolean {
    return !!this.el.src && this.el.paused;
  }

  /** 暂停当前曲目但保留进度与音源（暖场倒计时结束时调用） */
  pauseCurrent(): void {
    if (!this.el.src) return;
    this.cancelFade();
    this.fadeFactor = 1;
    this.applyVolume();
    try { this.el.pause(); } catch (err) { /* ignore */ }
  }

  /** 从暂停处继续播放当前曲目（暖场屏「继续播放」）；成功返回 true */
  async resumeCurrent(): Promise<boolean> {
    if (!this.el.src || !this.el.paused) return false;
    const gen = this.generation;
    try {
      this.applyVolume();
      await this.el.play();
      if (gen !== this.generation) return false;
      this.blocked = false;
      this.callbacks.onBlockedChange();
      void this.fadeTo(1, 250);
      return true;
    } catch (err) {
      if (gen !== this.generation) return false;
      if (isNotAllowedError(err)) {
        this.blocked = true;
        this.callbacks.onBlockedChange();
      }
      return false;
    }
  }

  /** 淡出并彻底释放当前角色音乐（例如节目开始播放前） */
  async fadeOutAndStop(duration = 600): Promise<void> {
    this.previewing = false;
    this.previewLoaded = false;
    this.previewOnEnded = null;
    const gen = ++this.generation;
    if (!this.el.src && !this.objectUrl && this.currentRole === null) {
      this.cancelFade();
      this.fadeFactor = 0;
      this.currentRole = null;
      this.currentProgramId = null;
      this.blocked = false;
      return;
    }
    if (!this.el.paused) {
      await this.fadeTo(0, duration);
      if (gen !== this.generation) return;
    }
    const wasBlocked = this.blocked;
    this.cleanupElement();
    this.currentRole = null;
    this.currentProgramId = null;
    if (wasBlocked) this.callbacks.onBlockedChange();
  }

  /** 浏览器阻止自动播放后的首次用户交互重试；成功返回 true */
  async retryBlocked(): Promise<boolean> {
    if (!this.blocked || !this.currentRole || this.previewing || this.previewLoaded) return false;
    if (!this.el.src || !this.el.paused) return false;
    const gen = this.generation;
    try {
      this.applyVolume();
      await this.el.play();
      if (gen !== this.generation) return false;
      this.blocked = false;
      this.callbacks.onBlockedChange();
      void this.fadeTo(1, 320);
      return true;
    } catch (err) {
      return false;
    }
  }

  // ---------------------------------------------------------------- 试听（复用同一个 <audio>）

  /** 试听某个角色曲目（单次播放），开始前会淡出当前角色音乐；结束时通过 onEnded 回调恢复 */
  async startPreview(program: Program, volume: number, onEnded: () => void): Promise<void> {
    this.previewing = true;
    this.previewLoaded = false;
    this.previewOnEnded = onEnded;
    const gen = ++this.generation;
    const wasBlocked = this.blocked;

    if (this.el.src && !this.el.paused) {
      await this.fadeTo(0, 250);
      if (gen !== this.generation) return;
    }
    this.cleanupElement();
    this.currentRole = null;
    this.currentProgramId = null;
    if (wasBlocked) this.callbacks.onBlockedChange();
    if (gen !== this.generation) return;

    this.targetVolume = clamp(volume / 100, 0, 1);
    this.fadeFactor = 0;
    this.applyVolume();

    let blob: Blob;
    try {
      blob = await assembleBlobFromChunks(program);
    } catch (err) {
      if (gen === this.generation) {
        this.callbacks.onError(`无法试听「${program.name}」：${errMessage(err)}`);
        this.finishPreview();
      }
      return;
    }
    if (gen !== this.generation) return;

    const url = URL.createObjectURL(blob);
    this.objectUrl = url;
    this.el.src = url;
    this.el.loop = false;
    this.el.muted = false;
    this.muted = false;
    this.previewLoaded = true;
    if (this.outputId) this.applySinkSilently();
    this.applyVolume();

    try {
      await this.el.play();
      if (gen !== this.generation) return;
      this.fadeFactor = 0;
      this.applyVolume();
      void this.fadeTo(1, 250);
    } catch (err) {
      if (gen !== this.generation) return;
      this.callbacks.onError(
        isNotAllowedError(err)
          ? '浏览器限制了试听播放，请再次点击「试听」'
          : `试听播放失败：${errMessage(err)}`
      );
      this.finishPreview();
    }
  }

  /** 手动停止试听（或试听自然结束时内部调用），会触发 onEnded 回调 */
  stopPreview(): void {
    if (!this.previewing && !this.previewOnEnded) return;
    const cb = this.previewOnEnded;
    this.previewing = false;
    this.previewLoaded = false;
    this.previewOnEnded = null;
    this.generation++;
    this.cleanupElement();
    this.currentRole = null;
    this.currentProgramId = null;
    this.callbacks.onBlockedChange();
    if (cb) cb();
  }

  private finishPreview(): void {
    this.stopPreview();
  }

  private readonly onEnded = (): void => {
    // 试听自然结束：恢复之前的阶段音乐
    if (this.previewing && this.previewLoaded) {
      this.finishPreview();
      return;
    }
    // 正式角色未开启循环：播完后停在静音状态，由应用决定是否切换到下一阶段
    const role = this.currentRole;
    if (role && this.callbacks.onRoleEnded) this.callbacks.onRoleEnded(role);
  };

  // ---------------------------------------------------------------- 内部：音量淡入淡出与清理

  /** 约 50ms 步进修改 volume；返回在到达目标音量（或被下一次淡变/清理打断）时 resolve 的 Promise */
  private fadeTo(target: number, durationMs: number): Promise<void> {
    this.cancelFade();
    const from = this.fadeFactor;
    const to = clamp(target, 0, 1);
    if (durationMs <= 0 || Math.abs(to - from) < 0.001) {
      this.fadeFactor = to;
      this.applyVolume();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const start = Date.now();
      this.fadeResolve = resolve;
      const step = () => {
        const ratio = Math.min(1, (Date.now() - start) / durationMs);
        this.fadeFactor = from + (to - from) * ratio;
        this.applyVolume();
        if (ratio >= 1) {
          this.fadeTimer = null;
          this.fadeFactor = to;
          this.applyVolume();
          const done = this.fadeResolve;
          this.fadeResolve = null;
          if (done) done();
        } else {
          this.fadeTimer = window.setTimeout(step, FADE_STEP_MS);
        }
      };
      this.fadeTimer = window.setTimeout(step, FADE_STEP_MS);
    });
  }

  private cancelFade(): void {
    if (this.fadeTimer !== null) {
      window.clearTimeout(this.fadeTimer);
      this.fadeTimer = null;
    }
    const done = this.fadeResolve;
    this.fadeResolve = null;
    if (done) done();
  }

  /** 实际写入 <audio>.volume = 配置音量 × 当前淡变系数 */
  private applyVolume(): void {
    try {
      this.el.volume = clamp(this.targetVolume * this.fadeFactor, 0, 1);
    } catch (err) {
      /* 某些浏览器在无音源时设置 volume 可能抛错，忽略 */
    }
  }

  private applySinkSilently(): void {
    setMediaSink(this.el, this.outputId).catch(() => { /* 输出设备不可用时保持默认输出 */ });
  }

  /** 暂停、清空 src、释放 objectURL 与淡变计时器（幂等） */
  private cleanupElement(): void {
    this.cancelFade();
    try { this.el.pause(); } catch (err) { /* ignore */ }
    try {
      this.el.removeAttribute('src');
      this.el.load();
    } catch (err) {
      /* ignore */
    }
    if (this.objectUrl) {
      try { URL.revokeObjectURL(this.objectUrl); } catch (err) { /* ignore */ }
      this.objectUrl = null;
    }
    this.fadeFactor = 0;
    this.blocked = false;
    this.muted = false;
    this.previewLoaded = false;
    try {
      this.el.muted = false;
      this.el.volume = 0;
    } catch (err) {
      /* ignore */
    }
  }
}
