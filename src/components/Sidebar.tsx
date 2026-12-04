import { useEffect, useState, type ReactNode } from 'react'
import {
  Activity, Check, ChevronDown, Database, FileDown, FileUp, FolderClosed,
  Pencil, Plus, RefreshCw, Search, Trash2, X,
} from 'lucide-react'
import { api } from '@/lib/api'
import { clearPreparedCache } from '@/lib/dragExport'
import { useStore } from '@/store/useStore'
import { IconButton, Spinner, cn } from '@/components/ui'
import { UpdateCheck } from '@/components/UpdateCheck'

type Diagnostic = Awaited<ReturnType<typeof api.diagnostics>>

function NetworkCheck() {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<Diagnostic | null>(null)
  const [loading, setLoading] = useState(false)

  const run = async () => {
    setLoading(true)
    try {
      setData(await api.diagnostics())
    } catch (e) {
      // 后端重启/网络异常时不能让 promise 悬空，否则控制台出现未处理拒绝且面板一直空白
      useStore.setState({ error: `网络自检失败：${String(e)}` })
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="border-t border-line-soft px-3 py-2">
      <button
        type="button"
        onClick={() => { setOpen(v => !v); if (!open && !data) void run() }}
        aria-expanded={open}
        className="focus-ring flex h-6 w-full items-center gap-2 rounded-sm text-micro text-ink-4 transition-colors hover:text-ink-2"
      >
        <Activity size={12} strokeWidth={1.75} className="shrink-0" />
        网络自检
        <ChevronDown size={11} className={cn('ml-auto shrink-0 transition-transform duration-150', !open && '-rotate-90')} />
      </button>

      {open && (
        <div className="mt-1.5 space-y-1 pb-1">
          {loading && (
            <div className="flex items-center gap-1.5 px-0.5 py-1 text-micro text-ink-4">
              <Spinner size={10} className="text-accent" /> 正在检测各平台连通性
            </div>
          )}
          {data && !loading && (
            <>
              <div className="px-0.5 pb-0.5 text-micro leading-relaxed text-ink-4">
                代理：{data.systemProxy
                  ? data.systemProxy.replace(/^https?:\/\//, '')
                  : Object.keys(data.proxyEnv).length ? '环境变量已配置' : '未配置'}
                <span className="ml-1 text-ink-4/70">· 各站点自动择优直连或代理，无代理也可直连部分海外站</span>
              </div>
              {data.probes.map(p => (
                <div key={p.name} className="flex items-center gap-1.5 px-0.5 text-micro">
                  <span className={cn('h-[4px] w-[4px] shrink-0 rounded-full', p.reachable ? 'bg-success/80' : 'bg-ink-4')} />
                  <span className="min-w-0 flex-1 truncate text-ink-3">{p.name}</span>
                  <span className={cn('shrink-0 font-mono text-[10px] tabular', p.reachable ? 'text-ink-3' : 'text-ink-4')}>
                    {p.reachable ? p.status : (p.error || '不可达')}
                  </span>
                </div>
              ))}
              <button
                type="button"
                onClick={() => void run()}
                className="focus-ring mt-1 flex h-6 w-full items-center justify-center gap-1 rounded-sm text-[11px] text-ink-4 transition-colors hover:bg-white/[0.04] hover:text-ink-2"
              >
                <RefreshCw size={10} className={loading ? 'animate-spin' : ''} /> 重新检测
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function DataTools() {
  const [open, setOpen] = useState(false)
  const [info, setInfo] = useState<Awaited<ReturnType<typeof api.cacheInfo>> | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [confirmReplace, setConfirmReplace] = useState(false)
  const [message, setMessage] = useState('')
  const refreshFavorites = useStore((s) => s.refreshFavorites)
  const loadFolders = useStore((s) => s.loadFolders)

  useEffect(() => {
    if (!open) return
    void api.cacheInfo().then(setInfo).catch((e) => setMessage(`读取缓存信息失败：${String(e)}`))
  }, [open])

  const clearCache = async () => {
    setBusy(true)
    try {
      const res = await api.cacheClear()
      clearPreparedCache()
      setInfo(await api.cacheInfo())
      setMessage(`已清理 ${res.removed} 个缓存文件`)
    } catch (e) {
      setMessage(`清理失败：${String(e)}`)
    } finally {
      setBusy(false)
      setConfirmClear(false)
    }
  }

  const exportBackup = async () => {
    setBusy(true)
    try {
      const res = await api.backupExport()
      setMessage(res.error || (res.name ? `已备份 ${res.favorites} 首到 ${res.name}` : '备份失败'))
    } catch (e) {
      setMessage(`备份失败：${String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const importBackup = async (mode: 'merge' | 'replace') => {
    if (!window.electronAPI?.openFile) {
      setMessage('歌单导入需要在桌面版中使用')
      return
    }
    const path = await window.electronAPI.openFile([
      { name: 'BGM Finder 歌单备份', extensions: ['json'] },
    ])
    if (!path) return
    setBusy(true)
    try {
      const res = await api.backupImport(path, mode)
      if (res.error) setMessage(res.error)
      else {
        setMessage(`已导入 ${res.favorites} 首${res.skipped ? `，跳过 ${res.skipped} 条` : ''}`)
        setConfirmReplace(false)
        await Promise.all([refreshFavorites(), loadFolders()])
      }
    } catch (e) {
      setMessage(`导入失败：${String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="border-t border-line-soft px-3 py-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="focus-ring flex h-6 w-full items-center gap-2 rounded-sm text-micro text-ink-4 transition-colors hover:text-ink-2"
      >
        <Database size={12} strokeWidth={1.75} className="shrink-0" />
        数据与缓存
        <ChevronDown size={11} className={cn('ml-auto shrink-0 transition-transform duration-150', !open && '-rotate-90')} />
      </button>
      {open && (
        <div className="mt-1.5 space-y-1 pb-1">
          <div className="flex items-center gap-1.5 px-0.5 text-micro">
            <span className="min-w-0 flex-1 truncate text-ink-3" title={info?.path}>
              音频缓存 {info ? `${info.files} 个 · ${formatBytes(info.bytes)}` : '读取中…'}
            </span>
            {confirmClear ? (
              <>
                <button type="button" disabled={busy} onClick={() => void clearCache()} className="focus-ring rounded-sm px-1 text-[11px] text-danger hover:bg-danger/[0.06]">确认</button>
                <button type="button" onClick={() => setConfirmClear(false)} className="focus-ring rounded-sm px-1 text-[11px] text-ink-4">取消</button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmClear(true)} className="focus-ring rounded-sm px-1 text-[11px] text-ink-4 hover:text-ink-2">清理</button>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void exportBackup()}
            className="focus-ring flex h-6 w-full items-center gap-1.5 rounded-sm px-0.5 text-micro text-ink-3 transition-colors hover:bg-white/[0.035] hover:text-ink-1 disabled:opacity-40"
          >
            <FileDown size={11} className="shrink-0" /> 导出歌单备份 JSON
          </button>
          <div className="flex items-center gap-1.5 px-0.5">
            <span className="shrink-0 text-micro text-ink-4">恢复</span>
            <button type="button" disabled={busy} onClick={() => void importBackup('merge')} className="focus-ring flex items-center gap-1 rounded-sm px-1 text-[11px] text-ink-3 hover:bg-white/[0.035] hover:text-ink-1 disabled:opacity-40">
              <FileUp size={10} /> 合并
            </button>
            {confirmReplace ? (
              <>
                <button type="button" disabled={busy} onClick={() => void importBackup('replace')} className="focus-ring rounded-sm px-1 text-[11px] text-danger hover:bg-danger/[0.06]">确认覆盖</button>
                <button type="button" onClick={() => setConfirmReplace(false)} className="focus-ring rounded-sm px-1 text-[11px] text-ink-4">取消</button>
              </>
            ) : (
              <button type="button" disabled={busy} onClick={() => setConfirmReplace(true)} className="focus-ring rounded-sm px-1 text-[11px] text-ink-3 hover:bg-white/[0.035] hover:text-ink-1 disabled:opacity-40">覆盖</button>
            )}
          </div>
          {message && (
            <p className="break-words px-0.5 text-micro leading-relaxed text-ink-4">{message}</p>
          )}
        </div>
      )}
    </div>
  )
}

function NavItem({ active, onClick, icon, children }: {
  active: boolean
  onClick: () => void
  icon: ReactNode
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'focus-ring relative flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-ui transition-colors duration-150',
        active ? 'bg-white/[0.055] font-medium text-ink-1' : 'text-ink-2 hover:bg-white/[0.035] hover:text-ink-1',
      )}
    >
      {active && <span className="absolute left-0 top-[7px] bottom-[7px] w-[2px] rounded-r-full bg-accent/75" />}
      <span className={cn('shrink-0', active ? 'text-accent/90' : 'text-ink-3')}>{icon}</span>
      {children}
    </button>
  )
}

function SectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-6 items-center gap-2 px-2">
      <span className="text-micro font-medium text-ink-4">{children}</span>
      {action && <div className="ml-auto">{action}</div>}
    </div>
  )
}

export function Sidebar() {
  const view = useStore((s) => s.view)
  const setView = useStore((s) => s.setView)
  const folders = useStore((s) => s.folders)
  const activeFolder = useStore((s) => s.activeFolder)
  const setActiveFolder = useStore((s) => s.setActiveFolder)
  const createFolder = useStore((s) => s.createFolder)
  const renameFolder = useStore((s) => s.renameFolder)
  const deleteFolder = useStore((s) => s.deleteFolder)
  const history = useStore((s) => s.history)
  const clearHistory = useStore((s) => s.clearHistory)
  const searchFromHistory = useStore((s) => s.searchFromHistory)
  const platforms = useStore((s) => s.platforms)
  const scope = useStore((s) => s.scope)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [historyOpen, setHistoryOpen] = useState(true)
  const [renamingId, setRenamingId] = useState<number | null>(null)
  const [renameDraft, setRenameDraft] = useState('')

  const activeCount = platforms.filter((p) => {
    if (!p.enabled) return false
    if (scope === 'domestic') return p.scope !== 'overseas'
    if (scope === 'overseas') return p.scope !== 'domestic'
    return true
  }).length

  return (
    <aside className="flex w-[212px] shrink-0 flex-col border-r border-line-soft bg-shell">
      <nav className="flex flex-col gap-0.5 px-2 pb-1 pt-3">
        <NavItem active={view === 'search'} onClick={() => setView('search')} icon={<Search size={14} strokeWidth={1.75} />}>
          配乐搜索
        </NavItem>
        <NavItem
          active={view === 'favorites'}
          onClick={() => { setActiveFolder(null); setView('favorites') }}
          icon={<FolderClosed size={14} strokeWidth={1.75} />}
        >
          我的收藏
        </NavItem>
      </nav>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 pt-3">
        <SectionLabel
          action={(
            <IconButton size="sm" onClick={() => setCreating(v => !v)} title="新建收藏夹" aria-label="新建收藏夹">
              {creating ? <X size={12} /> : <Plus size={12} />}
            </IconButton>
          )}
        >
          收藏夹
        </SectionLabel>

        {creating && (
          <form
            className="mb-1.5 flex items-center gap-1 px-1"
            onSubmit={(e) => {
              e.preventDefault()
              if (newName.trim()) {
                void createFolder(newName.trim())
                setNewName('')
                setCreating(false)
              }
            }}
          >
            <input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') setCreating(false) }}
              placeholder="新收藏夹名称"
              maxLength={40}
              className="focus-ring h-7 min-w-0 flex-1 rounded-sm border border-line bg-surface px-2 text-meta text-ink-1 outline-none placeholder:text-ink-4 focus:border-accent/45"
            />
            <IconButton type="submit" size="sm" tone="accent" title="创建" aria-label="创建收藏夹">
              <Check size={12} />
            </IconButton>
          </form>
        )}

        <div className="space-y-px">
          {folders.map((f) => (
            <div key={f.id} className="group/folder flex items-center gap-0.5">
              {renamingId === f.id ? (
                <form
                  className="flex min-w-0 flex-1 items-center px-1"
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (renameDraft.trim()) void renameFolder(f.id, renameDraft.trim())
                    setRenamingId(null)
                  }}
                >
                  <input
                    autoFocus
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={() => setRenamingId(null)}
                    onKeyDown={(e) => { if (e.key === 'Escape') setRenamingId(null) }}
                    maxLength={40}
                    className="focus-ring h-6 min-w-0 flex-1 rounded-sm border border-accent/40 bg-surface px-1.5 text-meta text-ink-1 outline-none"
                  />
                </form>
              ) : (
                <button
                  type="button"
                  title={f.name}
                  onClick={() => { setActiveFolder(f.id); setView('favorites') }}
                  className={cn(
                    'focus-ring flex h-7 min-w-0 flex-1 items-center gap-2 rounded-sm px-2 text-left text-meta transition-colors duration-150',
                    view === 'favorites' && activeFolder === f.id
                      ? 'bg-white/[0.05] text-ink-1'
                      : 'text-ink-2 hover:bg-white/[0.03] hover:text-ink-1',
                  )}
                >
                  <FolderClosed size={12} strokeWidth={1.75} className="shrink-0 text-ink-3" />
                  <span className="truncate">{f.name}</span>
                  <span className="ml-auto shrink-0 font-mono text-[11px] tabular text-ink-4">{f.count}</span>
                </button>
              )}

              {f.id !== 1 && renamingId !== f.id && (
                <div className="flex shrink-0 items-center opacity-0 transition-opacity duration-150 group-hover/folder:opacity-100 group-focus-within/folder:opacity-100">
                  <IconButton size="sm" onClick={() => { setRenameDraft(f.name); setRenamingId(f.id) }} title="重命名收藏夹" aria-label="重命名收藏夹">
                    <Pencil size={11} />
                  </IconButton>
                  <IconButton size="sm" tone="danger" onClick={() => void deleteFolder(f.id)} title="删除收藏夹" aria-label="删除收藏夹">
                    <Trash2 size={11} />
                  </IconButton>
                </div>
              )}
            </div>
          ))}
          {!folders.length && <p className="px-2 py-1 text-micro text-ink-4">暂无收藏夹</p>}
        </div>

        <div className="mt-6">
          <div className="flex h-6 items-center px-2">
            <button
              type="button"
              onClick={() => setHistoryOpen(v => !v)}
              aria-expanded={historyOpen}
              className="focus-ring flex flex-1 items-center gap-1.5 rounded-sm text-micro font-medium text-ink-4 transition-colors hover:text-ink-2"
            >
              搜索历史
              <ChevronDown size={11} className={cn('transition-transform duration-150', !historyOpen && '-rotate-90')} />
            </button>
            {history.length > 0 && (
              <button
                type="button"
                onClick={() => void clearHistory()}
                className="focus-ring rounded-sm px-1 text-micro text-ink-4 transition-colors hover:text-ink-2"
                title="清空搜索历史"
              >
                清空
              </button>
            )}
          </div>

          {historyOpen && (
            <div className="mt-0.5 space-y-px">
              {history.length === 0 && <p className="px-2 py-1 text-micro text-ink-4">暂无记录</p>}
              {history.slice(0, 12).map((h, i) => (
                <button
                  key={`${h.keyword}-${i}`}
                  type="button"
                  onClick={() => searchFromHistory(h.keyword)}
                  title={h.keyword}
                  className="focus-ring block h-7 w-full truncate rounded-sm px-2 text-left text-meta text-ink-3 transition-colors duration-150 hover:bg-white/[0.03] hover:text-ink-1"
                >
                  {h.keyword}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <NetworkCheck />
      <UpdateCheck />
      <DataTools />

      <div className="border-t border-line-soft px-3 py-2">
        <div className="flex items-center justify-between text-micro text-ink-4">
          <span>当前来源</span>
          <span className="font-mono tabular text-ink-3">{activeCount} 个平台</span>
        </div>
      </div>
    </aside>
  )
}

