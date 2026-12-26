// 右侧抽屉面板管理器：统一处理打开、切换、刷新与关闭，并通知主应用停止试听等收尾工作。

import type { AppApi } from '../appTypes';
import type { PanelName, RoleName } from '../types';
import { clearNode } from './dom';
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
  flow: '流程设置',
  settings: '播放设置',
  cache: '缓存管理',
};

export class PanelManager {
  private current: PanelName | null = null;
  private controller: PanelController | null = null;

  constructor(
    private readonly app: AppApi,
    private readonly drawer: HTMLElement,
    private readonly backdrop: HTMLElement,
    private readonly titleEl: HTMLElement,
    private readonly body: HTMLElement,
    private readonly closeBtn: HTMLElement
  ) {
    this.closeBtn.addEventListener('click', () => this.close());
    this.backdrop.addEventListener('mousedown', (ev) => {
      if (ev.target === this.backdrop) this.close();
    });
  }

  isOpen(): boolean {
    return this.current !== null;
  }

  getOpenPanel(): PanelName | null {
    return this.current;
  }

  open(name: PanelName): void {
    if (this.current === name) return;
    if (this.current) {
      // 从另一个面板切换过来：先停止可能正在进行的试听
      this.closeInternal(true);
    }
    this.current = name;
    this.titleEl.textContent = PANEL_TITLES[name];
    clearNode(this.body);
    this.body.scrollTop = 0;
    let controller: PanelController;
    if (name === 'flow') controller = renderFlowPanel(this.app, this.body);
    else if (name === 'settings') controller = renderSettingsPanel(this.app, this.body);
    else controller = renderCachePanel(this.app, this.body);
    this.controller = controller;
    this.drawer.classList.add('is-open');
    this.drawer.setAttribute('aria-hidden', 'false');
    this.backdrop.classList.add('is-open');
    this.backdrop.setAttribute('aria-hidden', 'false');
    if (controller.setPreviewRole) controller.setPreviewRole(this.app.getPreviewRole());
    try { this.closeBtn.focus(); } catch (err) { /* ignore */ }
  }

  close(): void {
    if (!this.current) return;
    this.closeInternal(false);
    this.app.onPanelClosed();
  }

  private closeInternal(silentApp: boolean): void {
    const ctrl = this.controller;
    this.current = null;
    this.controller = null;
    this.drawer.classList.remove('is-open');
    this.drawer.setAttribute('aria-hidden', 'true');
    this.backdrop.classList.remove('is-open');
    this.backdrop.setAttribute('aria-hidden', 'true');
    if (ctrl && ctrl.onClose) {
      try { ctrl.onClose(); } catch (err) { /* ignore */ }
    }
    if (silentApp) {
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
    let controller: PanelController;
    if (name === 'flow') controller = renderFlowPanel(this.app, this.body);
    else if (name === 'settings') controller = renderSettingsPanel(this.app, this.body);
    else controller = renderCachePanel(this.app, this.body);
    this.controller = controller;
    if (controller.setPreviewRole) controller.setPreviewRole(this.app.getPreviewRole());
    this.body.scrollTop = scroll;
  }

  setPreviewRole(role: RoleName | null): void {
    if (this.controller && this.controller.setPreviewRole) this.controller.setPreviewRole(role);
  }
}
