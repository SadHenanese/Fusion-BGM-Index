/** 收藏曲目在项目中的推进状态 */
export type FavoriteStatus = 'candidate' | 'selected' | 'used' | 'archived'

export type KeyMode = 'all' | 'minor' | 'major'

/** 结果高级筛选条件（全部在前端即时生效，不触发重新请求） */
export interface AdvancedFilters {
  bpmMin: number | null
  bpmMax: number | null
  durationMin: number | null
  durationMax: number | null
  keyMode: KeyMode
  onlyPlayable: boolean
}


/** 搜索范围三档：仅国内 / 仅海外 / 全部。海外站点由网络层逐域名择优（直连优先、不通再走代理），无需用户手动翻墙。 */
export type SearchScope = 'domestic' | 'overseas' | 'all'

/** 搜索视角：score=影视配乐优先；all=全曲库（不额外做配乐排序） */
export type SearchProfile = 'score' | 'all'

/** 来源在选曲流程中的角色：制作曲库 / Beat 素材 / 流媒体参考 / 普通曲库 / UGC */
export type PlatformRole = 'production' | 'beat' | 'reference' | 'catalog' | 'ugc'

export interface Track {
  id: string
  platform: string
  title: string
  artist: string
  cover: string | null
  duration: number | null
  bpm: number | null
  key: string | null
  previewUrl: string | null
  previewSupported: boolean
  sourceUrl: string
  extra: Record<string, unknown>
  searchKeyword?: string
  translatedQuery?: boolean
  platformName?: string
  platformColor?: string
  /** 仅收藏列表返回：项目推进状态与备注 */
  favoriteStatus?: FavoriteStatus
  favoriteNote?: string
  favoritedAt?: number
}

export interface PlatformInfo {
  id: string
  name: string
  scope: 'domestic' | 'overseas' | 'both'
  adapter: string
  status: 'active' | 'needs_config' | 'development' | 'unavailable'
  enabled: boolean
  color: string
  homeUrl: string
  capabilities: string[]
  note: string
  role?: PlatformRole
  language?: 'zh' | 'en'
}

export type PlatformStatus =
  | 'ok'
  | 'needs_config'
  | 'development'
  | 'unavailable'
  | 'timeout'
  | 'unsupported'
  | 'error'
  | 'skipped'

export interface PlatformState {
  platform: string
  name: string
  language?: 'zh' | 'en'
  role?: PlatformRole
  status: PlatformStatus
  count: number
  reason?: string
  searchKeyword?: string
  translated?: boolean
}

export interface Translation {
  source: string | null
  target: string | null
  text: string | null
  method: string | null
  provider?: string | null
  keepOriginal?: boolean
  fusionKeyword?: string | null
}

export interface SearchEvent {
  type: 'start' | 'platform' | 'results' | 'cache' | 'done'
  keyword?: string
  scope?: SearchScope
  bilingual?: boolean
  profile?: SearchProfile
  scoreQuery?: string | null
  translation?: Translation
  platforms?: Array<{ id: string; name: string; status: string; language?: string; role?: PlatformRole }>
  platform?: string
  name?: string
  role?: PlatformRole
  language?: 'zh' | 'en'
  status?: PlatformStatus
  count?: number
  reason?: string
  searchKeyword?: string
  translated?: boolean
  items?: Track[]
  replace?: boolean
  early?: boolean
  total?: number
  tookMs?: number
  hint?: string
}

export interface Folder {
  id: number
  name: string
  count: number
}

export interface HistoryItem {
  keyword: string
  createdAt: number
}

export type SortKey = 'relevance' | 'duration_asc' | 'duration_desc' | 'bpm_asc' | 'bpm_desc' | 'platform'

export interface UpdateInfo {
  /** available=有新版本；up-to-date=已是最新；no-releases=仓库暂无发布；unconfigured=未配置更新源；error=检查失败 */
  status: 'available' | 'up-to-date' | 'no-releases' | 'unconfigured' | 'error'
  currentVersion: string
  latestVersion?: string
  notes?: string
  url?: string
  publishedAt?: string
  reason?: string
}

export interface ElectronAPI {
  minimize: () => void
  maximize: () => void
  close: () => void
  openExternal: (url: string) => void
  showItem: (filePath: string) => void
  openFile?: (filters?: Array<{ name: string; extensions: string[] }>) => Promise<string | null>
  copyText?: (text: string) => Promise<boolean>
  checkUpdate?: () => Promise<UpdateInfo>
  setTrayState?: (state: { playing: boolean; title: string }) => void
  onPlayerCommand?: (callback: (command: 'toggle' | 'prev' | 'next') => void) => () => void
  startDrag?: (payload: { files: string[]; label?: string }) => Promise<{ ok: boolean; count?: number; reason?: string }>
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI
  }
}
