import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Activity, Check, Clock3, Copy, ExternalLink, FolderClosed, Heart, Music2,
  Play, Save, ShieldCheck, Wand2, X,
} from 'lucide-react'
import { openExternal } from '@/lib/openExternal'
import { useStore } from '@/store/useStore'
import { FAVORITE_STATUS_META, FAVORITE_STATUS_ORDER } from '@/lib/favoriteStatus'
import { platformColor, platformLabel } from '@/lib/platforms'
import { formatDuration } from '@/lib/format'
import { cueGuidance } from '@/lib/scoreGuidance'
import { buildSimilarSuggestions } from '@/lib/queryBuilder'
import { Badge, Button, IconButton, Section, cn } from '@/components/ui'
import { Waveform } from '@/components/Waveform'
import type { FavoriteStatus, Track } from '@/types'

function fmtDate(ts?: number): string {
  if (!ts) return '—'
  return new Date(ts * 1000).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function licenseInfo(track: Track): { title: string; body: string; url: string | null; tone: 'open' | 'preview' | 'unknown' } {
  const extra = track.extra || {}
  const license = str(extra.license).toLowerCase()
  const url = str(extra.licenseUrl)
  if (license) {
    const labels: Record<string, string> = {
      cc0: 'CC0 1.0 · 公共领域',
      by: 'CC BY 4.0 · 署名',
      'by-sa': 'CC BY-SA 4.0 · 署名-相同方式共享',
      'by-nd': 'CC BY-ND 4.0 · 署名-禁止演绎',
      'by-nc': 'CC BY-NC 4.0 · 署名-非商业',
    }
    return {
      title: labels[license] || license.toUpperCase(),
      body: '可商用时仍需遵守该许可的署名、共享等条款；请以原页面许可说明为准。',
      url: url || null,
      tone: 'open',
    }
  }
  const previewNote = str(extra.previewNote)
  const isPreview = track.previewSupported || !!track.previewUrl
  if (isPreview) {
    return {
      title: '官方试听片段 · 需另行授权',
      body: previewNote || '应用只提供平台公开试听，下载、商用或二次分发需前往原平台购买 / 取得授权。',
      url: null,
      tone: 'preview',
    }
  }
  return {
    title: '来源页面 · 版权归原作者',
    body: '暂无可直接试听的授权信息；使用前请到原平台确认许可与商用条款。',
    url: null,
    tone: 'unknown',
  }
}

function MetaRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex gap-3 py-[5px]">
      <span className="w-[62px] shrink-0 text-micro text-ink-4">{label}</span>
      <span className="min-w-0 flex-1 break-words text-meta leading-relaxed text-ink-2">{value}</span>
    </div>
  )
}

function extraRows(track: Track): Array<{ label: string; value: string }> {
  const extra = track.extra || {}
  const rows: Array<{ label: string; value: string }> = []
  const add = (label: string, key: string, formatter?: (v: unknown) => string) => {
    const v = extra[key]
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) return
    rows.push({ label, value: formatter ? formatter(v) : Array.isArray(v) ? v.join('、') : String(v) })
  }
  add('专辑', 'album')
  add('风格', 'genre')
  add('子风格', 'subGenre')
  add('分类', 'genres')
  add('情绪', 'moods')
  add('乐器', 'instrumentations')
  add('标签', 'tags')
  add('格式', 'filetype')
  add('来源', 'source')
  add('免费下载', 'freeDownload', (v) => (v ? '是' : '否'))
  add('价格', 'price', (v) => (v === 0 ? '免费' : String(v)))
  return rows.slice(0, 7)
}

export function TrackDetailDrawer() {
  const track = useStore((s) => s.detailTrack)
  const favoriteTrack = useStore((s) => {
    const current = s.detailTrack
    return current ? s.favorites.find((t) => t.id === current.id) : undefined
  })
  const closeDetail = useStore((s) => s.closeDetail)
  const searchWithQuery = useStore((s) => s.searchWithQuery)
  const playTrack = useStore((s) => s.playTrack)
  const toggleFavorite = useStore((s) => s.toggleFavorite)
  const updateFavoriteMeta = useStore((s) => s.updateFavoriteMeta)
  const favoriteIds = useStore((s) => s.favoriteIds)
  const folders = useStore((s) => s.folders)
  const activeFolder = useStore((s) => s.activeFolder)
  const [coverFailed, setCoverFailed] = useState(false)
  const [note, setNote] = useState('')
  const [copied, setCopied] = useState(false)
  const [savingNote, setSavingNote] = useState(false)
  const copiedTimerRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
  }, [])

  const effectiveNote = favoriteTrack?.favoriteNote ?? track?.favoriteNote ?? ''
  const isFav = !!track && (favoriteIds.has(track.id) || !!track.favoriteStatus || !!favoriteTrack)
  const license = useMemo(() => (track ? licenseInfo(track) : null), [track])
  const rows = useMemo(() => (track ? extraRows(track) : []), [track])
  const guidance = useMemo(() => (track ? cueGuidance(track) : null), [track])
  const similar = useMemo(() => (track ? buildSimilarSuggestions(track) : []), [track])
  const folderName = folders.find((f) => f.id === activeFolder)?.name || '我的收藏'

  useEffect(() => {
    setCoverFailed(false)
    setNote(effectiveNote)
    setCopied(false)
  }, [track?.id, effectiveNote])

  if (!track || !license) return null

  const status: FavoriteStatus = favoriteTrack?.favoriteStatus || track.favoriteStatus || 'candidate'
  const statusMeta = FAVORITE_STATUS_META[status]
  const favoritedAt = favoriteTrack?.favoritedAt ?? track.favoritedAt

  const copyInfo = async () => {
    const lines = [
      track.title,
      `作者：${track.artist || '未知作者'}`,
      `平台：${track.platformName || track.platform}`,
      `BPM：${track.bpm != null ? Math.round(track.bpm) : '未标注'}`,
      `调性：${track.key || '未标注'}`,
      `时长：${formatDuration(track.duration, '未标注')}`,
      `授权：${license.title}`,
      guidance ? `配乐适配：${guidance.summary}` : '',
      isFav ? `项目状态：${statusMeta.label}` : '',
      isFav && effectiveNote ? `备注：${effectiveNote}` : '',
      `来源：${track.sourceUrl}`,
    ].filter(Boolean)
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      setCopied(true)
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null
        setCopied(false)
      }, 1800)
    } catch {
      useStore.setState({ error: '复制失败，请检查系统剪贴板权限' })
    }
  }

  const saveNote = async () => {
    if (!isFav) return
    setSavingNote(true)
    await updateFavoriteMeta(track.id, { note })
    setSavingNote(false)
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex animate-fade justify-end bg-black/40"
      onMouseDown={(e) => { if (e.target === e.currentTarget) closeDetail() }}
    >
      <aside className="flex h-full w-[404px] flex-col border-l border-line bg-surface shadow-drawer animate-drawer">
        <header className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line-soft px-5">
          <span className="text-meta font-medium text-ink-1">曲目详情</span>
          <span className="text-[11px] text-ink-4">授权 · 元数据 · 项目备注</span>
          <IconButton className="ml-auto" onClick={closeDetail} title="关闭详情" aria-label="关闭详情">
            <X size={14} />
          </IconButton>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
          <div className="flex gap-4">
            <div className="flex h-[88px] w-[88px] shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white/[0.035] text-ink-4 ring-1 ring-line-soft">
              {track.cover && !coverFailed ? (
                <img src={track.cover} alt="" className="h-full w-full object-cover" onError={() => setCoverFailed(true)} />
              ) : (
                <Music2 size={24} strokeWidth={1.5} />
              )}
            </div>
            <div className="min-w-0 flex-1 py-0.5">
              <h2 className="text-[17px] font-medium leading-[24px] text-ink-1 [text-wrap:pretty]">{track.title}</h2>
              <p className="mt-1.5 truncate text-meta text-ink-3">{track.artist || '未知作者'}</p>
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <span className="flex items-center gap-1.5 text-[11px] text-ink-3">
                  <span
                    aria-hidden="true"
                    className="h-1 w-1 shrink-0 rounded-full"
                    style={{ backgroundColor: platformColor(track) }}
                  />
                  {platformLabel(track)}
                </span>
                {isFav && <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>}
              </div>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-3 divide-x divide-line-soft border-y border-line-soft py-3">
            {[
              { label: 'BPM', value: track.bpm != null ? String(Math.round(track.bpm)) : '—' },
              { label: '调性', value: track.key || '—' },
              { label: '时长', value: formatDuration(track.duration, '未标注') },
            ].map((m, i) => (
              <div key={m.label} className={cn('min-w-0', i === 0 ? 'pr-4' : 'px-4')}>
                <p className="text-micro text-ink-4">{m.label}</p>
                <p className="mt-1.5 truncate font-mono text-ui tabular text-ink-1">{m.value}</p>
              </div>
            ))}
          </div>

          {guidance && (
            <Section icon={<Wand2 size={13} strokeWidth={1.75} />} title="配乐适配" meta="按元数据自动建议" className="mt-5">
              <div className="flex flex-wrap gap-1">
                {guidance.chips.map((chip) => (
                  <Badge key={chip} tone="neutral">{chip}</Badge>
                ))}
              </div>
              <p className="mt-2.5 text-meta leading-relaxed text-ink-3">{guidance.summary}</p>
            </Section>
          )}

          <Section
            icon={<Activity size={13} strokeWidth={1.75} />}
            title="波形与段落"
            meta={track.bpm != null ? `${Math.round(track.bpm)} BPM 网格` : '无 BPM 网格'}
            className="mt-5"
          >
            <Waveform track={track} height={66} />
          </Section>

          {similar.length > 0 && (
            <Section icon={<Wand2 size={13} strokeWidth={1.75} />} title="找相似曲目" meta="按标题 / 标签 / BPM 生成" className="mt-5">
              <div className="space-y-1">
                {similar.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => { searchWithQuery(s.zh); closeDetail() }}
                    title={s.hint}
                    className="focus-ring flex w-full items-center gap-2 rounded-sm px-1.5 py-1 text-left transition-colors hover:bg-white/[0.04]"
                  >
                    <span className="shrink-0 rounded-sm border border-line-soft px-1.5 py-0.5 text-[11px] text-ink-3">{s.label}</span>
                    <span className="min-w-0 flex-1 truncate text-meta text-ink-2">{s.zh}</span>
                    <span className="shrink-0 text-[11px] text-ink-4">搜索 →</span>
                  </button>
                ))}
              </div>
              <p className="mt-2 text-micro leading-relaxed text-ink-4">候选词在本地生成，点击即切到配乐搜索。</p>
            </Section>
          )}

          <Section
            icon={<ShieldCheck size={13} strokeWidth={1.75} className={license.tone === 'open' ? 'text-success' : license.tone === 'preview' ? 'text-warning' : undefined} />}
            title="授权"
            meta={license.url ? <button type="button" onClick={() => openExternal(license.url!)} className="text-[11px] text-accent hover:underline">查看许可</button> : undefined}
            className="mt-5"
          >
            <p className="text-meta font-medium text-ink-1">{license.title}</p>
            <p className="mt-1.5 text-meta leading-relaxed text-ink-3">{license.body}</p>
            {str(track.extra?.attribution) && (
              <p className="mt-2.5 border-t border-line-soft pt-2.5 text-meta leading-relaxed text-ink-4">
                署名：{str(track.extra?.attribution)}
              </p>
            )}
          </Section>

          <Section title="元数据" className="mt-5">
            <MetaRow label="BPM / 调性" value={`${track.bpm != null ? Math.round(track.bpm) + ' BPM' : '未标注'} · ${track.key || '未标注'}`} />
            {rows.map((r) => <MetaRow key={`${r.label}-${r.value}`} label={r.label} value={r.value} />)}
            <MetaRow
              label="来源页面"
              value={(
                <button type="button" onClick={() => openExternal(track.sourceUrl)} className="inline-flex items-center gap-1 text-accent hover:underline">
                  打开原平台 <ExternalLink size={10} />
                </button>
              )}
            />
          </Section>

          {isFav ? (
            <Section
              icon={<FolderClosed size={13} strokeWidth={1.75} />}
              title="项目推进"
              meta={<span className="flex items-center gap-1"><Clock3 size={10} /> {fmtDate(favoritedAt)}</span>}
              className="mt-5"
            >
              <div className="grid grid-cols-4 gap-1">
                {FAVORITE_STATUS_ORDER.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => void updateFavoriteMeta(track.id, { status: s })}
                    className={cn(
                      'focus-ring h-7 rounded-sm text-meta transition-colors duration-150',
                      status === s ? FAVORITE_STATUS_META[s].chip : 'bg-white/[0.03] text-ink-3 hover:bg-white/[0.05] hover:text-ink-1',
                    )}
                  >
                    {FAVORITE_STATUS_META[s].label}
                  </button>
                ))}
              </div>

              <div className="mt-3">
                <textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={3}
                  maxLength={2000}
                  placeholder="给这首曲子记一句：适合哪一版剪辑、为什么选它…"
                  className="focus-ring w-full resize-none rounded-md border border-line bg-surface px-2.5 py-2 text-meta leading-relaxed text-ink-1 outline-none transition-colors placeholder:text-ink-4 hover:border-line-strong focus:border-accent/45 focus:ring-1 focus:ring-accent/20"
                />
                <div className="mt-2 flex items-center justify-between">
                  <span className="text-[11px] text-ink-4">{note.length}/2000 · 仅保存在本地</span>
                  <Button
                    size="xs"
                    onClick={() => void saveNote()}
                    disabled={savingNote || note === effectiveNote}
                    icon={savingNote ? <span className="h-2.5 w-2.5 animate-spin rounded-full border border-current border-t-transparent" /> : <Save size={10} />}
                  >
                    保存备注
                  </Button>
                </div>
              </div>
            </Section>
          ) : (
            <Section title="项目推进" className="mt-5">
              <p className="max-w-[300px] text-meta leading-relaxed text-ink-3">
                收藏后可以为它标记「候选 / 已选 / 已用 / 弃用」，并记录选曲备注，形成自己的项目选曲单。
              </p>
            </Section>
          )}
        </div>

        <footer className="shrink-0 border-t border-line-soft bg-shell px-5 py-4">
          <div className="flex gap-2">
            <Button
              variant="primary"
              size="lg"
              className="flex-1"
              onClick={() => void playTrack(track, useStore.getState().favorites.some((t) => t.id === track.id) ? useStore.getState().favorites : undefined)}
              disabled={!track.previewSupported || !track.previewUrl}
              icon={<Play size={13} className="fill-current" />}
            >
              播放试听
            </Button>
            <Button
              size="lg"
              className={cn('flex-1', isFav && 'border-[#e2778a]/30 text-[#e2778a] hover:border-[#e2778a]/45 hover:bg-[#e2778a]/[0.08] hover:text-[#e2778a]')}
              onClick={() => void toggleFavorite(track)}
              title={isFav ? '取消收藏' : `收藏到「${folderName}」`}
              icon={<Heart size={12} className={isFav ? 'fill-current' : ''} />}
            >
              {isFav ? '取消收藏' : '收藏'}
            </Button>
          </div>
          <div className="mt-1 flex justify-between">
            <button
              type="button"
              onClick={() => openExternal(track.sourceUrl)}
              className="focus-ring flex h-7 items-center gap-1.5 rounded-sm px-2 text-[11px] text-ink-4 transition-colors hover:bg-white/[0.04] hover:text-ink-2"
            >
              <ExternalLink size={11} /> 打开原平台
            </button>
            <button
              type="button"
              onClick={() => void copyInfo()}
              className="focus-ring flex h-7 items-center gap-1.5 rounded-sm px-2 text-[11px] text-ink-4 transition-colors hover:bg-white/[0.04] hover:text-ink-2"
            >
              {copied ? <Check size={11} className="text-success" /> : <Copy size={11} />}
              {copied ? '已复制' : '复制曲目信息'}
            </button>
          </div>
        </footer>
      </aside>
    </div>
  )
}
