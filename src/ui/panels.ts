// 悬浮设置窗管理：统一处理打开、标签切换、刷新与关闭，并通知主应用停止试听等收尾工作。
// 设置窗默认停靠右下角，可按住标题栏拖动并记忆位置。

import type { AppApi } from '../appTypes';
import type { PanelName, RoleName } from '../types';
import { clearNode } from './dom';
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
  /** 面板被替换或关闭时的清理钩子 */
  onClose?: () => void;
}

const PANEL_TITLES: Record<PanelName, string> = {
  import: '导入节目',
  flow: '流程设置',
  settings: '播放设置',
  cache: '缓存管理',
};

const PANEL_ORDER: PanelName[] = ['import', 'flow', 'settings', 'cache'];

export class PanelManager {
  private current: PanelName | null = null;
  private controller: PanelController | null = null;
  private lastPanel: PanelName | null = null;
  private readonly float: FloatWindowHandle;

  constructor(
    private readonly app: AppApi,
    private readonly drawer: HTMLElement,
    private readonly titleEl: HTMLElement,
    private readonly body: HTMLElement,
    private readonly closeBtn: HTMLElement,
    private readonly tabs: HTMLElement
  ) {
    this.closeBtn.addEventListener('click', () => this.close());
    const handle = drawer.querySelector('[data-drag-handle]') as HTMLElement | null;
    this.float = bindFloatWindow(drawer, handle || drawer, 'stage-player.float.settings');
    // 标签按钮使用事件委托：导入 / 流程设置 / 播放设置 / 缓存管理
    this.tabs.addEventListener('click', (ev) => {
      const target = ev.target instanceof Element ? ev.target.closest('[data-panel]') : null;
      if (!target) return;
      const name = target.getAttribute('data-panel') as PanelName | null;
      if (name && PANEL_ORDER.indexOf(name) !== -1) this.open(name);
    });
  }

  isOpen(): boolean {
    return this.current !== null;
  }

  getOpenPanel(): PanelName | null {
    return this.current;
  }

  /**
   * 上次打开的面板（用于右下角「设置」按钮恢复上次位置）；从未打开返回 null。
   * 已经导入节目后，若上次停留在「导入」标签，则再次打开设置时默认进入「流程设置」（下一步通常就是确认流程音乐），
   * 其余标签仍按上次停留的位置恢复。
   */
  getLastPanel(): PanelName | null {
    if (this.lastPanel === 'import' && this.app.getPrograms().length > 0) return 'flow';
    return this.lastPanel;
  }

  open(name: PanelName): void {
    const drawerOpen = this.drawer.classList.contains('is-open');
    if (this.current === name && drawerOpen) return;
    const firstOpen = !drawerOpen || this.current === null;
    if (this.current) {
      // 从另一个面板切换过来：先清理旧面板并停止可能正在进行的试听
      this.destroyController(true);
    }
    this.current = name;
    this.lastPanel = name;
    this.titleEl.textContent = PANEL_TITLES[name];
    clearNode(this.body);
    this.body.scrollTop = 0;
    const controller = this.renderPanel(name);
    this.controller = controller;
    this.setActiveTab(name);
    this.drawer.classList.add('is-open');
    this.drawer.setAttribute('aria-hidden', 'false');
    if (firstOpen) this.float.applyStored();
    if (controller.setPreviewRole) controller.setPreviewRole(this.app.getPreviewRole());
    // 触屏优先：打开设置窗后不自动聚焦按钮，避免软键盘或焦点框干扰
  }

  close(): void {
    if (!this.current) return;
    this.destroyController(false);
    this.drawer.classList.remove('is-open');
    this.drawer.setAttribute('aria-hidden', 'true');
    this.app.onPanelClosed();
  }

  private destroyController(notifyApp: boolean): void {
    const ctrl = this.controller;
    this.current = null;
    this.controller = null;
    if (ctrl && ctrl.onClose) {
      try { ctrl.onClose(); } catch (err) { /* ignore */ }
    }
    if (notifyApp) {
      // 切换面板时也需要停止试听并恢复当前阶段音乐
      this.app.onPanelClosed();
    }
  }

  /** 当前打开的面板重新渲染（用于删除节目、清空缓存后的刷新） */
  refreshIfOpen(): void {
    if (!this.current) return;
    const name = this.current;
    const scroll = this.body.scrollTop;
    const ctrl = this.controller;
    if (ctrl && ctrl.onClose) {
      try { ctrl.onClose(); } catch (err) { /* ignore */ }
    }
    clearNode(this.body);
    const controller = this.renderPanel(name);
    this.controller = controller;
    if (controller.setPreviewRole) controller.setPreviewRole(this.app.getPreviewRole());
    this.body.scrollTop = scroll;
  }

  setPreviewRole(role: RoleName | null): void {
    if (this.controller && this.controller.setPreviewRole) this.controller.setPreviewRole(role);
  }

  private renderPanel(name: PanelName): PanelController {
    if (name === 'import') return renderImportPanel(this.app, this.body);
    if (name === 'flow') return renderFlowPanel(this.app, this.body);
    if (name === 'settings') return renderSettingsPanel(this.app, this.body);
    return renderCachePanel(this.app, this.body);
  }

  private setActiveTab(name: PanelName): void {
    const btns = this.tabs.querySelectorAll('[data-panel]');
    for (let i = 0; i < btns.length; i++) {
      const btn = btns[i] as HTMLElement;
      const active = btn.getAttribute('data-panel') === name;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
  }
}
