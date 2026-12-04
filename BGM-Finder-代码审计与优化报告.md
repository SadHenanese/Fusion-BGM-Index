# BGM Finder（FBI）代码审计与底层优化报告

- 项目：BGM Finder（项目代号 FBI，Electron + React + TypeScript / Python FastAPI）
- 日期：2026-11-24
- 执行方式：全项目静态审计 → 分批重构 → 构建/接口/UI 回归 → 复查
- 核心约束：不改 UI、不改业务规则、不改数据结构、不加新功能、不新增技术栈

---

## 一、执行摘要

本次对前端 `src`（29 个文件、5201 行）与后端 `backend/app`（34 个文件、5495 行）做了逐文件审计，并对确认无调用方或存在重复实现的部分执行了真实代码修改。

- 修改既有文件 **34 个**，新增共享模块 **5 个**，配置改名 **1 个**，删除无用依赖清单 **1 个**，清理编译产生的 `__pycache__` **33 个**（以上为重构阶段；后续缺陷修复另改 8 个源文件）。
- 重构阶段代码净减少 **314 行**（新增 283 / 删除 597）；`src` 由 5220 → 5201 行，`backend/app` 由 5779 → 5495 行。
- 前端生产构建（含后续缺陷修复的最终产物）：JS **303.18 kB**、CSS **31.13 kB**（gzip 95.81 / 6.63 kB）；相对重构前基线 JS +0.24 kB、CSS −0.08 kB。
- 后端删除 **6 个无消费者端点**，前端删除对应的 4 个 API 封装；后续修复新增 **1 个批量删除收藏端点**，并给收藏列表响应增加可选 `allIds` 字段（不改变原有字段）。
- 验证结果：TypeScript 双配置检查通过、生产构建通过、后端编译/导入通过、**23 项接口冒烟全部通过**、真实国内搜索、UI 端到端 0 控制台错误、跨收藏夹心形与收藏内搜索清空回归通过、Electron 生产启动成功。
- 所有修改保留原有 UI 文案、布局与交互；后续修复均为缺陷纠正（调性筛选、收藏批量清空、跨夹心形、过期异步响应、播放器时间码、错误处理等）。

> 说明：本次没有在重构前采集运行时耗时/内存基线，因此**不提供“重构前后运行速度提升 X%”这类结论**；报告中的运行时数字全部是重构后实测值。

---

## 二、审计范围与方法

### 覆盖范围

- 前端：`src/App.tsx`、`components/`（14 个组件）、`store/useStore.ts`、`lib/`（api、audioEngine、dragExport、trackFilters、platforms、favoriteStatus、openExternal、scenePresets、scoreGuidance）、`types.ts`、`index.css`、`main.tsx`
- 后端：`main.py`、`config.py`、`database.py`、`net.py`、`translator.py`、`search/orchestrator.py`、`search/registry.py`、`routers/`（search/library/audio/download）、`search/adapters/`（15 个平台适配器 + base）
- 工程：`package.json`、`tsconfig*.json`、`vite.config.ts`、`tailwind.config.js`、`postcss.config.js`、`electron/main.cjs`、`electron/preload.cjs`、`platforms.json`、`run.py`
- 数据：现有 SQLite 库结构、收藏/历史/缓存读写路径、打包资源规则

### 方法

1. 逐文件阅读 + 全仓引用检索，确认每个可疑符号的真实调用链、路由注册、动态引用与配置引用。
2. 对“看起来没被调用”的代码，先在前端全仓 Grep、后端路由表与导入链中确认，再决定删除。
3. 以「小批次修改 → 类型检查/构建 → 接口冒烟」为循环，避免一次性大改后难以定位问题。
4. 使用改动前的完整快照 `backup-baseline` 做文件/行级对比（项目本身没有 git 仓库）。

---

## 三、审计发现与处置

### 1. 重复实现与“多重真相源”

| 问题 | 处置 |
| --- | --- |
| `App.tsx` 与 `ResultList` 对同一批结果各做一次 filter + sort | 过滤收敛到 `App` 的 `useMemo` 一次，`ResultList` 只负责排序，工具栏与列表共用同一份 `filteredTracks` |
| `fmtDuration` / `fmt` 在三处各写一套 | 新增 `lib/format.ts`：`formatDuration` / `formatClock`，三处统一调用 |
| 来源角色的顺序、短标签、筛选标签在两个组件重复 | 新增 `lib/platformRoles.ts`，保留“来源条短标签”和“筛选面板完整标签”两套文案差异，只统一角色集合与排序权重 |
| 三处 `isCurrent` 判断 + 行组件订阅整个 `queue/favorites` | 新增 `store/selectors.ts` 的 `useCurrentTrackId()`，只订阅派生出的字符串 ID |
| 后端 `audio.py`、`download.py` 两份完全相同的 `_find_ffmpeg` | 新增 `backend/app/media.py` 的 `find_ffmpeg()`，两处共用 |
| 后端多处函数内重复 `try: import translator...` | 统一提升为模块顶层导入，去掉 6+ 处内层 try-import |
| 搜索结果写入数据库逐条 `execute` | `upsert_tracks` 改为一次 `executemany` |

### 2. UI 已删除 / 从未接线的底层残留

已确认无任何调用方后删除：

- 前端：`store` 的 `setPosition/setDuration/setPlaying`；`ui` 的 `MenuLabel/MenuDivider`；`scenePresets` 的 `eyebrow/icon/SceneIcon/getScenePreset`；`audioEngine` 的 `stop/currentTime/duration`；`api` 的 `fts/analyze/translate/checkDownload`；`preload` 的 `isElectron`；`ResultToolbar` 多余的 `trackCount` 订阅。
- 后端端点（桌面应用私有服务，无外部消费者）：
  - `POST /api/search`（非流式测试端点）
  - `GET /api/translate`
  - `POST /api/cache/clear`
  - `GET /api/library/search`（FTS）
  - `POST /api/audio/analyze`（librosa，无 UI 调用）
  - `POST /api/download/check`（前端改为纯函数本地判断，规则完全一致）
- 数据库：从 schema 移除 `tracks_fts` 虚拟表、`fts_search()`、`get_track()`。**旧库中已存在的 `tracks_fts` 表保持原样、不执行 DROP**，不影响历史数据读取。
- 配置：删除 `config.get_platform()`；删除 `translator` 的 `API` 别名与 `EN_ZH`；删除 `orchestrator` 的 `filter_sort_paginate()` 与未使用的 `MAX_RESULTS_PER_PLATFORM` 导入；删除适配器基类未被调用的 `get_detail/get_metadata/get_preview/get_cover/unsupported` 及三个平台里重复的 `get_preview` 覆写。

### 3. 状态、事件与渲染

- `ResultRow` 原先每行挂载都会 `POST /api/download/check`。滚动一屏 20+ 行就是 20+ 次请求，属于典型的“列表渲染触发网络”。现改为纯函数 `canDownload(track)`（`!!previewUrl && previewSupported !== false`），与旧后端规则逐条对齐，请求数从“每行一次”降为 **0**。
- `FavoritesView` 的派生列表与选中集合补 `useMemo`，避免每次父级渲染重新计算。
- `SearchBar` 的范围/模式选项提升为模块级常量，避免每次渲染重新 `map`。
- `SearchBar` 的 Enter 增加 `e.nativeEvent.isComposing` 判断，避免中文输入法确认候选词时误触发搜索。
- `TrackDetailDrawer` 的复制提示 `setTimeout` 改为 ref 持有，并在卸载时清理。
- `store.init` 增加 `initStarted` 守卫，避免 React StrictMode 下重复初始化、重复拉取。
- 后端 `_SearchSession.register` 给任务加 `add_done_callback(self.tasks.discard)`，避免长期运行后任务集合只增不减；无平台、命中缓存两条提前返回路径清理 `_active_session`，避免并发搜索留下悬挂会话。
- `TitleBar` 的模板字符串 className 改为 `cn`，统一条件类名写法。

### 4. CSS / Tailwind / 工程配置

- 删除 `index.css` 中未被使用的 `hairline-b` / `hairline-t`。
- 删除 Tailwind 中未被使用的 `raised`、`accent.hover`、自定义 `rounded-xl`、`shadow.float`、`spin` keyframes。
- `tsconfig` 原先使用 project references + `tsc -b`，每次检查都会在根目录生成 `vite.config.js`、`vite.config.d.ts`、`*.tsbuildinfo`。其中 `vite.config.js` 会被 Vite 优先加载，属于真实隐患（改 `vite.config.ts` 可能不生效）。现改为两个独立 `noEmit` 配置分别检查，构建脚本改为 `npm run typecheck && vite build`，不再产生任何编译副产物。
- `postcss.config.js` 改名 `postcss.config.mjs`，消除 `MODULE_TYPELESS_PACKAGE_JSON` 警告。
- `package.json` 的 `build.files` 与 `extraResources` 重复打包 `backend/**` 与 `platforms.json`。现 `files` 只保留 `dist/**` 与 `electron/**`，后端与平台配置统一由 `extraResources` 提供，安装包不再重复携带两份后端。
- 删除 `backend/requirements-analysis.txt`（仅旧 librosa 分析端点使用；运行时 `requirements.txt` 未包含它）。

---

## 四、架构调整说明

### 前端

```
App.tsx
  ├─ useMemo(filterTracks)  ← 唯一过滤入口
  ├─ ResultToolbar(count=filtered.length, total=tracks.length)
  └─ ResultList(filtered) → useMemo(sortTracks) → 虚拟列表

lib/format.ts          展示格式化（时长/进度）
lib/platformRoles.ts   来源角色顺序与两套标签
lib/download.ts        canDownload 纯函数 + 统一提示文案
store/selectors.ts     useCurrentTrackId 窄订阅
```

- 业务数据流仍是原链路：`api.searchStream → handleEvent → tracks/platformStates`，没有引入新的状态库或请求层。
- 组件通信仍是 zustand + props，没有改成 Context/事件总线，避免为重构而重构。
- 删除的只是“同一事实的第二个计算点”，不是功能。

### 后端

```
routers/            只做 HTTP 参数解析与响应
search/orchestrator 负责编排、缓存、会话与去重
search/adapters     平台适配（统一 BaseAdapter）
media.py            ffmpeg 定位（audio/download 共用）
database.py         SQLite 读写（批量写、旧库兼容迁移）
translator.py       词典 + 在线翻译（短语表 lru_cache）
```

- 端点数量减少，但保留的端点路径、参数、响应结构未变。
- 数据库 schema 只做了“不再创建新 FTS 表”，没有删除旧表、没有改列、没有迁移数据。
- 打包资源路径未改：`ROOT/backend`、`ROOT/platforms.json`、`ROOT/assets/drag-icon.png` 的解析规则保持不变。

---

## 五、验证与实测数据

### 构建与静态检查

| 项目 | 结果 |
| --- | --- |
| `npm run typecheck`（`tsc -p tsconfig.json --noEmit` + `tsc -p tsconfig.node.json --noEmit`） | 通过，无错误 |
| `npm run build`（typecheck + `vite build`） | 通过，2.29s |
| 产物（本轮 bugfix 后最终构建） | `dist/index.html` 0.69 kB；CSS 31.13 kB（gzip 6.63）；JS 303.18 kB（gzip 95.81） |
| 重构前基线产物 | CSS 31.21 kB；JS 302.94 kB |
| 与基线对比 | CSS −0.08 kB；JS +0.24 kB（后续缺陷修复新增守卫与收藏端点所致，不影响功能验收） |
| `python -m compileall app run.py` | 通过，exit 0 |
| `from app.main import app` | 通过，路由注册正常 |

### 后端接口冒烟（隔离 `BGM_DATA_DIR`，未触碰真实收藏库）

23/23 通过：

- `GET /api/health`、`GET /api/platforms`（26 个平台）、`GET /api/platforms/connections?scope=domestic`
- 收藏夹：列表 → 新建 → 改名 → 删除
- 收藏：新增 → 列表（字段往返：bpm/key/previewSupported、`allIds` 跨夹全量 ID）→ 状态/备注更新 → 批量状态 → 批量删除（实际删除数）→ 单条删除
- `GET /api/library/history`
- `POST /api/download/prepare`（空地址 / 非法 scheme 均返回可展示错误）
- `GET /api/audio/proxy`（非法地址 400）
- `POST /api/search/stream`（空关键词返回 `done` + 提示）

### 真实网络搜索（国内档，隔离数据库）

| 场景 | 结果 |
| --- | --- |
| 冷启动搜索 `summer`（domestic） | 5.26s，177 条，6 个平台事件，`partial=false` |
| 同关键词再次搜索 | 0.00s，命中本地缓存（后端 `tookMs=1`） |
| `POST /api/search/retry`（netease） | 40 条，字段完整 |

### UI 端到端（隐藏 Electron 窗口加载真实 `dist`）

- 切换到「国内」档，输入 `summer`，点击「搜索」
- 结果：虚拟列表实际渲染 18 行（`下载音频`/`曲目详情` 按钮各 18 个）
- 后端 `lastTook` 3.38s
- 控制台错误：**0**
- 页面文本完整（搜索栏、场景、26 个平台、收藏夹、播放器均在），无错误横幅
- 跨收藏夹状态：收藏首条 → 新建空收藏夹并切过去 → 回搜索页，首条心形仍为「取消收藏」
- 收藏内搜索清空：关键词过滤出 3 行 → 清空当前列表，请求从 3 次 `/folders` 降为 1 次；清空后 0 行、0 首、空态正常
- 播放器快进：暂停后连续 40 次 → 时间码停在 `2:37 / 2:37`，未超过总时长

### 启动与渲染

- Electron 生产模式启动：后端 0.5s 内健康检查通过，窗口标题 `BGM Finder`。
- 独立渲染冒烟：200 个 DOM 节点、`window.electronAPI` 存在、0 控制台错误。

> 以上为重构后单次/少量实测，网络搜索耗时受网络与平台响应影响，不作为稳定性能承诺。

---

## 六、修改规模

> 下表是**重构阶段**的统计快照；后续缺陷修复另外修改了 8 个源文件（见第十节），未重新计算全量 LOC 差值，避免把两阶段数据混在一起。

| 类别 | 数量 |
| --- | --- |
| 修改既有源码/配置文件 | 34 |
| 新增模块 | 5（`format.ts`、`platformRoles.ts`、`download.ts`、`selectors.ts`、`media.py`） |
| 配置改名 | 1（`postcss.config.js` → `postcss.config.mjs`） |
| 删除文件 | 1（`backend/requirements-analysis.txt`） |
| 清理编译副产物 | 33 个 `__pycache__`；`vite.config.js`、`vite.config.d.ts`、`*.tsbuildinfo` 已不再生成/已删除 |
| 行级变更 | +283 / −597（净 −314） |
| 前端 LOC | 5220 → 5201 |
| 后端 LOC | 5779 → 5495 |
| 删除后端端点 | 6 |
| 新增第三方依赖 | 0 |

修改文件清单：

- 前端：`App.tsx`、`components/{FavoritesView,PlatformStrip,Player,ResultList,ResultRow,ResultToolbar,SearchBar,TitleBar,TrackDetailDrawer}.tsx`、`components/ui/index.tsx`、`index.css`、`lib/{api,audioEngine,scenePresets}.ts`、`store/useStore.ts`、`types.ts`
- 后端：`config.py`、`database.py`、`routers/{audio,download,library,search}.py`、`search/adapters/{base,kugou,netease,qqmusic}.py`、`search/orchestrator.py`、`translator.py`
- 工程：`electron/preload.cjs`、`package.json`、`tsconfig.json`、`tsconfig.node.json`、`tailwind.config.js`

---

## 七、仍然存在的问题与风险（本次刻意未改）

1. **收藏页未虚拟化**：`FavoritesView` 仍一次性渲染全部收藏。当前没有大数据量证据，贸然改虚拟列表会影响多选、滚动与拖拽交互，风险高于收益。
2. **批量操作会触发多次刷新**（本轮已修复）：`clearVisible` 已改为单次 `POST /api/library/favorites/bulk-remove` + 一次 `loadFolders`；当前 `folderCalls=1`，见第十节。
3. **平台显示名存在两套来源**：`platforms.json` 与 `lib/platforms.ts` 的 `PLATFORM_LABELS` 重复。但调色板是 UI 专用（与 JSON 品牌色不同），删除前端标签会导致离线/收藏页显示平台 ID，故保留。
4. **安全面遗留**：Electron `webSecurity: false`、后端 CORS `allow_origins=["*"]`。这是为了让本地应用直接加载平台封面/音频，收紧需要重新设计代理与 CSP，属于独立安全改造。
5. **打包会把 `backend/data` 一起带入 `extraResources`**：安装包可能携带当前开发机的收藏库，且数据库写在安装目录。正确做法是打包时排除 `backend/data` 并把数据目录迁到用户目录，但这涉及历史数据迁移，本次未动。
6. **`/api/download/file` 的 `platform` 参数未使用**：前端下载 URL 仍会传该参数，保留是为了不改现有 URL 契约。
7. **异常处理风格仍不统一**：下载/音频代理里存在多处 `except Exception` 兜底并转成用户可读字符串。这些是刻意的“不把堆栈抛给前端”，但缺少统一错误码/日志分级。
8. **`useStore.ts` 仍偏大（630 行）**：已比原来少 51 行，但仍是单一 store。拆分 slices 会触及所有组件订阅，风险高，未做。
9. **`orchestrator.py` 仍偏大（766 行）**：编排、缓存、语言、去重、会话都在一个模块。进一步拆分需要完整回归各平台，未在本次冒险。
10. **项目没有 git 仓库**：只能依赖 `backup-baseline` 快照回滚；建议后续接入版本控制。
11. **未验证项**：海外平台真实搜索、音频实际出声、拖拽到 DAW/桌面、安装包构建（`electron-builder`）、长时间运行内存曲线、多显示器下的窗口行为。这些不代表有问题，只是本次没有条件/必要做全量验证。

---

## 八、回滚方式

改动前完整快照位于：

`C:\Users\Administrator\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\.sessions\38456178931057666\agents\m_0cwGcFyod73\backup-baseline`

包含 `src`、`backend/app`、`run.py`、`electron`、`assets`、`platforms.json`、`package.json`、`tsconfig*`、`tailwind.config.js`、`vite.config.ts`、`postcss.config.js`、`index.html`、`.gitignore`。如需回滚，按同名路径覆盖即可；数据库未做任何结构删除。

---

## 九、结论

重构阶段没有增加功能，也没有改变正常路径下的用户可见行为，完成的是：

- 把“同一件事算两遍/写两套”的地方收敛为单一实现；
- 把“UI 已经不要、底层还留着”的端点和代码真正删掉；
- 把每行结果一次网络请求改成纯函数判断；
- 把后端重复的 ffmpeg 定位、重复导入、逐条写库、会话泄漏点修掉；
- 把会生成 `vite.config.js` 的构建配置改成不会产生副产物的双 `tsc --noEmit`；
- 把打包里重复携带的后端与平台配置去掉一份。

重构阶段代码量净减少 314 行，后端 LOC 减少约 4.9%，构建、类型检查、接口冒烟、真实搜索与 UI 端到端均通过。后续缺陷修复使前端产物相对基线变为 **+0.24 kB**（303.18 kB），CSS 仍少 0.08 kB；这是为修复真实交互缺陷付出的体量，未引入新依赖。剩余问题集中在“需要产品级决策或大数据量验证”的收藏页虚拟化、安全收紧、数据目录迁移与更大的模块拆分，已在第七节列出，未做未经证实的改动。

---

## 十、后续 BUG 修复记录（本轮）

> 原则：只改缺陷与竞态保护，不改变现有 UI 与数据库结构；新增内容仅为可选的 `allIds` 响应字段、一个批量删除端点和内部请求代次状态。验证数据均为本机隔离 `BGM_DATA_DIR` 下的实测值。

| # | 缺陷 | 根因 | 修复 | 验证 |
| --- | --- | --- | --- | --- |
| 1 | 调性筛选漏掉 `Cm/Fm/Bm/Dm` 等常见写法 | `/\bmin\b|\bm\b/` 匹配不到紧凑的小调写法 | `lib/trackFilters.ts` 归一化后同时识别 `minor/小调`、`Cm/C#m/Cmin`，大调同理 | UI 小调筛选 6 条：`Cm/Fm/Bm/E Flat Minor/Dm/F#m`；大调 5 条 |
| 2 | 收藏页「清空当前列表」发 N 次删除和 N 次刷新 | 逐条调用 `removeFavorite` + 每次 `loadFolders` | 后端新增 `POST /api/library/favorites/bulk-remove`（`executemany`）；前端单次调用、成功后统一刷新一次 | 清空 3 条时 `/folders` 请求 3 → 1，清空后空态正常 |
| 3 | 搜索页心形在其他收藏夹已收藏时显示为空 | `refreshFavorites` 把 `favoriteIds` 覆盖成当前收藏夹子集 | `GET /api/library/favorites?folderId=` 额外返回跨夹 `allIds`；store 用它构建全量 `favoriteIds` | 收藏首条 → 切到空收藏夹 → 回搜索页，首条仍显示「取消收藏」 |
| 4 | 收藏内搜索的旧请求晚到覆盖新结果 | 搜索 effect 无过期标记 | `FavoritesView` 用 `cancelled` 丢弃关键词/收藏夹变化后的旧响应 | 快速改关键词不再回跳旧结果；0 控制台错误 |
| 5 | 收藏内搜索状态下清空列表，旧行仍留在页面 | `baseItems` 取 `searchItems`，清空只更新 `favorites` | 增加 `favoritesRevision` 触发重取，并在清空/批量状态时同步本地行 | 修复前 3 行/页头 3 首但收藏夹计数 0；修复后 0 行/0 首/空态正常 |
| 6 | 新搜索/取消后旧流事件、旧重试结果可能写入新状态 | 异步响应没有代次校验 | store 增加 `searchEpoch`、按平台的 `retryEpochs`、`favoritesEpoch` | 搜索/取消/重试/收藏夹切换流程冒烟通过，0 控制台错误 |
| 7 | 网络自检失败产生未处理 Promise 拒绝 | `try/finally` 没有 `catch` | `Sidebar` 捕获错误并写入统一错误提示 | 代码审查 + 构建/类型检查通过（后端正常时不触发） |
| 8 | 暂停后连续快进，播放器时间码可超过总时长 | 键盘快进只做下限保护，且 `duration` 可能尚未从 `loadedmetadata` 写入 | `seek` 按「音频时长 → 当前曲目时长」兜底夹取 | 连续快进 40 次后 `2:37 / 2:37` |
| 9 | 批量删除返回的 `removed` 把不存在的 ID 也计入 | `remove_favorites()` 直接 `return len(ids)` | 返回 SQLite 实际 `rowcount` | 不存在 ID → `removed=0`；存在 1 条 → `removed=1` |
| 10 | 缓存命中的搜索不更新历史顺序 | 缓存分支提前 `return`，未调用 `add_history` | 命中缓存时也写一次搜索历史 | 搜索 `summer` → `ocean` → 再搜 `summer`（缓存命中），历史顺序为 `summer, ocean` |

本轮修改文件（8 个源文件）：`src/lib/trackFilters.ts`、`src/components/FavoritesView.tsx`、`src/components/Sidebar.tsx`、`src/store/useStore.ts`、`src/lib/api.ts`、`backend/app/database.py`、`backend/app/routers/library.py`、`backend/app/search/orchestrator.py`。

最终回归：`npm run typecheck` / `npm run build` 通过；后端 `compileall` 通过；隔离后端接口冒烟 23/23；主 UI 流程（搜索 → 播放 → 收藏 3 条 → 清空）0 控制台错误、清空后 0 行；跨收藏夹心形与收藏内搜索清空均通过。
