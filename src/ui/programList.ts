// 节目单：按子文件夹分组展示，支持点击播放、上下移动、重命名/编辑网页、删除。

import type { AppApi } from '../appTypes';
import { ROLE_AUTO_HINT, TYPE_LABEL, isScreenAssetProgram } from '../constants';
import type { Program, RoleName } from '../types';
import { formatBytes } from '../utils';
import { clearNode, E } from './dom';

export class ProgramList {
  constructor(
    private readonly app: AppApi,
    private readonly container: HTMLElement,
    private readonly countEl: HTMLElement,
    private readonly summaryEl: HTMLElement | null = null
  ) {}

  render(): void {
    // 角色音乐（暖场 / 开场 / 过场 / 结束）不在节目单中逐条显示，只在上下两端的「开场屏 / 结束屏」标记里摘要
    const ordered = this.app.getStagePrograms();
    const allOrdered = this.app.getOrderedPrograms();
    const totalSize = ordered.reduce((sum, p) => sum + p.size, 0);
    const allSize = allOrdered.reduce((sum, p) => sum + p.size, 0);
    // 自动识别的自定义屏幕 HTML（暖场屏 / 开场屏 / 过场屏 / 结束屏等）只作为流程屏幕素材，不算节目
    const screenPrograms = allOrdered.filter(isScreenAssetProgram);
    const screenCount = screenPrograms.length;
    const screenSize = screenPrograms.reduce((sum, p) => sum + p.size, 0);
    const roleCount = Math.max(0, allOrdered.length - ordered.length - screenCount);
    const roleSize = Math.max(0, allSize - totalSize - screenSize);
    const screenPart = screenCount ? ` · 屏幕素材 ${screenCount} 个（不计入节目单）` : '';
    const buildSummary = (groupCount: number): string =>
      `普通节目 ${ordered.length} 个 · 分组 ${groupCount} 个${screenPart} · 角色音乐 ${roleCount} 首（${formatBytes(roleSize)}）· 缓存合计 ${formatBytes(allSize)}`;
    this.countEl.textContent = ordered.length ? `${ordered.length} 个节目 · ${formatBytes(totalSize)}` : '0 个节目';
    clearNode(this.container);

    const warmupMarker = this.buildStageMarker('warmup');
    if (warmupMarker) this.container.appendChild(warmupMarker);
    this.container.appendChild(this.buildStageMarker('opening') as HTMLElement);

    if (!ordered.length) {
      this.container.appendChild(
        E('div', { class: 'list-empty list-empty-compact' },
          E('div', { class: 'list-empty-mark', text: '◇' }),
          E('div', { class: 'list-empty-title', text: '暂无普通节目' }),
          E('div', { class: 'list-empty-sub', text: '角色音乐与自定义屏幕 HTML（暖场屏 / 开场屏 / 过场屏 / 结束屏等）不算节目、不在节目单中显示，可在下方「流程设置」中管理；点击「＋ 导入」添加节目，或「＋ 添加网页」' })
        )
      );
    } else {
      // ordered 已按「分组首次出现顺序 + 组内 order」展开，因此相邻同名分组即同一组
      const groups: Array<{ name: string; items: Program[] }> = [];
      for (let i = 0; i < ordered.length; i++) {
        const p = ordered[i];
        const last = groups.length ? groups[groups.length - 1] : null;
        if (last && last.name === p.group) last.items.push(p);
        else groups.push({ name: p.group, items: [p] });
      }

      const cursor = this.app.getCursorProgram();
      const cursorId = cursor ? cursor.id : null;
      const cursorStage = this.app.getStage();
      let displayIndex = 0;

      if (this.summaryEl) {
        this.summaryEl.textContent = buildSummary(groups.length);
      }

      for (let g = 0; g < groups.length; g++) {
        const group = groups[g];
        const section = E('section', { class: 'program-group', 'aria-label': '分组 ' + group.name });
        section.appendChild(
          E('div', { class: 'group-head' },
            E('span', { class: 'group-glyph', text: '▸' }),
            E('span', { class: 'group-name', title: group.name, text: group.name }),
            E('span', { class: 'group-count', text: String(group.items.length) })
          )
        );

        for (let i = 0; i < group.items.length; i++) {
          displayIndex++;
          section.appendChild(this.buildRow(group.items[i], displayIndex, cursorId, cursorStage === 'INTERLUDE'));
        }
        this.container.appendChild(section);
      }
    }

    if (this.summaryEl && !ordered.length) {
      this.summaryEl.textContent = buildSummary(0);
    }

    this.container.appendChild(this.buildStageMarker('ending') as HTMLElement);
  }

  /** 节目单起止标记：暖场屏（仅启用时显示）/ 开场屏（含开场音乐摘要）与结束屏（含结束音乐摘要） */
  private buildStageMarker(kind: 'warmup' | 'opening' | 'ending'): HTMLElement | null {
    const stage = this.app.getStage();
    const cfg = this.app.getConfig();
    const active = stage === (kind === 'warmup' ? 'WARMUP' : kind === 'opening' ? 'OPENING' : 'ENDING');
    // 暖场屏与开场屏视作节目 0：可用上一个 / 下一个到达，但不占用节目序号（普通节目仍从 01 开始）
    const seqZero = kind === 'warmup' || kind === 'opening';
    const parts: string[] = [];
    let label = '开场屏';
    let tag = '开场';
    if (kind === 'warmup') {
      const warm = this.app.getRolePool('warmup');
      const hasHtml = !!cfg.warmupHtmlId;
      if (!warm.length && !hasHtml) return null;
      label = '暖场屏';
      tag = '暖场';
      if (warm.length) parts.push('暖场：' + this.poolSummary(warm));
      if (hasHtml) parts.push('自定义 HTML');
      if (cfg.warmupCountdownSec > 0) parts.push(`倒计时 ${cfg.warmupCountdownSec} 秒`);
    } else if (kind === 'opening') {
      const opening = this.app.getRolePool('opening');
      if (opening.length) parts.push('开场：' + this.poolSummary(opening));
      else parts.push('未配置开场音乐');
      if (cfg.openingHtmlId) parts.push('自定义 HTML');
    } else {
      label = '结束屏';
      tag = '结束';
      const ending = this.app.getRolePool('ending');
      parts.push(ending.length ? '结束：' + this.poolSummary(ending) : '未配置结束音乐');
      if (cfg.endingHtmlId) parts.push('自定义 HTML');
    }
    if (seqZero) parts.unshift('视作节目 0（不占节目序号）');
    return E('div', {
      class: 'stage-marker stage-marker-' + kind + (active ? ' is-active' : ''),
      'data-stage-marker': kind,
      'data-seq': seqZero ? '0' : undefined,
      'aria-label': (seqZero ? '节目 0 · ' : '') + label + '：' + parts.join('；'),
    },
      seqZero
        ? E('span', {
          class: 'stage-marker-index',
          title: '视作节目 0：可用「上一个 / 下一个」或 < / > 到达，不计入节目序号',
          text: '0',
        })
        : null,
      E('span', { class: 'stage-marker-badge', text: tag }),
      E('span', { class: 'stage-marker-main' },
        E('span', { class: 'stage-marker-title', text: label }),
        E('span', { class: 'stage-marker-meta', text: parts.join(' · ') })
      ),
      E('span', { class: 'stage-marker-flag', text: active ? '当前' : '' })
    );
  }

  private poolSummary(pool: Program[]): string {
    if (!pool.length) return '';
    if (pool.length === 1) return pool[0].name;
    return `${pool[0].name} 等 ${pool.length} 首`;
  }

  private buildRow(p: Program, displayIndex: number, cursorId: string | null, isInterludeCursor = false): HTMLElement {
    const isCurrent = cursorId === p.id;
    const isCursor = isCurrent && isInterludeCursor;
    const support = this.app.getSupport(p);
    const roleLabels = this.app.getRoleLabels(p.id);
    const isMedia = p.type === 'audio' || p.type === 'video';

    const titleLine = E('span', { class: 'program-title-line' },
      E('span', { class: 'program-name', text: p.name })
    );
    for (let r = 0; r < roleLabels.length; r++) {
      titleLine.appendChild(E('span', { class: 'role-tag', text: roleLabels[r] }));
    }

    const metaLine = E('span', { class: 'program-meta-line' },
      E('span', { class: 'type-chip type-' + p.type, text: TYPE_LABEL[p.type] })
    );
    if (isMedia) {
      metaLine.appendChild(
        E('span', { class: 'support support-' + support.level, title: support.detail },
          E('i', { class: 'support-dot' }),
          support.label
        )
      );
      metaLine.appendChild(E('span', { class: 'program-size', text: formatBytes(p.size) }));
    } else if (p.type === 'web') {
      metaLine.appendChild(E('span', { class: 'mini-tag', text: p.openMode === 'window' ? '跳转新窗口' : 'iframe 嵌入' }));
    } else if (p.type === 'image') {
      metaLine.appendChild(E('span', { class: 'program-size', text: formatBytes(p.size) }));
    } else if (p.type === 'html') {
      metaLine.appendChild(E('span', { class: 'mini-tag', text: 'iframe 沙箱' }));
    }
    if (p.noInterlude) {
      metaLine.appendChild(E('span', {
        class: 'mini-tag mini-tag-no-interlude',
        title: '文件名带 (n) 标记：进入该节目前跳过过场屏',
        text: '前无过场',
      }));
    }
    if (isCursor) {
      metaLine.appendChild(E('span', {
        class: 'mini-tag mini-tag-cursor',
        title: '过场屏当前位置：按「下一个」开始播放该节目，按「上一个」移到上一节目',
        text: '当前位置 · 下一个播放',
      }));
    }
    const interludes = isMedia ? this.app.getProgramInterludes(p.id) : [];
    if (interludes.length) {
      metaLine.appendChild(E('span', {
        class: 'mini-tag mini-tag-interlude',
        title: '节目专属过场音乐（仅该节目过场时优先播放）：' + interludes.map((x) => x.name).join(' / '),
        text: `专属过场 ${interludes.length} 首`,
      }));
    }

    const pathText = p.type === 'web' ? (p.url || p.relativePath) : p.relativePath;

    const mainBtn = E('button', {
      class: 'program-main',
      type: 'button',
      title: isCursor
        ? `当前位置（下一个播放）：${p.relativePath}；点击直接开始播放`
        : `点击播放${isCurrent ? '（当前节目）' : ''}：${p.relativePath}`,
      'aria-label': `播放节目 ${p.name}`,
      onClick: () => this.app.playProgram(p.id),
    },
      E('span', { class: 'program-index', text: (displayIndex < 10 ? '0' : '') + displayIndex }),
      E('span', { class: 'program-body' }, titleLine, metaLine, E('span', { class: 'program-path', text: pathText }))
    );

    const canUp = this.app.canMoveProgram(p.id, -1);
    const canDown = this.app.canMoveProgram(p.id, 1);
    const isWeb = p.type === 'web';

    const actions = E('div', { class: 'program-actions' },
      E('button', {
        class: 'row-action',
        type: 'button',
        title: '在分组内上移',
        'aria-label': `上移 ${p.name}`,
        disabled: !canUp,
        onClick: (ev: Event) => { ev.stopPropagation(); this.app.moveProgram(p.id, -1); },
      }, '↑'),
      E('button', {
        class: 'row-action',
        type: 'button',
        title: '在分组内下移',
        'aria-label': `下移 ${p.name}`,
        disabled: !canDown,
        onClick: (ev: Event) => { ev.stopPropagation(); this.app.moveProgram(p.id, 1); },
      }, '↓'),
      E('button', {
        class: 'row-action',
        type: 'button',
        title: isWeb ? '编辑网页地址 / 打开方式' : '重命名节目',
        'aria-label': isWeb ? `编辑网页 ${p.name}` : `重命名 ${p.name}`,
        onClick: (ev: Event) => {
          ev.stopPropagation();
          if (isWeb) void this.app.editWebProgram(p.id);
          else void this.app.renameProgram(p.id);
        },
      }, '改'),
      E('button', {
        class: 'row-action row-action-danger',
        type: 'button',
        title: '删除节目（同时清除本地缓存）',
        'aria-label': `删除 ${p.name}`,
        onClick: (ev: Event) => { ev.stopPropagation(); void this.app.deleteProgram(p.id); },
      }, '删')
    );

    return E('div', { class: 'program-row' + (isCurrent ? ' is-current' : '') + (isCursor ? ' is-cursor' : ''), 'data-program-id': p.id }, mainBtn, actions);
  }
}

/** 提示用：角色自动识别规则摘要（供面板/README 共用，避免漂移） */
export function roleRuleSummary(role: RoleName): string {
  return ROLE_AUTO_HINT[role];
}
