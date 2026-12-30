// 文件夹语法：文件名数字前缀排序、展示名去前缀、『(n)』跳过前置过场、中场休息居中。
// 规则尽量保持直观：
//   - `1-视频1.mp4` / `2_歌曲.mp3` / `3、舞蹈.mp4`：去掉「数字 + 分隔符」前缀，并按数字排在前面；
//   - `(n)节目二.mp4`（也接受全角括号 `（n）`、大写 `N`）：表示进入此节目前不需要过场屏；
//   - `中场休息.html`（或 中场 / 幕间休息 / intermission / midway / midbreak）：插入节目单中间位置。

export interface FileNameSyntax {
  /** 去掉扩展名、数字前缀、`(n)` 标记并去掉首尾空白后的展示用文件名 */
  displayBase: string;
  /** 数字前缀的数值；无前缀为 null */
  sortNumber: number | null;
  /** 是否为「中场休息」类节目，导入时放在节目单中间 */
  isMidBreak: boolean;
  /** 是否带 `(n)` 标记：进入该节目前跳过过场屏 */
  noInterlude: boolean;
}

/** 数字前缀：1- / 1_ / 1. / 1、 / 1) / 1） / 1 + 空格，后接实际名称 */
const NUMERIC_PREFIX_RE = /^\s*(\d{1,4})\s*[-_.、．)）]\s*(.+)$/;
const NUMERIC_PREFIX_SPACE_RE = /^\s*(\d{1,4})\s+(.+)$/;

/** 前置过场跳过标记：`(n)` / `（n）` / `(N)`，可带前后空白，可出现在数字前缀前或后 */
const NO_INTERLUDE_MARK_RE = /^[\s\u3000]*[（(][\s\u3000]*[nN][\s\u3000]*[)）][\s\u3000]*/;

/** 中场休息名称：严格匹配，避免把「中场舞蹈.mp4」误判为休息环节 */
const MID_BREAK_RE = /^(?:(?:中场休息|幕间休息|中场|幕间)(?:$|[\s\-_0-9].*)|(?:intermission|midway|midbreak)(?:\s*\d+)?)$/i;

/**
 * 解析不含扩展名的文件名。
 * 例：`1-视频1` → { displayBase: '视频1', sortNumber: 1, isMidBreak: false, noInterlude: false }
 *     `(n)节目二` → { displayBase: '节目二', sortNumber: null, isMidBreak: false, noInterlude: true }
 *     `2-(n)节目二` → { displayBase: '节目二', sortNumber: 2, isMidBreak: false, noInterlude: true }
 *     `中场休息` → { displayBase: '中场休息', sortNumber: null, isMidBreak: true, noInterlude: false }
 */
export function parseFileNameSyntax(baseNoExt: string): FileNameSyntax {
  const raw = typeof baseNoExt === 'string' ? baseNoExt.trim() : '';
  let working = raw;
  let noInterlude = false;
  // 先剥离文件名最前面的 (n) 标记（支持重复书写）
  for (;;) {
    const mark = NO_INTERLUDE_MARK_RE.exec(working);
    if (!mark) break;
    noInterlude = true;
    working = working.slice(mark[0].length);
  }
  let displayBase = working;
  let sortNumber: number | null = null;
  const m = NUMERIC_PREFIX_RE.exec(working) || NUMERIC_PREFIX_SPACE_RE.exec(working);
  if (m) {
    let rest = (m[2] || '').trim();
    // 也支持数字前缀后再写 (n)：如 `2-(n)节目二`
    for (;;) {
      const mark = NO_INTERLUDE_MARK_RE.exec(rest);
      if (!mark) break;
      noInterlude = true;
      rest = rest.slice(mark[0].length).trim();
    }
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
    noInterlude,
  };
}
