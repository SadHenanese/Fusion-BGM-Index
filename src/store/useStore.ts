import { create } from 'zustand'
import { api } from '@/lib/api'
import { audioEngine } from '@/lib/audioEngine'
import { prefetchTrackFile } from '@/lib/dragExport'
import { readPosition, writePosition } from '@/lib/playbackMemory'
import type {
  AdvancedFilters, Folder, FavoriteStatus, HistoryItem, PlatformInfo, PlatformState, SearchEvent,
  SortKey, Track, SearchScope, SearchProfile, Translation,
} from '@/types'
import { DEFAULT_ADVANCED_FILTERS } from '@/lib/trackFilters'
import type { ScenePreset } from '@/lib/scenePresets'

type View = 'search' | 'favorites'

interface AppState {
  // 基础
  ready: boolean
  backendOk: boolean
  platforms: PlatformInfo[]
  platformMap: Record<string, PlatformInfo>
  view: View

  // 搜索
  keyword: string
  scope: SearchScope
  bilingual: boolean
  searchProfile: SearchProfile
  scoreIntent: ScenePreset | null
  scoreKeyword: string | null
  activeScoreQuery: string | null
  translation: Translation | null
  sort: SortKey
  platformFilter: string[]
  advancedFilters: AdvancedFilters
  searching: boolean
  tracks: Track[]
  platformStates: PlatformState[]
  lastTook: number
  hint: string
  error: string
  connectionResults: Array<{ id: string; reachable: boolean; httpStatus?: number; error?: string }>
  checkingConnections: boolean
  abort: AbortController | null
  completedPlatforms: number
  totalPlatforms: number

  // 详情
  detailTrack: Track | null

  // 拖出文件时的轻提示（准备中 / 失败原因）
  dragNotice: { text: string; tone: 'info' | 'error' } | null

  // 收藏 / 历史
  favorites: Track[]
  folders: Folder[]
  activeFolder: number | null
  history: HistoryItem[]
  favoriteIds: Set<string>
  /** 收藏数据版本：每次本地增删改后自增，收藏页搜索据此丢弃旧列表 */
  favoritesRevision: number

  // 播放器
  queue: Track[]
  currentIndex: number
  playing: boolean
  position: number
  duration: number
  volume: number
  /** 试听倍速，仅影响播放，不改变文件 */
  rate: number

  // actions
  bindEngine: () => void
  init: () => Promise<void>
  setView: (view: View) => void
  setKeyword: (v: string) => void
  setSearchScope: (scope: SearchScope) => void
  setSearchProfile: (profile: SearchProfile) => void
  applyScenePreset: (preset: ScenePreset) => Promise<void>
  clearScoreIntent: () => void
  checkConnections: () => Promise<void>
  toggleBilingual: () => void
  setSort: (v: SortKey) => void
  togglePlatformFilter: (id: string) => void
  setPlatformFilter: (ids: string[]) => void
  clearPlatformFilter: () => void
  setAdvancedFilters: (patch: Partial<AdvancedFilters>) => void
  resetAdvancedFilters: () => void
  doSearch: (force?: boolean) => Promise<void>
  cancelSearch: () => void
  retryPlatform: (id: string) => Promise<void>
  openDetail: (track: Track) => void
  closeDetail: () => void
  setDragNotice: (text: string | null, tone?: 'info' | 'error') => void
  refreshFavorites: () => Promise<void>
  toggleFavorite: (track: Track) => Promise<void>
  removeFavorites: (trackIds: string[]) => Promise<void>
  updateFavoriteMeta: (trackId: string, patch: { status?: FavoriteStatus; note?: string }) => Promise<void>
  bulkUpdateFavoriteStatus: (trackIds: string[], status: FavoriteStatus) => Promise<void>
  loadFolders: () => Promise<void>
  createFolder: (name: string) => Promise<void>
  renameFolder: (id: number, name: string) => Promise<void>
  deleteFolder: (id: number) => Promise<void>
  setActiveFolder: (id: number | null) => void
  loadHistory: () => Promise<void>
  clearHistory: () => Promise<void>
  searchFromHistory: (keyword: string) => void
  searchWithQuery: (query: string, duration?: number | null) => void

  playTrack: (track: Track, queue?: Track[]) => Promise<void>
  togglePlay: () => Promise<void>
  next: () => Promise<void>
  prev: () => Promise<void>
  seek: (v: number) => void
  setVolume: (v: number) => void
  cycleRate: () => void
  notifyEnded: () => void
}

let engineBound = false
let initStarted = false
let suppressEngineError = false
/** 播放请求代次：新的一次点击/切歌会让旧的加载循环作废，避免连续点歌时互相抢源 */
let playEpoch = 0
/** 搜索代次：新一轮搜索/取消后，上一轮的流式事件与重试结果一律丢弃 */
let searchEpoch = 0
/** 收藏刷新代次：快速切换收藏夹时，只采信最后一次请求的响应 */
let favoritesEpoch = 0
/** 单平台重试代次：同一平台连续重试时，旧响应不能覆盖新响应 */
const retryEpochs = new Map<string, number>()
/** 连接自检代次：快速切换搜索范围时，旧 scope 的可达性结果不能覆盖新 scope */
let connectionsEpoch = 0

/** 读取上次选择的搜索范围；非法值或读取失败时回落到默认「海外」。 */
function readSavedScope(): SearchScope {
  try {
    const raw = localStorage.getItem('bgm.scope')
    if (raw === 'domestic' || raw === 'overseas' || raw === 'all') return raw
  } catch { /* 无 localStorage 时使用默认值 */ }
  return 'overseas'
}

function readSavedRate(): number {
  try {
    const raw = Number(localStorage.getItem('bgm.rate'))
    if ([0.5, 0.75, 1, 1.25, 1.5].includes(raw)) return raw
  } catch { /* 无 localStorage 时使用默认倍速 */ }
  return 1
}

export const useStore = create<AppState>((set, get) => ({
  ready: false,
  backendOk: false,
  platforms: [],
  platformMap: {},
  view: 'search',

  keyword: '',
  scope: readSavedScope(),
  bilingual: true,
  searchProfile: 'score',
  scoreIntent: null,
  scoreKeyword: null,
  activeScoreQuery: null,
  translation: null,
  sort: 'relevance',
  platformFilter: [],
  advancedFilters: DEFAULT_ADVANCED_FILTERS,
  searching: false,
  tracks: [],
  platformStates: [],
  lastTook: 0,
  hint: '',
  error: '',
  connectionResults: [],
  checkingConnections: false,
  abort: null,
  completedPlatforms: 0,
  totalPlatforms: 0,

  favorites: [],
  folders: [],
  activeFolder: null,
  history: [],
  favoriteIds: new Set<string>(),
  favoritesRevision: 0,

  detailTrack: null,
  dragNotice: null,

  queue: [],
  currentIndex: -1,
  playing: false,
  position: 0,
  duration: 0,
  volume: 0.8,
  rate: readSavedRate(),

  bindEngine: function () {
    if (engineBound) return
    engineBound = true
    // 只在整数秒变化时写盘，避免每次 timeupdate（约 4Hz）都访问 localStorage
    let lastSavedId = ''
    let lastSavedSecond = -1
    audioEngine.on('time', (v) => {
      set({ position: v || 0 })
      const state = get()
      const id = state.queue[state.currentIndex]?.id
      const second = Math.floor(v || 0)
      if (id && second > 1 && (id !== lastSavedId || second !== lastSavedSecond)) {
        lastSavedId = id
        lastSavedSecond = second
        writePosition(id, second)
      }
    })
    audioEngine.on('rate', (v) => set({ rate: typeof v === 'number' ? v : 1 }))
    audioEngine.on('loaded', (v) => set({ duration: v || 0 }))
    audioEngine.on('play', () => set({ playing: true }))
    audioEngine.on('pause', () => set({ playing: false }))
    audioEngine.on('error', () => {
      if (suppressEngineError) return
      set({ playing: false, error: '音频加载失败，请重试或换一首；部分来源地址可能已失效' })
    })
    let savedVolume = 0.8
    try {
      const raw = localStorage.getItem('bgm.volume')
      if (raw != null) {
        const parsed = Number(raw)
        if (Number.isFinite(parsed)) savedVolume = Math.max(0, Math.min(1, parsed))
      }
    } catch { /* 无 localStorage 时使用默认音量 */ }
    set({ volume: savedVolume })
    audioEngine.setVolume(savedVolume)
    audioEngine.setRate(get().rate)
  },

  init: async () => {
    // 开发模式的 StrictMode 会重复执行挂载副作用，避免重复拉取与重复绑定
    if (initStarted) return
    initStarted = true
    get().bindEngine()
    // 窗口先于后端启动，这里轮询等待；后端若稍慢或被看门狗重启，
    // 不再一上来就把 "无法连接本地服务" 永久写在界面上。
    for (let attempt = 0; attempt < 15; attempt++) {
      try {
        const health = await api.health()
        const p = await api.platforms()
        const map: Record<string, PlatformInfo> = {}
        p.platforms.forEach((item) => { map[item.id] = item })
        set({ backendOk: health.status === 'ok', platforms: p.platforms, platformMap: map })
        break
      } catch (e) {
        if (attempt === 14) set({ backendOk: false, error: `无法连接本地服务：${String(e)}` })
        else await new Promise((r) => setTimeout(r, 1000))
      }
    }
    await Promise.all([
      get().loadFolders(),
      get().refreshFavorites(),
      get().loadHistory(),
    ])
    set({ ready: true })
  },

  setView: (view) => set({ view }),
  setKeyword: (keyword) => set({ keyword, scoreIntent: null, scoreKeyword: null }),
  setSearchScope: (scope) => {
    // 切换范围先作废旧 scope 的在飞自检，避免旧响应晚到污染新范围的可达性显示
    connectionsEpoch += 1
    set({ scope, connectionResults: [], checkingConnections: false })
    try { localStorage.setItem('bgm.scope', scope) } catch { /* 忽略无 localStorage 的环境 */ }
    if (scope !== 'domestic') void get().checkConnections()
  },
  setSearchProfile: (searchProfile) => {
    set({
      searchProfile,
      ...(searchProfile === 'all' ? { scoreIntent: null, scoreKeyword: null, activeScoreQuery: null } : {}),
    })
    if (get().keyword.trim().length >= 2) void get().doSearch(true)
  },
  applyScenePreset: async (preset) => {
    // 场景预设只重置检索意图和筛选条件，保留用户当前选择的搜索范围
    set({
      keyword: preset.zhQuery,
      scoreIntent: preset,
      scoreKeyword: preset.enQuery,
      searchProfile: 'score',
      platformFilter: [],
      advancedFilters: DEFAULT_ADVANCED_FILTERS,
      view: 'search',
    })
    await get().doSearch()
  },
  clearScoreIntent: () => set({ scoreIntent: null, scoreKeyword: null, activeScoreQuery: null }),
  checkConnections: async () => {
    const epoch = ++connectionsEpoch
    const scope = get().scope
    set({ checkingConnections: true })
    try {
      const res = await api.connections(scope)
      if (epoch !== connectionsEpoch) return
      set({ connectionResults: res.results, checkingConnections: false })
    } catch {
      if (epoch !== connectionsEpoch) return
      set({ checkingConnections: false })
    }
  },
  toggleBilingual: () => set((s) => ({ bilingual: !s.bilingual })),
  setSort: (sort) => set({ sort }),
  togglePlatformFilter: (id) =>
    set((s) => ({
      platformFilter: s.platformFilter.includes(id)
        ? s.platformFilter.filter((x) => x !== id)
        : [...s.platformFilter, id],
    })),
  clearPlatformFilter: () => set({ platformFilter: [] }),
  setPlatformFilter: (ids) => set({ platformFilter: [...new Set(ids)] }),
  setAdvancedFilters: (patch) =>
    set((s) => ({ advancedFilters: { ...s.advancedFilters, ...patch } })),
  resetAdvancedFilters: () => set({ advancedFilters: DEFAULT_ADVANCED_FILTERS }),

  openDetail: (detailTrack) => set({ detailTrack }),
  closeDetail: () => set({ detailTrack: null }),
  setDragNotice: (text, tone = 'info') => set({ dragNotice: text ? { text, tone } : null }),

  doSearch: async (force = false) => {
    const state = get()
    const keyword = state.keyword.trim()
    if (!keyword) {
      set({ error: '请输入搜索关键词' })
      return
    }
    // 先递增代次再 abort：abort 会让旧 fetch 立刻抛错，若代次还没更新，
    // 旧请求的 catch 可能误判成"搜索失败"并写入 error（来回切换时表现为闪红报错）。
    const epoch = ++searchEpoch
    state.abort?.abort()
    const abort = new AbortController()
    set({
      searching: true, tracks: [], platformStates: [], error: '', hint: '',
      translation: null, activeScoreQuery: null,
      lastTook: 0, abort, completedPlatforms: 0, totalPlatforms: 0,
      view: 'search',
    })

    let received = 0
    const enrich = (items: Track[]): Track[] =>
      items.map((t) => ({
        ...t,
        platformName: state.platformMap[t.platform]?.name || t.platform,
        platformColor: state.platformMap[t.platform]?.color || '#8b95a7',
      }))

    const handleEvent = (event: SearchEvent) => {
      // 网络/后端较慢时，上一轮搜索的事件可能在 abort 后仍到达；
      // 只允许当前代次写状态，避免旧结果拼进新搜索。
      if (epoch !== searchEpoch) return
      if (event.type === 'start') {
        set({
          totalPlatforms: event.platforms?.length || 0,
          translation: event.translation || null,
          activeScoreQuery: event.scoreQuery || null,
        })
      } else if (event.type === 'platform') {
        set((s) => ({
          platformStates: [...s.platformStates, {
            platform: event.platform || '', name: event.name || '',
            language: event.language,
            role: event.role,
            status: event.status || 'unavailable',
            count: event.count || 0, reason: event.reason,
            searchKeyword: event.searchKeyword, translated: event.translated,
          }],
          completedPlatforms: s.completedPlatforms + 1,
        }))
      } else if (event.type === 'cache') {
        const items = enrich(event.items || [])
        // 缓存命中时后端只回整体结果，不会逐平台发 platform 事件。
        // 这里按结果里的 platform 字段还原来源状态，否则来源条会整条消失，
        // 也无法用平台标签继续做快捷筛选。
        const counts = new Map<string, number>()
        for (const item of items) {
          counts.set(item.platform, (counts.get(item.platform) || 0) + 1)
        }
        const cachedStates: PlatformState[] = [...counts.entries()].map(([platform, count]) => {
          const meta = state.platformMap[platform]
          return {
            platform,
            name: meta?.name || platform,
            language: meta?.language,
            role: meta?.role,
            status: 'ok',
            count,
            reason: '来自本地缓存',
          }
        })
        received = items.length
        set({
          tracks: items,
          platformStates: cachedStates,
          completedPlatforms: cachedStates.length,
        })
      } else if (event.type === 'results') {
        const items = enrich(event.items || [])
        const replace = !!event.replace
        if (replace) {
          received = items.length
          set({ tracks: items })
        } else {
          received += items.length
          set((s) => ({ tracks: [...s.tracks, ...items] }))
        }
      } else if (event.type === 'done') {
        set(() => ({
          searching: false, abort: null,
          lastTook: event.tookMs || 0,
          hint: event.hint || (received === 0
            ? '当前条件下没有匹配。可试试场景词（雨夜 / 悬疑 / 史诗）、切换「全曲库」，或放宽时长与来源。' : ''),
        }))
        void get().loadHistory()
      }
    }

    try {
      await api.searchStream(
        {
          keyword, scope: state.scope, bilingual: state.bilingual,
          profile: state.searchProfile,
          scoreKeyword: state.searchProfile === 'score' ? state.scoreKeyword : null,
          force,
        },
        handleEvent,
        abort.signal,
      )
    } catch (e) {
      if ((e as Error).name !== 'AbortError' && epoch === searchEpoch) {
        set({ searching: false, error: `搜索失败：${String(e)}`, abort: null })
      }
    }
  },

  cancelSearch: () => {
    // 取消后旧流仍可能再发一两帧，递增代次让它们失效
    searchEpoch += 1
    get().abort?.abort()
    set({ searching: false, abort: null })
  },

  retryPlatform: async (id) => {
    const s = get()
    if (!s.keyword.trim()) return
    const epoch = searchEpoch
    const seq = (retryEpochs.get(id) || 0) + 1
    retryEpochs.set(id, seq)
    set((prev) => ({
      platformStates: prev.platformStates.map((p) =>
        p.platform === id ? { ...p, status: 'ok', reason: '重试中…', count: 0 } : p),
    }))
    try {
      const res = await api.retry({
        keyword: s.keyword, platform: id, scope: s.scope, bilingual: s.bilingual,
        profile: s.searchProfile,
        scoreKeyword: s.searchProfile === 'score' ? s.scoreKeyword : null,
      })
      // 新搜索或同平台更新的一次重试已接管时，旧结果不再落盘
      if (epoch !== searchEpoch || seq !== retryEpochs.get(id)) return
      const meta = s.platformMap[id]
      const items = res.items.map((t) => ({
        ...t,
        platformName: meta?.name || id,
        platformColor: meta?.color || '#8b95a7',
      }))
      set((prev) => ({
        platformStates: prev.platformStates.map((p) =>
          p.platform === id ? {
            ...p, status: res.status as PlatformState['status'],
            count: res.count || 0, reason: res.reason,
          } : p),
        tracks: items.length
          ? [...prev.tracks.filter((t) => t.platform !== id), ...items]
          : prev.tracks,
      }))
    } catch (e) {
      if (epoch !== searchEpoch || seq !== retryEpochs.get(id)) return
      set((prev) => ({
        platformStates: prev.platformStates.map((p) =>
          p.platform === id ? { ...p, status: 'error', reason: String(e) } : p),
      }))
    }
  },

  refreshFavorites: async () => {
    const epoch = ++favoritesEpoch
    try {
      const res = await api.favorites(get().activeFolder)
      // 快速连点收藏夹时，先发的请求可能后到；只采信最后一次刷新。
      if (epoch !== favoritesEpoch) return
      // allIds 是跨收藏夹的全量 ID；未指定收藏夹时 items 本身就是全部，
      // 不能把“当前文件夹的子集”写进 favoriteIds，否则搜索页心形状态会丢。
      const ids = res.allIds || res.items.map((t) => t.id)
      set({
        favorites: res.items,
        favoriteIds: new Set(ids),
      })
    } catch { /* 忽略 */ }
  },

  toggleFavorite: async (track) => {
    const isFav = get().favoriteIds.has(track.id) || !!track.favoriteStatus
    try {
      if (isFav) await api.removeFavorite(track.id)
      else await api.addFavorite(track, get().activeFolder)
      const next = new Set(get().favoriteIds)
      if (isFav) next.delete(track.id)
      else next.add(track.id)
      set((s) => ({
        favoriteIds: next,
        favorites: isFav
          ? s.favorites.filter((t) => t.id !== track.id)
          : s.favorites.some((t) => t.id === track.id)
            ? s.favorites.map((t) => (t.id === track.id
              ? { ...t, favoriteStatus: t.favoriteStatus || 'candidate' }
              : t))
            : [{ ...track, favoriteStatus: 'candidate', favoriteNote: '', favoritedAt: Math.floor(Date.now() / 1000) }, ...s.favorites],
        detailTrack: s.detailTrack && s.detailTrack.id === track.id
          ? isFav
            ? { ...s.detailTrack, favoriteStatus: undefined, favoriteNote: '', favoritedAt: undefined }
            : { ...s.detailTrack, favoriteStatus: 'candidate', favoriteNote: '', favoritedAt: Math.floor(Date.now() / 1000) }
          : s.detailTrack,
        favoritesRevision: s.favoritesRevision + 1,
      }))
      // 只刷新收藏夹计数，避免再把刚改好的状态/备注用旧快照覆盖
      await get().loadFolders()
    } catch (e) {
      set({ error: `收藏操作失败: ${String(e)}` })
    }
  },

  removeFavorites: async (trackIds) => {
    if (!trackIds.length) return
    const ids = new Set(trackIds)
    try {
      const res = await api.removeFavorites(trackIds)
      if (res.error) {
        set({ error: res.error })
        await get().refreshFavorites()
        return
      }
      set((s) => {
        const next = new Set(s.favoriteIds)
        ids.forEach((id) => next.delete(id))
        return {
          favoriteIds: next,
          favorites: s.favorites.filter((t) => !ids.has(t.id)),
          detailTrack: s.detailTrack && ids.has(s.detailTrack.id)
            ? { ...s.detailTrack, favoriteStatus: undefined, favoriteNote: '', favoritedAt: undefined }
            : s.detailTrack,
          favoritesRevision: s.favoritesRevision + 1,
        }
      })
      await get().loadFolders()
    } catch (e) {
      set({ error: `清空收藏失败: ${String(e)}` })
      await get().refreshFavorites()
    }
  },

  updateFavoriteMeta: async (trackId, patch) => {
    try {
      const res = await api.updateFavorite(trackId, patch)
      if (res.error) {
        set({ error: res.error })
        return
      }
      const merge = (t: Track): Track => (t.id === trackId ? { ...t, ...patch } : t)
      // 以服务端结果为准重新拉取当前收藏夹，避免连续操作（状态→备注）互相覆盖
      await get().refreshFavorites()
      set((s) => ({
        favorites: s.favorites.map(merge),
        detailTrack: s.detailTrack && s.detailTrack.id === trackId
          ? { ...s.detailTrack, ...patch }
          : s.detailTrack,
        favoritesRevision: s.favoritesRevision + 1,
      }))
    } catch (e) {
      set({ error: `更新收藏信息失败: ${String(e)}` })
    }
  },

  bulkUpdateFavoriteStatus: async (trackIds, status) => {
    if (!trackIds.length) return
    const idSet = new Set(trackIds)
    set((s) => ({
      favorites: s.favorites.map((t) => (idSet.has(t.id) ? { ...t, favoriteStatus: status } : t)),
      detailTrack: s.detailTrack && idSet.has(s.detailTrack.id)
        ? { ...s.detailTrack, favoriteStatus: status }
        : s.detailTrack,
    }))
    try {
      const res = await api.bulkUpdateFavorites(trackIds, status)
      if (res.error) {
        set({ error: res.error })
        await get().refreshFavorites()
        return
      }
      await get().refreshFavorites()
      set((s) => ({ favoritesRevision: s.favoritesRevision + 1 }))
    } catch (e) {
      set({ error: `批量更新失败: ${String(e)}` })
      await get().refreshFavorites()
    }
  },

  loadFolders: async () => {
    try {
      const res = await api.folders()
      set({ folders: res.folders })
    } catch { /* 忽略 */ }
  },
  createFolder: async (name) => {
    const res = await api.createFolder(name)
    if (res.folder) {
      await get().loadFolders()
      set({ activeFolder: res.folder.id })
      await get().refreshFavorites()
    } else if (res.error) set({ error: res.error })
  },
  renameFolder: async (id, name) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const res = await api.renameFolder(id, trimmed)
    if (res.error) {
      set({ error: res.error })
      return
    }
    await get().loadFolders()
  },
  deleteFolder: async (id) => {
    await api.deleteFolder(id)
    if (get().activeFolder === id) set({ activeFolder: null })
    await get().loadFolders()
    await get().refreshFavorites()
  },
  setActiveFolder: (activeFolder) => {
    set({ activeFolder })
    void get().refreshFavorites()
  },

  loadHistory: async () => {
    try {
      const res = await api.history()
      set({ history: res.items })
    } catch { /* 忽略 */ }
  },
  clearHistory: async () => {
    await api.clearHistory()
    set({ history: [] })
  },
  searchFromHistory: (keyword) => {
    set({ keyword, scoreIntent: null, scoreKeyword: null })
    void get().doSearch()
  },

  searchWithQuery: (query, duration) => {
    const q = (query || '').trim()
    if (!q) return
    const filters = duration && duration >= 5
      ? {
        ...DEFAULT_ADVANCED_FILTERS,
        durationMin: Math.max(1, Math.round(duration * 0.8)),
        durationMax: Math.round(duration * 1.25),
      }
      : DEFAULT_ADVANCED_FILTERS
    set({
      keyword: q,
      scoreIntent: null,
      scoreKeyword: null,
      activeScoreQuery: null,
      searchProfile: 'score',
      platformFilter: [],
      advancedFilters: filters,
      view: 'search',
    })
    void get().doSearch()
  },

  playTrack: async (track, queue) => {
    const s = get()
    // 决定"本次播放列表"：显式传入优先，否则用点击曲目所属的列表（搜索结果/收藏），
    // 绝不能沿用上一次播放留下的旧队列——多次搜索后旧队列里的签名地址可能已失效，
    // 会表现为"点新结果却播旧歌"或"连续几首都不可用"。
    let list: Track[]
    if (queue && queue.length) {
      list = queue
    } else if (s.tracks.some((t) => t.id === track.id)) {
      list = s.tracks
    } else if (s.favorites.some((t) => t.id === track.id)) {
      list = s.favorites
    } else if (s.queue.length) {
      list = s.queue
    } else {
      list = s.tracks.length ? s.tracks : [track]
    }

    let idx = list.findIndex((t) => t.id === track.id)
    if (idx < 0) {
      // 兜底：点谁就先从谁开始，再回到列表其余顺序
      list = [track, ...list.filter((t) => t.id !== track.id)]
      idx = 0
    }

    const epoch = ++playEpoch
    set({ queue: list, currentIndex: idx, position: 0, duration: 0, error: '' })

    // 地址失效时自动尝试后续可播放曲目，最多跳过 6 首，避免用户手动逐一点击
    // 重试期间抑制 error 事件，只有全部失败才提示，避免闪现误导性错误
    suppressEngineError = true
    let tried = 0
    let succeeded = false
    try {
      for (let i = idx; i < list.length && tried < 6; i++, tried++) {
        if (epoch !== playEpoch) return
        const candidate = list[i]
        if (!candidate.previewUrl || !candidate.previewSupported) continue
        // 上次听到接近结尾就从 0 开始，避免一进来只剩几秒
        const saved = readPosition(candidate.id)
        const startAt = candidate.duration && saved >= candidate.duration - 3 ? 0 : saved
        const result = await audioEngine.load(candidate, startAt)
        if (epoch !== playEpoch) return
        if (result === 'superseded') return
        if (result === 'ok') {
          set({ currentIndex: i, playing: true, error: '' })
          // 试听开始后在后台把同一份音频缓存好，稍后拖到剪辑软件就不用再等
          void prefetchTrackFile(candidate)
          // el.load() 会触发异步 pause 事件，稍后依据真实状态纠正 UI
          setTimeout(() => {
            if (epoch === playEpoch) set({ playing: audioEngine.isPlaying })
          }, 120)
          succeeded = true
          break
        }
      }
    } finally {
      // 只有最新一次请求才能解除抑制，避免旧请求把新请求的抑制提前关掉
      if (epoch === playEpoch) suppressEngineError = false
    }
    if (!succeeded) {
      set({
        playing: false,
        error: '连续几首的音频地址均不可用或已失效，请稍后重试或换个关键词',
      })
    }
  },

  togglePlay: async () => {
    const s = get()
    if (s.currentIndex < 0) {
      const first = s.tracks.find((t) => t.previewSupported)
      if (first) await s.playTrack(first)
      return
    }
    if (s.playing) {
      audioEngine.pause()
      return
    }
    if (!audioEngine.hasSource) {
      // 上一次加载失败或已 stop：用当前曲目重新加载，而不是在空元素上 play()
      const track = s.queue[s.currentIndex]
      if (track) await s.playTrack(track, s.queue)
      return
    }
    await audioEngine.play()
  },

  next: async () => {
    const s = get()
    if (!s.queue.length) return
    const nextIndex = (s.currentIndex + 1) % s.queue.length
    await s.playTrack(s.queue[nextIndex], s.queue)
  },

  prev: async () => {
    const s = get()
    if (!s.queue.length) return
    if (s.position > 3) {
      audioEngine.seek(0)
      set({ position: 0 })
      return
    }
    const prevIndex = (s.currentIndex - 1 + s.queue.length) % s.queue.length
    await s.playTrack(s.queue[prevIndex], s.queue)
  },

  seek: (v) => {
    // 键盘快进只做了下限保护；这里按“元数据时长 → 曲目时长”兜底再夹一次，
    // 避免音频元素尚未 loadedmetadata（duration=0）时时间码超过总时长
    const s = get()
    const total = s.duration || s.queue[s.currentIndex]?.duration || 0
    const clamped = Math.max(0, total > 0 ? Math.min(v, total) : v)
    audioEngine.seek(clamped)
    set({ position: clamped })
  },
  setVolume: (v) => {
    const clamped = Math.max(0, Math.min(1, v))
    audioEngine.setVolume(clamped)
    set({ volume: clamped })
    try { localStorage.setItem('bgm.volume', String(clamped)) } catch { /* 忽略 */ }
  },
  cycleRate: () => {
    const rate = audioEngine.cycleRate()
    try { localStorage.setItem('bgm.rate', String(rate)) } catch { /* 忽略 */ }
    set({ rate })
  },
  notifyEnded: () => { void get().next() },
}))
