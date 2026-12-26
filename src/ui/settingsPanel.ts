// 「播放设置」面板：大视频流式播放（MediaSource）开关与音频输出设备选择（setSinkId 特性检测）。

import type { AppApi } from '../appTypes';
import { MSE_MIN_BYTES } from '../constants';
import { isMseSupported } from '../importer/capability';
import { canUseSetSinkId, formatBytes, listAudioOutputs } from '../utils';
import { E } from './dom';
import type { PanelController } from './panels';

export function renderSettingsPanel(app: AppApi, body: HTMLElement): PanelController {
  const cfg = app.getConfig();
  const mseSupported = isMseSupported();

  body.appendChild(E('div', { class: 'panel-intro' },
    E('p', { class: 'panel-intro-text', text: '这里控制播放引擎的兼容性开关与声音输出设备。改动即时生效并保存在本机。' })
  ));

  // ------------------------------------------------------------ MediaSource 流式播放
  const mseCheckbox = E('input', {
    type: 'checkbox',
    id: 'settings-use-mse',
    checked: cfg.useMSE,
    disabled: !mseSupported,
    onChange: (ev: Event) => {
      app.updateConfig({ useMSE: (ev.target as HTMLInputElement).checked });
      app.toast((ev.target as HTMLInputElement).checked ? '已开启大视频流式播放（下次开始播放视频时生效）' : '已关闭大视频流式播放，视频将整段拼接后播放', 'info');
    },
  }) as HTMLInputElement;

  const mseSection = E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '大视频流式播放（MediaSource）' }),
    E('label', { class: 'check-row', for: 'settings-use-mse' },
      mseCheckbox,
      E('span', { class: 'check-row-title', text: '优先用 MediaSource 分片流式播放较大的视频（推荐）' })
    ),
    E('p', { class: 'panel-section-desc', text: `当视频文件大于 ${formatBytes(MSE_MIN_BYTES)} 且浏览器支持 MediaSource 时，播放器会按 5MB 分片从 IndexedDB 读取并顺序追加，边播边读、及时清理已播缓冲，避免把约 1GB 的视频整体读入内存。流式加载失败时会自动回退为「分片拼接 Blob」。关闭本开关则始终使用 Blob 拼接方式。` }),
    E('div', { class: 'status-line' },
      E('span', { class: 'status-badge ' + (mseSupported ? 'status-ok' : 'status-warn'), text: mseSupported ? '当前浏览器支持 MediaSource' : '当前浏览器不支持 MediaSource' }),
      E('span', { class: 'status-note', text: mseSupported ? '不支持时自动回退，不会报错中断播放。' : '将自动使用「分片拼接 Blob + objectURL」方式播放。' })
    ),
    E('p', { class: 'panel-section-desc panel-section-desc-small', text: '说明：MediaSource 只支持顺序追加的封装（如 faststart 的 MP4、WebM）。流式播放中进度条只能拖动到已缓冲的区间；需要任意拖动大进度时，可关闭此开关改用 Blob 方式（会占用约等于文件大小的内存）。MOV / MKV 等通常无法流式播放，会自动回退或给出错误提示。' })
  );
  body.appendChild(mseSection);

  // ------------------------------------------------------------ 音频输出设备
  const outputSection = E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '音频输出设备' }),
    E('p', { class: 'panel-section-desc', text: '若浏览器实现 HTMLMediaElement.setSinkId，可为节目播放与角色音乐分别选择扬声器 / 耳机输出；否则使用系统默认设备。' })
  );

  let cleanupDeviceListener: (() => void) | null = null;

  if (!canUseSetSinkId()) {
    outputSection.appendChild(
      E('div', { class: 'status-line' },
        E('span', { class: 'status-badge status-warn', text: '当前浏览器不支持切换输出设备' }),
        E('span', { class: 'status-note', text: 'Chrome / Edge 110+ 支持 setSinkId；Firefox 暂未实现。播放将使用系统默认输出。' })
      )
    );
  } else {
    const select = E('select', { class: 'select-input', id: 'settings-output-device', 'aria-label': '音频输出设备' }) as HTMLSelectElement;
    const refreshBtn = E('button', { class: 'btn btn-ghost btn-small', type: 'button' }, '刷新设备列表');
    const noteEl = E('div', { class: 'field-hint', text: '切换输出设备通常需要先与页面交互；设备名称可能因权限显示为“输出设备”。' });

    const fillDevices = async (): Promise<void> => {
      const current = app.getConfig().audioOutputId || '';
      let devices: MediaDeviceInfo[] = [];
      try {
        devices = await listAudioOutputs();
      } catch (err) {
        devices = [];
      }
      if (!select.isConnected) return;
      while (select.firstChild) select.removeChild(select.firstChild);
      select.appendChild(E('option', { value: '' }, '系统默认输出'));
      let matched = current === '';
      let index = 0;
      for (let i = 0; i < devices.length; i++) {
        const d = devices[i];
        if (!d.deviceId) continue;
        index++;
        const label = d.label || `输出设备 ${index}`;
        select.appendChild(E('option', { value: d.deviceId }, label));
        if (d.deviceId === current) matched = true;
      }
      if (!matched && current) {
        select.appendChild(E('option', { value: current }, `已保存的设备（当前未列出）`));
      }
      select.value = current;
      if (!devices.length) {
        noteEl.textContent = '未检测到可切换的输出设备。连接扬声器/耳机后可点击「刷新设备列表」；部分系统需要在权限提示中允许访问设备信息。';
      } else {
        noteEl.textContent = '设备名称可能因权限显示为“输出设备”；选择后立即应用到当前节目与角色音乐。';
      }
    };

    select.addEventListener('change', () => {
      const requested = select.value;
      app.setAudioOutput(requested).catch((err) => {
        // 切换失败时恢复为仍然生效的设备
        select.value = app.getConfig().audioOutputId || '';
        app.toast('切换输出设备失败：' + String((err && (err as any).message) || err), 'warn');
      });
    });
    refreshBtn.addEventListener('click', () => {
      void fillDevices();
    });

    outputSection.appendChild(E('div', { class: 'output-row' }, select, refreshBtn));
    outputSection.appendChild(noteEl);
    body.appendChild(outputSection);

    const onDeviceChange = (): void => { void fillDevices(); };
    const hasDeviceChange = typeof navigator !== 'undefined' && navigator.mediaDevices && typeof (navigator.mediaDevices as any).addEventListener === 'function';
    if (hasDeviceChange) {
      try { navigator.mediaDevices.addEventListener('devicechange', onDeviceChange); } catch (err) { /* ignore */ }
      cleanupDeviceListener = () => {
        try { navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange); } catch (err) { /* ignore */ }
      };
    }
    void fillDevices();
  }

  if (!canUseSetSinkId()) body.appendChild(outputSection);

  return {
    onClose: () => {
      if (cleanupDeviceListener) {
        cleanupDeviceListener();
        cleanupDeviceListener = null;
      }
    },
  };
}
