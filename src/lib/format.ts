/** 展示层格式化工具：时长在列表、详情、播放器三处共用，避免各写一套。 */

/** 秒数 → m:ss；无有效时长时返回调用方指定的占位文案。 */
export function formatDuration(seconds: number | null | undefined, fallback = '—'): string {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return fallback
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

/** 播放器进度：非法值统一显示 0:00，不返回占位符。 */
export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  return formatDuration(seconds, '0:00')
}
