import type { FavoriteStatus } from '@/types'

/** 收藏推进状态：颜色只取 success / accent / 中性四档，全站一致。 */
export const FAVORITE_STATUS_META: Record<FavoriteStatus, {
  label: string
  tone: 'neutral' | 'accent' | 'success' | 'quiet'
  chip: string
  dot: string
}> = {
  candidate: {
    label: '候选',
    tone: 'neutral',
    chip: 'bg-white/[0.055] text-ink-2',
    dot: 'bg-ink-3',
  },
  selected: {
    label: '已选',
    tone: 'accent',
    chip: 'bg-accent/10 text-accent',
    dot: 'bg-accent',
  },
  used: {
    label: '已用',
    tone: 'success',
    chip: 'bg-success/10 text-success',
    dot: 'bg-success',
  },
  archived: {
    label: '弃用',
    tone: 'quiet',
    chip: 'bg-white/[0.03] text-ink-4',
    dot: 'bg-ink-4',
  },
}

export const FAVORITE_STATUS_ORDER: FavoriteStatus[] = ['candidate', 'selected', 'used', 'archived']
