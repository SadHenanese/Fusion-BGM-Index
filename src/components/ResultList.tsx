import { useEffect, useMemo, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { AudioLines, Loader2, SearchX, SlidersHorizontal } from 'lucide-react'
import { useStore } from '@/store/useStore'
import { useCurrentTrackId } from '@/store/selectors'
import { ResultRow, TrackListHeader } from './ResultRow'
import type { Track } from '@/types'
import { sortTracks } from '@/lib/trackFilters'
import { prefetchTracksInBackground } from '@/lib/dragExport'
import { SCENE_PRESETS } from '@/lib/scenePresets'
import { Button, EmptyState, Spinner, cn } from '@/components/ui'

function EmptySearch({ hint, error }: { hint: string; error: string }) {
  const keyword = useStore((s) => s.keyword)
  const applyScenePreset = useStore((s) => s.applyScenePreset)
  const searched = keyword.trim().length > 0

  return (
    <EmptyState
      icon={error ? <SearchX size={22} strokeWidth={1.5} /> : <AudioLines size={22} strokeWidth={1.5} />}
      title={error ? '搜索遇到问题' : searched ? '没有找到合适的配乐候选' : '从一个画面开始'}
      description={error || hint || (searched
        ? '可以换成场景词（雨夜 / 悬疑 / 史诗），或放宽镜头时长、BPM 与来源筛选。'
        : '描述场景、情绪或镜头时长，也可以从下面的场景直接开始；候选会优先来自制作曲库。')}
      action={!searched && !error ? (
        <div className="flex max-w-[520px] flex-wrap items-center justify-center gap-1">
          {SCENE_PRESETS.slice(0, 5).map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => void applyScenePreset(preset)}
              className="focus-ring h-7 rounded-md px-2.5 text-meta text-ink-3 transition-colors duration-150 hover:bg-white/[0.045] hover:text-ink-1"
            >
              {preset.label}
            </button>
          ))}
        </div>
      ) : undefined}
    />
  )
}

/**
 * 结果列表。过滤在页面层完成（与工具栏共用同一份结果），
 * 这里只负责排序、虚拟滚动与交互。
 */
export function ResultList({ tracks, filtered }: { tracks: Track[]; filtered: Track[] }) {
  const searching = useStore((s) => s.searching)
  const hint = useStore((s) => s.hint)
  const error = useStore((s) => s.error)
  const sort = useStore((s) => s.sort)
  const platformFilter = useStore((s) => s.platformFilter)
  const advancedFilters = useStore((s) => s.advancedFilters)
  const resetAdvancedFilters = useStore((s) => s.resetAdvancedFilters)
  const clearPlatformFilter = useStore((s) => s.clearPlatformFilter)

  const processed = useMemo(() => sortTracks(filtered, sort), [filtered, sort])

  const parentRef = useRef<HTMLDivElement>(null)
  const prefetchedTopRef = useRef('')
  const virtualizer = useVirtualizer({
    count: processed.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 58,
    overscan: 10,
  })

  /** 鼠标进入结果区就预取最前面两首，等到真正拖拽时多半已经缓存好 */
  const prefetchTopResults = () => {
    const top = processed.slice(0, 2)
    const key = top.map((t) => t.id).join('|')
    if (!key || key === prefetchedTopRef.current) return
    prefetchedTopRef.current = key
    prefetchTracksInBackground(top)
  }

  // 排序或筛选变化后结果顺序会整体变动，回到顶部避免停留在旧列表的深处
  useEffect(() => {
    parentRef.current?.scrollTo({ top: 0 })
  }, [sort, platformFilter, advancedFilters])

  // 结果一出来就先缓存第一首：大多数拖拽都发生在最靠前的候选上
  useEffect(() => {
    if (!processed.length) return
    const timer = window.setTimeout(() => {
      prefetchTracksInBackground(processed.slice(0, 1), 1)
    }, 400)
    return () => window.clearTimeout(timer)
  }, [processed])

  const currentId = useCurrentTrackId()

  if (!tracks.length && searching) {
    return (
      <div className="flex min-h-0 flex-1 flex-col px-6 py-3">
        <div className="mx-auto w-full max-w-content">
          <div className="flex h-8 items-center gap-2 text-micro text-ink-4">
            <Spinner size={10} className="text-accent" />
            正在优先检索制作曲库，已返回的结果会立即出现在这里
          </div>
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex h-[58px] items-center gap-2.5 pl-1 pr-2">
              <div className="h-[42px] w-[42px] shrink-0 animate-pulse rounded-md bg-white/[0.035]" />
              <div className="flex-1 space-y-2">
                <div className="h-2.5 animate-pulse rounded-sm bg-white/[0.045]" style={{ width: `${240 - i * 26}px` }} />
                <div className="h-2 animate-pulse rounded-sm bg-white/[0.03]" style={{ width: `${160 + i * 22}px` }} />
              </div>
              <div className="h-3 w-16 animate-pulse rounded-sm bg-white/[0.03]" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  if (!tracks.length && !searching) {
    return <div className="flex min-h-0 flex-1"><EmptySearch hint={hint} error={error} /></div>
  }

  if (tracks.length > 0 && processed.length === 0 && !searching) {
    return (
      <EmptyState
        icon={<SlidersHorizontal size={22} strokeWidth={1.5} />}
        title="当前筛选没有配乐候选"
        description={`已返回 ${tracks.length} 条，但都被镜头时长、BPM、调性或来源条件排除了。`}
        action={(
          <Button
            variant="secondary"
            size="sm"
            onClick={() => { resetAdvancedFilters(); clearPlatformFilter() }}
          >
            清除全部筛选
          </Button>
        )}
      />
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-6">
        <div className="mx-auto w-full max-w-content">
          <TrackListHeader />
        </div>
      </div>

      <div
        ref={parentRef}
        onMouseEnter={prefetchTopResults}
        onMouseMove={prefetchTopResults}
        className="min-h-0 flex-1 overflow-y-auto px-6"
      >
        <div className="relative mx-auto max-w-content" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const track: Track | undefined = processed[virtualRow.index]
            if (!track) return null
            return (
              <div
                key={track.id}
                className="absolute left-0 top-0 w-full"
                style={{ height: virtualRow.size, transform: `translateY(${virtualRow.start}px)` }}
              >
                <ResultRow track={track} active={track.id === currentId} list={processed} />
              </div>
            )
          })}
        </div>

        {searching ? (
          <div className="mx-auto flex max-w-content items-center gap-2 py-3 text-micro text-ink-4">
            <Loader2 size={10} className="animate-spin text-accent" /> 正在接收其他平台返回的结果…
          </div>
        ) : (
          processed.length > 0 && (
            <div className={cn('mx-auto flex max-w-content items-center justify-center gap-3 py-4 text-micro text-ink-4')}>
              <span className="h-px w-10 bg-line-soft" />
              已加载全部 {processed.length} 条
              <span className="h-px w-10 bg-line-soft" />
            </div>
          )
        )}
      </div>
    </div>
  )
}
