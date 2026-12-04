import { useStore } from './useStore'

/**
 * 当前正在播放的曲目 ID。
 *
 * 行组件只关心"我是不是当前曲目"，订阅 queue/currentIndex 会让每次队列
 * 变化都重渲染整屏结果；这里把选择收窄成一个字符串。
 */
export function useCurrentTrackId(): string | null {
  return useStore((s) => (s.currentIndex >= 0 ? s.queue[s.currentIndex]?.id ?? null : null))
}
