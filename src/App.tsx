import { useEffect, useMemo } from 'react'
import { AlertCircle, Info, X } from 'lucide-react'
import { FavoritesView } from '@/components/FavoritesView'
import { PlatformStrip } from '@/components/PlatformStrip'
import { Player } from '@/components/Player'
import { ResultList } from '@/components/ResultList'
import { ResultToolbar } from '@/components/ResultToolbar'
import { SearchBar } from '@/components/SearchBar'
import { Sidebar } from '@/components/Sidebar'
import { TitleBar } from '@/components/TitleBar'
import { TrackDetailDrawer } from '@/components/TrackDetailDrawer'
import { useStore } from '@/store/useStore'
import { filterTracks } from '@/lib/trackFilters'
import { FAVORITE_STATUS_META, FAVORITE_STATUS_ORDER } from '@/lib/favoriteStatus'
import { IconButton, Spinner, cn } from '@/components/ui'

function Notice() {
  const error = useStore((s) => s.error)
  const hint = useStore((s) => s.hint)
  const view = useStore((s) => s.view)
  const visibleHint = view === 'search' ? hint : ''
  if (!error && !visibleHint) return null

  return (
    <div className={cn(
      'flex shrink-0 items-center gap-2 border-b px-6 py-1.5',
      error ? 'border-danger/20 bg-danger/[0.055]' : 'border-line-soft bg-white/[0.02]',
    )}>
      <div className="mx-auto flex w-full max-w-content items-center gap-2">
        {error
          ? <AlertCircle size={12} className="shrink-0 text-danger" />
          : <Info size={12} className="shrink-0 text-ink-4" />}
        <p className={cn('min-w-0 flex-1 text-meta leading-relaxed', error ? 'text-danger/95' : 'text-ink-3')}>
          {error || visibleHint}
        </p>
        <IconButton
          onClick={() => useStore.setState({ error: '', hint: '' })}
          title="关闭提示"
          aria-label="关闭提示"
        >
          <X size={11} />
        </IconButton>
      </div>
    </div>
  )
}

function DragNotice() {
  const notice = useStore((s) => s.dragNotice)
  const setDragNotice = useStore((s) => s.setDragNotice)

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setDragNotice(null), 4200)
    return () => window.clearTimeout(timer)
  }, [notice, setDragNotice])

  if (!notice) return null
  const isError = notice.tone === 'error'

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[88px] z-[60] flex justify-center px-6">
      <div
        className={cn(
          'pointer-events-auto flex max-w-[720px] animate-rise items-center gap-2 rounded-lg border px-3 py-2 text-meta shadow-toast',
          isError ? 'border-danger/30 bg-danger/[0.06] text-danger' : 'border-line bg-overlay text-ink-2',
        )}
      >
        {isError
          ? <AlertCircle size={12} className="shrink-0" />
          : <Info size={12} className="shrink-0 text-accent" />}
        <span className="min-w-0">{notice.text}</span>
        <IconButton
          className="ml-1"
          onClick={() => setDragNotice(null)}
          title="关闭提示"
          aria-label="关闭提示"
        >
          <X size={11} />
        </IconButton>
      </div>
    </div>
  )
}

export default function App() {
  const init = useStore((s) => s.init)
  const ready = useStore((s) => s.ready)
  const togglePlay = useStore((s) => s.togglePlay)
  const view = useStore((s) => s.view)
  const tracks = useStore((s) => s.tracks)
  const platformFilter = useStore((s) => s.platformFilter)
  const advancedFilters = useStore((s) => s.advancedFilters)
  const playing = useStore((s) => s.playing)
  const currentTitle = useStore((s) => {
    const track = s.queue[s.currentIndex]
    return track?.title || ''
  })
  // 过滤只在这里做一次：结果条数（工具栏）与结果列表共用同一份数据，
  // 避免列表和工具栏各自对同一批结果重复过滤。
  const filteredTracks = useMemo(
    () => filterTracks(tracks, { platformFilter, advanced: advancedFilters }),
    [tracks, platformFilter, advancedFilters],
  )

  useEffect(() => { void init() }, [init])

  // 系统托盘：同步当前播放状态，并接收托盘菜单的播放控制
  useEffect(() => {
    window.electronAPI?.setTrayState?.({ playing, title: currentTitle })
  }, [playing, currentTitle])
  useEffect(() => {
    const off = window.electronAPI?.onPlayerCommand?.((command) => {
      const state = useStore.getState()
      if (command === 'toggle') void state.togglePlay()
      else if (command === 'next') void state.next()
      else if (command === 'prev') void state.prev()
    })
    return () => off?.()
  }, [])

  // 全局播放快捷键：焦点在输入框/文本域时不抢占按键
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // 控件已自行处理并 preventDefault（如波形 slider 的方向键定位）时不再重复处理
      if (e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      if (target && (
        target.tagName === 'INPUT'
        || target.tagName === 'TEXTAREA'
        || target.tagName === 'SELECT'
        || target.isContentEditable
      )) return
      const state = useStore.getState()
      const key = e.key.toLowerCase()
      if (e.code === 'Space' || key === 'k') {
        e.preventDefault()
        void togglePlay()
      } else if (e.key === 'ArrowLeft' || key === 'j' || e.key === 'ArrowRight' || key === 'l') {
        if (state.currentIndex < 0) return
        e.preventDefault()
        const delta = (e.key === 'ArrowRight' || key === 'l') ? 5 : -5
        state.seek(Math.max(0, state.position + delta))
      } else if (/^[1-4]$/.test(e.key)) {
        // 数字键快速给当前试听曲目打推进状态：未收藏时先收藏，再写状态
        const track = state.queue[state.currentIndex]
        if (!track) return
        e.preventDefault()
        const status = FAVORITE_STATUS_ORDER[Number(e.key) - 1]
        if (state.favoriteIds.has(track.id) || state.favorites.some((t) => t.id === track.id)) {
          void state.updateFavoriteMeta(track.id, { status })
        } else {
          void state.toggleFavorite(track).then(() => {
            // toggleFavorite 内部吞错（失败时只写 error），这里确认真的收藏成功再标记，
            // 避免失败时仍弹出"已标记"的假提示
            const after = useStore.getState()
            if (after.favoriteIds.has(track.id)) {
              void after.updateFavoriteMeta(track.id, { status })
              after.setDragNotice(`已标记「${FAVORITE_STATUS_META[status].label}」：${track.title}`)
            }
          })
          return
        }
        state.setDragNotice(`已标记「${FAVORITE_STATUS_META[status].label}」：${track.title}`)
      } else if (e.key === 'Escape' && state.detailTrack) {
        state.closeDetail()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [togglePlay])

  return (
    <div className="relative flex h-full flex-col bg-canvas text-ink-1">
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col bg-canvas">
          {view === 'search' ? (
            <>
              <SearchBar />
              <Notice />
              <PlatformStrip />
              <ResultToolbar count={filteredTracks.length} total={tracks.length} />
              <ResultList tracks={tracks} filtered={filteredTracks} />
            </>
          ) : (
            <>
              <Notice />
              <FavoritesView />
            </>
          )}
          <Player />
        </main>
      </div>
      <TrackDetailDrawer />
      <DragNotice />

      {!ready && (
        <div className="absolute inset-0 z-[100] flex items-center justify-center bg-canvas">
          <div className="flex flex-col items-center gap-4">
            <Spinner size={18} className="text-accent" />
            <span className="text-meta text-ink-4">正在连接本地服务…</span>
          </div>
        </div>
      )}
    </div>
  )
}
