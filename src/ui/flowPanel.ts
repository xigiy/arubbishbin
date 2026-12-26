// 「流程设置」面板：开场屏、结束屏、角色音乐（试听/清除/循环/音量）与自动连播。

import type { AppApi } from '../appTypes';
import { ROLE_AUTO_HINT, ROLE_CONFIG_KEY, ROLE_LABEL, ROLE_ORDER, TYPE_LABEL } from '../constants';
import type { Program, RoleName } from '../types';
import { field, E } from './dom';
import type { PanelController } from './panels';

function mediaOptions(programs: Program[]): HTMLOptionElement[] {
  return programs.map((p) => E('option', { value: p.id }, `${p.name}（${TYPE_LABEL[p.type]} · ${p.group}）`) as HTMLOptionElement);
}

export function renderFlowPanel(app: AppApi, body: HTMLElement): PanelController {
  const programs = app.getOrderedPrograms();
  const images = programs.filter((p) => p.type === 'image');
  const htmls = programs.filter((p) => p.type === 'html');
  const media = programs.filter((p) => p.type === 'audio' || p.type === 'video');
  const cfg = app.getConfig();

  body.appendChild(E('div', { class: 'panel-intro' },
    E('p', { class: 'panel-intro-text', text: '开场、过场与结束音乐从这里统一安排。修改会立即保存到本机缓存，刷新或重开浏览器后仍然保留。' })
  ));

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
  openingHtmlSelect.appendChild(E('option', { value: '' }, htmls.length ? '— 不使用（展示默认标题与背景） —' : '— 暂无 HTML 节目 —'));
  htmls.forEach((p) => openingHtmlSelect.appendChild(E('option', { value: p.id }, `${p.name}（${p.group}）`)));
  openingHtmlSelect.value = cfg.openingHtmlId && htmls.some((p) => p.id === cfg.openingHtmlId) ? cfg.openingHtmlId : '';

  const openingSection = E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '开场屏' }),
    E('p', { class: 'panel-section-desc', text: '打开页面且已有节目时首先进入开场屏：中央显示主标题、副标题与开始按钮，并循环播放开场音乐。' }),
    field('主标题', openingTitleInput, { controlId: 'flow-opening-title' }),
    field('副标题', openingSubtitleInput, { controlId: 'flow-opening-subtitle' }),
    E('div', { class: 'field-grid' },
      field('背景颜色', E('div', { class: 'color-control' }, openingColorInput, openingColorValue), { controlId: 'flow-opening-color' }),
      field('背景图片（铺满屏幕）', openingImageSelect, { controlId: 'flow-opening-image' })
    ),
    field('高级：使用 HTML 作为开场屏内容', openingHtmlSelect, {
      controlId: 'flow-opening-html',
      hint: '选择后将优先以 iframe 全屏展示该 HTML，默认标题/副标题/背景图暂时隐藏，仅保留「开始晚会」按钮与音量控件。HTML 内的动画或交互由该文件自行负责（在沙箱 iframe 中运行）。',
    })
  );
  body.appendChild(openingSection);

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

  const endingSection = E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '结束屏' }),
    E('p', { class: 'panel-section-desc', text: '点击「结束晚会」并确认后全屏显示：大号结束标题、副标题与背景，同时循环播放结束音乐。' }),
    field('结束标题', endingTitleInput, { controlId: 'flow-ending-title' }),
    field('结束副标题', endingSubtitleInput, { controlId: 'flow-ending-subtitle' }),
    E('div', { class: 'field-grid' },
      field('背景颜色', E('div', { class: 'color-control' }, endingColorInput, endingColorValue), { controlId: 'flow-ending-color' }),
      field('背景图片（铺满屏幕）', endingImageSelect, { controlId: 'flow-ending-image' })
    )
  );
  body.appendChild(endingSection);

  // ------------------------------------------------------------ 角色音乐
  const roleSection = E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '角色音乐' }),
    E('p', { class: 'panel-section-desc', text: '开场、过场、结束各一首。可从已导入的音频或视频（取音轨）中选择，并单独设置循环与音量。导入文件夹时也会按命名规则自动填入未配置的角色。' })
  );

  const previewButtons: Partial<Record<RoleName, HTMLButtonElement>> = {};
  const roleSelects: Partial<Record<RoleName, HTMLSelectElement>> = {};

  const refreshPreviewButtons = (): void => {
    for (let i = 0; i < ROLE_ORDER.length; i++) {
      const role = ROLE_ORDER[i];
      const btn = previewButtons[role];
      if (!btn) continue;
      const active = app.getPreviewRole() === role;
      btn.textContent = active ? '停止试听' : '试听';
      if (active) btn.classList.add('is-active');
      else btn.classList.remove('is-active');
      const sel = roleSelects[role];
      btn.disabled = !active && !(sel && sel.value);
    }
  };

  for (let i = 0; i < ROLE_ORDER.length; i++) {
    const role = ROLE_ORDER[i];
    const key = ROLE_CONFIG_KEY[role];
    const track = cfg[key];

    const select = E('select', {
      class: 'select-input',
      id: 'flow-role-' + role,
      'aria-label': ROLE_LABEL[role] + '曲目',
    }) as HTMLSelectElement;
    select.appendChild(E('option', { value: '' }, media.length ? '— 未选择 —' : '— 暂无音频/视频节目 —'));
    media.forEach((p) => select.appendChild(E('option', { value: p.id }, `${p.name}（${TYPE_LABEL[p.type]} · ${p.group}）`)));
    select.value = track.programId && media.some((p) => p.id === track.programId) ? track.programId : '';
    roleSelects[role] = select;

    const previewBtn = E('button', {
      class: 'btn btn-ghost btn-small',
      type: 'button',
      disabled: !select.value,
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
        if (select.value) {
          select.value = '';
          app.updateRole(role, { programId: null });
          app.toast(`已清除${ROLE_LABEL[role]}`, 'info');
        }
        refreshPreviewButtons();
      },
    }, '清除') as HTMLButtonElement;

    select.addEventListener('change', () => {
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
      E('div', { class: 'role-track-row' }, select, previewBtn, clearBtn),
      E('div', { class: 'role-options-row' }, loopLabel, volumeRow)
    );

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
        E('div', { class: 'role-card-hint', text: '过场状态默认以 30% 音量循环播放；下一个节目开始播放时立即淡出停止，节目结束后自动恢复。' })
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
  const flowSection = E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '播放流程' }),
    E('label', { class: 'check-row', for: 'flow-autoplay-next' },
      autoplayCheckbox,
      E('span', { class: 'check-row-title', text: '自动连播：节目播放结束后自动播放下一个节目' })
    ),
    E('p', { class: 'panel-section-desc check-row-desc', text: '关闭时（默认），音频/视频播放结束会回到过场状态并恢复过场音乐，等待人工点击下一个节目。开启后，节目结束直接接续列表中的下一个可播放节目（遇到仅跳转新窗口的网页节目会自动跳过），最后一个节目播完后仍回到过场。' })
  );
  body.appendChild(flowSection);

  refreshPreviewButtons();

  return {
    setPreviewRole: () => refreshPreviewButtons(),
  };
}
