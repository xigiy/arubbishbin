// “导入”表单分区：单窗口表单中的导入区，负责触发文件夹导入并说明可识别格式与角色音乐命名规则。

import type { AppApi } from '../appTypes';
import type { PanelController } from './panels';
import { E } from './dom';

function infoSection(title: string, lines: string[], extra?: Node): HTMLElement {
  const list = E('ul', { class: 'import-tips' });
  for (let i = 0; i < lines.length; i++) list.appendChild(E('li', { text: lines[i] }));
  const section = E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: title }),
    list
  );
  if (extra) section.appendChild(extra);
  return section;
}

export function renderImportPanel(app: AppApi, body: HTMLElement): PanelController {
  const count = app.getPrograms().length;

  const folderSupported = app.isFolderImportSupported();
  const pickBtn = E('button', {
    id: 'btn-import-pick',
    class: 'btn btn-primary btn-block import-pick-btn' + (folderSupported ? '' : ' hide'),
    type: 'button',
    onClick: () => app.triggerImport('folder'),
  }, count > 0 ? '选择文件夹并追加导入' : '选择文件夹并导入');

  const archiveBtn = E('button', {
    id: 'btn-import-archive',
    class: (folderSupported ? 'btn btn-secondary' : 'btn btn-primary') + ' btn-block import-pick-btn import-archive-btn',
    type: 'button',
    onClick: () => app.triggerImport('archive'),
  }, count > 0 ? '选择压缩包并追加导入（兜底）' : '选择压缩包并导入（.zip / .tar / .tar.gz）');

  const currentHint = count > 0
    ? E('p', {
        class: 'field-hint import-current-hint',
        text: `当前已缓存 ${count} 个条目（含普通节目、角色音乐与屏幕素材）。再次导入会追加新节目，不会覆盖原有内容；如需重新开始，可到「缓存管理」清空全部缓存。`,
      })
    : E('p', {
        class: 'field-hint import-current-hint',
        text: folderSupported
          ? '还没有节目。选择一个装有节目素材的文件夹（或压缩包）开始筹备。'
          : '还没有节目。当前浏览器不支持选择文件夹，请用压缩包导入。',
      });

  const intro = E('section', { class: 'panel-section import-intro-section' },
    E('h3', { class: 'panel-section-title', text: '从文件夹或压缩包导入' }),
    E('p', {
      class: 'panel-section-desc',
      text: '选择整个文件夹（支持子文件夹，中文与带空格的文件名均可），文件按原始相对路径读取，并按 5MB 分片写入浏览器本地缓存。无法选择文件夹时（部分手机浏览器、平板或受限环境），或者手头只有压缩包时，用下方的「选择压缩包导入」作为兜底。',
    }),
    pickBtn,
    archiveBtn,
    !folderSupported ? E('p', { class: 'field-hint', text: '当前浏览器不支持文件夹选择，已切换为压缩包导入。' }) : null,
    E('p', {
      class: 'field-hint',
      text: '压缩包支持 .zip、.tar、.tar.gz、.tgz：会先解压为临时文件，再按与文件夹完全相同的语法识别并写入本地缓存；不支持加密压缩包与嵌套压缩包。',
    }),
    currentHint
  );

  const formats = infoSection('可识别的类型', [
    '音频：mp3 / wav / ogg / flac / m4a / aac',
    '视频：mp4 / webm / mov / mkv / avi / flv / wmv / m4v / mpg / mpeg / ts / 3gp（支持切换「仅播放音轨」；浏览器无法直接播放时自动用内置 ffmpeg.wasm 兜底转码为 WebM / MP3）',
    'HTML 页面：.html / .htm（以 iframe 沙箱嵌入播放；文件名含「暖场屏 / 开场屏 / 结束屏」或 warmup / opening / ending 时会自动填入对应自定义屏幕）',
    '图片：jpg / jpeg / png / gif / webp（也可在流程设置中设为暖场屏 / 开场屏 / 结束屏背景）',
    '网页：.url 快捷方式（默认新窗口打开），也可以在「添加网页」里手动填写网址',
    '不支持的扩展名会在扫描时被忽略，并在导入结束的提示中给出数量',
  ]);

  const roles = infoSection('角色音乐自动识别（文件名前缀或子文件夹名）', [
    '暖场音乐：文件名以 暖场 / warmup / prelude 开头，或放在 暖场音乐/、暖场/ 子文件夹里；多首时默认随机播放，可在流程设置开启按顺序播放与倒计时（倒计时结束暂停音乐）',
    '开场音乐：文件名以 开场 / opening / intro 开头，或放在 开场音乐/、开场/ 子文件夹里（仅在开场屏播放）',
    '过场音乐：文件名以 过场 / interlude / transition / bgm 开头，或放在 过场音乐/、过场/ 子文件夹里',
    '结束音乐：文件名以 结束 / ending / outro / finale 开头，或放在 结束音乐/、结束/ 子文件夹里',
    '多首候选：同一个角色文件夹里放多首（例如 过场音乐/ 下放 a.mp3、b.wav）时，全部作为候选曲目；暖场可按顺序播放，其余角色每次进入对应阶段随机选一首',
    '节目专属过场音乐：把节目放进数字前缀文件夹（如 1-节目一/），在其内建 warmup/、过场/、过场音乐/、interlude/、transition/ 等子文件夹放音乐，或直接放 interlude-xxx.mp3、过场xxx.mp3、暖场xxx.mp3 等带标记前缀的文件；这些曲目不进节目单，只在该节目过场时优先播放，没有专属曲目则回退到全局过场音乐',
    '角色音乐与专属过场音乐不进入节目单逐条显示：节目单上下方的「暖场屏」「开场屏」「结束屏」标记会显示位置与角色音乐摘要，节目行会标出「专属过场 N 首」',
    '角色音乐仍保留在本地缓存中，可在下方「流程设置」中试听、清除或改选，或在「缓存管理」中查看与删除',
    '自动识别时，已配置角色新增的同角色曲目会追加到随机曲目池，不覆盖已选主曲目',
    '阶段顺序：暖场屏（配置了暖场音乐或暖场 HTML 时）→ 开场屏 → 节目 ⇄ 过场 → 结束屏',
  ]);

  const syntax = infoSection('文件夹语法', [
    '数字前缀排序并去掉前缀：1-视频1.mp4、2-歌曲.mp3、3-舞蹈.mp4 会按数字排在同目录最前面，节目中显示为 视频1、歌曲、舞蹈',
    '中场休息：文件名是 中场休息 / 中场 / 幕间休息 / intermission / midway 的节目（如 中场休息.html）会插入节目单中间位置',
    '节目文件夹：以数字前缀命名的文件夹（如 1-节目一/）整体作为一个节目，节目名取去掉前缀的文件夹名；文件夹内的主文件按数字前缀 / 自然顺序排列，可放多个文件组成同一节目',
    '节目文件夹专属过场：节目文件夹内的 warmup/、过场/、过场音乐/、interlude/、transition/、bgm/ 等子文件夹，或直接以 interlude / 过场 / 暖场 / warmup / transition / bgm / bridge / leadin / prelude 等开头的音视频文件，会成为该节目专属的过场音乐候选',
    '角色文件夹：过场音乐/、暖场音乐/、开场音乐/、结束音乐/ 里的音视频会自动归入对应角色；多首时作为候选曲目',
    '角色文件名：开场音乐.mp3、结束音乐.mp3、暖场音乐.mp3、过场音乐.mp3 等前缀同样会被识别',
    '自定义屏幕：暖场屏.html / 开场屏.html / 结束屏.html（或带有 warmup / opening / ending / outro 等名称的 HTML）会在导入时自动设为对应屏幕内容，可在「流程设置」中改选或清除',
    '未编号的文件按文件名的自然顺序排列；以上规则不区分大小写',
  ]);

  const downloadLink = E('a', {
    id: 'link-test-data',
    class: 'btn btn-ghost btn-small import-download-link',
    href: 'stage-player-test-data.zip',
    download: 'stage-player-test-data.zip',
  }, '下载测试数据集 stage-player-test-data.zip');

  const note = E('section', { class: 'panel-section' },
    E('p', { class: 'panel-section-desc', text: '随项目附带一份测试数据集压缩包（含简单 HTML、短视频、音乐、图片、.url 网页快捷方式，以及数字前缀、中场休息、暖场 / 开场 / 过场 / 结束角色文件夹、自定义暖场屏 / 开场屏 / 结束屏 HTML 和节目专属过场示例）。下载后可以直接用「选择压缩包导入」导入，也可以解压后选择其中的「舞台播放器测试素材」文件夹导入。' }),
    E('div', { class: 'import-download-row' }, downloadLink),
    E('p', { class: 'panel-section-desc panel-section-desc-small' },
      '导入过程中会显示进度悬浮窗，可随时取消；取消或出错时本次已写入的分片与节目会全部回滚。压缩包作为兜底：解压过程中取消不会写入任何内容。'
    )
  );

  body.appendChild(E('div', { class: 'import-panel' }, intro, formats, roles, syntax, note));
  return {};
}
