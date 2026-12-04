import { useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ArrowDownUp, Check, FileDown, FolderOpen, Pencil, RefreshCw, Search, Trash2, X,
} from 'lucide-react'
import { useStore } from '@/store/useStore'
import { useCurrentTrackId } from '@/store/selectors'
import { ResultRow, TrackListHeader } from './ResultRow'
import { api } from '@/lib/api'
import { FAVORITE_STATUS_META, FAVORITE_STATUS_ORDER } from '@/lib/favoriteStatus'
import {
  Button, Dropdown, EmptyState, IconButton, MenuItem, Spinner, Tabs, TextInput, cn,
} from '@/components/ui'
import type { FavoriteStatus, Track } from '@/types'

type FavoriteSort = 'recent' | 'status' | 'bpm' | 'duration'

/** ResultRow 固定 58px 高；表头 32px，用于修正虚拟列表在滚动容器内的起点。 */
const ROW_HEIGHT = 58
const HEADER_HEIGHT = 32

const FAVORITE_SORTS: Array<{ key: FavoriteSort; label: string }> = [
  { key: 'recent', label: '最近收藏' },
  { key: 'status', label: '推进状态' },
  { key: 'bpm', label: 'BPM 低 → 高' },
  { key: 'duration', label: '时长短 → 长' },
]

function sortFavorites(items: Track[], mode: FavoriteSort): Track[] {
  const list = [...items]
  if (mode === 'status') {
    return list.sort((a, b) => {
      const ai = FAVORITE_STATUS_ORDER.indexOf(a.favoriteStatus || 'candidate')
      const bi = FAVORITE_STATUS_ORDER.indexOf(b.favoriteStatus || 'candidate')
      return ai - bi || (b.favoritedAt || 0) - (a.favoritedAt || 0)
    })
  }
  if (mode === 'bpm' || mode === 'duration') {
    const field = mode === 'bpm' ? 'bpm' : 'duration'
    // 缺值之间不能相减（Infinity - Infinity = NaN 会让排序结果不稳定）：
    // 都有值时按数值升序，缺值统一排到末尾并按收藏时间兜底，保证比较器始终返回有效数字。
    return list.sort((a, b) => {
      const av = a[field], bv = b[field]
      if (av != null && bv != null) return av - bv
      if (av != null) return -1
      if (bv != null) return 1
      return (b.favoritedAt || 0) - (a.favoritedAt || 0)
    })
  }
  return list.sort((a, b) => (b.favoritedAt || 0) - (a.favoritedAt || 0))
}

export function FavoritesView() {
  const favorites = useStore((s) => s.favorites)
  const folders = useStore((s) => s.folders)
  const activeFolder = useStore((s) => s.activeFolder)
  const favoritesRevision = useStore((s) => s.favoritesRevision)
  const setActiveFolder = useStore((s) => s.setActiveFolder)
  const setView = useStore((s) => s.setView)
  const refreshFavorites = useStore((s) => s.refreshFavorites)
  const deleteFolder = useStore((s) => s.deleteFolder)
  const renameFolder = useStore((s) => s.renameFolder)
  const removeFavorites = useStore((s) => s.removeFavorites)
  const bulkUpdateFavoriteStatus = useStore((s) => s.bulkUpdateFavoriteStatus)
  const [keyword, setKeyword] = useState('')
  const [searchItems, setSearchItems] = useState<Track[]>([])
  const [showDelete, setShowDelete] = useState(false)
  const [statusFilter, setStatusFilter] = useState<FavoriteStatus | 'all'>('all')
  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exported, setExported] = useState<{ path: string; name: string; count: number } | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [sortMode, setSortMode] = useState<FavoriteSort>('recent')
  const [confirmClear, setConfirmClear] = useState(false)
  const [bulkApplying, setBulkApplying] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setExported(null)
    setSelectedIds(new Set())
    setConfirmClear(false)
  }, [activeFolder])

  useEffect(() => {
    setSelectedIds(new Set())
    setConfirmClear(false)
  }, [statusFilter, keyword])

  useEffect(() => {
    if (!keyword.trim()) { setSearchItems([]); return }
    // 关键词/收藏夹变化后，旧请求晚到会用过期结果覆盖新结果；用 effect 内的
    // cancelled 标记丢弃过期响应，卸载时也一并失效。favoritesRevision 让
    // 收藏增删改后重新取一次，否则清空/改状态后搜索列表仍显示旧行。
    let cancelled = false
    const t = setTimeout(() => {
      void api.favorites(activeFolder, keyword.trim())
        .then((r) => { if (!cancelled) setSearchItems(r.items) })
        .catch(() => { if (!cancelled) setSearchItems([]) })
    }, 300)
    return () => { cancelled = true; clearTimeout(t) }
  }, [keyword, activeFolder, favoritesRevision])

  const baseItems = keyword.trim() ? searchItems : favorites
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: baseItems.length }
    FAVORITE_STATUS_ORDER.forEach((s) => { c[s] = 0 })
    baseItems.forEach((t) => {
      const s = t.favoriteStatus || 'candidate'
      c[s] = (c[s] || 0) + 1
    })
    return c
  }, [baseItems])

  const items = useMemo(
    () => (statusFilter === 'all'
      ? baseItems
      : baseItems.filter((t) => (t.favoriteStatus || 'candidate') === statusFilter)),
    [baseItems, statusFilter],
  )
  const displayItems = useMemo(() => sortFavorites(items, sortMode), [items, sortMode])
  // 虚拟化只在需要渲染时计算行位置；搜索、多选与拖拽仍基于完整列表
  const virtualizer = useVirtualizer({
    count: displayItems.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
    scrollMargin: HEADER_HEIGHT,
  })
  const selectedTracks = useMemo(
    () => displayItems.filter((t) => selectedIds.has(t.id)),
    [displayItems, selectedIds],
  )
  const allSelected = displayItems.length > 0 && displayItems.every((t) => selectedIds.has(t.id))
  const someSelected = !allSelected && displayItems.some((t) => selectedIds.has(t.id))
  const currentId = useCurrentTrackId()
  const activeName = folders.find((f) => f.id === activeFolder)?.name || '全部收藏'
  const isDefaultFolder = activeFolder === 1

  const startRename = () => {
    setNameDraft(activeName)
    setEditingName(true)
  }
  const submitRename = async () => {
    if (activeFolder == null || !nameDraft.trim()) return
    await renameFolder(activeFolder, nameDraft.trim())
    setEditingName(false)
  }

  const runExport = async (tracks: Track[]) => {
    if (!tracks.length || exporting) return
    setExporting(true)
    try {
      const res = await api.exportFavorites(activeFolder, tracks.map((t) => t.id))
      if (res.error || !res.path || !res.name) {
        useStore.setState({ error: res.error || '导出失败，请稍后重试' })
        return
      }
      setExported({ path: res.path, name: res.name, count: res.count || tracks.length })
    } catch (e) {
      useStore.setState({ error: `导出失败：${String(e)}` })
    } finally {
      setExporting(false)
    }
  }

  const exportCsv = () => runExport(items)
  const exportSelected = () => runExport(selectedTracks)

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAll = () => {
    setSelectedIds(allSelected ? new Set() : new Set(displayItems.map((t) => t.id)))
  }

  const applyBulkStatus = async (status: FavoriteStatus) => {
    if (!selectedTracks.length || bulkApplying) return
    const ids = new Set(selectedTracks.map((t) => t.id))
    setBulkApplying(true)
    try {
      await bulkUpdateFavoriteStatus(selectedTracks.map((t) => t.id), status)
      // 关键词搜索时列表来自 searchItems，先同步状态，避免 300ms 重取前仍显示旧状态
      setSearchItems((prev) => prev.map((t) => (
        ids.has(t.id) ? { ...t, favoriteStatus: status } : t
      )))
      setSelectedIds(new Set())
    } finally {
      setBulkApplying(false)
    }
  }

  const clearVisible = async () => {
    if (!items.length) return
    const ids = items.map((t) => t.id)
    await removeFavorites(ids)
    // 关键词搜索时立即移除本地行，不必等重新请求；favoritesRevision 再兜底校准
    setSearchItems((prev) => prev.filter((t) => !ids.includes(t.id)))
    setSelectedIds(new Set())
    setConfirmClear(false)
  }

  const tabItems = [
    { value: 'all', label: '全部', count: counts.all },
    ...FAVORITE_STATUS_ORDER.map((s) => ({
      value: s,
      label: FAVORITE_STATUS_META[s].label,
      count: counts[s] || 0,
      dotClass: FAVORITE_STATUS_META[s].dot,
    })),
  ]

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-6 pb-3 pt-4">
        <div className="mx-auto w-full max-w-content">
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <p className="text-micro text-ink-4">收藏夹</p>
              <div className="mt-1 flex min-w-0 items-center gap-1.5">
                {editingName ? (
                  <>
                    <input
                      autoFocus
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void submitRename()
                        if (e.key === 'Escape') setEditingName(false)
                      }}
                      maxLength={40}
                      className="focus-ring h-8 w-[220px] rounded-md border border-accent/40 bg-surface px-2 text-body text-ink-1 outline-none"
                    />
                    <IconButton onClick={() => void submitRename()} title="保存名称" aria-label="保存名称">
                      <Check size={13} className="text-success" />
                    </IconButton>
                    <IconButton onClick={() => setEditingName(false)} title="取消" aria-label="取消重命名">
                      <X size={13} />
                    </IconButton>
                  </>
                ) : (
                  <>
                    <h1 className="truncate text-display font-medium text-ink-1">{activeName}</h1>
                    {activeFolder != null && !isDefaultFolder && (
                      <IconButton className="mt-0.5" onClick={startRename} title="重命名收藏夹" aria-label="重命名收藏夹">
                        <Pencil size={12} />
                      </IconButton>
                    )}
                    {activeFolder != null && !isDefaultFolder && (
                      <IconButton
                        className="mt-0.5"
                        tone={showDelete ? 'danger' : 'quiet'}
                        onClick={() => setShowDelete(v => !v)}
                        title="删除该收藏夹"
                        aria-label="删除该收藏夹"
                      >
                        <Trash2 size={12} />
                      </IconButton>
                    )}
                    {showDelete && (
                      <Button
                        variant="danger"
                        size="xs"
                        className="ml-1"
                        onClick={() => { void deleteFolder(activeFolder!); setShowDelete(false) }}
                      >
                        确认删除
                      </Button>
                    )}
                  </>
                )}
              </div>
              <p className="mt-1 text-meta text-ink-4">{items.length} 首 · 状态与备注仅保存在本地</p>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 pt-1">
              <TextInput
                icon={<Search size={12} strokeWidth={1.75} />}
                fieldSize="sm"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="在收藏中搜索…"
                aria-label="在收藏中搜索"
                className="w-[210px]"
                trailing={keyword ? (
                  <IconButton size="sm" onClick={() => setKeyword('')} title="清空搜索" aria-label="清空搜索">
                    <X size={11} />
                  </IconButton>
                ) : undefined}
              />
              <Button
                size="sm"
                onClick={() => void exportCsv()}
                disabled={!items.length || exporting}
                title="把当前收藏夹导出为 CSV（含状态与备注），保存到「文档 / BGM Finder / Exports」"
                icon={exporting ? <Spinner size={10} /> : <FileDown size={11} />}
              >
                {exporting ? '导出中' : '导出 CSV'}
              </Button>
              <IconButton size="md" onClick={() => void refreshFavorites()} title="刷新收藏" aria-label="刷新收藏">
                <RefreshCw size={13} strokeWidth={1.75} />
              </IconButton>
            </div>
          </div>
        </div>
      </div>

      {exported && (
        <div className="shrink-0 border-y border-success/15 bg-success/[0.05] px-6 py-2">
          <div className="mx-auto flex w-full max-w-content items-center gap-2 text-meta">
            <Check size={12} className="shrink-0 text-success" />
            <span className="shrink-0 text-success">已导出 {exported.count} 首</span>
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink-3" title={exported.path}>{exported.name}</span>
            <Button
              size="xs"
              onClick={() => {
                if (window.electronAPI?.showItem) window.electronAPI.showItem(exported.path)
                else void navigator.clipboard.writeText(exported.path).catch(() => {
                  useStore.setState({ error: '复制路径失败：剪贴板不可用' })
                })
              }}
            >
              {window.electronAPI?.showItem ? '打开所在文件夹' : '复制路径'}
            </Button>
            <IconButton onClick={() => setExported(null)} title="关闭提示" aria-label="关闭提示">
              <X size={12} />
            </IconButton>
          </div>
        </div>
      )}

      {baseItems.length > 0 && (
        <div className="shrink-0 px-6">
          <div className="mx-auto flex w-full max-w-content items-center gap-2 border-b border-line-soft">
            <Tabs
              items={tabItems}
              value={statusFilter}
              onChange={(v) => setStatusFilter(v as FavoriteStatus | 'all')}
              className="min-w-0 flex-1"
            />
            <Dropdown
              label={FAVORITE_SORTS.find((s) => s.key === sortMode)?.label}
              icon={<ArrowDownUp size={12} strokeWidth={1.75} />}
              active={sortMode !== 'recent'}
              title="收藏列表排序"
              width={168}
              align="right"
            >
              {(close) => (
                <>
                  {FAVORITE_SORTS.map((s) => (
                    <MenuItem key={s.key} selected={sortMode === s.key} onClick={() => { setSortMode(s.key); close() }}>
                      {s.label}
                    </MenuItem>
                  ))}
                </>
              )}
            </Dropdown>
          </div>
        </div>
      )}

      {folders.length > 1 && (
        <div className="shrink-0 px-6">
          <div className="mx-auto flex h-9 w-full max-w-content items-center gap-0.5 overflow-x-auto border-b border-line-soft no-scrollbar">
            <span className="mr-1.5 shrink-0 text-micro text-ink-4">收藏夹</span>
            <button
              type="button"
              onClick={() => setActiveFolder(null)}
              className={cn(
                'focus-ring h-6 shrink-0 rounded-sm px-2 text-meta transition-colors',
                !activeFolder ? 'bg-white/[0.065] text-ink-1' : 'text-ink-3 hover:bg-white/[0.035] hover:text-ink-2',
              )}
            >
              全部
            </button>
            {folders.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setActiveFolder(f.id)}
                className={cn(
                  'focus-ring flex h-6 shrink-0 items-center gap-1.5 rounded-sm px-2 text-meta transition-colors',
                  activeFolder === f.id ? 'bg-white/[0.065] text-ink-1' : 'text-ink-3 hover:bg-white/[0.035] hover:text-ink-2',
                )}
              >
                {f.name}
                <span className="font-mono text-[10px] tabular text-ink-4">{f.count}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-6">
        <div className={cn('mx-auto max-w-content', items.length === 0 && 'flex min-h-full flex-col')}>
          {items.length === 0 ? (
            <EmptyState
              className="min-h-[240px]"
              icon={<FolderOpen size={22} strokeWidth={1.5} />}
              title={statusFilter === 'all' ? '还没有收藏' : `没有「${FAVORITE_STATUS_META[statusFilter].label}」状态的曲目`}
              description={statusFilter === 'all'
                ? '在搜索结果中点击 ♡ 收藏，并可在详情里写选曲备注。'
                : '切换上方状态，或把曲目标记为这个状态。'}
              action={statusFilter === 'all' ? (
                <Button variant="secondary" size="sm" onClick={() => setView('search')}>去搜索配乐</Button>
              ) : undefined}
            />
          ) : (
            <>
              <div className="sticky top-0 z-10 bg-canvas">
                <TrackListHeader
                  selectable
                  allSelected={allSelected}
                  indeterminate={someSelected}
                  onToggleAll={toggleSelectAll}
                />
              </div>
              <div
                className="relative w-full"
                style={{ height: Math.max(0, virtualizer.getTotalSize() - HEADER_HEIGHT) }}
              >
                {virtualizer.getVirtualItems().map((row) => {
                  const t = displayItems[row.index]
                  if (!t) return null
                  return (
                    <div
                      key={t.id}
                      className="absolute left-0 top-0 w-full"
                      style={{ transform: `translateY(${row.start - HEADER_HEIGHT}px)` }}
                    >
                      <ResultRow
                        track={t}
                        active={t.id === currentId}
                        list={displayItems}
                        selectable
                        selected={selectedIds.has(t.id)}
                        onToggleSelect={() => toggleSelect(t.id)}
                        dragTracks={selectedIds.has(t.id) ? selectedTracks : undefined}
                      />
                    </div>
                  )
                })}
              </div>
              <div className="flex items-center justify-center gap-2 py-4">
                {confirmClear ? (
                  <>
                    <span className="text-meta text-warning">确认清空当前列表的 {items.length} 首收藏？不可撤销</span>
                    <Button variant="danger" size="xs" onClick={() => void clearVisible()}>确认清空</Button>
                    <Button variant="ghost" size="xs" onClick={() => setConfirmClear(false)}>取消</Button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="focus-ring h-6 rounded-sm px-2 text-meta text-ink-4 transition-colors hover:bg-white/[0.04] hover:text-danger"
                  >
                    清空当前列表收藏
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {selectedTracks.length > 0 && (
        <div className="shrink-0 border-t border-line-soft bg-shell px-6">
          <div className="mx-auto flex h-11 max-w-content animate-fade items-center gap-2">
            <span className="flex shrink-0 items-center gap-1.5 px-1 text-meta text-accent">
              已选 <span className="font-mono text-body font-semibold tabular">{selectedTracks.length}</span>
            </span>
            <span className="h-4 w-px shrink-0 bg-line" />
            <span className="shrink-0 text-micro text-ink-4">标记为</span>
            {FAVORITE_STATUS_ORDER.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => void applyBulkStatus(s)}
                disabled={bulkApplying}
                className="focus-ring flex h-7 shrink-0 items-center gap-1.5 rounded-sm bg-white/[0.03] px-2.5 text-meta text-ink-2 transition-colors duration-150 hover:bg-white/[0.065] hover:text-ink-1 disabled:opacity-40"
              >
                <span className={cn('h-[5px] w-[5px] rounded-full', FAVORITE_STATUS_META[s].dot)} />
                {FAVORITE_STATUS_META[s].label}
              </button>
            ))}
            <Button
              className="ml-auto"
              variant="ghost"
              size="sm"
              onClick={() => void exportSelected()}
              disabled={exporting}
              icon={<FileDown size={11} />}
            >
              导出所选
            </Button>
            <IconButton onClick={() => setSelectedIds(new Set())} title="取消选择" aria-label="取消选择">
              <X size={12} />
            </IconButton>
          </div>
        </div>
      )}
    </div>
  )
}
