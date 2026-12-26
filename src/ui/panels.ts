// 单个可拖动表单式悬浮窗：节目单、导入、流程设置、播放设置与缓存管理都在同一个窗口里，
// 从上到下按表单分区排列，顶部目录只负责滚动定位（不是多窗口，也不是标签页切换）。
// 窗口默认停靠右下角，可按住标题栏拖动并记忆位置。

import type { AppApi } from '../appTypes';
import type { PanelSection, RoleName } from '../types';
import { clearNode, E } from './dom';
import { bindFloatWindow, type FloatWindowHandle } from './floatWindow';
import { renderImportPanel } from './importPanel';
import { renderFlowPanel } from './flowPanel';
import { renderCachePanel } from './cachePanel';
import { renderSettingsPanel } from './settingsPanel';

export interface PanelController {
  /** 缓存面板：外部删除节目后重新渲染 */
  refresh?: () => void;
  /** 流程面板：同步「试听 / 停止试听」按钮状态 */
  setPreviewRole?: (role: RoleName | null) => void;
  /** 面板内容被销毁时的清理钩子（如卸载设备列表监听） */
  onClose?: () => void;
}

export const FORM_SECTIONS: Array<{ name: PanelSection; label: string }> = [
  { name: 'programs', label: '节目单' },
  { name: 'import', label: '导入' },
  { name: 'flow', label: '流程设置' },
  { name: 'settings', label: '播放设置' },
  { name: 'cache', label: '缓存管理' },
];

const FORM_TITLES: Record<PanelSection, string> = {
  programs: '节目单',
  import: '导入节目',
  flow: '流程设置',
  settings: '播放设置',
  cache: '缓存管理',
};

const FLOAT_STORAGE_KEY = 'stage-player.float.panel';

export class PanelManager {
  private opened = false;
  private mounted = false;
  /** 当前高亮 / 最近停留的表单分区（由滚动位置与目录点击共同维护） */
  private active: PanelSection = 'programs';
  private controllers: PanelController[] = [];
  private readonly float: FloatWindowHandle;

  constructor(
    private readonly app: AppApi,
    private readonly win: HTMLElement,
    private readonly body: HTMLElement,
    private readonly closeBtn: HTMLElement,
    private readonly sectionsEl: HTMLElement,
    private readonly navEl: HTMLElement
  ) {
    this.closeBtn.addEventListener('click', () => this.close());
    const handle = win.querySelector('[data-drag-handle]') as HTMLElement | null;
    this.float = bindFloatWindow(win, handle || win, FLOAT_STORAGE_KEY);
    // 表单顶部的目录：点击后滚动到对应分区（所有分区始终同时存在于同一个表单里）
    this.navEl.addEventListener('click', (ev) => {
      const target = ev.target instanceof Element ? ev.target.closest('[data-jump]') : null;
      if (!target) return;
      const name = target.getAttribute('data-jump') as PanelSection | null;
      if (name && FORM_SECTIONS.some((s) => s.name === name)) this.jumpTo(name);
    });
    // 滚动时同步目录高亮
    this.body.addEventListener('scroll', () => this.syncActiveFromScroll(), { passive: true });
  }

  isOpen(): boolean {
    return this.opened;
  }

  getActiveSection(): PanelSection {
    return this.active;
  }

  /** 打开窗口并定位到指定分区（已打开时只滚动，不重建内容） */
  open(section?: PanelSection): void {
    const target = section || this.active || 'programs';
    if (!this.opened) {
      this.mountSections();
      this.win.classList.add('is-open');
      this.win.setAttribute('aria-hidden', 'false');
      this.opened = true;
      // 窗口从隐藏变为可见后才能测量尺寸，因此先显示再恢复记住的位置
      this.float.applyStored();
    }
    this.setActive(target);
    this.scrollToSection(target);
  }

  /**
   * 用户点击角落入口时调用：
   * 未打开则打开并定位到对应分区；已打开且正停留在该分区则收起；停在其他分区则滚动过去。
   */
  toggle(section: PanelSection): void {
    if (!this.opened) {
      this.open(section);
      return;
    }
    if (this.active === section) {
      this.close();
      return;
    }
    this.setActive(section);
    this.scrollToSection(section);
  }

  /** 用户主动关闭（标题栏 ×、Esc、再次点击入口）：停止试听并让当前阶段音乐恢复 */
  close(): void {
    if (!this.opened) return;
    this.dismiss();
    this.app.onPanelClosed();
  }

  /** 程序性收起（切换节目、进入结束屏等）：不触发试听清理，由调用方自行处理播放状态 */
  dismiss(): void {
    this.destroyControllers();
    clearNode(this.sectionsEl);
    this.mounted = false;
    this.opened = false;
    this.win.classList.remove('is-open');
    this.win.setAttribute('aria-hidden', 'true');
  }

  /** 节目列表或配置变化后，重新渲染窗口内的动态表单分区并保留滚动位置 */
  refreshIfOpen(): void {
    if (!this.opened || !this.mounted) return;
    const scroll = this.body.scrollTop;
    this.mountSections();
    this.body.scrollTop = scroll;
  }

  setPreviewRole(role: RoleName | null): void {
    for (let i = 0; i < this.controllers.length; i++) {
      const ctrl = this.controllers[i];
      if (ctrl.setPreviewRole) ctrl.setPreviewRole(role);
    }
  }

  // ---------------------------------------------------------------- 内部

  private destroyControllers(): void {
    const list = this.controllers;
    this.controllers = [];
    for (let i = 0; i < list.length; i++) {
      const ctrl = list[i];
      if (ctrl && ctrl.onClose) {
        try { ctrl.onClose(); } catch (err) { /* ignore */ }
      }
    }
  }

  /** 重建动态表单分区（导入 / 流程设置 / 播放设置 / 缓存管理）；节目单分区是静态骨架，由 ProgramList 自己更新 */
  private mountSections(): void {
    this.destroyControllers();
    clearNode(this.sectionsEl);
    this.controllers = [];

    const defs: Array<{
      name: PanelSection;
      render: (app: AppApi, body: HTMLElement) => PanelController;
    }> = [
      { name: 'import', render: renderImportPanel },
      { name: 'flow', render: renderFlowPanel },
      { name: 'settings', render: renderSettingsPanel },
      { name: 'cache', render: renderCachePanel },
    ];

    for (let i = 0; i < defs.length; i++) {
      const def = defs[i];
      const step = (i + 2 < 10 ? '0' : '') + (i + 2);
      const section = E('section', {
        class: 'form-section',
        id: 'section-' + def.name,
        'data-section': def.name,
        'aria-label': FORM_TITLES[def.name],
      },
        E('div', { class: 'form-section-head' },
          E('span', { class: 'form-step', text: step, 'aria-hidden': 'true' }),
          E('h2', { class: 'form-section-title', text: FORM_TITLES[def.name] })
        )
      );
      const content = E('div', { class: 'form-section-content' });
      section.appendChild(content);
      this.sectionsEl.appendChild(section);
      const ctrl = def.render(this.app, content);
      if (ctrl) this.controllers.push(ctrl);
    }

    this.mounted = true;
    this.setPreviewRole(this.app.getPreviewRole());
    this.applyNavState();
  }

  private scrollToSection(name: PanelSection): void {
    const el = this.win.querySelector('#section-' + name) as HTMLElement | null;
    if (!el) return;
    const maxScroll = Math.max(0, this.body.scrollHeight - this.body.clientHeight);
    const top = Math.min(maxScroll, Math.max(0, el.offsetTop - 6));
    this.body.scrollTop = top;
  }

  private jumpTo(name: PanelSection): void {
    this.setActive(name);
    this.scrollToSection(name);
  }

  private setActive(name: PanelSection): void {
    if (this.active === name) {
      this.applyNavState();
      return;
    }
    this.active = name;
    this.applyNavState();
  }

  private applyNavState(): void {
    const btns = this.navEl.querySelectorAll('[data-jump]');
    for (let i = 0; i < btns.length; i++) {
      const btn = btns[i] as HTMLElement;
      const active = btn.getAttribute('data-jump') === this.active;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-current', active ? 'true' : 'false');
    }
  }

  private syncActiveFromScroll(): void {
    if (!this.opened) return;
    const bodyTop = this.body.scrollTop + 28;
    let current: PanelSection = 'programs';
    for (let i = 0; i < FORM_SECTIONS.length; i++) {
      const name = FORM_SECTIONS[i].name;
      const el = this.win.querySelector('#section-' + name) as HTMLElement | null;
      if (el && el.offsetTop <= bodyTop) current = name;
    }
    // 滚动到最底部时高亮最后一个分区（末尾分区可能因为窗口高度限制无法顶到最上方）
    if (this.body.clientHeight > 0 && this.body.scrollTop + this.body.clientHeight >= this.body.scrollHeight - 4) {
      current = FORM_SECTIONS[FORM_SECTIONS.length - 1].name;
    }
    if (current !== this.active) {
      this.active = current;
      this.applyNavState();
    }
  }
}
