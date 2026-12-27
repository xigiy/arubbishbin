// ffmpeg.wasm 视频兜底解析器（npm: @ffmpeg/ffmpeg + @ffmpeg/core 单线程版）。
//
// 仅在浏览器原生 <video> 无法解析 / 解码某个视频时才会懒加载：
//   - 核心 wasm（约 31MB）与 worker 脚本随站点放在 /ffmpeg/ 下，只有真正用到时才下载 / 初始化；
//   - 默认转成 WebM（VP8 + Opus，最长边限制在 1280×720 内以降低转码耗时），保证在缺少 H.264/AAC
//     解码器的开源 Chromium 等浏览器里也能播放；「仅播放音轨」模式则只提取为 MP3；
//   - 一次只处理一个任务；切换节目或释放播放器时通过 AbortSignal 中止并终止 worker，释放内存。

import { FFmpeg, type LogEvent, type ProgressEvent } from '@ffmpeg/ffmpeg';
import type { Program } from '../types';
import { assembleBlobFromChunks } from '../storage/repository';

export interface TranscodeOptions {
  audioOnly: boolean;
  signal?: AbortSignal;
  /** 阶段说明与进度（-1 表示进度未知） */
  onStage: (label: string, progress: number) => void;
}

export interface TranscodeResult {
  blob: Blob;
  ext: 'webm' | 'mp3';
  mime: string;
}

let ffmpeg: FFmpeg | null = null;
let loadPromise: Promise<FFmpeg> | null = null;
let execActive = false;
let currentAbort: (() => void) | null = null;
let logs: string[] = [];

function makeAbortError(): Error {
  try {
    return new DOMException('aborted', 'AbortError');
  } catch (err) {
    const e = new Error('aborted');
    e.name = 'AbortError';
    return e;
  }
}

function assetUrl(name: string): string {
  return new URL('ffmpeg/' + name, document.baseURI).href;
}

function textOf(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err) return String((err as any).message || '');
  return String(err == null ? '' : err);
}

/** 当前浏览器是否具备运行 ffmpeg.wasm 的必要能力（WebAssembly + Web Worker） */
export function isFFmpegSupported(): boolean {
  return typeof WebAssembly !== 'undefined' && typeof Worker !== 'undefined' && typeof Blob !== 'undefined';
}

function onLog(event: LogEvent): void {
  const msg = (event && (event as any).message) || '';
  if (!msg) return;
  logs.push(msg);
  if (logs.length > 24) logs.splice(0, logs.length - 24);
}

function tailLog(): string {
  const lines: string[] = [];
  for (let i = logs.length - 1; i >= 0 && lines.length < 3; i--) {
    const line = String(logs[i] || '').replace(/\s+/g, ' ').trim();
    if (!line) continue;
    if (line.indexOf('frame=') === 0 || line.indexOf('size=') === 0) continue;
    lines.unshift(line);
  }
  const text = lines.join(' / ');
  return text.length > 220 ? text.slice(0, 220) + '…' : text;
}

async function getFFmpeg(): Promise<FFmpeg> {
  if (ffmpeg) return ffmpeg;
  if (!loadPromise) {
    const inst = new FFmpeg();
    inst.on('log', onLog);
    const config = {
      classWorkerURL: assetUrl('ffmpeg-worker.js'),
      coreURL: assetUrl('ffmpeg-core.js'),
      wasmURL: assetUrl('ffmpeg-core.wasm'),
    };
    const p = inst.load(config).then(() => {
      ffmpeg = inst;
      return inst;
    }).catch((err) => {
      loadPromise = null;
      try { void inst.terminate(); } catch (e) { /* ignore */ }
      throw new Error('加载 ffmpeg 解析器失败（' + textOf(err) + '）');
    });
    loadPromise = p;
  }
  return loadPromise;
}

/** 立即终止当前 ffmpeg 任务并销毁 worker（下次使用时重新加载核心） */
export function terminateFFmpeg(): void {
  const abort = currentAbort;
  currentAbort = null;
  if (abort) {
    try { abort(); } catch (err) { /* ignore */ }
  }
  const inst = ffmpeg;
  ffmpeg = null;
  loadPromise = null;
  execActive = false;
  if (inst) {
    try { void inst.terminate(); } catch (err) { /* ignore */ }
  }
}

/**
 * 用 ffmpeg.wasm 把浏览器无法播放的视频转成可播放格式。
 * 失败 / 中止都会抛出 Error（中止时 name === 'AbortError'）。
 */
export async function transcodeWithFFmpeg(program: Program, opts: TranscodeOptions): Promise<TranscodeResult> {
  const signal = opts.signal;
  if (!isFFmpegSupported()) throw new Error('当前浏览器不支持 WebAssembly 或 Web Worker，无法使用 ffmpeg 兜底解析');
  if (signal && signal.aborted) throw makeAbortError();

  opts.onStage('正在加载 ffmpeg 解析器（首次约 31MB）…', -1);
  let inst: FFmpeg;
  try {
    inst = await getFFmpeg();
  } catch (err) {
    throw new Error(textOf(err));
  }
  if (signal && signal.aborted) throw makeAbortError();

  opts.onStage('正在读取视频数据…', -1);
  let bytes: Uint8Array;
  try {
    const blob = await assembleBlobFromChunks(program);
    bytes = new Uint8Array(await (blob as any).arrayBuffer());
  } catch (err) {
    throw new Error('读取视频数据失败：' + textOf(err));
  }
  if (signal && signal.aborted) throw makeAbortError();

  const inputPath = 'input.' + (program.ext || 'bin');
  const audioOnly = !!opts.audioOnly;
  const outputPath = audioOnly ? 'output.mp3' : 'output.webm';
  const args: string[] = ['-y', '-i', inputPath];
  if (audioOnly) {
    args.push('-vn', '-map', '0:a:0?', '-c:a', 'libmp3lame', '-b:a', '192k', '-f', 'mp3', outputPath);
  } else {
    args.push(
      '-map', '0:v:0?', '-map', '0:a:0?',
      '-vf', "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      '-c:v', 'libvpx', '-b:v', '1200k', '-deadline', 'realtime', '-cpu-used', '5',
      '-c:a', 'libopus', '-b:a', '128k',
      '-f', 'webm', outputPath
    );
  }

  logs = [];
  let aborted = false;
  let lastProgressEmit = 0;
  const onProgress = (event: ProgressEvent): void => {
    let p = event && typeof event.progress === 'number' ? event.progress : -1;
    if (isFinite(p) && p >= 0) p = Math.max(0, Math.min(1, p));
    else p = -1;
    const now = Date.now();
    if (p >= 0 && now - lastProgressEmit < 200) return;
    lastProgressEmit = now;
    const label = audioOnly ? 'ffmpeg 正在提取音轨…' : 'ffmpeg 正在解析视频…';
    opts.onStage(label, p);
  };

  const onAbort = (): void => {
    aborted = true;
    // 中止时直接销毁 worker，真正停止 wasm 的 CPU 占用并释放内存
    if (execActive) terminateFFmpeg();
  };
  if (signal) signal.addEventListener('abort', onAbort, { once: true });

  const cleanup = async (target: FFmpeg | null): Promise<void> => {
    if (!target || !ffmpeg || ffmpeg !== target) return;
    try { await target.deleteFile(inputPath); } catch (err) { /* ignore */ }
    try { await target.deleteFile(outputPath); } catch (err) { /* ignore */ }
  };

  try {
    if (signal && signal.aborted) throw makeAbortError();
    inst.on('progress', onProgress);
    opts.onStage('正在准备 ffmpeg 解析…', -1);
    try {
      await inst.writeFile(inputPath, bytes);
    } catch (err) {
      throw new Error('写入 ffmpeg 临时文件失败：' + textOf(err));
    } finally {
      // 写入后释放页面侧的输入副本，降低大视频转码时的内存峰值
      bytes = new Uint8Array(0);
    }
    if (signal && signal.aborted) throw makeAbortError();

    execActive = true;
    currentAbort = () => { aborted = true; };
    const midLabel = audioOnly ? 'ffmpeg 正在提取音轨…' : 'ffmpeg 正在解析视频…';
    opts.onStage(midLabel, -1);
    let ret = -1;
    try {
      ret = await inst.exec(args, -1, { signal: signal as any });
    } catch (err) {
      if (aborted || (signal && signal.aborted) || (err && (err as any).name === 'AbortError')) {
        throw makeAbortError();
      }
      const detail = tailLog();
      throw new Error('ffmpeg 转码失败' + (detail ? '：' + detail : ''));
    } finally {
      execActive = false;
      currentAbort = null;
    }
    if (aborted || (signal && signal.aborted)) throw makeAbortError();
    if (ret !== 0) {
      const detail = tailLog();
      throw new Error('ffmpeg 转码失败（退出码 ' + ret + '）' + (detail ? '：' + detail : ''));
    }

    let out: Uint8Array | string;
    try {
      out = await inst.readFile(outputPath);
    } catch (err) {
      throw new Error('读取 ffmpeg 输出失败：' + textOf(err));
    }
    if (typeof out === 'string') {
      out = new TextEncoder().encode(out);
    }
    if (!out || !out.length) {
      throw new Error('ffmpeg 未生成可播放的输出（视频可能没有可用轨道）');
    }
    const mime = audioOnly ? 'audio/mpeg' : 'video/webm';
    const result: TranscodeResult = {
      blob: new Blob([out as any], { type: mime }),
      ext: audioOnly ? 'mp3' : 'webm',
      mime,
    };
    await cleanup(inst);
    opts.onStage(midLabel, 1);
    return result;
  } catch (err) {
    if (!aborted && ffmpeg === inst) {
      try { await inst.deleteFile(inputPath); } catch (e) { /* ignore */ }
      try { await inst.deleteFile(outputPath); } catch (e) { /* ignore */ }
    }
    if (aborted || (signal && signal.aborted) || (err && (err as any).name === 'AbortError')) {
      throw makeAbortError();
    }
    throw err instanceof Error ? err : new Error(textOf(err));
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
    if (ffmpeg === inst) {
      try { inst.off('progress', onProgress); } catch (err) { /* ignore */ }
    }
  }
}
