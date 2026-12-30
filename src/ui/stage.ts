// 主舞台渲染与播放控制条：只读 AppApi 状态并更新 DOM，不直接操作 IndexedDB。
// 覆盖：空状态、过场画面、开场屏 / 结束屏覆盖层、音频视图、视频控制条、仅音轨模式、
// 图片 / iframe 视图、加载与错误状态、自动隐藏的顶部节目标题条。

import type { AppApi } from '../appTypes';
import { STAGE_LABEL, TYPE_LABEL } from '../constants';
import type { PlayerSnapshot, Program } from '../types';
import { formatTime, setText, toggleClass } from '../utils';
import { byId } from './dom';

const TOPBAR_HIDE_MS = 3600;
const CONTROLS_HIDE_MS = 3000;

export class StageView {
  // 布局
  private readonly onboarding = byId('onboarding');
  private readonly interludeScreen = byId('interlude-screen');
  private readonly playerSurface = byId('player-surface');
  private readonly blackScreen = byId('black-screen');
  private readonly appEl = byId('app');
  private readonly warmupOverlay = byId('warmup-overlay');
  private readonly openingOverlay = byId('opening-overlay');
  private readonly endingOverlay = byId('ending-overlay');
  private readonly endShowBtn = byId<HTMLButtonElement>('btn-end-show');
  private readonly stagePill = byId('stage-pill');
  private readonly stageNote = byId('stage-note');

  // 过场 / 覆盖层
  private readonly interludeBg = byId('interlude-bg');
  private readonly interludeFrame = byId<HTMLIFrameElement>('interlude-html-frame');
  private readonly interludeTitle = byId('interlude-title');
  private readonly interludeSubtitle = byId('interlude-subtitle');
  private readonly warmupBg = byId('warmup-bg');
  private readonly warmupFrame = byId<HTMLIFrameElement>('warmup-html-frame');
  private readonly warmupTitle = byId('warmup-title');
  private readonly warmupSubtitle = byId('warmup-subtitle');
  private readonly warmupKicker = byId('warmup-kicker');
  private readonly warmupCountdown = byId('warmup-countdown');
  private readonly warmupResume = byId<HTMLButtonElement>('btn-warmup-resume');
  private readonly warmupStartHint = byId('warmup-start-hint');
  private readonly warmupAudioTools = byId('warmup-audio-tools');
  private readonly warmupMute = byId<HTMLButtonElement>('warmup-mute');
  private readonly warmupVolume = byId<HTMLInputElement>('warmup-volume');
  private readonly warmupVolumeLabel = byId('warmup-volume-label');
  private readonly warmupAudioHint = byId('warmup-audio-hint');
  private readonly btnEnterOpening = byId<HTMLButtonElement>('btn-enter-opening');
  private readonly openingBg = byId('opening-bg');
  private readonly endingBg = byId('ending-bg');
  private readonly openingFrame = byId<HTMLIFrameElement>('opening-html-frame');
  private readonly endingFrame = byId<HTMLIFrameElement>('ending-html-frame');
  private readonly openingTitle = byId('opening-title');
  private readonly openingSubtitle = byId('opening-subtitle');
  private readonly openingAudioTools = byId('opening-audio-tools');
  private readonly openingMute = byId<HTMLButtonElement>('opening-mute');
  private readonly openingVolume = byId<HTMLInputElement>('opening-volume');
  private readonly openingVolumeLabel = byId('opening-volume-label');
  private readonly openingKicker = byId('opening-kicker');
  private readonly openingStartHint = byId('start-hint');
  private readonly openingHint = byId('opening-audio-hint');
  private readonly openingContent = byId('opening-content');
  private readonly endingTitle = byId('ending-title');
  private readonly endingSubtitle = byId('ending-subtitle');
  private readonly endingHint = byId('ending-audio-hint');
  private readonly btnStartShow = byId<HTMLButtonElement>('btn-start-show');
  private readonly btnEndingReturn = byId<HTMLButtonElement>('btn-ending-return');
  private readonly btnEndingClose = byId<HTMLButtonElement>('btn-ending-close');
  private readonly btnReopenEnding = byId<HTMLButtonElement>('btn-reopen-ending');

  // 播放区各视图
  private readonly programMedia = byId<HTMLVideoElement>('program-media');
  private readonly audioView = byId('audio-view');
  private readonly videoAudioView = byId('video-audio-view');
  private readonly imageView = byId('image-view');
  private readonly iframeView = byId('iframe-view');
  private readonly loadingView = byId('loading-view');
  private readonly errorView = byId('error-view');
  private readonly clickContinue = byId('click-continue');
  private readonly videoControls = byId('video-controls');
  private readonly nowTopbar = byId('now-topbar');

  private readonly audioEyebrow = byId('audio-eyebrow');
  private readonly audioTitle = byId('audio-title');
  private readonly audioPath = byId('audio-path');
  private readonly audioSeek = byId<HTMLInputElement>('audio-seek');
  private readonly audioCur = byId('audio-cur');
  private readonly audioDur = byId('audio-dur');
  private readonly audioPlay = byId<HTMLButtonElement>('audio-play');
  private readonly audioPrev = byId<HTMLButtonElement>('audio-prev');
  private readonly audioNext = byId<HTMLButtonElement>('audio-next');
  private readonly audioStop = byId<HTMLButtonElement>('audio-stop');
  private readonly audioMute = byId<HTMLButtonElement>('audio-mute');
  private readonly audioVol = byId<HTMLInputElement>('audio-volume');

  private readonly videoAudioTitle = byId('video-audio-title');
  private readonly videoAudioPath = byId('video-audio-path');
  private readonly videoSeek = byId<HTMLInputElement>('video-seek');
  private readonly videoCur = byId('video-cur');
  private readonly videoDur = byId('video-dur');
  private readonly videoPlay = byId<HTMLButtonElement>('video-play');
  private readonly videoPrev = byId<HTMLButtonElement>('video-prev');
  private readonly videoNext = byId<HTMLButtonElement>('video-next');
  private readonly videoStop = byId<HTMLButtonElement>('video-stop');
  private readonly videoMute = byId<HTMLButtonElement>('video-mute');
  private readonly videoVol = byId<HTMLInputElement>('video-volume');
  private readonly videoAudioOnly = byId<HTMLButtonElement>('video-audio-only');
  private readonly videoFullscreen = byId<HTMLButtonElement>('video-fullscreen');

  private readonly loadingText = byId('loading-text');
  private readonly loadingSub = byId('loading-sub');
  private readonly errorMessage = byId('error-message');
  private readonly errRetry = byId<HTMLButtonElement>('err-retry');
  private readonly errFfmpeg = byId<HTMLButtonElement>('err-ffmpeg');
  private readonly errStop = byId<HTMLButtonElement>('err-stop');

  private readonly topbarType = byId('topbar-type');
  private readonly topbarName = byId('topbar-name');
  private readonly topbarPath = byId('topbar-path');

  private readonly btnFullscreenSide = byId<HTMLButtonElement>('btn-fullscreen-side');

  private openingFrameUrl: string | null = null;
  private warmupFrameUrl: string | null = null;
  private interludeFrameUrl: string | null = null;
  private endingFrameUrl: string | null = null;
  private lastTopbarKey = '';
  private topbarTimer: number | null = null;
  private controlsTimer: number | null = null;
  private controlsPoke = false;

  constructor(private readonly app: AppApi) {
    this.bindControls();
    this.bindStagePointers();
    this.updateFullscreenLabels();
  }

  // ---------------------------------------------------------------- 事件绑定

  private bindControls(): void {
    this.btnEnterOpening.addEventListener('click', () => this.app.enterOpeningScreen());
    this.warmupResume.addEventListener('click', () => this.app.resumeWarmupMusic());
    this.warmupMute.addEventListener('click', () => this.app.toggleRoleMute());
    this.warmupVolume.addEventListener('input', () => {
      const v = Number(this.warmupVolume.value);
      this.app.updateRole('warmup', { volume: v });
    });
    this.btnStartShow.addEventListener('click', () => this.app.startShow());
    this.endShowBtn.addEventListener('click', () => { void this.app.requestEndShow(); });
    this.btnEndingReturn.addEventListener('click', () => this.app.returnFromEnding());
    this.btnEndingClose.addEventListener('click', () => this.app.closeEnding());
    this.btnReopenEnding.addEventListener('click', () => this.app.reopenEnding());

    // 音频控制
    this.audioPrev.addEventListener('click', () => this.app.prevProgram());
    this.audioPlay.addEventListener('click', () => this.app.togglePlay());
    this.audioNext.addEventListener('click', () => this.app.nextProgram());
    this.audioStop.addEventListener('click', () => this.app.stopCurrent());
    this.audioSeek.addEventListener('input', () => this.app.seekTo(Number(this.audioSeek.value)));
    this.audioMute.addEventListener('click', () => this.app.toggleMute());
    this.audioVol.addEventListener('input', () => this.app.setVolume(Number(this.audioVol.value) / 100));

    // 视频控制
    this.videoPrev.addEventListener('click', () => this.app.prevProgram());
    this.videoPlay.addEventListener('click', () => this.app.togglePlay());
    this.videoNext.addEventListener('click', () => this.app.nextProgram());
    this.videoStop.addEventListener('click', () => this.app.stopCurrent());
    this.videoSeek.addEventListener('input', () => this.app.seekTo(Number(this.videoSeek.value)));
    this.videoMute.addEventListener('click', () => this.app.toggleMute());
    this.videoVol.addEventListener('input', () => this.app.setVolume(Number(this.videoVol.value) / 100));
    this.videoAudioOnly.addEventListener('click', () => this.app.toggleAudioOnly());
    this.videoFullscreen.addEventListener('click', () => this.app.toggleFullscreen());

    // 错误状态
    this.errRetry.addEventListener('click', () => this.app.retryCurrent());
    this.errFfmpeg.addEventListener('click', () => this.app.retryWithFFmpeg());
    this.errStop.addEventListener('click', () => this.app.stopCurrent());

    // 开场屏音量与静音小控件
    this.openingMute.addEventListener('click', () => {
      this.app.toggleRoleMute();
    });
    this.openingVolume.addEventListener('input', () => {
      const v = Number(this.openingVolume.value);
      // 开场屏当前实际播放的角色可能是暖场音乐或开场音乐，音量改到对应角色上
      const audioUi = this.app.getOpeningAudioUi();
      this.app.updateRole(audioUi.role, { volume: v });
    });
  }

  private bindStagePointers(): void {
    const onPointerActivity = (): void => {
      if (this.app.getStage() !== 'PLAYING') return;
      if (this.app.getCurrentProgram()) this.showTopbarNow();
      const snap = this.app.getSnapshot();
      if (snap.kind === 'video' && !snap.loading && !snap.error) this.pokeControls();
    };
    const stageEl = byId('stage');
    stageEl.addEventListener('pointermove', onPointerActivity);
    stageEl.addEventListener('pointerdown', onPointerActivity);
  }

  // ---------------------------------------------------------------- 主渲染入口

  render(): void {
    const stage = this.app.getStage();
    const hasPrograms = this.app.getPrograms().length > 0;
    const config = this.app.getConfig();
    const snap = this.app.getSnapshot();
    const current = this.app.getCurrentProgram();
    const endingClosed = this.app.isEndingClosed();

    const warmupVisible = hasPrograms && stage === 'WARMUP';
    const openingVisible = hasPrograms && stage === 'OPENING';
    const endingVisible = hasPrograms && stage === 'ENDING' && !endingClosed;
    const blackVisible = hasPrograms && stage === 'ENDING' && endingClosed;
    const interludeVisible = hasPrograms && stage === 'INTERLUDE';
    const playerVisible = hasPrograms && stage === 'PLAYING';

    // 网格背景动画（网格向左下方无限平移）：由根节点 class 统一开关
    toggleClass(this.appEl, 'grid-anim-on', !!config.gridAnim);

    // 主区域各层
    this.setOnboardingVisible(!hasPrograms);
    this.setHidden(this.interludeScreen, !interludeVisible);
    this.setHidden(this.playerSurface, !playerVisible);
    this.setHidden(this.blackScreen, !blackVisible);

    // 阶段药丸
    this.renderStagePill(stage, hasPrograms, endingClosed);

    // 结束晚会按钮：播放区 / 过场中常驻
    toggleClass(this.endShowBtn, 'is-visible', hasPrograms && (stage === 'PLAYING' || stage === 'INTERLUDE'));

    // 过场屏（标题 / 副标题 / 背景 / 可选自定义 HTML）
    this.renderInterludeOverlay(config, interludeVisible);

    // 暖场屏 / 开场屏 / 结束屏覆盖层（用 opacity 过渡，不重建 DOM）
    this.renderWarmupOverlay(config, warmupVisible);
    this.renderOpeningOverlay(config, openingVisible);
    this.renderEndingOverlay(config, endingVisible);

    // 播放区内容与控件
    this.renderPlayer(stage, snap, current, playerVisible);

    // 顶部当前节目悬浮条
    this.renderTopbar(stage, current);

    this.updateFullscreenLabels();
  }

  private setOnboardingVisible(visible: boolean): void {
    this.setHidden(this.onboarding, !visible);
  }

  private setHidden(el: HTMLElement, hidden: boolean): void {
    toggleClass(el, 'hide', hidden);
  }

  private renderStagePill(stage: string, hasPrograms: boolean, endingClosed: boolean): void {
    this.stagePill.classList.remove(
      'stage-warmup', 'stage-opening', 'stage-playing', 'stage-interlude', 'stage-ending', 'stage-empty'
    );
    if (!hasPrograms) {
      this.stagePill.textContent = '待导入';
      this.stagePill.classList.add('stage-empty');
      this.stageNote.textContent = '导入后进入暖场屏 / 开场屏';
      return;
    }
    this.stagePill.textContent = STAGE_LABEL[stage as keyof typeof STAGE_LABEL] || stage;
    this.stagePill.classList.add('stage-' + stage.toLowerCase());
    if (stage === 'WARMUP') this.stageNote.textContent = '暖场屏（节目 0，不占序号）· 候场等待，下一个进入开场屏';
    else if (stage === 'OPENING') this.stageNote.textContent = '开场屏（节目 0，不占序号）· 上一个回暖场屏，下一个开始晚会';
    else if (stage === 'INTERLUDE') this.stageNote.textContent = '过场 · 等待点播节目';
    else if (stage === 'PLAYING') this.stageNote.textContent = '演出中 · 点击节目可切换';
    else if (stage === 'ENDING') this.stageNote.textContent = endingClosed ? '晚会已关闭 · 黑屏' : '结束屏';
  }

  // ---------------------------------------------------------------- 开场屏 / 结束屏

  private applyOverlayBg(el: HTMLElement, color: string, imageUrl: string | null): void {
    el.style.backgroundColor = color || '#111319';
    if (imageUrl) {
      const safe = imageUrl.replace(/"/g, '%22').replace(/\)/g, '%29');
      el.style.backgroundImage = `url("${safe}")`;
    } else if (el.style.backgroundImage) {
      el.style.backgroundImage = 'none';
    }
  }

  private renderInterludeOverlay(config: ReturnType<AppApi['getConfig']>, visible: boolean): void {
    const htmlId = config.interludeHtmlId;
    const htmlUrl = htmlId ? this.app.getInterludeHtmlUrl() : null;
    const isHtmlMode = visible && !!htmlId && !!htmlUrl;
    toggleClass(this.interludeScreen, 'is-html-mode', isHtmlMode);

    const imageId = config.interludeBgImageId;
    const imageUrl = imageId ? this.app.getImageUrlFor(imageId) : null;
    this.applyOverlayBg(this.interludeBg, config.interludeBgColor || '#0e0f18', imageUrl);

    const title = this.app.renderText(config.interludeTitle || config.openingTitle);
    const subtitle = this.app.renderText(config.interludeSubtitle || '请稍候片刻');
    setText(this.interludeTitle, title || ' ');
    setText(this.interludeSubtitle, subtitle || ' ');

    if (isHtmlMode && htmlUrl) {
      if (this.interludeFrameUrl !== htmlUrl) {
        this.interludeFrameUrl = htmlUrl;
        this.interludeFrame.src = htmlUrl;
      }
    } else if (this.interludeFrameUrl !== null) {
      this.interludeFrameUrl = null;
      this.interludeFrame.src = 'about:blank';
    }
  }

  private renderWarmupOverlay(config: ReturnType<AppApi['getConfig']>, visible: boolean): void {
    toggleClass(this.warmupOverlay, 'is-hidden', !visible);
    this.warmupOverlay.setAttribute('aria-hidden', visible ? 'false' : 'true');

    const htmlId = config.warmupHtmlId;
    const htmlUrl = htmlId ? this.app.getWarmupHtmlUrl() : null;
    const isHtmlMode = visible && !!htmlId && !!htmlUrl;
    toggleClass(this.warmupOverlay, 'is-html-mode', isHtmlMode);

    const imageUrl = config.warmupBgImageId ? this.app.getImageUrlFor(config.warmupBgImageId) : null;
    this.applyOverlayBg(this.warmupBg, config.warmupBgColor, imageUrl);
    setText(this.warmupTitle, this.app.renderText(config.warmupTitle) || ' ');
    setText(this.warmupSubtitle, this.app.renderText(config.warmupSubtitle) || ' ');
    setText(this.warmupKicker, '暖 场');

    if (isHtmlMode && htmlUrl) {
      if (this.warmupFrameUrl !== htmlUrl) {
        this.warmupFrameUrl = htmlUrl;
        this.warmupFrame.src = htmlUrl;
      }
    } else if (this.warmupFrameUrl !== null) {
      this.warmupFrameUrl = null;
      this.warmupFrame.src = 'about:blank';
    }

    const ui = this.app.getWarmupUi();
    toggleClass(this.warmupOverlay, 'no-audio', !ui.hasTrack);
    this.setHidden(this.warmupAudioHint, !(visible && ui.hint));
    this.warmupMute.textContent = ui.muted ? '取消静音' : '静音';
    this.warmupMute.title = ui.muted ? '取消静音' : '静音';
    const volText = String(Math.round(ui.volume));
    if (this.warmupVolume.value !== volText) this.warmupVolume.value = volText;
    setText(this.warmupVolumeLabel, ui.roleLabel + '音量');
    this.warmupVolume.setAttribute('aria-label', ui.roleLabel + '音量');

    const hasCountdown = ui.countdownTotal > 0;
    this.setHidden(this.warmupCountdown, !(visible && hasCountdown));
    if (hasCountdown) {
      if (ui.countdownDone) {
        setText(this.warmupCountdown, ui.hasTrack
          ? (ui.musicPaused ? '倒计时结束 · 暖场音乐已暂停' : '倒计时结束')
          : '倒计时结束');
      } else {
        setText(this.warmupCountdown, `倒计时 ${formatTime(ui.countdownRemaining)}`);
      }
    }
    const showResume = visible && ui.hasTrack && !ui.musicPlaying && !ui.hint && (ui.countdownDone || ui.musicPaused || ui.playlistDone);
    this.setHidden(this.warmupResume, !showResume);
    if (showResume) {
      setText(this.warmupResume, ui.musicPaused ? '继续播放暖场音乐' : '重新播放暖场音乐');
    }
    if (ui.countdownDone) {
      setText(this.warmupStartHint, '倒计时结束：可继续播放暖场音乐，或按 > / 点「下一个」进入开场屏');
    } else if (ui.playlistDone) {
      setText(this.warmupStartHint, '暖场音乐已按顺序播完，可按 > / 点「下一个」进入开场屏');
    } else {
      setText(this.warmupStartHint, '按 Enter / 空格，或按 > / 点「下一个」进入开场屏（节目 0）');
    }
    this.warmupAudioTools.setAttribute('aria-hidden', ui.hasTrack ? 'false' : 'true');
  }

  private renderOpeningOverlay(config: ReturnType<AppApi['getConfig']>, visible: boolean): void {
    toggleClass(this.openingOverlay, 'is-hidden', !visible);
    this.openingOverlay.setAttribute('aria-hidden', visible ? 'false' : 'true');

    const htmlId = config.openingHtmlId;
    const htmlUrl = htmlId ? this.app.getOpeningHtmlUrl() : null;
    const isHtmlMode = visible && !!htmlId && !!htmlUrl;
    toggleClass(this.openingOverlay, 'is-html-mode', isHtmlMode);

    // 背景：纯色或从已导入图片中选一张，background-size: cover 静态铺满（无动态效果）
    const imageId = config.openingBgImageId;
    const imageUrl = imageId ? this.app.getImageUrlFor(imageId) : null;
    this.applyOverlayBg(this.openingBg, config.openingBgColor, imageUrl);

    setText(this.openingTitle, this.app.renderText(config.openingTitle) || ' ');
    setText(this.openingSubtitle, this.app.renderText(config.openingSubtitle) || ' ');

    // 自定义 HTML 开场内容：仅在开场屏可见时挂载 iframe；隐藏时卸载以停止其中动画/声音
    if (isHtmlMode && htmlUrl) {
      if (this.openingFrameUrl !== htmlUrl) {
        this.openingFrameUrl = htmlUrl;
        this.openingFrame.src = htmlUrl;
      }
    } else if (this.openingFrameUrl !== null) {
      this.openingFrameUrl = null;
      this.openingFrame.src = 'about:blank';
    }

    // 开场音乐提示、按钮文案与音量小控件（暖场已在更早的暖场屏中完成）
    const audioUi = this.app.getOpeningAudioUi();
    toggleClass(this.openingOverlay, 'no-audio', !audioUi.hasTrack);
    this.setHidden(this.openingHint, !(visible && audioUi.hint));
    this.openingMute.textContent = audioUi.muted ? '取消静音' : '静音';
    this.openingMute.title = audioUi.muted ? '取消静音' : '静音';
    const volText = String(Math.round(audioUi.volume));
    if (this.openingVolume.value !== volText) this.openingVolume.value = volText;
    setText(this.openingVolumeLabel, audioUi.roleLabel + '音量');
    this.openingVolume.setAttribute('aria-label', audioUi.roleLabel + '音量');
    setText(this.btnStartShow, '开始晚会');
    setText(this.openingKicker, '开 场');
    const canBackWarmup = this.app.getSnapshot().hasPrev;
    setText(this.openingStartHint, canBackWarmup
      ? '按 Enter / 空格开始晚会；按 < 或点「上一个」返回暖场屏'
      : '按 Enter / 空格，或点击按钮开始晚会');
    this.openingAudioTools.setAttribute('aria-hidden', audioUi.hasTrack ? 'false' : 'true');
  }

  private renderEndingOverlay(config: ReturnType<AppApi['getConfig']>, visible: boolean): void {
    toggleClass(this.endingOverlay, 'is-hidden', !visible);
    this.endingOverlay.setAttribute('aria-hidden', visible ? 'false' : 'true');

    const imageId = config.endingBgImageId;
    const imageUrl = imageId ? this.app.getImageUrlFor(imageId) : null;
    this.applyOverlayBg(this.endingBg, config.endingBgColor, imageUrl);
    setText(this.endingTitle, this.app.renderText(config.endingTitle) || ' ');
    setText(this.endingSubtitle, this.app.renderText(config.endingSubtitle) || ' ');

    const htmlId = config.endingHtmlId;
    const htmlUrl = htmlId ? this.app.getEndingHtmlUrl() : null;
    const isHtmlMode = visible && !!htmlId && !!htmlUrl;
    toggleClass(this.endingOverlay, 'is-html-mode', isHtmlMode);
    if (isHtmlMode && htmlUrl) {
      if (this.endingFrameUrl !== htmlUrl) {
        this.endingFrameUrl = htmlUrl;
        this.endingFrame.src = htmlUrl;
      }
    } else if (this.endingFrameUrl !== null) {
      this.endingFrameUrl = null;
      this.endingFrame.src = 'about:blank';
    }

    const hintVisible = visible && this.app.isEndingAudioHintVisible();
    this.setHidden(this.endingHint, !hintVisible);
  }

  // ---------------------------------------------------------------- 播放区

  private renderPlayer(stage: string, snap: PlayerSnapshot, current: Program | null, playerVisible: boolean): void {
    if (!playerVisible) {
      this.setHidden(this.loadingView, true);
      this.setHidden(this.errorView, true);
      this.setHidden(this.audioView, true);
      this.setHidden(this.videoAudioView, true);
      this.setHidden(this.imageView, true);
      this.setHidden(this.iframeView, true);
      this.setHidden(this.clickContinue, true);
      this.setHidden(this.videoControls, true);
      this.hideTopbar();
      this.lastTopbarKey = '';
      return;
    }

    const loading = snap.loading;
    const error = snap.error;
    const showContent = !loading && !error;
    const kind = snap.kind;

    this.setHidden(this.loadingView, !loading);
    if (loading) {
      if (snap.fallbackActive) {
        setText(this.loadingText, snap.fallbackLabel || '正在用 ffmpeg 解析视频…');
        const pct = snap.fallbackProgress >= 0 && snap.fallbackProgress < 1
          ? ` · 进度 ${Math.round(snap.fallbackProgress * 100)}%`
          : '';
        setText(this.loadingSub, `${current ? current.name + ' · ' : ''}浏览器无法直接播放，正在用 ffmpeg 兜底解析${pct}（首次约需加载 31MB 解析器）`);
      } else {
        setText(this.loadingText, '正在加载节目…');
        setText(this.loadingSub, current ? `${TYPE_LABEL[current.type]} · ${current.name}` : '');
      }
      // 加载大文件可能稍慢，顺手刷新一次提示文字（不显示进度条，避免依赖额外读取）
    }

    this.setHidden(this.errorView, !error);
    if (error) setText(this.errorMessage, error);
    // 视频失败后提供手动 ffmpeg 解析入口（关闭自动兜底或自动兜底失败后仍可手动重试）
    this.setHidden(this.errFfmpeg, !(!!error && snap.fallbackRetryable));

    const audioActive = showContent && kind === 'audio';
    const videoActive = showContent && kind === 'video';
    const imageActive = showContent && kind === 'image';
    const iframeActive = showContent && (kind === 'html' || kind === 'web');
    const videoPicture = videoActive && !snap.audioOnly;

    this.setHidden(this.audioView, !audioActive);
    this.setHidden(this.videoAudioView, !(videoActive && snap.audioOnly));
    this.setHidden(this.programMedia, !videoPicture);
    this.setHidden(this.imageView, !imageActive);
    this.setHidden(this.iframeView, !iframeActive);
    this.setHidden(this.clickContinue, !((audioActive || videoActive) && snap.blocked));

    if (audioActive || videoActive) {
      const title = current ? current.name : '—';
      const path = current ? current.relativePath : '';
      setText(this.audioTitle, title);
      setText(this.audioPath, path);
      setText(this.videoAudioTitle, title);
      setText(this.videoAudioPath, path);
      setText(this.audioEyebrow, snap.audioOnly ? '仅 播 放 音 轨 · 视 频 节 目' : '正 在 播 放 · 音 频');
    }

    // 控制条可见性：播放时鼠标静止 3 秒自动隐藏；暂停或需要用户操作时保持显示
    if (videoActive) {
      if (!snap.paused && !this.controlsPoke) this.pokeControls();
      this.updateControlsVisibility();
    } else {
      this.clearControlsTimer();
      this.controlsPoke = false;
      this.setHidden(this.videoControls, true);
    }

    this.updatePlaybackUi();
  }

  /** 局部刷新：进度、时间、播放/暂停图标、音量等（由 timeupdate 与 250ms 定时器触发） */
  updatePlaybackUi(): void {
    const snap = this.app.getSnapshot();
    const mediaActive = (snap.kind === 'audio' || snap.kind === 'video') && !snap.loading && !snap.error;
    const hasDuration = mediaActive && isFinite(snap.duration) && snap.duration > 0;
    const curText = formatTime(mediaActive ? snap.currentTime : 0);
    const durText = hasDuration ? formatTime(snap.duration) : '--:--';
    const playing = mediaActive && !snap.paused && !snap.ended;

    setText(this.audioCur, curText);
    setText(this.audioDur, durText);
    setText(this.videoCur, curText);
    setText(this.videoDur, durText);

    if (mediaActive && hasDuration) {
      this.audioSeek.disabled = false;
      this.videoSeek.disabled = false;
      this.audioSeek.max = String(snap.duration);
      this.videoSeek.max = String(snap.duration);
      const v = String(Math.min(Math.max(0, snap.currentTime), snap.duration));
      this.audioSeek.value = v;
      this.videoSeek.value = v;
    } else {
      this.audioSeek.disabled = true;
      this.videoSeek.disabled = true;
      this.audioSeek.max = '1';
      this.videoSeek.max = '1';
      this.audioSeek.value = '0';
      this.videoSeek.value = '0';
    }

    const playGlyph = playing ? '❚❚' : '▶︎';
    setText(this.audioPlay, playGlyph);
    setText(this.videoPlay, playGlyph);
    const playTitle = playing ? '暂停' : '播放';
    this.audioPlay.title = `${playTitle}（空格）`;
    this.videoPlay.title = `${playTitle}（空格）`;
    this.audioPlay.setAttribute('aria-label', playTitle);
    this.videoPlay.setAttribute('aria-label', playTitle);

    this.audioPrev.disabled = !snap.hasPrev;
    this.videoPrev.disabled = !snap.hasPrev;
    this.audioNext.disabled = !snap.hasNext;
    this.videoNext.disabled = !snap.hasNext;

    const muteText = snap.muted ? '取消静音' : '静音';
    setText(this.audioMute, muteText);
    setText(this.videoMute, muteText);
    this.audioMute.title = snap.muted ? '取消静音' : '静音';
    this.videoMute.title = snap.muted ? '取消静音' : '静音';

    const vol = String(Math.round(snap.volume * 100));
    if (this.audioVol.value !== vol) this.audioVol.value = vol;
    if (this.videoVol.value !== vol) this.videoVol.value = vol;

    this.videoAudioOnly.classList.toggle('is-active', snap.audioOnly);
    this.videoAudioOnly.setAttribute('aria-pressed', snap.audioOnly ? 'true' : 'false');
    this.videoAudioOnly.title = snap.audioOnly ? '当前仅播放音轨，点击恢复画面' : '隐藏画面，仅播放音轨';
  }

  // ---------------------------------------------------------------- 顶部悬浮条

  private renderTopbar(stage: string, current: Program | null): void {
    const key = stage + ':' + (current ? current.id : '');
    if (current && stage === 'PLAYING') {
      setText(this.topbarType, TYPE_LABEL[current.type]);
      this.topbarType.className = 'type-badge type-badge-' + current.type;
      setText(this.topbarName, current.name);
      const pathText = current.type === 'web' ? (current.url || current.relativePath) : current.relativePath;
      setText(this.topbarPath, pathText);
    }
    if (key !== this.lastTopbarKey) {
      this.lastTopbarKey = key;
      if (current && stage === 'PLAYING') this.showTopbarNow();
      else this.hideTopbar();
    }
  }

  /** 播放区顶部悬浮显示当前节目名称/类型/路径；约 3.6 秒无操作自动隐藏 */
  private showTopbarNow(): void {
    const current = this.app.getCurrentProgram();
    if (!current || this.app.getStage() !== 'PLAYING') return;
    this.nowTopbar.classList.add('is-visible');
    if (this.topbarTimer !== null) window.clearTimeout(this.topbarTimer);
    this.topbarTimer = window.setTimeout(() => {
      this.topbarTimer = null;
      this.nowTopbar.classList.remove('is-visible');
    }, TOPBAR_HIDE_MS);
  }

  private hideTopbar(): void {
    if (this.topbarTimer !== null) {
      window.clearTimeout(this.topbarTimer);
      this.topbarTimer = null;
    }
    this.nowTopbar.classList.remove('is-visible');
  }

  // ---------------------------------------------------------------- 视频控制条自动隐藏

  private pokeControls(): void {
    this.controlsPoke = true;
    this.updateControlsVisibility();
    this.clearControlsTimer();
    this.controlsTimer = window.setTimeout(() => {
      this.controlsTimer = null;
      this.controlsPoke = false;
      this.updateControlsVisibility();
    }, CONTROLS_HIDE_MS);
  }

  private clearControlsTimer(): void {
    if (this.controlsTimer !== null) {
      window.clearTimeout(this.controlsTimer);
      this.controlsTimer = null;
    }
  }

  private updateControlsVisibility(): void {
    const snap = this.app.getSnapshot();
    const stage = this.app.getStage();
    const videoActive = stage === 'PLAYING' && snap.kind === 'video' && !snap.loading && !snap.error;
    if (!videoActive) {
      this.setHidden(this.videoControls, true);
      return;
    }
    const keepVisible = snap.paused || snap.ended || snap.blocked || this.controlsPoke;
    this.setHidden(this.videoControls, !keepVisible);
  }

  // ---------------------------------------------------------------- 全屏按钮文字

  isFullscreen(): boolean {
    const doc = document as any;
    return !!(doc.fullscreenElement || doc.webkitFullscreenElement);
  }

  updateFullscreenLabels(): void {
    const fs = this.isFullscreen();
    setText(this.btnFullscreenSide, fs ? '退出全屏' : '全屏显示');
    setText(this.videoFullscreen, fs ? '退出全屏' : '全屏');
  }
}
