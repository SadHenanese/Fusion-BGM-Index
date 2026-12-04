import type { AdvancedFilters, SortKey, Track } from '@/types'

export const DEFAULT_ADVANCED_FILTERS: AdvancedFilters = {
  bpmMin: null,
  bpmMax: null,
  durationMin: null,
  durationMax: null,
  keyMode: 'all',
  onlyPlayable: false,
}

/** 面板上真正生效的条件数，用于按钮角标与"重置"入口 */
export function activeFilterCount(f: AdvancedFilters): number {
  let n = 0
  if (f.bpmMin != null || f.bpmMax != null) n++
  if (f.durationMin != null || f.durationMax != null) n++
  if (f.keyMode !== 'all') n++
  if (f.onlyPlayable) n++
  return n
}

function matchesKey(key: string | null, mode: AdvancedFilters['keyMode']): boolean {
  if (mode === 'all') return true
  const k = (key || '').toLowerCase().trim()
  if (!k) return false
  // 平台给的调性写法并不统一：BeatStars 是 "Cm"/"C#m"/"F#"，网易云等可能是
  // "C minor"/"E Flat Major"，甚至直接是 "C"。旧实现只匹配 "\bm\b"，会把
  // "Cm"/"Dm"/"Bm" 这类最常见的写法全部漏掉（小调筛选只剩 F#m 一条）。
  const compact = k.replace(/[\s._-]+/g, '')
  const minor = /minor|小调/.test(compact)
    || /^[a-g](#|b)?m(in(or)?)?$/.test(compact)
  const major = /major|大调/.test(compact)
    || /^[a-g](#|b)?(maj(or)?)?$/.test(compact)
  return mode === 'minor' ? minor : major
}

export function filterTracks(
  tracks: Track[],
  opts: {
    platformFilter: string[]
    advanced: AdvancedFilters
  },
): Track[] {
  const { platformFilter, advanced: f } = opts
  return tracks.filter((t) => {
    if (platformFilter.length && !platformFilter.includes(t.platform)) return false

    if (f.bpmMin != null || f.bpmMax != null) {
      if (t.bpm == null) return false
      if (f.bpmMin != null && t.bpm < f.bpmMin) return false
      if (f.bpmMax != null && t.bpm > f.bpmMax) return false
    }

    if (f.durationMin != null || f.durationMax != null) {
      if (t.duration == null) return false
      if (f.durationMin != null && t.duration < f.durationMin) return false
      if (f.durationMax != null && t.duration > f.durationMax) return false
    }

    if (!matchesKey(t.key, f.keyMode)) return false
    if (f.onlyPlayable && !(t.previewSupported && t.previewUrl)) return false
    return true
  })
}

export function sortTracks(tracks: Track[], sort: SortKey): Track[] {
  const sorted = [...tracks]
  if (sort === 'duration_asc') sorted.sort((a, b) => (a.duration ?? 1e9) - (b.duration ?? 1e9))
  else if (sort === 'duration_desc') sorted.sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0))
  else if (sort === 'bpm_asc') sorted.sort((a, b) => (a.bpm ?? 1e9) - (b.bpm ?? 1e9))
  else if (sort === 'bpm_desc') sorted.sort((a, b) => (b.bpm ?? 0) - (a.bpm ?? 0))
  else if (sort === 'platform') sorted.sort((a, b) => {
    const pa = a.platformName || a.platform
    const pb = b.platformName || b.platform
    return pa.localeCompare(pb)
  })
  return sorted
}
