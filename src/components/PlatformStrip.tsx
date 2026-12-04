import type { ReactNode } from 'react'
import { AlertTriangle, CircleSlash, RefreshCw, WifiOff, X } from 'lucide-react'
import { useStore } from '@/store/useStore'
import type { PlatformState } from '@/types'
import { ROLE_ORDER, ROLE_SHORT_LABEL, normalizeRole } from '@/lib/platformRoles'
import { Spinner, cn } from '@/components/ui'

const STATUS_META: Record<string, { label: string; icon: ReactNode }> = {
  ok: { label: '已返回', icon: null },
  needs_config: { label: '需配置', icon: <AlertTriangle size={9} strokeWidth={1.75} /> },
  development: { label: '开发中', icon: <CircleSlash size={9} strokeWidth={1.75} /> },
  unavailable: { label: '暂不可用', icon: <WifiOff size={9} strokeWidth={1.75} /> },
  timeout: { label: '超时', icon: <AlertTriangle size={9} strokeWidth={1.75} /> },
  unsupported: { label: '不支持', icon: <CircleSlash size={9} strokeWidth={1.75} /> },
  error: { label: '失败', icon: <AlertTriangle size={9} strokeWidth={1.75} /> },
  skipped: { label: '已跳过', icon: <CircleSlash size={9} strokeWidth={1.75} /> },
}

const RETRYABLE = new Set(['timeout', 'error', 'unsupported'])

const STATUS_PRIORITY: Record<string, number> = {
  ok: 0, needs_config: 1, timeout: 2, error: 3, unsupported: 4, development: 5, unavailable: 6, skipped: 7,
}

function SourceChip({ state }: { state: PlatformState }) {
  const retry = useStore((s) => s.retryPlatform)
  const platformFilter = useStore((s) => s.platformFilter)
  const togglePlatformFilter = useStore((s) => s.togglePlatformFilter)
  const activeScoreQuery = useStore((s) => s.activeScoreQuery)
  const meta = STATUS_META[state.status] || STATUS_META.unavailable
  const role = normalizeRole(state.role)
  const roleLabel = ROLE_SHORT_LABEL[role]
  const isScoreQuery = !!activeScoreQuery && state.searchKeyword === activeScoreQuery
  const queryHint = isScoreQuery
    ? `\n以配乐检索词「${state.searchKeyword}」检索`
    : state.translated && state.searchKeyword
      ? `\n以译文「${state.searchKeyword}」检索`
      : ''
  const filterable = state.count > 0
  const active = filterable && platformFilter.includes(state.platform)
  const isOk = state.status === 'ok'
  const isRetryable = RETRYABLE.has(state.status)
  const actionHint = filterable
    ? active ? ' · 已筛选，点击取消' : ' · 点击按该来源筛选，可多选'
    : isRetryable ? ' · 点击右侧按钮重试' : ''

  const toggle = () => {
    if (filterable) togglePlatformFilter(state.platform)
  }

  return (
    <div
      role={filterable ? 'button' : undefined}
      tabIndex={filterable ? 0 : undefined}
      aria-pressed={filterable ? active : undefined}
      onClick={toggle}
      onKeyDown={(e) => {
        if (!filterable || e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          toggle()
        }
      }}
      title={`${state.name} · ${roleLabel} · ${meta.label}${state.reason ? ` · ${state.reason}` : ''}${queryHint}${actionHint}`}
      className={cn(
        'group/chip flex h-6 shrink-0 select-none items-center gap-1.5 rounded-md border px-1.5 text-meta transition-colors duration-100 min-[1200px]:px-2',
        filterable && 'cursor-pointer',
        active
          ? 'border-accent/35 bg-accent/[0.075] text-accent'
          : filterable
            ? 'border-line bg-white/[0.03] text-ink-2 hover:border-line-strong hover:bg-white/[0.055] hover:text-ink-1'
            : isRetryable
              ? 'border-warning/20 bg-warning/[0.035] text-ink-3'
              : 'border-line-soft bg-white/[0.015] text-ink-4',
      )}
    >
      <span className="whitespace-nowrap font-medium leading-none">{state.name}</span>
      {isOk ? (
        <span className={cn('font-mono text-[11px] leading-none tabular', active ? 'text-accent/85' : 'text-ink-3')}>
          {state.count}
        </span>
      ) : (
        <span className={cn('flex items-center gap-1 whitespace-nowrap text-[11px] leading-none', isRetryable ? 'text-warning/80' : 'text-ink-4')}>
          {meta.icon}
          {meta.label}
        </span>
      )}
      {isRetryable && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); void retry(state.platform) }}
          title="单独重试该平台"
          aria-label={`重试 ${state.name}`}
          className="focus-ring -mr-1 ml-0.5 rounded-sm p-0.5 text-ink-4 opacity-70 transition-opacity duration-100 hover:text-accent group-hover/chip:opacity-100 group-focus-within/chip:opacity-100"
        >
          <RefreshCw size={10} strokeWidth={1.75} />
        </button>
      )}
    </div>
  )
}

export function PlatformStrip() {
  const states = useStore((s) => s.platformStates)
  const platformFilter = useStore((s) => s.platformFilter)
  const clearPlatformFilter = useStore((s) => s.clearPlatformFilter)
  const searching = useStore((s) => s.searching)
  const completed = useStore((s) => s.completedPlatforms)
  const total = useStore((s) => s.totalPlatforms)
  const trackCount = useStore((s) => s.tracks.length)

  if (!states.length && !searching && !trackCount) return null

  const ordered = [...states].sort(
    (a, b) => (STATUS_PRIORITY[a.status] ?? 9) - (STATUS_PRIORITY[b.status] ?? 9)
      || ROLE_ORDER[normalizeRole(a.role)] - ROLE_ORDER[normalizeRole(b.role)]
      || b.count - a.count,
  )
  const visible = ordered.filter(
    (s) => (s.status === 'ok' && s.count > 0) || ['timeout', 'error', 'skipped', 'unsupported'].includes(s.status),
  )

  return (
    <div className="shrink-0 px-6 py-1">
      <div className="mx-auto flex w-full max-w-content items-start gap-2">
        <span className="flex h-6 shrink-0 items-center text-micro font-medium text-ink-3">来源</span>
        <div
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-1 min-[1200px]:gap-x-1.5"
          title="点击来源名称可按该来源筛选结果（可多选）；再次点击取消。仅显示有结果或本次异常的来源"
        >
          {platformFilter.length > 0 && (
            <button
              type="button"
              onClick={clearPlatformFilter}
              title="清除全部来源筛选"
              className="focus-ring flex h-6 shrink-0 items-center gap-1 rounded-md border border-accent/35 bg-accent/[0.075] px-2 text-micro text-accent transition-colors hover:bg-accent/[0.11]"
            >
              <X size={9} />
              清除 <span className="font-mono tabular">{platformFilter.length}</span>
            </button>
          )}
          {searching && (
            <span className="flex h-6 shrink-0 items-center gap-1.5 rounded-md border border-line bg-white/[0.025] px-2 text-micro text-ink-3">
              <Spinner size={10} className="text-accent" />
              返回中 <span className="font-mono tabular text-ink-4">{completed}/{total}</span>
            </span>
          )}
          {visible.map((s) => <SourceChip key={s.platform} state={s} />)}
          {!visible.length && !searching && (
            <span className="text-micro text-ink-4">
              {trackCount ? '本次结果来自缓存，暂无来源明细' : '本次没有来源返回结果'}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
