// 解码能力检测：用 canPlayType() 与 MediaSource.isTypeSupported() 预判格式支持情况。
// 浏览器返回空串不代表一定无法播放、返回 maybe 也不代表一定能播，因此列表只做「可播放 / 可能不支持」
// 两级提示，真正失败时由媒体 error 事件给出明确错误说明。

import type { Program, SupportInfo, SupportLevel, ProgramType } from '../types';
import { typeFromExt, MSE_MIN_BYTES } from '../constants';
import { readChunk } from '../storage/repository';

const AUDIO_MIME_CANDIDATES: Record<string, string[]> = {
  mp3: ['audio/mpeg'],
  wav: ['audio/wav', 'audio/wave', 'audio/x-wav'],
  ogg: ['audio/ogg; codecs="vorbis"', 'audio/ogg; codecs="opus"', 'audio/ogg'],
  flac: ['audio/flac', 'audio/x-flac'],
  m4a: ['audio/mp4; codecs="mp4a.40.2"', 'audio/mp4', 'audio/x-m4a'],
  aac: ['audio/aac', 'audio/mp4; codecs="mp4a.40.2"', 'audio/x-aac'],
};

const VIDEO_MIME_CANDIDATES: Record<string, string[]> = {
  mp4: [
    'video/mp4; codecs="avc1.42E01E, mp4a.40.2"',
    'video/mp4; codecs="avc1.4D401E, mp4a.40.2"',
    'video/mp4; codecs="avc1.42E01E"',
    'video/mp4',
  ],
  webm: [
    'video/webm; codecs="vp8, vorbis"',
    'video/webm; codecs="vp9, opus"',
    'video/webm; codecs="vp8"',
    'video/webm',
  ],
  mov: ['video/quicktime', 'video/mp4; codecs="avc1.42E01E, mp4a.40.2"', 'video/mp4'],
  mkv: ['video/x-matroska', 'video/webm; codecs="vp9, opus"', 'video/webm'],
};

function candidatesFor(type: ProgramType, ext: string): string[] {
  if (type === 'audio') return AUDIO_MIME_CANDIDATES[ext] || ['audio/mpeg'];
  if (type === 'video') return VIDEO_MIME_CANDIDATES[ext] || ['video/mp4'];
  return [];
}

let audioProbe: HTMLAudioElement | null = null;
let videoProbe: HTMLVideoElement | null = null;

function getProbe(type: 'audio' | 'video'): HTMLMediaElement {
  if (type === 'audio') {
    if (!audioProbe) {
      audioProbe = document.createElement('audio');
      audioProbe.preload = 'none';
    }
    return audioProbe;
  }
  if (!videoProbe) {
    videoProbe = document.createElement('video');
    videoProbe.preload = 'none';
  }
  return videoProbe;
}

function safeCanPlay(probe: HTMLMediaElement, mime: string): string {
  try {
    return probe.canPlayType(mime) || '';
  } catch (err) {
    return '';
  }
}

/** MediaSource 是否可用（特性检测） */
export function isMseSupported(): boolean {
  return typeof MediaSource !== 'undefined' && typeof MediaSource.isTypeSupported === 'function';
}

/**
 * 按优先级列出可用于 MediaSource 的 MIME 候选。
 * 同一声明里多写/少写一条轨道都可能让 SourceBuffer 解析失败（例如无音轨却声明了音频编码、
 * 或有音轨却只声明视频编码），因此这里先尝试带音轨的组合，再尝试纯视频；上层逐个尝试，
 * 全部失败后自动降级为完整 Blob 播放。
 */
const MSE_MIME_CANDIDATES: Record<string, string[]> = {
  webm: [
    'video/webm; codecs="vp8, opus"',
    'video/webm; codecs="vp8, vorbis"',
    'video/webm; codecs="vp9, opus"',
    'video/webm; codecs="vp9, vorbis"',
    'video/webm; codecs="vp8"',
    'video/webm; codecs="vp9"',
  ],
  mp4: [
    'video/mp4; codecs="avc1.42E01E, mp4a.40.2"',
    'video/mp4; codecs="avc1.4D401E, mp4a.40.2"',
    'video/mp4; codecs="avc1.64001F, mp4a.40.2"',
    'video/mp4; codecs="avc1.42E01E, mp4a.40.5"',
    'video/mp4; codecs="avc1.42E01E"',
    'video/mp4; codecs="avc1.4D401E"',
    'video/mp4; codecs="avc1.64001F"',
  ],
  mov: [
    'video/mp4; codecs="avc1.42E01E, mp4a.40.2"',
    'video/mp4; codecs="avc1.4D401E, mp4a.40.2"',
    'video/mp4; codecs="avc1.64001F, mp4a.40.2"',
    'video/mp4; codecs="avc1.42E01E"',
    'video/mp4; codecs="avc1.4D401E"',
    'video/mp4; codecs="avc1.64001F"',
  ],
  mkv: [
    'video/webm; codecs="vp8, opus"',
    'video/webm; codecs="vp8, vorbis"',
    'video/webm; codecs="vp9, opus"',
    'video/webm; codecs="vp9, vorbis"',
    'video/webm; codecs="vp8"',
    'video/webm; codecs="vp9"',
  ],
};

/** 检测某视频文件可用的 MediaSource MIME 列表（按优先级；无可用项返回空数组） */
export function getMseMimeCandidates(program: Program): string[] {
  if (program.type !== 'video' || !isMseSupported()) return [];
  const candidates = MSE_MIME_CANDIDATES[program.ext] || MSE_MIME_CANDIDATES.mp4;
  const result: string[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const mime = candidates[i];
    if (result.indexOf(mime) !== -1) continue;
    try {
      if (MediaSource.isTypeSupported(mime)) result.push(mime);
    } catch (err) {
      /* 忽略非法 MIME */
    }
  }
  return result;
}

/** 在字节数组中查找 ASCII 字符串首次出现的位置 */
function indexOfAscii(bytes: Uint8Array, text: string): number {
  const len = text.length;
  if (len === 0 || bytes.length < len) return -1;
  const first = text.charCodeAt(0);
  const last = bytes.length - len;
  for (let i = 0; i <= last; i++) {
    if (bytes[i] !== first) continue;
    let ok = true;
    for (let j = 1; j < len; j++) {
      if (bytes[i + j] !== text.charCodeAt(j)) { ok = false; break; }
    }
    if (ok) return i;
  }
  return -1;
}

function hex2(v: number): string {
  const h = v.toString(16).toUpperCase();
  return h.length < 2 ? '0' + h : h;
}

function filterSupported(candidates: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const mime = candidates[i];
    if (out.indexOf(mime) !== -1) continue;
    try {
      if (MediaSource.isTypeSupported(mime)) out.push(mime);
    } catch (err) { /* 忽略非法 MIME */ }
  }
  return out;
}

/**
 * 读取文件首片并探测实际编码，生成尽量精确的 MediaSource MIME 候选（按优先级排序）。
 *
 * 为什么需要探测：SourceBuffer 对 codecs 声明很严格——声明的轨道多于或少于文件实际轨道、
 * 或 H.264 profile/level 与文件不符，都会导致解析失败。仅凭扩展名猜测会频繁失败回退。
 *   - MP4/MOV：从首个 avcC 盒子读取 profile/compatibility/level，拼出精确的 avc1.XXXXXX；
 *     再用 mp4a 判断是否含 AAC 音轨。若首片里没有 avcC（moov 在文件末尾），说明不是
 *     faststart 文件，无法流式初始化，直接返回空数组走 Blob 回退。
 *   - WebM/MKV：在首个 Tracks 中读取 V_VP8 / V_VP9 与 A_OPUS / A_VORBIS 字符串。
 */
export async function probeMseMimeCandidates(program: Program): Promise<string[]> {
  if (program.type !== 'video' || !isMseSupported() || program.size < MSE_MIN_BYTES) return [];
  let chunk: ArrayBuffer | undefined;
  try {
    chunk = await readChunk(program.id, 0);
  } catch (err) {
    return [];
  }
  if (!chunk) return [];
  const bytes = new Uint8Array(chunk);
  const ext = (program.ext || '').toLowerCase();
  const candidates: string[] = [];

  if (ext === 'webm' || ext === 'mkv') {
    const vp8 = indexOfAscii(bytes, 'V_VP8') !== -1;
    const vp9 = indexOfAscii(bytes, 'V_VP9') !== -1;
    const opus = indexOfAscii(bytes, 'A_OPUS') !== -1;
    const vorbis = indexOfAscii(bytes, 'A_VORBIS') !== -1;
    const video = vp8 ? ['vp8', 'vp9'] : vp9 ? ['vp9', 'vp8'] : [];
    const audios: string[][] = [];
    if (opus && vorbis) audios.push(['opus'], ['vorbis']);
    else if (opus) audios.push(['opus']);
    else if (vorbis) audios.push(['vorbis']);
    else audios.push([]);
    for (let v = 0; v < video.length; v++) {
      for (let a = 0; a < audios.length; a++) {
        const codecs = audios[a].length ? video[v] + ', ' + audios[a][0] : video[v];
        candidates.push('video/webm; codecs="' + codecs + '"');
      }
    }
  } else if (ext === 'mp4' || ext === 'mov') {
    // 在首片中寻找 avcC 盒子（4 字节长度 + 4 字节类型 + 4 字节配置头）
    const avcc = indexOfAscii(bytes, 'avcC');
    if (avcc < 0 || avcc + 8 > bytes.length) return [];
    const codec = 'avc1.' + hex2(bytes[avcc + 5]) + hex2(bytes[avcc + 6]) + hex2(bytes[avcc + 7]);
    const hasAudio = indexOfAscii(bytes, 'mp4a') !== -1 || indexOfAscii(bytes, 'Opus') !== -1;
    const audioCodecs = hasAudio
      ? (indexOfAscii(bytes, 'Opus') !== -1 ? ['opus', 'mp4a.40.2'] : ['mp4a.40.2', 'mp4a.40.5', 'mp4a.67'])
      : [];
    for (let i = 0; i < audioCodecs.length; i++) {
      candidates.push('video/mp4; codecs="' + codec + ', ' + audioCodecs[i] + '"');
    }
    candidates.push('video/mp4; codecs="' + codec + '"');
  } else {
    return [];
  }
  return filterSupported(candidates);
}

/** 检测某视频文件可用的首选 MediaSource MIME；不可用返回 null */
export function getMseMime(program: Program): string | null {
  return getMseMimeCandidates(program)[0] || null;
}

/** 预生成支持信息，供节目列表和播放区展示 */
export function detectSupport(program: Program): SupportInfo {
  if (program.type === 'image' || program.type === 'html' || program.type === 'web') {
    return { level: 'yes', label: '可播放', detail: '', mime: '' };
  }
  const probe = getProbe(program.type === 'audio' ? 'audio' : 'video');
  const candidates = candidatesFor(program.type, program.ext);
  let best = '';
  for (let i = 0; i < candidates.length; i++) {
    const r = safeCanPlay(probe, candidates[i]);
    if (r === 'probably') {
      best = 'probably';
      break;
    }
    if (r === 'maybe') best = 'maybe';
  }
  const level: SupportLevel = best === 'probably' ? 'yes' : best === 'maybe' ? 'maybe' : 'no';
  let detail: string;
  if (level === 'yes') {
    detail = '当前浏览器声明支持该格式/编码，可直接播放。';
  } else if (level === 'maybe') {
    detail = '浏览器只表示“可能支持”，部分编码可能无法解码；若播放失败请转换格式或更换浏览器。';
  } else {
    detail = '当前浏览器未声明支持该格式/编码，播放可能失败。Linux 开源版 Chromium 常缺少 H.264/AAC 解码器；Firefox 依赖系统 ffmpeg/GStreamer。';
  }
  if (program.ext === 'mov' || program.ext === 'mkv') {
    detail += ' MOV/MKV 在桌面浏览器中支持有限，建议转为 MP4(H.264/AAC) 或 WebM。';
  }
  return {
    level,
    label: level === 'yes' ? '可播放' : '可能不支持',
    detail,
    mime: candidates[0] || '',
  };
}

/** 播放失败时面向用户的中文错误说明 */
export function friendlyMediaError(program: Program, code?: number): string {
  const base = `无法播放「${program.name}」。`;
  let reason: string;
  if (code === 4) {
    reason = '当前浏览器不支持该文件的封装格式或编码。';
  } else if (code === 3) {
    reason = '文件解码失败，可能文件已损坏或使用了浏览器不支持的编码。';
  } else if (code === 2) {
    reason = '读取媒体数据时出错，可能是本地缓存不完整，请尝试重新导入。';
  } else {
    reason = '播放失败，当前浏览器可能不支持该格式或编码。';
  }
  let hint = '';
  if (program.type === 'audio' || program.type === 'video') {
    const digital = program.ext === 'mp4' || program.ext === 'm4a' || program.ext === 'aac' || program.ext === 'mov';
    const legacy = program.ext === 'mkv' || program.ext === 'mov' || program.ext === 'flac';
    if (digital) {
      hint = ' Linux 开源版 Chromium 通常缺少 H.264/AAC 解码器，可改用完整版 Chrome/Edge，或在 Firefox 中配合系统 ffmpeg/GStreamer 解码组件。';
    } else if (legacy) {
      hint = ' 建议将该文件转换为 MP4(H.264/AAC) 或 WebM(VP8/VP9 + Opus)，兼容性最好。';
    } else {
      hint = ' 可尝试转换为 MP3 音频或 WebM(VP8/VP9 + Opus) 视频。';
    }
    if (program.type === 'video') {
      hint += ' 也可点击「用 ffmpeg 解析播放」，由内置 ffmpeg 在本机转码为 WebM 后播放。';
    }
  }
  return base + reason + hint;
}

/** 根据扩展名重新判断类型（导入模块复用） */
export function classifyExt(ext: string): ProgramType | null {
  return typeFromExt(ext.toLowerCase());
}
