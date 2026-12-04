import { useEffect, useMemo, useRef, useState } from 'react'
import { Activity, Music2, X } from 'lucide-react'
import { api } from '@/lib/api'
import { formatClock } from '@/lib/format'
import { beatPositions, inferSections, sectionAt } from '@/lib/sections'
import { useStore } from '@/store/useStore'
import { IconButton, Spinner, cn } from '@/components/ui'
import type { Track } from '@/types'

const ACCENT = '#9db1e8'
const MUTED = '#484b55'

/** 精确波形就绪前的即时预览：按曲目 ID 稳定生成，带首尾包络，避免空白等待。 */
function placeholderPeaks(track: Track): number[] {
  let seed = 2166136261
  for (const ch of track.id || track.title || '') {
    seed ^= ch.charCodeAt(0)
    seed = Math.imul(seed, 16777619) >>> 0
  }
  const peaks: number[] = []
  for (let i = 0; i < 240; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const noise = (seed >>> 16) / 65535
    const t = i / 239
    const envelope = Math.max(0.12, Math.min(1, t / 0.12, (1 - t) / 0.14))
    peaks.push(Math.max(0.04, (0.18 + noise * 0.62) * envelope))
  }
  return peaks
}

export interface WaveformProps {
  track: Track
  height?: number
  compact?: boolean
  className?: string
}

export function Waveform({ track, height = 62, compact = false, className }: WaveformProps) {
  const [peaks, setPeaks] = useState<number[]>(() => placeholderPeaks(track))
  const [precise, setPrecise] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const draggingRef = useRef(false)
  const [width, setWidth] = useState(0)
  // 波形可能展示的是详情抽屉里的任意曲目，而 seek 只作用于正在试听的曲目。
  // 非当前曲目时禁用定位，避免点击详情页波形把「当前播放曲」跳到错误位置。
  const isActive = useStore((s) => s.queue[s.currentIndex]?.id === track.id)
  const position = useStore((s) => (s.queue[s.currentIndex]?.id === track.id ? s.position : null))
  const duration = useStore((s) => (s.queue[s.currentIndex]?.id === track.id ? s.duration : 0))
  const playing = useStore((s) => s.playing)

  useEffect(() => {
    let cancelled = false
    setPeaks(placeholderPeaks(track))
    setPrecise(false)
    setError('')
    setLoading(true)
    if (!track.previewUrl) {
      setLoading(false)
      setError('该来源没有可解码的音频')
      return
    }
    void api.waveform({ trackId: track.id, url: track.previewUrl })
      .then((res) => {
        if (cancelled) return
        if (res.status === 'ok' && Array.isArray(res.peaks)) {
          setPeaks(res.peaks)
          setPrecise(true)
        } else setError(res.reason || '精确波形暂不可用')
      })
      .catch((e) => { if (!cancelled) setError(`精确波形暂不可用：${String(e)}`) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [track.id, track.previewUrl])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const next = Math.floor(entries[0]?.contentRect.width || 0)
      setWidth((prev) => (prev === next ? prev : next))
    })
    ro.observe(el)
    setWidth(Math.floor(el.getBoundingClientRect().width))
    return () => ro.disconnect()
  }, [])

  const total = duration || track.duration || 0
  const sections = useMemo(() => inferSections(track.duration, track.bpm), [track.duration, track.bpm])
  const beats = useMemo(() => beatPositions(track.duration, track.bpm, width), [track.duration, track.bpm, width])
  const current = useMemo(
    () => (position == null ? null : sectionAt(position, sections)),
    [position, sections],
  )
  const progress = total > 0 && position != null ? Math.min(1, position / total) : 0

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || width <= 0) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.floor(width * dpr)
    canvas.height = Math.floor(height * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    sections.forEach((section, i) => {
      const x = (section.start / (track.duration || 1)) * width
      const w = ((section.end - section.start) / (track.duration || 1)) * width
      ctx.fillStyle = i % 2 ? 'rgba(157,177,232,0.035)' : 'rgba(255,255,255,0.018)'
      ctx.fillRect(x, 0, w, height)
    })

    ctx.fillStyle = 'rgba(255,255,255,0.075)'
    for (const hit of beats) ctx.fillRect(Math.floor(hit * width), 0, 1, height)

    if (peaks?.length) {
      const usable = height - 8
      const bar = width / peaks.length
      for (let i = 0; i < peaks.length; i++) {
        const h = Math.max(1, peaks[i] * usable)
        const played = i / peaks.length <= progress
        ctx.fillStyle = precise
          ? (played ? ACCENT : MUTED)
          : (played ? 'rgba(157,177,232,0.5)' : 'rgba(72,75,85,0.55)')
        ctx.fillRect(i * bar, (height - h) / 2, Math.max(1, bar - 0.6), h)
      }
    }

    if (progress > 0) {
      ctx.fillStyle = 'rgba(235,231,220,0.85)'
      ctx.fillRect(Math.floor(progress * width), 0, 1, height)
    }
  }, [peaks, precise, width, height, progress, sections, beats, track.duration])

  const seekTo = (clientX: number, target: HTMLDivElement) => {
    if (!isActive || !peaks?.length || !total) return
    const rect = target.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    useStore.getState().seek(ratio * total)
  }

  return (
    <div className={cn('min-w-0', className)}>
      <div
        ref={wrapRef}
        role="slider"
        tabIndex={peaks?.length ? 0 : -1}
        aria-label="波形试听进度"
        aria-valuemin={0}
        aria-valuemax={Math.round(total)}
        aria-valuenow={Math.round(position || 0)}
        title={!isActive ? '当前未试听此曲目，定位不可用'
          : peaks?.length ? '点击或拖动定位试听位置' : '波形不可用'}
        onPointerDown={(e) => {
          if (!isActive || !peaks?.length) return
          draggingRef.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          seekTo(e.clientX, e.currentTarget)
        }}
        onPointerMove={(e) => { if (isActive && draggingRef.current) seekTo(e.clientX, e.currentTarget) }}
        onPointerUp={(e) => {
          draggingRef.current = false
          if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
        }}
        onKeyDown={(e) => {
          if (!isActive) return
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            const s = useStore.getState()
            s.seek(Math.max(0, s.position + (e.key === 'ArrowRight' ? 5 : -5)))
          }
        }}
        className={cn(
          'focus-ring relative w-full overflow-hidden rounded-md border border-line-soft bg-surface',
          isActive && peaks?.length ? 'cursor-pointer' : 'cursor-default',
        )}
        style={{ height }}
      >
        <canvas ref={canvasRef} className="block h-full w-full" />
        {loading && (
          <span className="pointer-events-none absolute bottom-0.5 right-1.5 flex items-center gap-1 rounded-sm bg-canvas/85 px-1 py-0.5 text-[10px] text-ink-4">
            <Spinner size={9} /> 计算精确波形…
          </span>
        )}
        {!!error && !loading && (
          <span
            className="pointer-events-none absolute bottom-0.5 right-1.5 max-w-[80%] truncate rounded-sm bg-canvas/85 px-1 py-0.5 text-[10px] text-ink-4"
            title={error}
          >
            预览波形 · {error}
          </span>
        )}
      </div>
      {!compact && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {sections.map((section) => (
            <span
              key={section.id}
              className={cn(
                'rounded-sm border px-1.5 py-0.5 font-mono text-[10px] tabular',
                current?.id === section.id
                  ? 'border-accent/35 bg-accent/[0.09] text-accent'
                  : 'border-line-soft bg-white/[0.02] text-ink-4',
              )}
              title={`${section.label} ${formatClock(section.start)} – ${formatClock(section.end)}`}
            >
              {section.label} {formatClock(section.start)}–{formatClock(section.end)}
            </span>
          ))}
          {!!track.bpm && (
            <span className="ml-auto font-mono text-[10px] tabular text-ink-4">网格 {Math.round(track.bpm)} BPM</span>
          )}
        </div>
      )}
      {!compact && !!playing && current && (
        <p className="mt-1.5 text-micro text-ink-4">当前位置：{current.label}</p>
      )}
    </div>
  )
}

/** 播放器上方的波形浮层：试听时可直接对照段落定位。 */
export function WaveformPanel({ onClose }: { onClose: () => void }) {
  const track = useStore((s) => (s.currentIndex >= 0 ? s.queue[s.currentIndex] : undefined))
  const openDetail = useStore((s) => s.openDetail)

  return (
    <div className="absolute bottom-[calc(100%+10px)] right-5 z-50 w-[600px] animate-rise rounded-lg border border-line bg-overlay p-4 shadow-pop">
      <div className="mb-3 flex items-center gap-2">
        <Activity size={13} strokeWidth={1.75} className="shrink-0 text-accent" />
        <span className="shrink-0 text-meta font-medium text-ink-1">波形 · 段落</span>
        <span className="min-w-0 flex-1 truncate text-meta text-ink-3">{track?.title || '未在试听'}</span>
        {track && (
          <button
            type="button"
            onClick={() => { openDetail(track); onClose() }}
            className="focus-ring shrink-0 rounded-sm px-1.5 py-0.5 text-[11px] text-ink-3 hover:bg-white/[0.05] hover:text-ink-1"
          >
            曲目详情
          </button>
        )}
        <IconButton size="sm" onClick={onClose} title="关闭波形" aria-label="关闭波形">
          <X size={12} />
        </IconButton>
      </div>
      {track ? (
        <Waveform track={track} height={84} />
      ) : (
        <div className="flex h-[84px] items-center justify-center gap-2 text-meta text-ink-4">
          <Music2 size={16} strokeWidth={1.5} /> 先选一首开始试听
        </div>
      )}
      <p className="mt-2 text-micro leading-relaxed text-ink-4">
        段落为按 BPM 与时长的通用推断，仅供参考；点击波形即可跳转试听位置。
      </p>
    </div>
  )
}
