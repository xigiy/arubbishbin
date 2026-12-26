// 文件夹语法：文件名数字前缀排序、展示名去前缀、中场休息居中。
// 规则尽量保持直观：
//   - `1-视频1.mp4` / `2_歌曲.mp3` / `3、舞蹈.mp4`：去掉「数字 + 分隔符」前缀，并按数字排在前面；
//   - `中场休息.html`（或 中场 / 幕间休息 / intermission / midway / midbreak）：插入节目单中间位置。

export interface FileNameSyntax {
  /** 去掉扩展名、数字前缀并去掉首尾空白后的展示用文件名 */
  displayBase: string;
  /** 数字前缀的数值；无前缀为 null */
  sortNumber: number | null;
  /** 是否为「中场休息」类节目，导入时放在节目单中间 */
  isMidBreak: boolean;
}

/** 数字前缀：1- / 1_ / 1. / 1、 / 1) / 1） / 1 + 空格，后接实际名称 */
const NUMERIC_PREFIX_RE = /^\s*(\d{1,4})\s*[-_.、．)）]\s*(.+)$/;
const NUMERIC_PREFIX_SPACE_RE = /^\s*(\d{1,4})\s+(.+)$/;

/** 中场休息名称：严格匹配，避免把「中场舞蹈.mp4」误判为休息环节 */
const MID_BREAK_RE = /^(?:(?:中场休息|幕间休息|中场|幕间)(?:$|[\s\-_0-9].*)|(?:intermission|midway|midbreak)(?:\s*\d+)?)$/i;

/**
 * 解析不含扩展名的文件名。
 * 例：`1-视频1` → { displayBase: '视频1', sortNumber: 1, isMidBreak: false }
 *     `中场休息` → { displayBase: '中场休息', sortNumber: null, isMidBreak: true }
 */
export function parseFileNameSyntax(baseNoExt: string): FileNameSyntax {
  const raw = typeof baseNoExt === 'string' ? baseNoExt.trim() : '';
  let displayBase = raw;
  let sortNumber: number | null = null;
  const m = NUMERIC_PREFIX_RE.exec(raw) || NUMERIC_PREFIX_SPACE_RE.exec(raw);
  if (m) {
    const rest = (m[2] || '').trim();
    if (rest) {
      sortNumber = Number(m[1]);
      displayBase = rest;
    }
  }
  if (!displayBase) displayBase = raw;
  return {
    displayBase,
    sortNumber,
    isMidBreak: MID_BREAK_RE.test(displayBase),
  };
}
