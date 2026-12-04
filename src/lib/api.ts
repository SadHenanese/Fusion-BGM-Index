import type { Folder, HistoryItem, PlatformInfo, SearchEvent, SearchProfile, SearchScope, Track } from '@/types'

export const API_BASE = 'http://127.0.0.1:8765'

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  })
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  return resp.json() as Promise<T>
}

export const api = {
  health: () => json<{ status: string }>('/api/health'),

  platforms: () =>
    json<{ platforms: PlatformInfo[]; domesticIds: string[]; overseasIds: string[] }>(
      '/api/platforms',
    ),

  connections: (scope: SearchScope) =>
    json<{ results: Array<{ id: string; reachable: boolean; httpStatus?: number; error?: string }> }>(
      `/api/platforms/connections?scope=${scope}`,
    ),

  async searchStream(
    payload: {
      keyword: string
      scope: SearchScope
      bilingual?: boolean
      profile?: SearchProfile
      scoreKeyword?: string | null
      filters?: Record<string, unknown>
      force?: boolean
      timeout?: number
    },
    onEvent: (event: SearchEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const resp = await fetch(`${API_BASE}/api/search/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    })
    if (!resp.ok || !resp.body) throw new Error(`搜索服务异常 HTTP ${resp.status}`)

    const reader = resp.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    let sawDone = false
    let idleFired = false
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    // 后端正常时最多 8 秒就会发 done；超过 15 秒一个分片都没有，
    // 说明进程卡死或连接已断，必须显式报错，而不是让界面一直停在"搜索中"。
    const IDLE_TIMEOUT_MS = 15000
    const clearIdle = () => {
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer)
        idleTimer = undefined
      }
    }
    try {
      while (true) {
        idleTimer = setTimeout(() => {
          idleFired = true
          void reader.cancel('idle-timeout').catch(() => {})
        }, IDLE_TIMEOUT_MS)
        const { done, value } = await reader.read()
        clearIdle()
        if (idleFired) throw new Error('搜索服务无响应（超过 15 秒没有返回数据），请重试')
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''
        for (const line of lines) {
          if (!line.trim()) continue
          try {
            const event = JSON.parse(line) as SearchEvent
            if (event.type === 'done') sawDone = true
            onEvent(event)
          } catch {
            /* 忽略不完整行 */
          }
        }
      }
    } finally {
      clearIdle()
    }
    // 流在没有 done 事件的情况下结束，说明后端中途退出/重启：
    // 必须显式报错，否则界面会停在"搜索中"且没有任何结果。
    if (!sawDone) throw new Error('搜索服务中断（后端已退出或重启），请重试')
  },

  retry: (payload: { keyword: string; platform: string; scope: SearchScope; bilingual?: boolean; profile?: SearchProfile; scoreKeyword?: string | null }) =>
    json<{ platform: string; status: string; count: number; reason?: string; items: Track[] }>(
      '/api/search/retry',
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  folders: () => json<{ folders: Folder[] }>('/api/library/folders'),
  createFolder: (name: string) =>
    json<{ folder?: Folder; error?: string }>('/api/library/folders', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  deleteFolder: (id: number) =>
    json<{ ok: boolean }>(`/api/library/folders/${id}`, { method: 'DELETE' }),
  renameFolder: (id: number, name: string) =>
    json<{ id?: number; name?: string; error?: string }>(`/api/library/folders/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),

  favorites: (folderId?: number | null, keyword?: string) =>
    json<{ items: Track[]; allIds?: string[] | null }>(
      `/api/library/favorites?${new URLSearchParams({
        ...(folderId ? { folderId: String(folderId) } : {}),
        ...(keyword ? { keyword } : {}),
      })}`,
    ),
  addFavorite: (track: Track, folderId?: number | null) =>
    json<{ ok: boolean; error?: string }>('/api/library/favorites', {
      method: 'POST',
      body: JSON.stringify({ track, folderId }),
    }),
  removeFavorite: (trackId: string) =>
    json<{ ok: boolean }>(`/api/library/favorites/${encodeURIComponent(trackId)}`, {
      method: 'DELETE',
    }),
  removeFavorites: (trackIds: string[]) =>
    json<{ ok?: boolean; removed?: number; error?: string }>('/api/library/favorites/bulk-remove', {
      method: 'POST',
      body: JSON.stringify({ trackIds }),
    }),
  updateFavorite: (trackId: string, patch: { status?: string; note?: string }) =>
    json<{ ok?: boolean; error?: string }>(`/api/library/favorites/${encodeURIComponent(trackId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  bulkUpdateFavorites: (trackIds: string[], status: string) =>
    json<{ ok?: boolean; updated?: number; error?: string }>('/api/library/favorites/bulk', {
      method: 'PATCH',
      body: JSON.stringify({ trackIds, status }),
    }),
  exportFavorites: (folderId?: number | null, trackIds?: string[]) =>
    json<{ path?: string; name?: string; count?: number; error?: string }>('/api/library/export', {
      method: 'POST',
      body: JSON.stringify({ folderId: folderId ?? null, trackIds }),
    }),

  history: (limit = 30) => json<{ items: HistoryItem[] }>(`/api/library/history?limit=${limit}`),
  clearHistory: () => json<{ ok: boolean }>('/api/library/history', { method: 'DELETE' }),

  audioProxyUrl: (url: string) => `${API_BASE}/api/audio/proxy?url=${encodeURIComponent(url)}`,

  /** 波形峰值：传曲目 ID 可优先复用下载缓存；后端按曲目缓存结果。 */
  waveform: (payload: { trackId?: string; url?: string | null; points?: number }) =>
    json<{
      status: string
      peaks?: number[]
      duration?: number
      points?: number
      cached?: boolean
      reason?: string
    }>('/api/audio/waveform', { method: 'POST', body: JSON.stringify(payload) }),

  downloadUrl: (url: string, platform: string, filename: string, referer?: string) =>
    `${API_BASE}/api/download/file?${new URLSearchParams({
      url, platform, filename, ...(referer ? { referer } : {}),
    })}`,

  /** 把试听音频抓到本地缓存，返回可直接拖拽的绝对路径；同一首歌复用缓存。 */
  prepareDownload: (track: Track) =>
    json<{ status: 'ok' | 'error'; path?: string; name?: string; size?: number; cached?: boolean; reason?: string }>(
      '/api/download/prepare',
      {
        method: 'POST',
        body: JSON.stringify({
          url: track.previewUrl,
          platform: track.platform,
          trackId: track.id,
          filename: `${track.artist || '未知作者'} - ${track.title}`,
          referer: track.sourceUrl,
          hlsUrl: typeof track.extra?.hls === 'string' ? track.extra.hls : undefined,
        }),
      },
    ),

  cacheInfo: () => json<{ path: string; files: number; bytes: number }>('/api/download/cache/info'),
  cacheClear: () => json<{ removed: number; freedBytes: number }>('/api/download/cache/clear', {
    method: 'POST',
  }),
  backupExport: () => json<{
    path?: string; name?: string; folders?: number; favorites?: number; error?: string
  }>('/api/library/backup/export', { method: 'POST' }),
  backupImport: (path: string, mode: 'merge' | 'replace') => json<{
    ok?: boolean; folders?: number; favorites?: number; skipped?: number; error?: string
  }>('/api/library/backup/import', {
    method: 'POST', body: JSON.stringify({ path, mode }),
  }),

  diagnostics: () => json<{
    proxyEnv: Record<string, string>
    systemProxy: string | null
    directHosts: string[]
    routeCache: Array<{ host: string; mode: string; expiresIn: number }>
    probes: Array<{ name: string; reachable: boolean; status?: number; error?: string; scope: string }>
  }>('/api/diagnostics'),
}
