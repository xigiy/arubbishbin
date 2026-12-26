# 舞台播放器（Stage Player）

文件夹驱动的晚会 / 联欢会节目播放器。纯前端静态项目，把整个节目文件夹（含子文件夹）导入到浏览器本地缓存，按「开场屏 → 节目播放 ⇄ 过场 → 结束屏」的流程完成一场晚会的播放。

- 无后端、无框架、无运行时第三方依赖；打包后 `app.js` 约 **54 KB（gzip）**、`app.css` 约 **9 KB（gzip）**。
- 所有资源引用均为相对路径，可直接部署在 `https://<用户名>.github.io/<仓库名>/` 子路径下。
- 面向 1920×1080 及以上大屏，深色舞台风格、大按钮大字；同时兼顾不支持硬件加速、内存较小的老电脑（不使用 WebGL、Canvas 特效、CSS 3D 变换、大面积模糊/阴影/渐变动画；过渡只用简短的 `opacity` / `transform: translate`）。

---

## 一、快速开始

### 本地构建与预览

需要 Node.js 16+（推荐 20）。

```bash
npm install          # 只安装构建工具（TypeScript + Rollup），不会进入最终产物
npm run typecheck    # 可选：类型检查
npm run build        # 编译 TS → 打包 → 生成 dist/
npm run preview      # 本地静态服务器，默认 http://127.0.0.1:4173/
```

`npm run build` 会产出：

```
dist/
├── index.html
├── .nojekyll             # 告诉 GitHub Pages 不要用 Jekyll 处理
└── assets/
    ├── app.js            # 单个 IIFE 脚本（全局名 StagePlayer）
    └── app.css
```

> `dist/` 是构建产物，已在 `.gitignore` 中忽略；可直接把 `dist/` 目录内容上传到任意静态托管或 Pages 分支。
> 由于使用了 `IndexedDB` 与模块脚本，请通过 HTTP(S) 访问，不支持直接双击 `file://` 打开。

### 部署到 GitHub Pages

仓库已包含可直接使用的 GitHub Actions 工作流 [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)：

1. 把项目推送到 GitHub 仓库的 `main` 分支。
2. 打开仓库 **Settings → Pages → Build and deployment**，把 **Source** 设为 **GitHub Actions**。
3. 之后每次推送到 `main`（或手动触发 `workflow_dispatch`）都会自动：
   - 在 Node 20 上执行 `npm install` 与 `npm run build`；
   - 校验 `dist/` 产物存在、`index.html` 中没有以 `/` 开头的资源引用；
   - 上传 `./dist` 并部署到 Pages。
4. 部署完成后访问 `https://<用户名>.github.io/<仓库名>/`。

也可以手动部署：执行 `npm run build` 后，把 `dist/` 里的全部内容（记得包含 `.nojekyll`）发布到任意静态服务器或 `gh-pages` 分支。`index.html` 中使用的是 `./assets/app.css` 与 `./assets/app.js` 相对路径，无需修改即可在子路径下工作。

---

## 二、目标浏览器与低配兼容

| 浏览器 | 版本 | 说明 |
| --- | --- | --- |
| Chrome / Edge（Windows、Linux） | 80+ | 推荐。Windows 版自带 H.264 / AAC 解码 |
| Firefox（Windows、Linux） | 90+ | 视频/音频解码依赖系统的 ffmpeg / GStreamer 组件 |
| Linux 开源 Chromium | 较新版本 | 常缺少 H.264 / AAC 专利解码器，MP4 可能无法播放，建议改用 WebM（VP8/VP9 + Vorbis/Opus）或 OGG / MP3 / WAV |

兼容性设计：

- 文件夹选择统一使用 `<input type="file" webkitdirectory multiple>`，**不使用** `showDirectoryPicker` 等 Chrome 专有 API。
- `MediaSource`、`navigator.storage.estimate()`、`navigator.storage.persist()`、`HTMLMediaElement.setSinkId`、Fullscreen API（含 Firefox 的 `webkitRequestFullscreen` 兼容名）等均先做特性检测，不支持时自动降级并在界面上说明。
- 导入时用 `canPlayType()` / `MediaSource.isTypeSupported()` 预判格式，列表标记「可播放 / 可能不支持」；真正播放失败时会在播放区显示明确的中文原因（例如缺少解码器、文件损坏、加载超时），不会卡在加载中。
- 媒体资源严格单一实例：节目音视频共用一个 `<video>`、图片用一个 `<img>`、HTML / 网页共用一个 `<iframe>`、角色音乐使用独立的单个隐藏 `<audio>`；切换节目时先 `pause()`、清空 `src` 并 `revokeObjectURL()`。同一时刻只有一路声音（仅淡出过渡允许约 0.5 秒重叠）。

### Linux 桌面使用建议

- 使用 **完整版 Chrome / Edge** 或 **Firefox**；若使用发行版自带的开源 Chromium，请把视频转成 **WebM（VP8/VP9 + Vorbis/Opus）**，音频可用 MP3 / OGG / WAV / FLAC。
- Firefox 需要系统装有 `ffmpeg` / `gstreamer` 解码插件才能播放 H.264/AAC 等格式。
- 可以在「播放设置」里关闭「大视频流式播放（MediaSource）」，强制使用 Blob 方式（较慢且占内存，但顺序无关）。
- 4GB 内存的老机器播放大视频时，请保持「大视频流式播放」开启，避免把整个文件读入内存。

---

## 三、功能与使用说明

### 1. 导入文件夹

- 点击「导入文件夹」，选择节目所在文件夹。浏览器会递归读取所有子文件夹，保留相对路径；扩展名大小写不敏感；中文、空格文件名均已处理。
- 识别的类型：

  | 类型 | 扩展名 | 播放方式 |
  | --- | --- | --- |
  | 音频 | `mp3` `wav` `ogg` `flac` `m4a` `aac` | 大字号歌名 + 大进度条 + 上一曲 / 播放暂停 / 下一曲 |
  | 视频 | `mp4` `webm` `mov` `mkv` | 铺满播放区，悬浮控制条；可切「仅播放音轨」 |
  | HTML | `html` `htm` | 以 `iframe` 沙箱（`allow-scripts allow-forms allow-modals allow-popups`）全屏加载 |
  | 图片 | `jpg` `jpeg` `png` `gif` `webp` | 可在播放区显示，也可作为开场 / 结束屏背景 |
  | 网页 | `.url` 快捷方式、手动添加的网址 | iframe 内嵌，或「跳转新窗口」 |

- `.url` 快捷方式：读取文件中的 `URL=` 行（或任意 `http(s)://` 链接），默认以「跳转新窗口」方式打开；在列表里点「改」可以改成 iframe 内嵌。
- 「添加网页」：手动输入名称、网址（不写协议自动补 `https://`）与打开方式。
- 导入进度浮层显示当前文件、已完成数量 / 总数与字节进度，可随时「取消导入」；取消后会回滚本次已写入的全部分片与节目记录。
- 导入前会用 `navigator.storage.estimate()` 检查剩余配额，空间可能不足时先弹窗确认。
- 节目按子文件夹分组显示；支持行内 **↑ / ↓ 同组排序**、**改（重命名 / 编辑网页）**、**删**。

### 2. 晚会流程（状态机）

阶段状态机：`开场屏 OPENING → 演出中 PLAYING ⇄ 过场 INTERLUDE → 结束屏 ENDING`。

- **开场屏（OPENING）**：有节目数据时默认进入。全屏覆盖层显示主标题、副标题、「开始晚会」按钮；可配置纯色背景或从已导入图片中选背景（`background-size: cover`，无动态效果）；「高级」里可指定一个已导入的 HTML 文件以 iframe 全屏展示（此时隐藏默认标题，保留「开始晚会」按钮，动画由 HTML 自行负责）。期间循环播放开场音乐，底部提供静音与音量小控件。点击「开始晚会」或按 `Enter` / 空格：开场音乐淡出并停止，进入过场。
- **过场（INTERLUDE）**：节目已停止、播放区没有正在播放的节目时处于此状态（刚点开始、手动停止、节目播完、从结束屏返回）。循环播放过场音乐，默认音量 **30%**（0–100% 可调）；播放区显示晚会标题与静态装饰。下一个节目一开始播放，过场音乐立即淡出停止（约 0.55 秒），节目结束后自动恢复。
- **演出中（PLAYING）**：播放区顶部悬浮显示当前节目名称、类型、相对路径，几秒无操作自动隐藏。
  - 音频：大字号歌名、进度条、上一曲 / 播放暂停 / 下一曲、停止（返回过场）、静音、音量。
  - 视频：铺满播放区，带控制条（进度、上一曲 / 播放暂停 / 下一曲 / 停止、仅播放音轨、静音、音量、全屏）。
  - HTML / 网页：iframe 铺满加载；「跳转新窗口」类型的网页点击时在新窗口打开，不打断当前正在播放的节目。
  - 按空格键切换播放 / 暂停（焦点在按钮或输入框时保留原生行为）。
- **结束屏（ENDING）**：播放区 / 过场时常驻醒目的「结束晚会」按钮；也可按 **Esc 连按两次**（1.5 秒内）或 **Ctrl+E / ⌘+E**，均会先弹出二次确认。确认后当前节目立即停止并释放，循环播放结束音乐，全屏显示结束屏：结束标题 + 副标题 + 背景（配置方式同开场屏）。
  - 「返回节目」：停止结束音乐，回到过场。
  - 「关闭晚会」：停止结束音乐，显示黑屏；黑屏上有「显示结束屏」按钮可恢复结束屏并重新播放结束音乐。
  - 如果结束音乐未开启循环，播完后会停在结束屏的静音状态。
- **自动连播**（流程设置，默认关闭）：开启后一个节目播放结束会自动播放下一个节目，不进入过场，也不播放过场音乐；关闭后停留在过场等待人工点击。自动连播按节目单顺序跳过「跳转新窗口」型网页。

### 3. 角色音乐

在「流程设置 → 角色音乐」中，开场、过场、结束三个角色分别可以：

- 从已导入的音频 / 视频（视频取音轨）中选择一首；支持 **试听**（再次点击停止）与 **清除**；
- 单独设置 **是否循环**（默认循环）与 **音量**（开场 / 结束默认 100%，过场默认 30%）；
- 过场另有「过场音乐总开关」：关闭后过场阶段静音（节目结束仍回到过场，但不出声）。

**导入时自动识别**（只填充当前为空的角色；文件名和文件夹名均不区分大小写）：

| 角色 | 文件名前缀 | 子文件夹名 |
| --- | --- | --- |
| 开场音乐 | `开场*`、`opening*`、`intro*` | `开场`、`_opening` 等 |
| 过场音乐 | `过场*`、`interlude*`、`transition*`、`bgm*` | `过场`、`_interlude` 等 |
| 结束音乐 | `结束*`、`ending*`、`outro*`、`finale*` | `_ending` 等 |

- 命名示例：`开场曲.mp3`、`opening.mp3`、`intro.mp3`、`过场/bgm.wav`、`_opening/序曲.wav`、`ending.wav`、`结束曲.mp3`。
- 角色音乐在节目列表中仍作为普通节目显示，带「开场音乐 / 过场音乐 / 结束音乐」标签，可正常点播。
- 若对应文件被删除或缓存被清空，该角色会自动置空并提示重新选择。

### 4. 缓存管理与本地持久化

- 所有导入内容保存在浏览器 **IndexedDB**（数据库 `stage-player-db` v1）：
  - `programs`：节目清单元数据（名称、类型、相对路径、大小、顺序、手动添加的网址等）；
  - `chunks`：文件内容按 **5MB 一片** 存储，主键为 `${programId}:${6 位补零序号}`，带 `programId` 索引；
  - `meta`：`flowConfig`（开场 / 结束屏、角色音乐等）与 `appState`（阶段、当前节目、进度、是否已关闭晚会、仅音轨设置）。
- 播放时按需读取分片；`assembleBlobFromChunks()` 逐片读取并拼成 Blob 后 `URL.createObjectURL`。导入、播放全程不会一次性把大文件读入内存。
- **缓存与访问源（origin）绑定**：`https://user.github.io` 与 `http://127.0.0.1:4173`、不同仓库路径 / 域名之间互不相通，换域名或端口后需要重新导入。
- 「缓存管理」面板：
  - 显示节目缓存占用、节目数量、浏览器报告的用量与配额；
  - 显示每个节目占用空间 / 相对路径，可删除单个条目（同时从节目列表移除，并清空引用它的角色音乐或背景配置）；
  - 「一键清空缓存」需二次确认，清空全部节目、分片、流程配置与角色音乐，回到初始导入状态；
  - 「请求持久化存储」调用 `navigator.storage.persist()`，降低浏览器在空间紧张时自动清理缓存的概率（是否授予由浏览器决定）。
- 刷新或重新打开浏览器后自动恢复：节目列表、缓存、流程配置、所处阶段（开场屏 / 演出中 / 过场 / 结束屏）、上次播放的节目与进度、仅音轨设置。

### 5. 大视频与流式播放（MediaSource）

- 视频文件 **大于 64MB** 且「播放设置 → 大视频流式播放（MediaSource）」开启时：
  1. 读取首片，探测真实编码：MP4/MOV 从 `avcC` 盒子读取精确的 H.264 profile/level 与 `mp4a` 音轨；WebM/MKV 读取 `V_VP8` / `V_VP9` / `A_OPUS` / `A_VORBIS`，生成匹配的 MIME 候选；
  2. 用 `MediaSource` + `SourceBuffer` 逐片 `appendBuffer`（5MB 一片），后台按背压节流（播放中最多领先约 24 秒、暂停时约 40 秒），播过的区间会自动 `remove()` 释放解码内存；
  3. WebM 追加时会按 Cluster 边界对齐（Chrome 的 MSE 要求每次追加从 Cluster 开头开始）；
  4. 任一环节失败会自动切换到「分片拼接 Blob + objectURL」并给出提示，不会中断播放。
- 流式播放期间进度条只能拖到已缓冲的区间；播过并被清理的片段无法回拖（会提示）。需要任意拖动时可在「播放设置」里关闭流式开关（代价是 Blob 方式会把整个文件读入内存）。
- 中小视频、所有音频、图片、HTML 始终走分片拼接 Blob 方式。
- 实测：约 71MB 的 WebM 与碎片化 MP4 均走 MediaSource 流式播放，切换节目后 `src` 清空、objectURL 撤销；反复切换 20 次后页面 `audio` / `video` 元素数量与 JS 堆无明显增长。

---

## 四、快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Enter` / 空格 | 开场屏：开始晚会 |
| 空格 | 演出中：播放 / 暂停（焦点在按钮、输入框时不拦截） |
| `Esc` 连按两次（1.5 秒内） | 弹出「结束晚会」确认 |
| `Ctrl+E` / `⌘+E` | 弹出「结束晚会」确认 |
| `Esc` | 关闭当前弹窗或抽屉（文本输入中不触发结束晚会） |

---

## 五、目录结构

```
.
├── index.html                  页面结构（相对路径引入 ./assets/*）
├── styles/app.css              深色舞台样式（rem 相对单位，低配友好）
├── public/.nojekyll            原样复制到 dist/
├── src/
│   ├── main.ts                 应用入口：StageApp 状态机、导入编排、角色音乐协调、快捷键、持久化
│   ├── appTypes.ts             AppApi 接口（各 UI 模块与应用层的契约）
│   ├── types.ts                领域类型（Program / FlowConfig / PersistedState 等）
│   ├── constants.ts            常量、默认流程配置、角色自动识别规则
│   ├── utils.ts                通用工具（特性检测、setSinkId、格式化、URL 规范化等）
│   ├── storage/                IndexedDB 封装（idb.ts）与业务仓库（repository.ts：分片读写、拼接、清空、meta）
│   ├── importer/               文件夹扫描、分片导入与回滚（folderImporter.ts）、解码能力检测与 MSE 探测（capability.ts）
│   ├── player/                 节目播放器（playerManager.ts）与 MediaSource 流式播放（mediaSourceStream.ts）
│   ├── flow/                   角色音乐播放器（roleAudio.ts：单 audio、淡入淡出、试听）
│   └── ui/                     节目列表、播放区视图、缓存 / 流程 / 设置面板、弹窗与轻提示（dom / feedback）
├── scripts/
│   ├── build.mjs               tsc 编译 → Rollup 打包 → 拷贝静态资源到 dist/
│   └── serve.mjs               本地预览静态服务器
└── .github/workflows/deploy.yml  构建并部署到 GitHub Pages
```

---

## 六、已知限制

- **缓存与 origin 绑定**，更换域名、端口或仓库路径后需要重新导入；清除浏览器站点数据会清空缓存（可请求持久化存储降低被自动清理的概率）。
- **自动播放策略**：浏览器可能拦截无用户手势的音频/视频播放。开场屏会显示「点击任意处开启声音」，播放区会显示点击继续提示；首次点击后恢复播放。角色音乐音量调节属于静音/淡入淡出控制，不能绕过浏览器的自动播放限制。
- **MediaSource 仅支持可顺序追加的封装**：`faststart`（`moov` 在文件开头）的 MP4 / 碎片化 MP4、WebM 可流式播放；`moov` 在文件末尾的 MP4、以及多数 MOV / MKV 无法流式初始化，此时会直接或自动回退为 Blob 方式。流式播放中不能回拖到已被清理的区间。
- **MOV / MKV 支持有限**：取决于容器与编码，建议统一转为 MP4（H.264/AAC）或 WebM（VP8/VP9 + Vorbis/Opus）。
- **Linux 开源版 Chromium / Firefox 的解码能力**依赖系统组件，某些格式会标记「可能不支持」并在播放时给出错误原因。
- **音频输出设备选择**（`setSinkId`）仅 Chromium 系桌面浏览器支持；Firefox 90+ 没有该接口，界面会显示「不支持切换输出设备」。设备名称可能因权限只显示为「输出设备」。
- 网页型节目的内嵌（iframe）取决于目标站点的 `X-Frame-Options` / CSP 设置，对方禁止内嵌时请改用「跳转新窗口」。
- 当前仅针对桌面大屏与鼠标 / 键盘操作设计，未适配手机触控布局。
- 角色音乐淡入淡出由 50ms 定时器步进修改 `volume` 实现；在后台标签页中浏览器会节流定时器，可能影响后台播放时的淡出精度。
