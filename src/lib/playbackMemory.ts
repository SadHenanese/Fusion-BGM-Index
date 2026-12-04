/** 记住每首曲目上次试听的位置：只存本地，按曲目 ID 隔离，最多保留 500 条。 */
const KEY = 'bgm.positions'
const MAX = 500

type PositionMap = Record<string, number>

function read(): PositionMap {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: PositionMap = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) result[key] = value
    }
    return result
  } catch {
    return {}
  }
}

export function readPosition(trackId: string): number {
  if (!trackId) return 0
  return read()[trackId] || 0
}

export function writePosition(trackId: string, seconds: number): void {
  if (!trackId || !Number.isFinite(seconds) || seconds < 0) return
  const map = read()
  map[trackId] = Math.round(seconds * 10) / 10
  const keys = Object.keys(map)
  if (keys.length > MAX) {
    for (const key of keys.slice(0, keys.length - MAX)) delete map[key]
  }
  try { localStorage.setItem(KEY, JSON.stringify(map)) } catch { /* 存储不可用时忽略 */ }
}

export function clearPositions(): void {
  try { localStorage.removeItem(KEY) } catch { /* 忽略 */ }
}
