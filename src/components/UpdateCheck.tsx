import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, ChevronDown, Download, RefreshCw } from 'lucide-react'
import type { UpdateInfo } from '@/types'
import { Spinner, cn } from '@/components/ui'

/** 侧边栏「检查更新」折叠面板：查 GitHub Releases，提示新版本并打开下载页。 */
export function UpdateCheck() {
  const [open, setOpen] = useState(false)
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  const [loading, setLoading] = useState(false)
  // 启动时静默检查一次得到的「有新版本」标记，用于折叠态的小圆点提示
  const [available, setAvailable] = useState(false)
  const runningRef = useRef(false)
  // 可见检查只自动发起一次；失败也置位，避免 effect 在 loading 归零后反复重试
  const visibleAttemptedRef = useRef(false)

  const run = async (silent = false) => {
    if (runningRef.current) return
    runningRef.current = true
    if (!silent) visibleAttemptedRef.current = true
    if (!silent) setLoading(true)
    try {
      const res = await window.electronAPI?.checkUpdate?.()
      if (!res) {
        if (!silent) setInfo({ status: 'error', currentVersion: '', reason: '当前环境不支持检查更新（需在桌面版中使用）' })
        return
      }
      setInfo(res)
      if (res.status === 'available') setAvailable(true)
      if (res.status === 'up-to-date') setAvailable(false)
    } catch (e) {
      if (!silent) setInfo({ status: 'error', currentVersion: '', reason: String(e) })
    } finally {
      runningRef.current = false
      if (!silent) setLoading(false)
    }
  }

  // 启动时静默检查一次；失败则完全静默（不打扰用户，手动检查时会给提示）
  useEffect(() => {
    if (!window.electronAPI?.checkUpdate) return
    void run(true)
  }, [])

  // 首次展开时补一次可见检查；visibleAttemptedRef 保证只自动发起一次（失败也不重试）
  useEffect(() => {
    if (open && !loading && !visibleAttemptedRef.current) void run(false)
  }, [open, loading])

  const openDownload = () => {
    if (info?.url) window.electronAPI?.openExternal(info.url)
  }

  return (
    <div className="border-t border-line-soft px-3 py-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="focus-ring flex h-6 w-full items-center gap-2 rounded-sm text-micro text-ink-4 transition-colors hover:text-ink-2"
      >
        <Download size={12} strokeWidth={1.75} className="shrink-0" />
        检查更新
        {available && <span className="h-[5px] w-[5px] shrink-0 rounded-full bg-accent" title="发现新版本" />}
        <ChevronDown size={11} className={cn('ml-auto shrink-0 transition-transform duration-150', !open && '-rotate-90')} />
      </button>

      {open && (
        <div className="mt-1.5 space-y-1 pb-1">
          {loading && (
            <div className="flex items-center gap-1.5 px-0.5 py-1 text-micro text-ink-4">
              <Spinner size={10} className="text-accent" /> 正在检查最新版本…
            </div>
          )}

          {!loading && info?.status === 'unconfigured' && (
            <div className="px-0.5 text-micro leading-relaxed text-ink-4">
              未配置更新源。在 <span className="font-mono text-ink-3">package.json</span> 的 <span className="font-mono text-ink-3">updateRepo</span> 填入 <span className="font-mono text-ink-3">owner/repo</span> 即可启用。
            </div>
          )}

          {!loading && info?.status === 'error' && (
            <div className="px-0.5 text-micro leading-relaxed text-ink-4" title={info.reason}>
              检查失败：{info.reason || '网络不可用'}
            </div>
          )}

          {!loading && info?.status === 'up-to-date' && (
            <div className="px-0.5 text-micro text-ink-3">
              当前已是最新版本 <span className="font-mono tabular text-ink-2">v{info.currentVersion}</span>
            </div>
          )}

          {!loading && info?.status === 'no-releases' && (
            <div className="space-y-1 px-0.5 text-micro leading-relaxed text-ink-4">
              <div>仓库暂无发布版本，当前版本 <span className="font-mono tabular text-ink-3">v{info.currentVersion}</span></div>
              {!!info.url && (
                <button
                  type="button"
                  onClick={() => window.electronAPI?.openExternal(info.url!)}
                  className="focus-ring inline-flex items-center gap-1 text-ink-3 underline decoration-line-strong underline-offset-2 hover:text-ink-1"
                >
                  前往 Releases 页 <ArrowUpRight size={10} />
                </button>
              )}
            </div>
          )}

          {!loading && info?.status === 'available' && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 px-0.5 text-micro">
                <span className="text-ink-3">发现新版本</span>
                <span className="font-mono tabular text-ink-4">{info.currentVersion}</span>
                <ArrowUpRight size={10} className="text-accent" />
                <span className="font-mono tabular text-accent">{info.latestVersion}</span>
              </div>
              {!!info.notes && (
                <pre className="max-h-24 overflow-y-auto whitespace-pre-wrap rounded-sm border border-line-soft bg-surface/60 px-2 py-1.5 font-sans text-[11px] leading-relaxed text-ink-3">
                  {info.notes}
                </pre>
              )}
              <button
                type="button"
                onClick={openDownload}
                className="focus-ring flex h-6 w-full items-center justify-center gap-1 rounded-sm border border-accent/30 bg-accent/[0.08] text-[11px] text-accent transition-colors hover:bg-accent/[0.15]"
              >
                <Download size={10} /> 前往下载页
              </button>
            </div>
          )}

          <button
            type="button"
            disabled={loading}
            onClick={() => void run(false)}
            className="focus-ring mt-1 flex h-6 w-full items-center justify-center gap-1 rounded-sm text-[11px] text-ink-4 transition-colors hover:bg-white/[0.04] hover:text-ink-2 disabled:opacity-40"
          >
            <RefreshCw size={10} className={loading ? 'animate-spin' : ''} /> 重新检查
          </button>
        </div>
      )}
    </div>
  )
}
