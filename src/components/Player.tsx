import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity, ListMusic, Music2, Pause, Play, SkipBack, SkipForward, Volume2, VolumeX, X,
} from 'lucide-react'
import { audioEngine } from '@/lib/audioEngine'
import { platformLabel } from '@/lib/platforms'
import { formatClock } from '@/lib/format'
import { useStore } from '@/store/useStore'
import type { Track } from '@/types'
import { IconButton, Slider, cn } from '@/components/ui'
import { WaveformPanel } from '@/components/Waveform'

function QueuePanel({ onClose }: { onClose: () => void }) {
  const queue = useStore((s) => s.queue)
  const currentIndex = useStore((s) => s.currentIndex)
  const playTrack = useStore((s) => s.playTrack)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [onClose])

  return (
    <div className="absolute bottom-[calc(100%+10px)] right-0 z-50 flex max-h-[380px] w-[340px] animate-rise flex-col overflow-hidden rounded-lg border border-line bg-overlay shadow-pop">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-line-soft px-3">
        <span className="flex items-center gap-2 text-meta font-medium text-ink-2">
          播放队列
          <span className="font-mono text-[11px] tabular text-ink-4">{queue.length}</span>
        </span>
        <IconButton onClick={onClose} title="关闭队列" aria-label="关闭队列">
          <X size={12} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {queue.length === 0 && <p className="px-2 py-8 text-center text-meta text-ink-4">队列为空，点击结果中的播放按钮开始试听</p>}
        {queue.map((t, i) => {
          const current = i === currentIndex
          return (
            <button
              key={`${t.id}-${i}`}
              type="button"
              onClick={() => void playTrack(t, queue)}
              className={cn(
                'focus-ring flex h-8 w-full items-center gap-2.5 rounded-sm px-2 text-left text-meta transition-colors duration-100',
                current ? 'bg-accent/[0.08] text-accent' : 'text-ink-2 hover:bg-white/[0.04] hover:text-ink-1',
              )}
            >
              <span className={cn('w-4 shrink-0 text-center font-mono text-[11px] tabular', current ? 'text-accent' : 'text-ink-4')}>
                {current ? '♪' : i + 1}
              </span>
              <span className="min-w-0 flex-1 truncate">{t.title}</span>
              <span className="shrink-0 text-[11px] text-ink-4">{t.platformName || t.platform}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function Player() {
  const queue = useStore((s) => s.queue)
  const currentIndex = useStore((s) => s.currentIndex)
  const playing = useStore((s) => s.playing)
  const position = useStore((s) => s.position)
  const duration = useStore((s) => s.duration)
  const volume = useStore((s) => s.volume)
  const togglePlay = useStore((s) => s.togglePlay)
  const next = useStore((s) => s.next)
  const prev = useStore((s) => s.prev)
  const seek = useStore((s) => s.seek)
  const setVolume = useStore((s) => s.setVolume)
  const rate = useStore((s) => s.rate)
  const cycleRate = useStore((s) => s.cycleRate)
  const notifyEnded = useStore((s) => s.notifyEnded)
  const playTrack = useStore((s) => s.playTrack)
  const [queueOpen, setQueueOpen] = useState(false)
  const [waveOpen, setWaveOpen] = useState(false)
  const [coverFailed, setCoverFailed] = useState(false)

  useEffect(() => audioEngine.on('ended', () => notifyEnded()), [notifyEnded])

  const track: Track | undefined = currentIndex >= 0 ? queue[currentIndex] : undefined
  useEffect(() => setCoverFailed(false), [track?.cover])
  const effectiveDuration = duration || track?.duration || 0
  const progress = effectiveDuration > 0 ? Math.min(100, (position / effectiveDuration) * 100) : 0

  const handleSeek = (value: number) => {
    if (!track?.previewSupported) return
    seek((value / 100) * effectiveDuration)
  }

  // position 约 4Hz 更新会驱动本组件重渲染，队列过滤只需在队列变化时重算
  const playable = useMemo(() => queue.filter((t) => t.previewSupported), [queue])

  return (
    <div
      className="relative flex h-[72px] shrink-0 items-center gap-5 border-t border-line-soft bg-shell px-5"
      title="快捷键：空格/K 播放暂停 · ← J 快退 · → L 快进 · 1–4 标记当前曲目状态"
    >
      <div className="flex w-[240px] shrink-0 items-center gap-3">
        <div className="relative flex h-[42px] w-[42px] shrink-0 items-center justify-center overflow-hidden rounded-md bg-white/[0.035] text-ink-4 ring-1 ring-line-soft">
          {track?.cover && !coverFailed ? (
            <img src={track.cover} alt="" className="h-full w-full object-cover" onError={() => setCoverFailed(true)} />
          ) : (
            <Music2 size={16} strokeWidth={1.75} />
          )}
        </div>
        <div className="min-w-0">
          <p className={cn('truncate text-body font-medium leading-tight', track ? 'text-ink-1' : 'text-ink-3')}>
            {track?.title || '未在试听'}
          </p>
          <p className="mt-1.5 truncate text-meta text-ink-3">
            {track ? `${track.artist || '未知作者'} · ${platformLabel(track)}` : '从搜索结果中选择一首开始试听'}
          </p>
        </div>
      </div>

      <div className="flex min-w-0 flex-1 items-center justify-center gap-4">
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton size="md" onClick={() => void prev()} title="上一首" aria-label="上一首">
            <SkipBack size={15} strokeWidth={1.75} />
          </IconButton>
          <button
            type="button"
            onClick={() => void togglePlay()}
            className="focus-ring mx-0.5 flex h-9 w-9 items-center justify-center rounded-full bg-bone text-canvas transition-colors duration-150 hover:bg-bone-hover"
            title={playing ? '暂停' : '播放'}
            aria-label={playing ? '暂停' : '播放'}
          >
            {playing ? <Pause size={15} className="fill-current" /> : <Play size={15} className="ml-0.5 fill-current" />}
          </button>
          <IconButton size="md" onClick={() => void next()} title="下一首" aria-label="下一首">
            <SkipForward size={15} strokeWidth={1.75} />
          </IconButton>
          <button
            type="button"
            onClick={cycleRate}
            className="focus-ring ml-1.5 flex h-7 w-[42px] items-center justify-center rounded-sm border border-line-soft bg-white/[0.025] font-mono text-[11px] tabular text-ink-2 transition-colors hover:border-line-strong hover:text-ink-1"
            title="试听倍速（0.5× / 0.75× / 1× / 1.25× / 1.5×），不改变音频文件"
            aria-label={`试听倍速 ${rate} 倍`}
          >
            {rate}×
          </button>
        </div>

        <div className="flex min-w-0 max-w-[560px] flex-1 items-center gap-3">
          <span className="w-9 shrink-0 text-right font-mono text-[11px] tabular text-ink-3">{formatClock(position)}</span>
          <Slider
            ariaLabel="播放进度"
            value={progress}
            onChange={handleSeek}
            disabled={!track?.previewSupported || effectiveDuration === 0}
            className="min-w-0 flex-1"
          />
          <span className="w-9 shrink-0 font-mono text-[11px] tabular text-ink-4">{formatClock(effectiveDuration)}</span>
        </div>
      </div>

      <div className="flex w-[240px] shrink-0 items-center justify-end gap-1.5">
        <IconButton
          size="md"
          onClick={() => setVolume(volume > 0 ? 0 : 0.8)}
          title={volume === 0 ? '取消静音' : '静音'}
          aria-label={volume === 0 ? '取消静音' : '静音'}
        >
          {volume === 0 ? <VolumeX size={15} strokeWidth={1.75} /> : <Volume2 size={15} strokeWidth={1.75} />}
        </IconButton>
        <Slider
          ariaLabel="音量"
          value={Math.round(volume * 100)}
          onChange={(v) => setVolume(v / 100)}
          className="w-[64px]"
        />
        <div className="relative ml-1">
          <IconButton
            size="md"
            onClick={() => { setWaveOpen(v => !v); if (!waveOpen) setQueueOpen(false) }}
            tone={waveOpen ? 'accent' : 'quiet'}
            title="波形与段落"
            aria-label="波形与段落"
          >
            <Activity size={15} strokeWidth={1.75} />
          </IconButton>
        </div>
        <div className="relative ml-1">
          <IconButton
            size="md"
            onClick={() => { setQueueOpen(v => !v); if (!queueOpen) setWaveOpen(false) }}
            tone={queueOpen ? 'accent' : 'quiet'}
            title="播放队列"
            aria-label="播放队列"
          >
            <ListMusic size={15} strokeWidth={1.75} />
          </IconButton>
          {queue.length > 0 && (
            <span className="pointer-events-none absolute -right-0.5 -top-0.5 flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-white/[0.09] px-1 font-mono text-[9px] leading-none text-ink-2">
              {queue.length}
            </span>
          )}
          {queueOpen && <QueuePanel onClose={() => setQueueOpen(false)} />}
        </div>
      </div>

      {waveOpen && <WaveformPanel onClose={() => setWaveOpen(false)} />}

      {track && !track.previewSupported && (
        <button
          type="button"
          onClick={() => { if (playable.length) void playTrack(playable[0], playable) }}
          className="absolute -top-9 left-1/2 flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-md border border-warning/25 bg-overlay px-2.5 text-micro text-warning shadow-toast transition-colors hover:border-warning/40"
        >
          该来源无公开试听地址 · 点击跳到可试听曲目
        </button>
      )}
    </div>
  )
}
