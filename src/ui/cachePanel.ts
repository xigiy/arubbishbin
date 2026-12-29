// 「缓存管理」面板：缓存占用总览、逐条删除、一键清空、空间估算与持久化存储请求。

import type { AppApi } from '../appTypes';
import { CACHE_MAX_FILE_MB_LIMIT, CACHE_MODE_LABEL, TYPE_LABEL, normalizeCacheMode } from '../constants';
import { getPersistedStatus, getStorageEstimate, isOpfsSupported, requestPersistentStorage } from '../storage/repository';
import type { CacheMode } from '../types';
import { formatBytes } from '../utils';
import { E } from './dom';
import type { PanelController } from './panels';

export function renderCachePanel(app: AppApi, body: HTMLElement): PanelController {
  const programs = app.getOrderedPrograms();
  const totalSize = programs.reduce((sum, p) => sum + p.size, 0);
  const uncachedSize = programs.reduce((sum, p) => sum + (p.cacheStore === 'memory' ? p.size : 0), 0);
  const cachedSize = Math.max(0, totalSize - uncachedSize);
  const cfg = app.getConfig();
  const opfsSupported = isOpfsSupported();

  body.appendChild(E('div', { class: 'panel-intro' },
    E('p', { class: 'panel-intro-text', text: '节目文件可保存为 IndexedDB 5MB 分片（默认）、OPFS 整文件（不分片，适合大文件）或「不缓存」（仅本次会话可用，适合超大文件）。缓存与访问源（origin）绑定：更换域名或端口后需要重新导入。' })
  ));

  // ------------------------------------------------------------ 缓存方式
  const modeSelect = E('select', {
    class: 'select-input',
    id: 'cache-mode-select',
    'aria-label': '导入缓存方式',
    onChange: (ev: Event) => {
      const mode = normalizeCacheMode((ev.target as HTMLSelectElement).value);
      app.updateConfig({ cacheMode: mode });
      const desc = mode === 'opfs'
        ? '导入时将整个文件直接写入 OPFS（不分片）；当前浏览器不支持时会自动回退为 IndexedDB 分片。'
        : mode === 'none'
          ? '导入时不写入持久缓存，只保留本次会话的文件引用；刷新或重开页面后需重新导入。'
          : '导入时按 5MB 分片写入 IndexedDB（默认，兼容旧版缓存）。';
      app.toast('缓存方式已设为「' + CACHE_MODE_LABEL[mode] + '」：' + desc + '对下次导入生效。', 'info', 5200);
    },
  }) as HTMLSelectElement;
  const modeOptions: Array<{ value: CacheMode; label: string }> = [
    { value: 'idb', label: 'IndexedDB 分片缓存（默认 · 5MB 分片）' },
    { value: 'opfs', label: 'OPFS 整文件缓存（不分片 · 推荐大文件）' },
    { value: 'none', label: '不缓存（仅本次会话可用 · 适合超大文件）' },
  ];
  for (let i = 0; i < modeOptions.length; i++) {
    modeSelect.appendChild(E('option', { value: modeOptions[i].value }, modeOptions[i].label));
  }
  modeSelect.value = cfg.cacheMode;
  if (!opfsSupported) {
    const opt = modeSelect.querySelector('option[value="opfs"]');
    if (opt) opt.textContent = 'OPFS 整文件缓存（当前浏览器不支持，将回退为 IndexedDB）';
  }

  const maxFileInput = E('input', {
    class: 'text-input',
    type: 'number',
    id: 'cache-max-file-mb',
    value: String(cfg.cacheMaxFileMB),
    min: '0',
    max: String(CACHE_MAX_FILE_MB_LIMIT),
    step: '1',
    inputmode: 'numeric',
    autocomplete: 'off',
    onChange: (ev: Event) => {
      const raw = Number((ev.target as HTMLInputElement).value);
      const mb = isFinite(raw) ? Math.min(CACHE_MAX_FILE_MB_LIMIT, Math.max(0, Math.round(raw))) : 0;
      (ev.target as HTMLInputElement).value = String(mb);
      app.updateConfig({ cacheMaxFileMB: mb });
      app.toast(mb > 0 ? `已设单个文件缓存上限为 ${mb} MB：超过的文件导入时不写入缓存，仅在本次会话可用` : '已取消单个文件缓存大小上限（不限制）', 'info', 4600);
    },
  }) as HTMLInputElement;

  body.appendChild(E('section', { class: 'panel-section' },
    E('h3', { class: 'panel-section-title', text: '缓存方式' }),
    E('p', { class: 'panel-section-desc', text: '控制下次导入时节目文件如何保存。也可以在 config.txt 中用 cache.mode（idb / opfs / none）与 cache.maxFileMB 指定，config.txt 的取值对本次导入立即生效并覆盖这里的选择。不缓存或超过大小上限的文件只在当前页面会话内有效：刷新、关闭或重开页面后会自动从列表清理，需要重新导入。' }),
    E('div', { class: 'field-grid' },
      E('div', { class: 'field' },
        E('label', { class: 'field-label', for: 'cache-mode-select' }, '导入时的缓存方式'),
        modeSelect
      ),
      E('div', { class: 'field' },
        E('label', { class: 'field-label', for: 'cache-max-file-mb' }, '单文件缓存上限（MB，0 = 不限制）'),
        maxFileInput
      )
    ),
    E('div', { class: 'status-line' },
      E('span', { class: 'status-badge ' + (opfsSupported ? 'status-ok' : 'status-warn'), text: opfsSupported ? '当前浏览器支持 OPFS 整文件缓存' : '当前浏览器不支持 OPFS 写入' }),
      E('span', { class: 'status-note', text: opfsSupported ? 'OPFS 模式下每个文件只写一个整文件，不分片；读取时按需切片，适合较大的视频。' : '选择 OPFS 时导入会自动回退为 IndexedDB 分片缓存，不会失败。' })
    ),
    E('p', { class: 'panel-section-desc panel-section-desc-small', text: '说明：IndexedDB 分片方式把文件按 5MB 一片保存，兼容旧版缓存；OPFS 写法是整文件写入浏览器的私有文件系统（Origin Private File System），不分片、写入更直接，大视频的 MediaSource 流式播放仍按 5MB 切片读取；「不缓存」适合几个 GB 的超大视频，只保留文件引用不占浏览器缓存配额（但刷新后失效）。旧版 config.txt 或旧缓存没有这些设置时，默认仍为 IndexedDB 分片。' })
  ));

  // ------------------------------------------------------------ 统计卡片
  const usageValue = E('div', { class: 'stat-value', text: formatBytes(cachedSize) });
  const countValue = E('div', { class: 'stat-value', text: `${programs.length} 个` });
  const estimateValue = E('div', { class: 'stat-value stat-value-small', text: '读取中…' });
  const quotaNote = E('div', { class: 'stat-note', text: '' });

  body.appendChild(E('div', { class: 'stat-grid' },
    E('div', { class: 'stat-card' }, E('div', { class: 'stat-label', text: '节目缓存占用' }), usageValue, E('div', { class: 'stat-note', text: uncachedSize > 0 ? `另有 ${formatBytes(uncachedSize)} 未缓存（仅本次会话）` : '按文件大小统计，网页链接为 0' })),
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
      const store = p.cacheStore === 'opfs' || p.cacheStore === 'memory' ? p.cacheStore : 'idb';
      const storeLabel = p.type === 'web'
        ? '链接 · 无缓存'
        : store === 'opfs'
          ? 'OPFS 整文件'
          : store === 'memory'
            ? '未缓存 · 仅本次会话'
            : 'IndexedDB 分片';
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
            E('span', { class: 'cache-item-size', text: (p.size > 0 ? formatBytes(p.size) + ' · ' : '') + storeLabel, title: '文件存放位置：' + storeLabel }),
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
