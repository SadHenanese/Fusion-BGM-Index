import { api } from '@/lib/api'
import type { Track } from '@/types'

/** 失败后短时间内不重复请求，避免用户反复拖拽时反复下载同一首 */
const RETRY_AFTER_MS = 15000

interface PreparedEntry {
  path?: string
  name?: string
  promise?: Promise<string | null>
  reason?: string
  failedAt?: number
}

const prepared = new Map<string, PreparedEntry>()

/** 缓存状态，用于列表左侧拖拽柄显示“缓存中 / 已就绪” */
export type PrepState = 'idle' | 'preparing' | 'ready' | 'error'
const prepStates = new Map<string, PrepState>()
const prepListeners = new Set<() => void>()

function setPrepState(id: string, state: PrepState) {
  if (prepStates.get(id) === state) return
  prepStates.set(id, state)
  for (const listener of prepListeners) listener()
}

export function subscribePrepState(listener: () => void): () => void {
  prepListeners.add(listener)
  return () => { prepListeners.delete(listener) }
}

export function getPrepState(id: string): PrepState {
  return prepStates.get(id) || 'idle'
}

/** 后台预取队列：最多 2 首并发、6 首排队，避免扫列表时把源站打出 403 */
const PREFETCH_CONCURRENCY = 2
const PREFETCH_QUEUE_LIMIT = 6
const prefetchQueue: Track[] = []
const prefetchQueued = new Set<string>()
let prefetchActive = 0

function pumpPrefetch() {
  while (prefetchActive < PREFETCH_CONCURRENCY && prefetchQueue.length > 0) {
    const track = prefetchQueue.shift()!
    prefetchQueued.delete(track.id)
    prefetchActive += 1
    void prepareTrackFile(track).finally(() => {
      prefetchActive -= 1
      pumpPrefetch()
    })
  }
}

/** 进入结果列表时预取前几首：用户真正拖动时通常已经命中缓存 */
export function prefetchTracksInBackground(tracks: Track[], max = 2): void {
  if (!supported()) return
  const room = PREFETCH_QUEUE_LIMIT - prefetchQueue.length - prefetchActive
  if (room <= 0) return
  let added = 0
  for (const track of tracks) {
    if (added >= Math.min(max, room)) break
    if (!track.previewUrl || !track.previewSupported) continue
    if (!track.id || prepared.get(track.id)?.path || prepared.get(track.id)?.promise) continue
    if (prefetchQueued.has(track.id)) continue
    prefetchQueue.push(track)
    prefetchQueued.add(track.id)
    added += 1
  }
  pumpPrefetch()
}

function supported(): boolean {
  return typeof window !== 'undefined' && !!window.electronAPI?.startDrag
}

/** 悬停拖拽柄时提前抓取，让真正拖动时能立刻起拖（走后台队列，避免并发过多） */
export function prefetchTrackFile(track: Track): void {
  prefetchTracksInBackground([track], 1)
}

/**
 * 准备一首歌的可拖拽文件：
 * 命中内存/后端缓存直接返回绝对路径，否则抓取到「文档 / BGM Finder / Cache」。
 */
export function prepareTrackFile(track: Track): Promise<string | null> {
  const key = track.id
  const cached = prepared.get(key)
  if (cached?.path) {
    setPrepState(key, 'ready')
    return Promise.resolve(cached.path)
  }
  if (cached?.promise) return cached.promise
  if (cached?.reason && cached.failedAt && Date.now() - cached.failedAt < RETRY_AFTER_MS) {
    setPrepState(key, 'error')
    return Promise.resolve(null)
  }

  if (!track.previewUrl || !track.previewSupported) {
    prepared.set(key, { reason: '这首没有可播放的音频地址，无法拖出文件', failedAt: Date.now() })
    setPrepState(key, 'error')
    return Promise.resolve(null)
  }

  setPrepState(key, 'preparing')
  const promise = api
    .prepareDownload(track)
    .then((res) => {
      if (res.status === 'ok' && res.path) {
        prepared.set(key, { path: res.path, name: res.name })
        setPrepState(key, 'ready')
        return res.path
      }
      prepared.set(key, { reason: res.reason || '音频准备失败', failedAt: Date.now() })
      setPrepState(key, 'error')
      return null
    })
    .catch((err) => {
      prepared.set(key, {
        reason: `音频准备失败：${err instanceof Error ? err.message : String(err)}`,
        failedAt: Date.now(),
      })
      setPrepState(key, 'error')
      return null
    })

  prepared.set(key, { promise })
  return promise
}

export function dragFailureReason(track: Track): string | undefined {
  return prepared.get(track.id)?.reason
}

/** 所有曲目的本地文件是否都已就绪（悬停拖拽柄通常已预取完成） */
export function hasPreparedFiles(tracks: Track[]): boolean {
  return tracks.length > 0 && tracks.every((track) => !!prepared.get(track.id)?.path)
}

/**
 * 同步起拖：文件都已就绪时，立即把路径交给系统。
 * 必须在鼠标按下时调用，这样不依赖 dragstart 的异步等待，按下拖拽柄就能起拖。
 */
export function startPreparedDrag(tracks: Track[], onDone?: () => void): boolean {
  const startDrag = window.electronAPI?.startDrag
  if (!startDrag || !hasPreparedFiles(tracks)) return false
  const files = tracks.map((track) => prepared.get(track.id)!.path as string)
  void startDrag({ files, label: tracks[0].title })
    .catch((err) => {
      console.error('startDrag failed', err)
    })
    .finally(() => onDone?.())
  return true
}

/**
 * 发起系统级文件拖拽。调用前必须已经从 dragstart 里 preventDefault，
 * 并在用户松开鼠标前完成（命中缓存时几乎是立即的）。
 */
export async function dragTracksOut(
  tracks: Track[],
): Promise<{ ok: boolean; reason?: string; pending?: boolean }> {
  if (!tracks.length) return { ok: false, reason: '没有可拖出的曲目' }
  const startDrag = window.electronAPI?.startDrag
  if (!startDrag) {
    return { ok: false, reason: '拖出文件需要在桌面版 BGM Finder 中使用；浏览器预览只能下载' }
  }

  if (!hasPreparedFiles(tracks)) {
    // 不在拖拽过程中死等下载：立刻提示，文件继续在后台缓存，拖拽柄转绿后再拖
    void Promise.all(tracks.map((track) => prepareTrackFile(track)))
    const failed = tracks.map((track) => dragFailureReason(track)).find(Boolean)
    if (failed) return { ok: false, reason: failed }
    return {
      ok: false,
      pending: true,
      reason: '首次使用，正在后台抓取音频；拖拽柄转绿后即可秒拖，不会重复下载',
    }
  }

  const files = tracks.map((track) => prepared.get(track.id)!.path as string)
  void startDrag({ files, label: tracks[0].title }).catch((err) => {
    console.error('startDrag failed', err)
  })
  return { ok: true }
}

/** 清理后端缓存后同步丢弃前端的就绪状态，避免仍显示「已就绪」却拖出失效路径。 */
export function clearPreparedCache(): void {
  prepared.clear()
  prepStates.clear()
  prefetchQueue.length = 0
  prefetchQueued.clear()
  for (const listener of prepListeners) listener()
}
