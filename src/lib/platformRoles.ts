import type { PlatformRole } from '@/types'

/**
 * 来源角色的唯一顺序表。
 *
 * 来源条（紧凑标签）与筛选面板（完整标签）文案不同，但排序权重与角色集合
 * 必须一致，否则同一批平台在两个位置的顺序/分组会对不上。
 */
export const PLATFORM_ROLES: readonly PlatformRole[] = [
  'production', 'beat', 'catalog', 'reference', 'ugc',
]

export const ROLE_ORDER: Record<PlatformRole, number> = {
  production: 0,
  beat: 1,
  catalog: 2,
  reference: 3,
  ugc: 4,
}

/** 来源条上的短标签，受横向空间限制 */
export const ROLE_SHORT_LABEL: Record<PlatformRole, string> = {
  production: '制作',
  beat: 'Beat',
  catalog: '曲库',
  reference: '参考',
  ugc: 'UGC',
}

/** 高级筛选面板上的完整标签 */
export const ROLE_FILTER_LABEL: Record<PlatformRole, string> = {
  production: '制作曲库',
  beat: 'Beat',
  catalog: '曲库',
  reference: '流媒体参考',
  ugc: 'UGC',
}

/** 未知/缺省角色按「流媒体参考」处理，与后端 platforms.json 的默认值一致。 */
export function normalizeRole(role: string | null | undefined): PlatformRole {
  return (role && role in ROLE_ORDER ? role : 'reference') as PlatformRole
}
