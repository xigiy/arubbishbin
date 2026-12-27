// 「缓存管理」面板：缓存占用总览、逐条删除、一键清空、空间估算与持久化存储请求。

import type { AppApi } from '../appTypes';
import { TYPE_LABEL } from '../constants';
import { getPersistedStatus, getStorageEstimate, requestPersistentStorage } from '../storage/repository';
import { formatBytes } from '../utils';
import { E } from './dom';
import type { PanelController } from './panels';

export function renderCachePanel(app: AppApi, body: HTMLElement): PanelController {
  const programs = app.getOrderedPrograms();
  const totalSize = programs.reduce((sum, p) => sum + p.size, 0);

  body.appendChild(E('div', { class: 'panel-intro' },
    E('p', { class: 'panel-intro-text', text: '节目文件以 5MB 分片保存在当前浏览器的 IndexedDB 中。缓存与访问源（origin）绑定：更换域名或端口后需要重新导入。' })
  ));

  // ------------------------------------------------------------ 统计卡片
  const usageValue = E('div', { class: 'stat-value', text: formatBytes(totalSize) });
  const countValue = E('div', { class: 'stat-value', text: `${programs.length} 个` });
  const estimateValue = E('div', { class: 'stat-value stat-value-small', text: '读取中…' });
  const quotaNote = E('div', { class: 'stat-note', text: '' });

  body.appendChild(E('div', { class: 'stat-grid' },
    E('div', { class: 'stat-card' }, E('div', { class: 'stat-label', text: '节目缓存占用' }), usageValue, E('div', { class: 'stat-note', text: '按文件大小统计，网页链接为 0' })),
    E('div', { class: 'stat-card' }, E('div', { class: 'stat-label', text: '节目数量' }), countValue, E('div', { class: 'stat-note', text: '含网页与快捷方式' })),
    E('div', { class: 'stat-card' }, E('div', { class: 'stat-label', text: '浏览器报告用量' }), estimateValue, quotaNote)
  ));

  const refreshEstimate = async (): Promise<void> => {
    const est = await getStorageEstimate();
    if (!estimateValue.isConnected) return;
    if (!est) {
      estimateValue.textContent = '不可用';
      quotaNote.textContent = '当前浏览器不支持 navigator.storage.estimate()';
      return;
    }
    estimateValue.textContent = formatBytes(est.usage);
    quotaNote.textContent = est.quota > 0 ? `浏览器配额约 ${formatBytes(est.quota)}（含缓存与站点数据）` : '浏览器未提供配额信息';
  };
  void refreshEstimate();

  // ------------------------------------------------------------ 持久化存储
  const persistStatus = E('span', { class: 'status-badge status-neutral', text: '检查中…' });
  const persistBtn = E('button', { class: 'btn btn-secondary btn-small', type: 'button' }, '请求持久化存储') as HTMLButtonElement;

  const refreshPersist = async (): Promise<void> => {
    const persisted = await getPersistedStatus();
    if (!persistStatus.isConnected) return;
    persistStatus.classList.remove('status-ok', 'status-warn', 'status-neutral');
    if (persisted === null) {
      persistStatus.classList.add('status-warn');
      persistStatus.textContent = '不支持持久化存储';
      persistBtn.disabled = true;
      persistBtn.title = '当前浏览器不支持 navigator.storage.persist()';
    } else if (persisted) {
      persistStatus.classList.add('status-ok');
      persistStatus.textContent = '已开启持久化存储';
      persistBtn.disabled = true;
      persistBtn.title = '已开启，无需重复请求';
    } else {
      persistStatus.classList.add('status-warn');
      persistStatus.textContent = '未开启持久化存储';
      persistBtn.disabled = false;
      persistBtn.title = '';
    }
  };

  persistBtn.addEventListener('click', async () => {
    if (persistBtn.disabled) return;
    persistBtn.disabled = true;
    persistBtn.textContent = '正在请求…';
    try {
      const result = await requestPersistentStorage();
      if (result === null) app.toast('当前浏览器不支持持久化存储请求，缓存仍会保留，但浏览器可能在空间紧张时自动清理。', 'warn');
      else if (result) app.toast('已获得持久化存储，浏览器不会在存储空间紧张时自动清理本应用缓存。', 'success');
      else app.toast('浏览器暂未授予持久化存储。可尝试将本站加入书签、安装为应用，或稍后再次请求。', 'warn');
    } catch (err) {
      app.toast('请求持久化存储失败：' + String((err && (err as any).message) || err), 'warn');
    }
    persistBtn.textContent = '请求持久化存储';
    await refreshPersist();
  });
  void refreshPersist();

  const clearAllBtn = E('button', { class: 'btn btn-danger btn-small', type: 'button' }, '一键清空缓存') as HTMLButtonElement;
  clearAllBtn.addEventListener('click', async () => {
    if (clearAllBtn.disabled) return;
    clearAllBtn.disabled = true;
    try {
      await app.clearAll();
    } finally {
      if (clearAllBtn.isConnected) clearAllBtn.disabled = false;
    }
  });

  body.appendChild(E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '存储与清理' }),
    E('div', { class: 'cache-status-row' },
      E('div', { class: 'cache-persist' }, E('span', { class: 'tool-label', text: '持久化存储：' }), persistStatus),
      persistBtn
    ),
    E('p', { class: 'panel-section-desc', text: '默认情况下浏览器可能在磁盘空间紧张时自动清理站点缓存。点击「请求持久化存储」可降低被清理的概率（是否授予由浏览器决定）。' }),
    E('div', { class: 'cache-danger-row' },
      E('div', {},
        E('div', { class: 'cache-danger-title', text: '一键清空' }),
        E('div', { class: 'cache-danger-desc', text: '删除全部节目缓存与流程配置（含角色音乐、开场/结束屏设置），回到初始导入状态。' })
      ),
      clearAllBtn
    )
  ));

  // ------------------------------------------------------------ 条目列表
  const list = E('div', { class: 'cache-list' });
  if (!programs.length) {
    list.appendChild(E('div', { class: 'cache-empty' }, '暂无缓存条目。导入文件夹或压缩包后，这里会显示每个节目占用的空间。'));
  } else {
    for (let i = 0; i < programs.length; i++) {
      const p = programs[i];
      const roles = app.getRoleLabels(p.id);
      const titleLine = E('div', { class: 'cache-item-title' },
        E('span', { class: 'cache-item-name', text: p.name, title: p.relativePath }),
        E('span', { class: 'type-chip type-' + p.type, text: TYPE_LABEL[p.type] })
      );
      roles.forEach((r) => titleLine.appendChild(E('span', { class: 'role-tag', text: r })));
      const pathLine = E('div', { class: 'cache-item-path', text: p.relativePath });

      const delBtn = E('button', {
        class: 'btn btn-ghost btn-small cache-del-btn',
        type: 'button',
        title: '删除该节目的缓存，同时从节目列表移除',
        onClick: async () => {
          delBtn.disabled = true;
          try {
            await app.deleteProgram(p.id);
          } finally {
            if (delBtn.isConnected) delBtn.disabled = false;
          }
        },
      }, '删除缓存') as HTMLButtonElement;

      list.appendChild(
        E('div', { class: 'cache-item' },
          E('div', { class: 'cache-item-main' }, titleLine, pathLine),
          E('div', { class: 'cache-item-side' },
            E('span', { class: 'cache-item-size', text: p.size > 0 ? formatBytes(p.size) : (p.type === 'web' ? '链接 · 无缓存' : '0 B') }),
            delBtn
          )
        )
      );
    }
  }

  body.appendChild(E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '缓存条目' }),
    E('p', { class: 'panel-section-desc', text: '删除单个条目会同时从节目列表移除，并自动清空引用它的角色音乐或背景配置。' }),
    list
  ));

  return {};
}
