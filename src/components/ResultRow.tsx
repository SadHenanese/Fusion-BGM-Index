import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  Check, Copy, Download, ExternalLink, GripVertical, HardDrive, Heart, Info,
  Link2, Loader2, Music2, Pause, Play, StickyNote, Tag,
} from 'lucide-react'
import { api } from '@/lib/api'
import {
  dragTracksOut, getPrepState, hasPreparedFiles, prefetchTrackFile, prepareTrackFile,
  startPreparedDrag, subscribePrepState,
} from '@/lib/dragExport'
import { copyText } from '@/lib/copyText'
import { openExternal } from '@/lib/openExternal'
import { useStore } from '@/store/useStore'
import { useCurrentTrackId } from '@/store/selectors'
import { FAVORITE_STATUS_META, FAVORITE_STATUS_ORDER } from '@/lib/favoriteStatus'
import {
  ContextMenu, menuSeparator, type ContextMenuAnchor, type ContextMenuEntry,
} from '@/components/ContextMenu'
import { platformColor, platformLabel } from '@/lib/platforms'
import { canDownload, DOWNLOAD_NO_PREVIEW } from '@/lib/download'
import { formatDuration } from '@/lib/format'
import { Badge, cn } from '@/components/ui'
import type { Track } from '@/types'

function Cover({ track }: { track: Track }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [track.cover])
  if (!track.cover || failed) {
    return (
      <div className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-md bg-white/[0.035] text-ink-4 ring-1 ring-line-soft">
        <Music2 size={15} strokeWidth={1.75} />
      </div>
    )
  }
  return (
    <img
      src={track.cover}
      alt=""
      draggable={false}
      onError={() => setFailed(true)}
      className="h-[42px] w-[42px] shrink-0 rounded-md bg-white/[0.035] object-cover ring-1 ring-line-soft"
    />
  )
}

export const TRACK_COLUMNS = 'grid w-[208px] shrink-0 grid-cols-[64px_56px_56px] gap-4 text-right'

/** 列表表头：搜索页与收藏页共用，保证列宽、留白、字号完全一致 */
export function TrackListHeader({ selectable, allSelected, indeterminate, onToggleAll, className }: {
  selectable?: boolean
  allSelected?: boolean
  indeterminate?: boolean
  onToggleAll?: () => void
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex h-8 shrink-0 items-center pr-2 text-micro text-ink-4',
        selectable ? 'pl-[26px]' : 'pl-[78px]',
        className,
      )}
    >
      {selectable && (
        <button
          type="button"
          role="checkbox"
          aria-checked={allSelected ? true : indeterminate ? 'mixed' : false}
          aria-label={allSelected ? '取消全选' : '全选当前列表'}
          onClick={onToggleAll}
          className={cn(
            'focus-ring mr-2.5 flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-sm border transition-colors',
            allSelected || indeterminate
              ? 'border-accent bg-accent text-canvas'
              : 'border-white/[0.14] text-transparent hover:border-accent/60',
          )}
        >
          {allSelected
            ? <Check size={9} strokeWidth={3} />
            : indeterminate
              ? <span className="h-[1.5px] w-[6px] rounded-full bg-current" />
              : null}
        </button>
      )}
      {selectable && <span className="w-[52px] shrink-0" />}
      <span className="min-w-0 flex-1">曲目</span>
      <div className={cn(TRACK_COLUMNS, 'hidden lg:grid')}>
        <span>BPM</span>
        <span>调性</span>
        <span>时长</span>
      </div>
      <span className="w-[104px] shrink-0" />
    </div>
  )
}

export function ResultRow({ track, active, list, selectable, selected, onToggleSelect, dragTracks }: {
  track: Track
  active: boolean
  list?: Track[]
  selectable?: boolean
  selected?: boolean
  onToggleSelect?: () => void
  /** 收藏页多选后拖拽时，一次带出的整组曲目 */
  dragTracks?: Track[]
}) {
  const playTrack = useStore((s) => s.playTrack)
  const toggleFavorite = useStore((s) => s.toggleFavorite)
  const openDetail = useStore((s) => s.openDetail)
  const activeScoreQuery = useStore((s) => s.activeScoreQuery)
  // 窄订阅为布尔值：收藏 Set 换新引用或当前曲目播放位置变化时，只有真正相关的行才重渲染
  const isFavoriteId = useStore((s) => s.favoriteIds.has(track.id))
  const favoriteStatus = useStore((s) => s.favorites.find((t) => t.id === track.id)?.favoriteStatus)
  const playing = useStore((s) => s.playing)
  const isCurrent = useCurrentTrackId() === track.id
  const isFav = isFavoriteId || !!track.favoriteStatus
  const status = track.favoriteStatus || favoriteStatus
  const statusMeta = status ? FAVORITE_STATUS_META[status] : null
  const showSavedBadge = isFav && !statusMeta
  const isPlaying = isCurrent && playing
  const downloadable = canDownload(track)
  const prepState = useSyncExternalStore(subscribePrepState, () => getPrepState(track.id))
  const instantDragStarted = useRef(false)
  const hoverPrefetchTimer = useRef<number | null>(null)
  const dragSet = dragTracks && dragTracks.length > 1 ? dragTracks : [track]
  const togglePlay = useStore((s) => s.togglePlay)
  const updateFavoriteMeta = useStore((s) => s.updateFavoriteMeta)
  const setNotice = useStore((s) => s.setDragNotice)
  const [menuAnchor, setMenuAnchor] = useState<ContextMenuAnchor | null>(null)
  const closeMenu = useCallback(() => setMenuAnchor(null), [])

  useEffect(() => () => {
    if (hoverPrefetchTimer.current !== null) {
      window.clearTimeout(hoverPrefetchTimer.current)
      hoverPrefetchTimer.current = null
    }
  }, [])

  /** 鼠标在整行停留一下就开始预取，不必先移到最左侧的拖拽柄 */
  const scheduleHoverPrefetch = () => {
    if (hoverPrefetchTimer.current !== null) return
    hoverPrefetchTimer.current = window.setTimeout(() => {
      hoverPrefetchTimer.current = null
      prefetchTrackFile(track)
    }, 140)
  }

  const cancelHoverPrefetch = () => {
    if (hoverPrefetchTimer.current !== null) {
      window.clearTimeout(hoverPrefetchTimer.current)
      hoverPrefetchTimer.current = null
    }
  }

  const handleDownload = () => {
    if (!downloadable) {
      useStore.setState({ error: DOWNLOAD_NO_PREVIEW })
      return
    }
    if (!track.previewUrl) return
    const a = document.createElement('a')
    a.href = api.downloadUrl(
      track.previewUrl, track.platform, `${track.artist} - ${track.title}`, track.sourceUrl,
    )
    a.download = ''
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  const handleCopy = async (text: string, label: string) => {
    const ok = await copyText(text)
    setNotice(ok ? `已复制${label}` : '复制失败，请重试', ok ? 'info' : 'error')
  }

  const prepareForDrag = async () => {
    if (!downloadable) {
      setNotice(DOWNLOAD_NO_PREVIEW, 'error')
      return
    }
    setNotice(`正在缓存「${track.title}」的音频…`, 'info')
    const path = await prepareTrackFile(track)
    setNotice(
      path ? '已缓存，拖动行首拖拽柄即可拖到桌面或剪辑软件' : '音频缓存失败，请稍后重试',
      path ? 'info' : 'error',
    )
  }

  const menuItems = useMemo<ContextMenuEntry[]>(() => {
    const items: ContextMenuEntry[] = [
      {
        id: 'play',
        label: isPlaying ? '暂停试听' : '试听',
        icon: isPlaying ? <Pause size={12} /> : <Play size={12} />,
        onSelect: () => { void (isPlaying ? togglePlay() : playTrack(track, list)) },
      },
      {
        id: 'detail',
        label: '曲目详情',
        icon: <Info size={12} />,
        onSelect: () => openDetail(track),
      },
      menuSeparator(),
      {
        id: 'favorite',
        label: isFav ? '取消收藏' : '收藏到当前夹',
        icon: <Heart size={12} className={isFav ? 'fill-current text-[#e2778a]' : undefined} />,
        onSelect: () => { void toggleFavorite(track) },
      },
    ]
    if (isFav) {
      items.push({
        id: 'status',
        label: '标记为',
        icon: <Tag size={12} />,
        children: FAVORITE_STATUS_ORDER.map((s) => ({
          id: `status-${s}`,
          label: FAVORITE_STATUS_META[s].label,
          selected: s === (status || 'candidate'),
          onSelect: () => { void updateFavoriteMeta(track.id, { status: s }) },
        })),
      })
    }
    items.push(
      menuSeparator(),
      {
        id: 'download',
        label: '下载音频',
        icon: <Download size={12} />,
        disabled: !downloadable,
        title: downloadable ? '下载软件内正在播放的这份音频文件' : DOWNLOAD_NO_PREVIEW,
        onSelect: handleDownload,
      },
      {
        id: 'copy-title',
        label: '复制曲名 / 作者',
        icon: <Copy size={12} />,
        onSelect: () => { void handleCopy(`${track.title} — ${track.artist}`, '曲名与作者') },
      },
      {
        id: 'copy-url',
        label: '复制来源链接',
        icon: <Link2 size={12} />,
        disabled: !track.sourceUrl,
        onSelect: () => { void handleCopy(track.sourceUrl, '来源链接') },
      },
      {
        id: 'open',
        label: '前往原平台',
        icon: <ExternalLink size={12} />,
        disabled: !track.sourceUrl,
        onSelect: () => openExternal(track.sourceUrl),
      },
      {
        id: 'cache',
        label: '缓存音频以便拖出',
        icon: <HardDrive size={12} />,
        disabled: !downloadable,
        title: downloadable ? '提前抓取音频，之后拖动行首手柄即可秒拖到剪辑软件' : DOWNLOAD_NO_PREVIEW,
        onSelect: () => { void prepareForDrag() },
      },
    )
    if (selectable) {
      items.push(
        menuSeparator(),
        {
          id: 'select',
          label: selected ? '取消选择' : '选择此曲目',
          icon: <Check size={12} />,
          selected: !!selected,
          onSelect: () => onToggleSelect?.(),
        },
      )
    }
    return items
  }, [
    track, list, isFav, isPlaying, status, isFavoriteId, downloadable, selectable, selected,
    playTrack, togglePlay, openDetail, toggleFavorite, updateFavoriteMeta, onToggleSelect,
  ])

  /**
   * 悬停预取已完成时，按下拖拽柄就立即起拖：
   * 不等待 dragstart 后的异步准备，避免鼠标已经松开、系统拖拽才起来。
   */
  const beginInstantDrag = (): boolean => {
    if (!downloadable || !hasPreparedFiles(dragSet)) return false
    instantDragStarted.current = true
    if (!startPreparedDrag(dragSet, () => { instantDragStarted.current = false })) {
      instantDragStarted.current = false
      return false
    }
    return true
  }

  /**
   * 拖出文件走 Electron 原生拖拽：先拦掉网页默认拖拽，
   * 后端的缓存接口返回本地绝对路径后，再交给系统起拖。
   * 命中缓存时几乎是立即的；首次会显示"正在准备"并等待抓取完成。
   */
  const handleDragStart = (e: React.DragEvent<HTMLDivElement>) => {
    if (instantDragStarted.current) {
      e.preventDefault()
      return
    }
    const target = e.target as HTMLElement | null
    if (target && target.closest('button, a, input, select, textarea')) {
      e.preventDefault()
      return
    }
    e.preventDefault()
    const setNotice = useStore.getState().setDragNotice

    if (!window.electronAPI?.startDrag) {
      setNotice('拖出文件需要在桌面版 BGM Finder 中使用', 'error')
      return
    }
    if (!downloadable) {
      setNotice('这首没有可播放的音频地址，无法拖出文件', 'error')
      return
    }

    setNotice(
      dragSet.length > 1 ? `正在准备 ${dragSet.length} 首音频…` : `正在准备「${track.title}」的音频…`,
      'info',
    )
    void dragTracksOut(dragSet)
      .then((res) => {
        if (res.ok) {
          setNotice(
            dragSet.length > 1
              ? `${dragSet.length} 首音频已准备好，拖到目标位置即可`
              : '音频已准备好，拖到桌面 / 文件夹 / 剪辑软件即可',
            'info',
          )
        } else if (res.reason) {
          setNotice(res.reason, res.pending ? 'info' : 'error')
        }
      })
  }

  return (
    <div
      draggable
      onDragStart={handleDragStart}
      onDoubleClick={() => void playTrack(track, list)}
      onMouseEnter={scheduleHoverPrefetch}
      onMouseLeave={cancelHoverPrefetch}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        setMenuAnchor({ x: e.clientX, y: e.clientY })
      }}
      className={cn(
        'group relative flex h-[58px] items-center gap-2.5 pl-1 pr-2 transition-colors duration-100',
        selected ? 'bg-accent/[0.045]' : active ? 'bg-white/[0.04]' : 'hover:bg-white/[0.025]',
        menuAnchor && 'ring-1 ring-inset ring-accent/20',
      )}
    >
      {active && <span className="absolute bottom-2 left-0 top-2 w-[2px] rounded-r-full bg-accent/70" />}
      <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-line-soft" />

      <div
        className="flex h-full w-3 shrink-0 cursor-grab items-center justify-center text-ink-4 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 hover:text-accent active:cursor-grabbing"
        title={prepState === 'ready'
          ? '已缓存完成，按住可直接拖到桌面、文件夹或剪辑软件时间线'
          : prepState === 'preparing'
            ? '正在后台抓取音频，拖拽柄转绿后即可秒拖（首次约十几秒）'
            : '按住拖到桌面、文件夹或剪辑软件时间线；首次会自动抓取音频（约十几秒，转绿后秒拖）'}
        onMouseEnter={() => prefetchTrackFile(track)}
        onMouseDown={(e) => {
          prefetchTrackFile(track)
          if (e.button === 0) {
            instantDragStarted.current = false
            beginInstantDrag()
          }
        }}
      >
        {prepState === 'preparing' ? (
          <Loader2 size={12} className="animate-spin text-accent" />
        ) : (
          <span className="relative flex items-center justify-center">
            <GripVertical size={13} />
            {prepState === 'ready' && (
              <span className="absolute -right-0.5 -top-0.5 h-[3px] w-[3px] rounded-full bg-success/90" />
            )}
          </span>
        )}
      </div>

      {selectable && (
        <button
          type="button"
          role="checkbox"
          aria-checked={!!selected}
          onClick={onToggleSelect}
          title={selected ? '取消选择' : '选择此曲目，批量设置状态或导出'}
          className={cn(
            'focus-ring flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-sm border transition-colors',
            selected
              ? 'border-accent bg-accent text-canvas'
              : 'border-white/[0.14] text-transparent hover:border-accent/60',
          )}
        >
          <Check size={9} strokeWidth={3} />
        </button>
      )}

      <div className="relative shrink-0">
        <Cover track={track} />
        <button
          type="button"
          // 行本身有 onDoubleClick 播放；封面按钮单击已播放。若不停冒泡，
          // 双击封面会叠加 2 次 click + 1 次 dblclick 共 3 次 load 请求。
          onClick={(e) => { if (e.detail !== 2) void playTrack(track, list) }}
          onDoubleClick={(e) => e.stopPropagation()}
          className={cn(
            'absolute inset-0 flex items-center justify-center rounded-md bg-black/45 transition-opacity duration-150',
            isPlaying ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          )}
          title={track.previewSupported ? '试听' : '该来源暂无公开试听'}
          aria-label={track.previewSupported ? `试听 ${track.title}` : '该来源暂无公开试听'}
        >
          {isPlaying ? (
            <span className="flex h-2.5 items-end gap-[2px]">
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  className="w-[2px] animate-eq rounded-full bg-white"
                  style={{ height: '100%', animationDelay: `${i * 0.15}s` }}
                />
              ))}
            </span>
          ) : (
            <Play size={14} className="fill-white text-white" />
          )}
        </button>
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-body font-medium leading-none text-ink-1" title={track.title}>
            {track.title}
          </span>
          {statusMeta && (
            <Badge tone={statusMeta.tone} className="hidden shrink-0 sm:inline-flex">
              {statusMeta.label}
            </Badge>
          )}
          {showSavedBadge && (
            <Badge tone="quiet" className="hidden shrink-0 sm:inline-flex">
              已收藏
            </Badge>
          )}
        </div>
        <div className="mt-[7px] flex min-w-0 items-center gap-2 text-meta leading-none text-ink-3">
          <span className="max-w-[200px] truncate" title={track.artist}>{track.artist || '未知作者'}</span>
          <span className="shrink-0 text-ink-4">·</span>
          <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
            <span
              aria-hidden="true"
              className="h-1 w-1 shrink-0 rounded-full"
              style={{ backgroundColor: platformColor(track) }}
            />
            {platformLabel(track)}
          </span>
          {track.translatedQuery && track.searchKeyword && track.searchKeyword.length <= 24 && track.searchKeyword !== activeScoreQuery && (
            <span className="shrink-0 truncate rounded-sm bg-white/[0.05] px-1 text-[11px] leading-[14px] text-ink-3" title={`以译文「${track.searchKeyword}」检索到`}>
              译 {track.searchKeyword}
            </span>
          )}
          {track.favoriteNote && (
            <span className="hidden max-w-[140px] shrink-0 truncate text-[11px] text-ink-4 xl:inline" title={track.favoriteNote}>
              <StickyNote size={9} className="mr-1 inline align-[-1px]" />
              {track.favoriteNote}
            </span>
          )}
        </div>
      </div>

      <div className={cn(TRACK_COLUMNS, 'hidden text-meta leading-none lg:grid')}>
        <span className={cn('truncate', track.bpm != null ? 'text-ink-2' : 'text-ink-4')} title="BPM">
          {track.bpm != null ? (
            <>
              <span className="font-mono tabular">{Math.round(track.bpm)}</span>
              <span className="ml-1 text-[10px] text-ink-4">BPM</span>
            </>
          ) : '—'}
        </span>
        <span className={cn('truncate font-mono', track.key ? 'text-ink-2' : 'text-ink-4')} title="调性">{track.key || '—'}</span>
        <span className={cn('font-mono tabular', isCurrent ? 'text-ink-1' : 'text-ink-3')}>{formatDuration(track.duration)}</span>
      </div>

      <div className="flex w-[104px] shrink-0 items-center justify-end gap-0.5">
        <div className="flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100">          <button
            type="button"
            onClick={() => openDetail(track)}
            className="focus-ring rounded-sm p-1.5 text-ink-3 transition-colors hover:bg-white/[0.06] hover:text-ink-1"
            title="曲目详情、授权信息与项目备注"
            aria-label="曲目详情"
          >
            <Info size={13} strokeWidth={1.75} />
          </button>

          <button
            type="button"
            onClick={handleDownload}
            className="focus-ring rounded-sm p-1.5 text-ink-3 transition-colors hover:bg-white/[0.06] hover:text-ink-1"
            title={downloadable ? '下载软件内正在播放的这份音频文件' : '该结果没有可播放的音频地址，无法抓取'}
            aria-label="下载音频"
          >
            <Download size={13} strokeWidth={1.75} />
          </button>

          <button
            type="button"
            onClick={() => void toggleFavorite(track)}
            className={cn(
              'focus-ring rounded-sm p-1.5 transition-colors',
              isFav ? 'text-[#e2778a] hover:bg-white/[0.06]' : 'text-ink-3 hover:bg-white/[0.06] hover:text-[#e2778a]',
            )}
            title={isFav ? '取消收藏' : '收藏'}
            aria-label={isFav ? '取消收藏' : '收藏'}
          >
            <Heart size={13} strokeWidth={1.75} className={isFav ? 'fill-current' : ''} />
          </button>

          <a
            href={track.sourceUrl}
            target="_blank"
            rel="noreferrer"
            className="focus-ring rounded-sm p-1.5 text-ink-3 transition-colors hover:bg-white/[0.06] hover:text-ink-1"
            title="前往原平台（试听 / 下载 / 购买遵循平台规则）"
            aria-label="前往原平台"
            onClick={(e) => {
              e.preventDefault()
              openExternal(track.sourceUrl)
            }}
          >
            <ExternalLink size={13} strokeWidth={1.75} />
          </a>
        </div>
      </div>

      {menuAnchor && (
        <ContextMenu anchor={menuAnchor} items={menuItems} onClose={closeMenu} />
      )}
    </div>
  )
}
