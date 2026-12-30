// 「流程设置」面板：开场屏、结束屏、角色音乐（试听/清除/循环/音量）与自动连播。

import type { AppApi } from '../appTypes';
import { ROLE_AUTO_HINT, ROLE_CONFIG_KEY, ROLE_LABEL, ROLE_ORDER, TYPE_LABEL } from '../constants';
import type { Program, RoleName } from '../types';
import { field, E } from './dom';
import type { PanelController } from './panels';

function mediaOptions(programs: Program[]): HTMLOptionElement[] {
  return programs.map((p) => E('option', { value: p.id }, `${p.name}（${TYPE_LABEL[p.type]} · ${p.group}）`) as HTMLOptionElement);
}

// “流程设置”表单分区：嵌在单个控制台窗口里。
export function renderFlowPanel(app: AppApi, body: HTMLElement): PanelController {
  const programs = app.getOrderedPrograms();
  const images = programs.filter((p) => p.type === 'image');
  const htmls = programs.filter((p) => p.type === 'html');
  const media = programs.filter((p) => p.type === 'audio' || p.type === 'video');
  const cfg = app.getConfig();

  body.appendChild(E('div', { class: 'panel-intro' },
    E('p', { class: 'panel-intro-text', text: '暖场屏、开场屏、结束屏、角色音乐与播放流程从这里统一安排。修改会立即保存到本机缓存，刷新或重开浏览器后仍然保留。' })
  ));

  const htmlOptions = (current: string | null): HTMLSelectElement => {
    const sel = E('select', { class: 'select-input' }) as HTMLSelectElement;
    sel.appendChild(E('option', { value: '' }, htmls.length ? '— 不使用（展示默认标题与背景） —' : '— 暂无可用 HTML —'));
    htmls.forEach((p) => sel.appendChild(E('option', { value: p.id }, `${p.name}（${p.group}）`)));
    sel.value = current && htmls.some((p) => p.id === current) ? current : '';
    return sel;
  };

  // ------------------------------------------------------------ 暖场屏
  const warmupTitleInput = E('input', {
    class: 'text-input', type: 'text', id: 'flow-warmup-title', value: cfg.warmupTitle,
    maxlength: 40, autocomplete: 'off',
    placeholder: '例如：暖场候场',
    onInput: (ev: Event) => app.updateConfig({ warmupTitle: (ev.target as HTMLInputElement).value }),
  }) as HTMLInputElement;
  const warmupSubtitleInput = E('input', {
    class: 'text-input', type: 'text', id: 'flow-warmup-subtitle', value: cfg.warmupSubtitle,
    maxlength: 60, autocomplete: 'off',
    placeholder: '例如：请稍候，晚会即将开始',
    onInput: (ev: Event) => app.updateConfig({ warmupSubtitle: (ev.target as HTMLInputElement).value }),
  }) as HTMLInputElement;
  const warmupColorValue = E('span', { class: 'color-value', text: cfg.warmupBgColor.toUpperCase() });
  const warmupColorInput = E('input', {
    class: 'color-input', type: 'color', id: 'flow-warmup-color', value: cfg.warmupBgColor,
    'aria-label': '暖场屏背景颜色',
    onInput: (ev: Event) => {
      const v = (ev.target as HTMLInputElement).value;
      warmupColorValue.textContent = v.toUpperCase();
      app.updateConfig({ warmupBgColor: v });
    },
  }) as HTMLInputElement;
  const warmupImageSelect = E('select', {
    class: 'select-input', id: 'flow-warmup-image',
    onChange: (ev: Event) => app.updateConfig({ warmupBgImageId: (ev.target as HTMLSelectElement).value || null }),
  }) as HTMLSelectElement;
  warmupImageSelect.appendChild(E('option', { value: '' }, images.length ? '— 不使用图片（纯色） —' : '— 暂无图片节目，先用纯色 —'));
  mediaOptions(images).forEach((opt) => warmupImageSelect.appendChild(opt));
  warmupImageSelect.value = cfg.warmupBgImageId && images.some((p) => p.id === cfg.warmupBgImageId) ? cfg.warmupBgImageId : '';

  const warmupHtmlSelect = htmlOptions(cfg.warmupHtmlId);
  warmupHtmlSelect.id = 'flow-warmup-html';
  warmupHtmlSelect.addEventListener('change', () => app.updateConfig({ warmupHtmlId: warmupHtmlSelect.value || null }));

  const warmupSeqCheckbox = E('input', {
    type: 'checkbox',
    id: 'flow-warmup-sequential',
    checked: cfg.warmupSequential,
    onChange: (ev: Event) => app.updateConfig({ warmupSequential: (ev.target as HTMLInputElement).checked }),
  }) as HTMLInputElement;
  const warmupCountdownInput = E('input', {
    class: 'text-input', type: 'number', id: 'flow-warmup-countdown', value: String(cfg.warmupCountdownSec),
    min: '0', max: '86400', step: '1', inputmode: 'numeric', autocomplete: 'off',
    onChange: (ev: Event) => {
      const raw = Number((ev.target as HTMLInputElement).value);
      const sec = isFinite(raw) ? Math.min(86400, Math.max(0, Math.round(raw))) : 0;
      (ev.target as HTMLInputElement).value = String(sec);
      app.updateConfig({ warmupCountdownSec: sec });
      app.toast(sec > 0 ? `暖场倒计时已设为 ${sec} 秒` : '已关闭暖场倒计时', 'info');
    },
  }) as HTMLInputElement;

  const warmupSection = E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '暖场屏' }),
    E('p', { class: 'panel-section-desc', text: '位于开场屏之前：配置了暖场音乐或暖场 HTML 时，打开页面会先进入暖场屏，显示暖场标题、副标题、倒计时与「进入开场屏」按钮，同时播放暖场音乐；两者都未配置时直接进入开场屏。' }),
    field('暖场标题', warmupTitleInput, { controlId: 'flow-warmup-title' }),
    field('暖场副标题', warmupSubtitleInput, { controlId: 'flow-warmup-subtitle' }),
    E('div', { class: 'field-grid' },
      field('背景颜色', E('div', { class: 'color-control' }, warmupColorInput, warmupColorValue), { controlId: 'flow-warmup-color' }),
      field('背景图片（铺满屏幕）', warmupImageSelect, { controlId: 'flow-warmup-image' })
    ),
    field('高级：使用 HTML 作为暖场屏内容', warmupHtmlSelect, {
      controlId: 'flow-warmup-html',
      hint: '选择后全屏 iframe 展示该 HTML，默认标题/副标题/背景暂时隐藏，仅保留倒计时、「进入开场屏」按钮、提示与音量控件。文件名含「暖场屏 / warmup」的 HTML 会在导入时自动填入，可在此改选或清除。',
    }),
    E('label', { class: 'check-row', for: 'flow-warmup-sequential' },
      warmupSeqCheckbox,
      E('span', { text: '暖场多首音乐按顺序播放（关闭则每次进入随机选一首）' })
    ),
    field('暖场倒计时（秒，0 = 不启用）', warmupCountdownInput, {
      controlId: 'flow-warmup-countdown',
      hint: '倒计时结束后自动暂停暖场音乐（保留播放进度），暖场屏会出现「继续播放暖场音乐」按钮，也可直接点「进入开场屏」。修改秒数会在暖场屏中重新开始倒计时。',
    })
  );
  body.appendChild(warmupSection);

  // ------------------------------------------------------------ 开场屏
  const openingTitleInput = E('input', {
    class: 'text-input', type: 'text', id: 'flow-opening-title', value: cfg.openingTitle,
    maxlength: 40, autocomplete: 'off',
    placeholder: '例如：2026 新年联欢会',
    onInput: (ev: Event) => app.updateConfig({ openingTitle: (ev.target as HTMLInputElement).value }),
  }) as HTMLInputElement;
  const openingSubtitleInput = E('input', {
    class: 'text-input', type: 'text', id: 'flow-opening-subtitle', value: cfg.openingSubtitle,
    maxlength: 60, autocomplete: 'off',
    placeholder: '例如：欢迎各位',
    onInput: (ev: Event) => app.updateConfig({ openingSubtitle: (ev.target as HTMLInputElement).value }),
  }) as HTMLInputElement;
  const openingColorInput = E('input', {
    class: 'color-input', type: 'color', id: 'flow-opening-color', value: cfg.openingBgColor,
    'aria-label': '开场屏背景颜色',
    onInput: (ev: Event) => {
      const v = (ev.target as HTMLInputElement).value;
      openingColorValue.textContent = v.toUpperCase();
      app.updateConfig({ openingBgColor: v });
    },
  }) as HTMLInputElement;
  const openingColorValue = E('span', { class: 'color-value', text: cfg.openingBgColor.toUpperCase() });
  const openingImageSelect = E('select', {
    class: 'select-input', id: 'flow-opening-image',
    onChange: (ev: Event) => app.updateConfig({ openingBgImageId: (ev.target as HTMLSelectElement).value || null }),
  }) as HTMLSelectElement;
  openingImageSelect.appendChild(E('option', { value: '' }, images.length ? '— 不使用图片（纯色） —' : '— 暂无图片节目，先用纯色 —'));
  mediaOptions(images).forEach((opt) => openingImageSelect.appendChild(opt));
  openingImageSelect.value = cfg.openingBgImageId && images.some((p) => p.id === cfg.openingBgImageId) ? cfg.openingBgImageId : '';

  const openingHtmlSelect = E('select', {
    class: 'select-input', id: 'flow-opening-html',
    onChange: (ev: Event) => app.updateConfig({ openingHtmlId: (ev.target as HTMLSelectElement).value || null }),
  }) as HTMLSelectElement;
  openingHtmlSelect.appendChild(E('option', { value: '' }, htmls.length ? '— 不使用（展示默认标题与背景） —' : '— 暂无可用 HTML —'));
  htmls.forEach((p) => openingHtmlSelect.appendChild(E('option', { value: p.id }, `${p.name}（${p.group}）`)));
  openingHtmlSelect.value = cfg.openingHtmlId && htmls.some((p) => p.id === cfg.openingHtmlId) ? cfg.openingHtmlId : '';

  const openingSection = E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '开场屏' }),
    E('p', { class: 'panel-section-desc', text: '位于暖场屏之后（未启用暖场屏时第一步）：中央显示主标题、副标题与「开始晚会」按钮，并循环播放开场音乐；未配置开场音乐时静音等待。开场屏与暖场屏都视作节目 0（不占节目序号）：按「上一个」/ < 可回暖场屏，从节目 1 或过场第一个节目按「上一个」/ < 可回到开场屏。' }),
    field('主标题（过场屏未单独设置标题时沿用）', openingTitleInput, { controlId: 'flow-opening-title' }),
    field('副标题', openingSubtitleInput, { controlId: 'flow-opening-subtitle' }),
    E('div', { class: 'field-grid' },
      field('背景颜色', E('div', { class: 'color-control' }, openingColorInput, openingColorValue), { controlId: 'flow-opening-color' }),
      field('背景图片（铺满屏幕）', openingImageSelect, { controlId: 'flow-opening-image' })
    ),
    field('高级：使用 HTML 作为开场屏内容', openingHtmlSelect, {
      controlId: 'flow-opening-html',
      hint: '选择后全屏 iframe 展示该 HTML，默认标题/副标题/背景暂时隐藏，仅保留「开始晚会」按钮与音量控件。文件名含「开场屏 / opening」的 HTML 会在导入时自动填入，可在此改选或清除。HTML 内的动画由该文件自行负责（在沙箱 iframe 中运行）。',
    })
  );
  body.appendChild(openingSection);

  // ------------------------------------------------------------ 过场屏
  const interludeTitleInput = E('input', {
    class: 'text-input', type: 'text', id: 'flow-interlude-title', value: cfg.interludeTitle,
    maxlength: 40, autocomplete: 'off',
    placeholder: '留空沿用开场屏主标题；支持 %节目名% 等占位符',
    onInput: (ev: Event) => app.updateConfig({ interludeTitle: (ev.target as HTMLInputElement).value }),
  }) as HTMLInputElement;
  const interludeSubtitleInput = E('input', {
    class: 'text-input', type: 'text', id: 'flow-interlude-subtitle', value: cfg.interludeSubtitle,
    maxlength: 60, autocomplete: 'off',
    placeholder: '例如：下一个节目即将开始',
    onInput: (ev: Event) => app.updateConfig({ interludeSubtitle: (ev.target as HTMLInputElement).value }),
  }) as HTMLInputElement;
  const interludeColorValue = E('span', { class: 'color-value', text: cfg.interludeBgColor.toUpperCase() });
  const interludeColorInput = E('input', {
    class: 'color-input', type: 'color', id: 'flow-interlude-color', value: cfg.interludeBgColor,
    'aria-label': '过场屏背景颜色',
    onInput: (ev: Event) => {
      const v = (ev.target as HTMLInputElement).value;
      interludeColorValue.textContent = v.toUpperCase();
      app.updateConfig({ interludeBgColor: v });
    },
  }) as HTMLInputElement;
  const interludeImageSelect = E('select', {
    class: 'select-input', id: 'flow-interlude-image',
    onChange: (ev: Event) => app.updateConfig({ interludeBgImageId: (ev.target as HTMLSelectElement).value || null }),
  }) as HTMLSelectElement;
  interludeImageSelect.appendChild(E('option', { value: '' }, images.length ? '— 不使用图片（纯色） —' : '— 暂无图片节目，先用纯色 —'));
  mediaOptions(images).forEach((opt) => interludeImageSelect.appendChild(opt));
  interludeImageSelect.value = cfg.interludeBgImageId && images.some((p) => p.id === cfg.interludeBgImageId) ? cfg.interludeBgImageId : '';

  const interludeHtmlSelect = htmlOptions(cfg.interludeHtmlId);
  interludeHtmlSelect.id = 'flow-interlude-html';
  interludeHtmlSelect.addEventListener('change', () => app.updateConfig({ interludeHtmlId: interludeHtmlSelect.value || null }));

  const interludeSection = E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '过场屏' }),
    E('p', { class: 'panel-section-desc', text: '节目之间（及点击开始晚会后）显示的过场画面。播放过场音乐，标题 / 副标题支持 %节目名%、%下一节目名% 等占位符（过场屏中的 %节目名% 表示当前位置 / 即将播放的节目）；按「下一个」开始播放当前位置节目，当前位置在第一个节目时按「上一个」返回开场屏（节目 0）。' }),
    field('过场主标题（留空沿用开场屏主标题）', interludeTitleInput, { controlId: 'flow-interlude-title' }),
    field('过场副标题', interludeSubtitleInput, { controlId: 'flow-interlude-subtitle' }),
    E('div', { class: 'field-grid' },
      field('背景颜色', E('div', { class: 'color-control' }, interludeColorInput, interludeColorValue), { controlId: 'flow-interlude-color' }),
      field('背景图片（铺满屏幕）', interludeImageSelect, { controlId: 'flow-interlude-image' })
    ),
    field('高级：使用 HTML 作为过场屏内容', interludeHtmlSelect, {
      controlId: 'flow-interlude-html',
      hint: '选择后全屏 iframe 展示该 HTML，默认标题/副标题/背景与装饰边框暂时隐藏（始终保留顶部结束晚会按钮与控制台）。文件名含「过场屏 / interlude」的 HTML 会在导入时自动填入，可在此改选或清除。',
    })
  );
  body.appendChild(interludeSection);

  // ------------------------------------------------------------ 结束屏
  const endingTitleInput = E('input', {
    class: 'text-input', type: 'text', id: 'flow-ending-title', value: cfg.endingTitle,
    maxlength: 40, autocomplete: 'off',
    placeholder: '例如：感谢观看',
    onInput: (ev: Event) => app.updateConfig({ endingTitle: (ev.target as HTMLInputElement).value }),
  }) as HTMLInputElement;
  const endingSubtitleInput = E('input', {
    class: 'text-input', type: 'text', id: 'flow-ending-subtitle', value: cfg.endingSubtitle,
    maxlength: 60, autocomplete: 'off',
    placeholder: '例如：我们来年再会',
    onInput: (ev: Event) => app.updateConfig({ endingSubtitle: (ev.target as HTMLInputElement).value }),
  }) as HTMLInputElement;
  const endingColorValue = E('span', { class: 'color-value', text: cfg.endingBgColor.toUpperCase() });
  const endingColorInput = E('input', {
    class: 'color-input', type: 'color', id: 'flow-ending-color', value: cfg.endingBgColor,
    'aria-label': '结束屏背景颜色',
    onInput: (ev: Event) => {
      const v = (ev.target as HTMLInputElement).value;
      endingColorValue.textContent = v.toUpperCase();
      app.updateConfig({ endingBgColor: v });
    },
  }) as HTMLInputElement;
  const endingImageSelect = E('select', {
    class: 'select-input', id: 'flow-ending-image',
    onChange: (ev: Event) => app.updateConfig({ endingBgImageId: (ev.target as HTMLSelectElement).value || null }),
  }) as HTMLSelectElement;
  endingImageSelect.appendChild(E('option', { value: '' }, images.length ? '— 不使用图片（纯色） —' : '— 暂无图片节目，先用纯色 —'));
  mediaOptions(images).forEach((opt) => endingImageSelect.appendChild(opt));
  endingImageSelect.value = cfg.endingBgImageId && images.some((p) => p.id === cfg.endingBgImageId) ? cfg.endingBgImageId : '';

  const endingHtmlSelect = htmlOptions(cfg.endingHtmlId);
  endingHtmlSelect.id = 'flow-ending-html';
  endingHtmlSelect.addEventListener('change', () => app.updateConfig({ endingHtmlId: endingHtmlSelect.value || null }));

  const endingSection = E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '结束屏' }),
    E('p', { class: 'panel-section-desc', text: '点击「结束晚会」并确认后全屏显示：大号结束标题、副标题与背景，同时循环播放结束音乐。' }),
    field('结束标题', endingTitleInput, { controlId: 'flow-ending-title' }),
    field('结束副标题', endingSubtitleInput, { controlId: 'flow-ending-subtitle' }),
    E('div', { class: 'field-grid' },
      field('背景颜色', E('div', { class: 'color-control' }, endingColorInput, endingColorValue), { controlId: 'flow-ending-color' }),
      field('背景图片（铺满屏幕）', endingImageSelect, { controlId: 'flow-ending-image' })
    ),
    field('高级：使用 HTML 作为结束屏内容', endingHtmlSelect, {
      controlId: 'flow-ending-html',
      hint: '选择后全屏 iframe 展示该 HTML，默认标题/副标题/背景暂时隐藏，仅保留底部「返回节目」「关闭晚会」按钮。文件名含「结束屏 / ending / outro」的 HTML 会在导入时自动填入，可在此改选或清除。',
    })
  );
  body.appendChild(endingSection);

  // ------------------------------------------------------------ 角色音乐
  const roleSection = E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '角色音乐' }),
    E('p', { class: 'panel-section-desc', text: '暖场、开场、过场、结束各可配置一到多首。可从已导入的音频或视频（取音轨）中选择，并单独设置循环与音量。导入文件夹或压缩包时也会按命名规则自动填入未配置的角色；有多首候选时，默认每次进入该阶段随机播放其中一首（暖场可在上方开启「按顺序播放」）。' }),
    E('p', { class: 'panel-section-desc check-row-desc', text: '阶段顺序：暖场屏（节目 0）→ 开场屏（节目 0）→ 节目 1、2…（节目之间为过场）→ 结束屏；暖场屏与开场屏不占用节目序号。暖场屏只播暖场音乐并执行暖场倒计时；点击「进入开场屏」后暖场淡出，开场屏只播开场音乐；点击「开始晚会」进入第一个节目前的过场。简化条 / 概览的 ◁ ▷ 与键盘 < / >（或 , / .）可在暖场屏、开场屏与节目之间往返。' })
  );

  const previewButtons: Partial<Record<RoleName, HTMLButtonElement>> = {};
  const roleSelects: Partial<Record<RoleName, HTMLSelectElement>> = {};
  const roleHasTrack: Partial<Record<RoleName, boolean>> = {};

  const refreshPreviewButtons = (): void => {
    for (let i = 0; i < ROLE_ORDER.length; i++) {
      const role = ROLE_ORDER[i];
      const btn = previewButtons[role];
      if (!btn) continue;
      const active = app.getPreviewRole() === role;
      btn.textContent = active ? '停止试听' : '试听';
      if (active) btn.classList.add('is-active');
      else btn.classList.remove('is-active');
      btn.disabled = !active && !roleHasTrack[role];
    }
  };

  for (let i = 0; i < ROLE_ORDER.length; i++) {
    const role = ROLE_ORDER[i];
    const key = ROLE_CONFIG_KEY[role];
    const track = cfg[key];
    const candidateIds = track.programIds.filter((id) => media.some((p) => p.id === id));
    const candidateNames = candidateIds.map((id) => {
      const p = media.find((x) => x.id === id);
      return p ? p.name : id;
    });
    const isPool = candidateIds.length > 1;
    roleHasTrack[role] = candidateIds.length > 0;

    const select = E('select', {
      class: 'select-input',
      id: 'flow-role-' + role,
      'aria-label': ROLE_LABEL[role] + '曲目',
    }) as HTMLSelectElement;
    if (isPool) {
      const seq = role === 'warmup' && cfg.warmupSequential;
      select.appendChild(E('option', { value: '__pool__' }, `${seq ? '按顺序播放' : '随机播放'}（${candidateIds.length} 首）：${candidateNames.join(' / ')}`));
    }
    select.appendChild(E('option', { value: '' }, media.length ? '— 未选择 —' : '— 暂无音频/视频节目 —'));
    media.forEach((p) => select.appendChild(E('option', { value: p.id }, `${p.name}（${TYPE_LABEL[p.type]} · ${p.group}）`)));
    select.value = isPool ? '__pool__' : (track.programId && media.some((p) => p.id === track.programId) ? track.programId : '');
    roleSelects[role] = select;

    const previewBtn = E('button', {
      class: 'btn btn-ghost btn-small',
      type: 'button',
      disabled: !roleHasTrack[role],
      onClick: () => {
        app.togglePreview(role);
        refreshPreviewButtons();
      },
    }, '试听') as HTMLButtonElement;
    previewButtons[role] = previewBtn;

    const clearBtn = E('button', {
      class: 'btn btn-ghost btn-small',
      type: 'button',
      onClick: () => {
        if (roleHasTrack[role]) {
          select.value = '';
          app.updateRole(role, { programId: null, programIds: [] });
          app.toast(`已清除${ROLE_LABEL[role]}`, 'info');
        }
        refreshPreviewButtons();
      },
    }, '清除') as HTMLButtonElement;

    select.addEventListener('change', () => {
      // 选中「随机播放」池时保持现状（候选列表不变）
      if (select.value === '__pool__') return;
      app.updateRole(role, { programId: select.value || null });
      refreshPreviewButtons();
    });

    const loopCheckbox = E('input', {
      type: 'checkbox',
      id: 'flow-role-loop-' + role,
      checked: track.loop,
      onChange: (ev: Event) => app.updateRole(role, { loop: (ev.target as HTMLInputElement).checked }),
    }) as HTMLInputElement;
    const loopLabel = E('label', { class: 'check-row', for: 'flow-role-loop-' + role },
      loopCheckbox,
      E('span', { text: '循环播放' })
    );

    const volOut = E('output', { class: 'vol-value', text: `${track.volume}%` });
    const volInput = E('input', {
      type: 'range',
      class: 'range-input',
      min: '0',
      max: '100',
      step: '1',
      value: String(track.volume),
      'aria-label': ROLE_LABEL[role] + '音量',
      onInput: (ev: Event) => {
        const v = Number((ev.target as HTMLInputElement).value);
        volOut.textContent = `${v}%`;
        app.updateRole(role, { volume: v });
      },
    }) as HTMLInputElement;
    const volumeRow = E('div', { class: 'role-volume' },
      E('span', { class: 'tool-label', text: '音量' }),
      volInput,
      volOut
    );

    const card = E('div', { class: 'role-card' + (role === 'interlude' ? ' role-card-interlude' : '') },
      E('div', { class: 'role-card-head' },
        E('div', { class: 'role-card-title', text: ROLE_LABEL[role] }),
        E('div', { class: 'role-card-hint', text: '自动识别：' + ROLE_AUTO_HINT[role] })
      ),
      E('div', { class: 'role-track-row' }, select, previewBtn, clearBtn)
    );
    if (isPool) {
      const seq = role === 'warmup' && cfg.warmupSequential;
      card.appendChild(
        E('div', { class: 'role-pool-hint', text: seq
          ? `顺序曲目池：${candidateNames.join(' → ')}（按此顺序依次播放；未开启循环时播完最后一首会停住等待进入开场屏）`
          : `随机曲目池：${candidateNames.join('、')}（每次进入该阶段随机播放其中一首）` })
      );
    }
    card.appendChild(E('div', { class: 'role-options-row' }, loopLabel, volumeRow));

    if (role === 'interlude') {
      const enabledCheckbox = E('input', {
        type: 'checkbox',
        id: 'flow-interlude-enabled',
        checked: cfg.interludeEnabled,
        onChange: (ev: Event) => app.updateConfig({ interludeEnabled: (ev.target as HTMLInputElement).checked }),
      }) as HTMLInputElement;
      card.appendChild(
        E('label', { class: 'check-row role-enable-row', for: 'flow-interlude-enabled' },
          enabledCheckbox,
          E('span', { text: '启用过场音乐（总开关；关闭后过场状态静音）' })
        )
      );
      card.appendChild(
        E('div', { class: 'role-card-hint', text: '过场状态默认以 30% 音量循环播放；下一个节目开始播放时立即淡出停止，节目结束后自动恢复。有多首候选时每次过场随机选一首。若某个节目文件夹内带有专属过场标记（如 节目文件夹/warmup/ 下的音乐，或 interlude-xxx.mp3、过场xxx.mp3 等），该节目过场时优先播放它的专属曲目；没有专属曲目时回退到这里的全局过场。' })
      );
    } else if (role === 'warmup') {
      card.appendChild(
        E('div', { class: 'role-card-hint', text: '暖场屏等待时播放暖场音乐（默认音量 70%）。多首时可在上方开启「按顺序播放」；设置倒计时后，倒计时归零会暂停暖场音乐，可点击暖场屏上的「继续播放暖场音乐」恢复。点击「进入开场屏」后暖场淡出停止。' })
      );
    } else if (role === 'opening') {
      card.appendChild(
        E('div', { class: 'role-card-hint', text: '开场屏只循环播放开场音乐；点击「开始晚会」后淡出并进入过场。未配置开场音乐时开场屏静音等待（不阻断流程）。' })
      );
    }
    roleSection.appendChild(card);
  }
  body.appendChild(roleSection);

  // ------------------------------------------------------------ 播放流程
  const autoplayCheckbox = E('input', {
    type: 'checkbox',
    id: 'flow-autoplay-next',
    checked: cfg.autoplayNext,
    onChange: (ev: Event) => app.updateConfig({ autoplayNext: (ev.target as HTMLInputElement).checked }),
  }) as HTMLInputElement;
  const autoplayEnterCheckbox = E('input', {
    type: 'checkbox',
    id: 'flow-autoplay-on-enter',
    checked: cfg.autoplayOnEnter,
    onChange: (ev: Event) => app.updateConfig({ autoplayOnEnter: (ev.target as HTMLInputElement).checked }),
  }) as HTMLInputElement;
  const gridCheckbox = E('input', {
    type: 'checkbox',
    id: 'flow-grid-anim',
    checked: cfg.gridAnim,
    onChange: (ev: Event) => app.updateConfig({ gridAnim: (ev.target as HTMLInputElement).checked }),
  }) as HTMLInputElement;
  const flowSection = E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '播放流程' }),
    E('label', { class: 'check-row', for: 'flow-autoplay-next' },
      autoplayCheckbox,
      E('span', { class: 'check-row-title', text: '自动连播：节目播放结束后自动播放下一个节目' })
    ),
    E('p', { class: 'panel-section-desc check-row-desc', text: '关闭时（默认），音频 / 视频播放结束后进度回到 00:00 并暂停在当前节目，等待人工操作。开启后，节目结束直接接续并播放列表中的下一个可播放节目（自动接续的下一节目会直接开始播放，不受下方「进入节目自动播放」限制；遇到仅跳转新窗口的网页节目会自动跳过），最后一个节目播完后同样回到 00:00 暂停。' }),
    E('label', { class: 'check-row', for: 'flow-autoplay-on-enter' },
      autoplayEnterCheckbox,
      E('span', { class: 'check-row-title', text: '进入节目自动播放：进入节目后立即开始播放' })
    ),
    E('p', { class: 'panel-section-desc check-row-desc', text: '关闭时（默认），通过过场、节目单点击或 (n) 直通进入音频 / 视频节目后，停在 00:00 暂停状态，点击播放键（或按空格）后才开始播放。开启后，进入节目立即自动播放。页面刷新恢复正在播放的节目时仍按原进度尝试续播。' }),
    E('label', { class: 'check-row', for: 'flow-grid-anim' },
      gridCheckbox,
      E('span', { class: 'check-row-title', text: '网格动画：各舞台屏幕叠加向左下方无限平移的细线网格' })
    ),
    E('p', { class: 'panel-section-desc check-row-desc', text: '网格动画为纯 CSS 位移，对低配设备友好；关闭后所有舞台屏幕不再显示网格。系统开启「减少动态效果」时网格自动静止。' })
  );
  body.appendChild(flowSection);

  refreshPreviewButtons();

  return {
    setPreviewRole: () => refreshPreviewButtons(),
  };
}
