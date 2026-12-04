import type { CSSProperties } from 'react'
import { AudioLines, Minus, Square, X } from 'lucide-react'
import { useStore } from '@/store/useStore'
import { cn, Spinner } from '@/components/ui'

const DRAG = { WebkitAppRegion: 'drag' } as CSSProperties
const NO_DRAG = { WebkitAppRegion: 'no-drag' } as CSSProperties

export function TitleBar() {
  const backendOk = useStore((s) => s.backendOk)
  const searching = useStore((s) => s.searching)

  return (
    <header
      className="flex h-10 shrink-0 select-none items-center border-b border-line-soft bg-shell pl-4"
      style={DRAG}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <AudioLines size={15} strokeWidth={2} className="shrink-0 text-bone/90" />
        <span className="whitespace-nowrap font-display text-ui font-semibold text-ink-1">
          BGM Finder
        </span>
        <span className="hidden h-3.5 w-px shrink-0 bg-line sm:block" />
        <span className="hidden whitespace-nowrap text-micro text-ink-4 sm:inline">影视配乐检索</span>
      </div>

      <div className="ml-5 flex shrink-0 items-center gap-2 text-micro text-ink-3">
        <span className={cn('h-[5px] w-[5px] rounded-full', backendOk ? 'bg-success/90' : 'bg-warning/90')} />
        <span className="whitespace-nowrap">{backendOk ? '服务正常' : '服务连接中'}</span>
        {searching && (
          <>
            <span className="h-3 w-px bg-line" />
            <Spinner size={10} className="text-accent" />
            <span className="whitespace-nowrap text-ink-3">正在聚合</span>
          </>
        )}
      </div>

      <div className="ml-auto flex h-full items-stretch" style={NO_DRAG}>
        <button
          className="flex w-[34px] items-center justify-center text-ink-3 transition-colors duration-100 hover:bg-white/[0.06] hover:text-ink-1"
          onClick={() => window.electronAPI?.minimize()}
          aria-label="最小化"
        >
          <Minus size={13} />
        </button>
        <button
          className="flex w-[34px] items-center justify-center text-ink-3 transition-colors duration-100 hover:bg-white/[0.06] hover:text-ink-1"
          onClick={() => window.electronAPI?.maximize()}
          aria-label="最大化"
        >
          <Square size={10} />
        </button>
        <button
          className="flex w-[34px] items-center justify-center text-ink-3 transition-colors duration-100 hover:bg-[#c42b1c] hover:text-white"
          onClick={() => window.electronAPI?.close()}
          aria-label="关闭"
        >
          <X size={13} />
        </button>
      </div>
    </header>
  )
}
