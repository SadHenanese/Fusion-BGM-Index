import { useEffect, useRef, useState } from 'react'
import { Check, Clapperboard, Search, Wand2, X } from 'lucide-react'
import { useStore } from '@/store/useStore'
import { SCENE_PRESETS, type ScenePreset } from '@/lib/scenePresets'
import { buildQuerySuggestions, type QuerySuggestion } from '@/lib/queryBuilder'
import type { SearchProfile, SearchScope } from '@/types'
import { Button, IconButton, Kbd, Segmented, Spinner, cn } from '@/components/ui'

const SCOPE_OPTIONS: Array<{ value: SearchScope; label: string; title: string }> = [
  { value: 'domestic', label: '国内', title: '只搜索国内可直接访问的平台' },
  { value: 'overseas', label: '海外', title: '只搜索海外平台；逐站自动择优直连或代理，无需手动设置' },
  { value: 'all', label: '全部', title: '国内 + 海外平台；海外站点逐站择优，直连优先' },
]

const PROFILE_OPTIONS: Array<{ value: SearchProfile; label: string; title: string }> = [
  { value: 'score', label: '配乐优先', title: '强化电影感、氛围、管弦、悬念等配乐线索的排序，并优先按制作曲库方向检索' },
  { value: 'all', label: '全曲库', title: '不做额外配乐排序，适合查找歌曲、完整专辑或特定作品' },
]

/** Segmented 直接复用模块级选项，避免每次渲染都重新映射出数组。 */
const SCOPE_SEGMENTS = SCOPE_OPTIONS.map((o) => ({ value: o.value, label: o.label, title: o.title }))
const PROFILE_SEGMENTS = PROFILE_OPTIONS.map((o) => ({ value: o.value, label: o.label, title: o.title }))

function BilingualToggle({ checked, onChange }: { checked: boolean; onChange: () => void }) {
  return (
    <button
      type="button"
      onClick={onChange}
      aria-pressed={checked}
      title="中文关键词自动译成英文检索海外平台，英文关键词译成中文检索国内平台"
      className={cn(
        'focus-ring flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-meta transition-colors duration-150',
        checked ? 'bg-accent/[0.08] text-accent' : 'text-ink-3 hover:bg-white/[0.04] hover:text-ink-2',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-sm border transition-colors duration-150',
          checked ? 'border-accent/45 bg-accent/15 text-accent' : 'border-white/[0.12] text-transparent',
        )}
      >
        <Check size={9} strokeWidth={2.6} />
      </span>
      中英互搜
    </button>
  )
}

function ConnectionStatus() {
  const results = useStore((s) => s.connectionResults)
  const checking = useStore((s) => s.checkingConnections)
  const check = useStore((s) => s.checkConnections)

  if (checking) {
    return (
      <span className="flex items-center gap-1.5 text-micro text-ink-4">
        <Spinner size={9} /> 检测可达性
      </span>
    )
  }

  if (!results.length) {
    return (
      <button
        type="button"
        onClick={() => void check()}
        title="检测海外站点当前是否可达（直连或代理均可），不会修改系统代理或 VPN"
        className="focus-ring flex h-6 items-center gap-1.5 rounded-sm px-1.5 text-micro text-ink-4 transition-colors hover:bg-white/[0.04] hover:text-ink-2"
      >
        <span className="h-[4px] w-[4px] rounded-full bg-ink-4" />
        检测海外可达性
      </button>
    )
  }

  const ok = results.filter((r) => r.reachable).length
  return (
    <button
      type="button"
      onClick={() => void check()}
      title="各站点逐一自动择优直连或代理；此处仅显示可达结果，不修改系统代理或 VPN"
      className="focus-ring flex h-6 items-center gap-1.5 rounded-sm px-1.5 text-micro transition-colors hover:bg-white/[0.04]"
    >
      <span className={cn('h-[4px] w-[4px] rounded-full', ok ? 'bg-success/80' : 'bg-warning/80')} />
      <span className={ok ? 'text-ink-3' : 'text-warning/90'}>
        海外可达 {ok}/{results.length}{ok === 0 ? ' · 均不可达' : ''}
      </span>
    </button>
  )
}

function SceneRail({ activeId, onPick }: {
  activeId: string | null
  onPick: (preset: ScenePreset) => void
}) {
  return (
    <div aria-label="场景预设" className="mt-2 flex h-7 min-w-0 items-center gap-0.5 overflow-x-auto no-scrollbar">
      <span className="mr-1 flex shrink-0 items-center gap-1.5 text-micro text-ink-4">
        <Clapperboard size={11} strokeWidth={1.75} /> 场景
      </span>
      {SCENE_PRESETS.map((preset) => {
        const active = activeId === preset.id
        return (
          <button
            key={preset.id}
            type="button"
            onClick={() => onPick(preset)}
            title={`${preset.description}\n检索词：${preset.enQuery}\n建议：${preset.bpmHint} · ${preset.durationHint}`}
            aria-pressed={active}
            className={cn(
              'focus-ring h-6 shrink-0 rounded-sm px-2 text-meta transition-colors duration-150',
              active ? 'bg-white/[0.065] font-medium text-ink-1' : 'text-ink-3 hover:bg-white/[0.035] hover:text-ink-2',
            )}
          >
            {preset.label}
          </button>
        )
      })}
    </div>
  )
}

function TranslationLine() {
  const keyword = useStore((s) => s.keyword)
  const translation = useStore((s) => s.translation)
  const activeScoreQuery = useStore((s) => s.activeScoreQuery)
  const bilingual = useStore((s) => s.bilingual)
  const scoreIntent = useStore((s) => s.scoreIntent)
  if (!bilingual || scoreIntent) return null
  if (!activeScoreQuery && !translation?.text && !translation?.keepOriginal) return null

  const provider = activeScoreQuery ? '配乐词典'
    : translation?.provider === 'google' ? 'Google 翻译'
    : translation?.provider === 'mymemory' ? 'MyMemory'
    : translation?.method === 'dictionary' ? '本地词典'
    : translation?.method === 'none' ? '术语识别' : '在线翻译'

  return (
    <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-micro text-ink-4">
      {activeScoreQuery ? (
        <span className="truncate" title={`配乐检索 · 中文「${keyword}」→ 英文制作曲库「${activeScoreQuery}」`}>
          配乐检索「{keyword}」→「<span className="font-mono text-ink-2">{activeScoreQuery}</span>」
        </span>
      ) : translation?.keepOriginal ? (
        <span className="truncate" title={`双语检索 · 「${keyword}」为音乐术语，中文站保留原词检索${translation.text ? `（通用译法：${translation.text}）` : ''}`}>
          「{keyword}」为术语，保留原词检索
        </span>
      ) : translation ? (
        <span className="truncate" title={translation.fusionKeyword ? '同时融合原词双语检索' : undefined}>
          {translation.source === 'zh' ? '中 → 英' : '英 → 中'}「<span className="font-mono text-ink-2">{translation.text}</span>」
          {translation.fusionKeyword && <span className="ml-1.5 text-ink-4">· 融合原词</span>}
        </span>
      ) : null}
      <span className="shrink-0 text-ink-4/80">{provider}</span>
    </div>
  )
}

export function SearchBar() {
  const keyword = useStore((s) => s.keyword)
  const setKeyword = useStore((s) => s.setKeyword)
  const scope = useStore((s) => s.scope)
  const setSearchScope = useStore((s) => s.setSearchScope)
  const searchProfile = useStore((s) => s.searchProfile)
  const setSearchProfile = useStore((s) => s.setSearchProfile)
  const scoreIntent = useStore((s) => s.scoreIntent)
  const clearScoreIntent = useStore((s) => s.clearScoreIntent)
  const applyScenePreset = useStore((s) => s.applyScenePreset)
  const doSearch = useStore((s) => s.doSearch)
  const searching = useStore((s) => s.searching)
  const cancelSearch = useStore((s) => s.cancelSearch)
  const lastTook = useStore((s) => s.lastTook)
  const bilingual = useStore((s) => s.bilingual)
  const toggleBilingual = useStore((s) => s.toggleBilingual)
  const [focused, setFocused] = useState(false)
  const [descOpen, setDescOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [suggestions, setSuggestions] = useState<QuerySuggestion[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  const descBtnRef = useRef<HTMLSpanElement>(null)
  const descPanelRef = useRef<HTMLDivElement>(null)
  const searchWithQuery = useStore((s) => s.searchWithQuery)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        inputRef.current?.focus()
        inputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!descOpen) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (descPanelRef.current?.contains(target) || descBtnRef.current?.contains(target)) return
      setDescOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDescOpen(false) }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [descOpen])

  const canSearch = keyword.trim().length > 0

  return (
    <div className="relative z-20 shrink-0 border-b border-line-soft px-6 pb-3 pt-4">
      <div className="mx-auto w-full max-w-content">
        <div
          className={cn(
            'flex h-11 items-center rounded-lg border bg-surface transition-[border-color,box-shadow] duration-150',
            focused ? 'border-accent/40 ring-2 ring-accent/[0.09]' : 'border-line hover:border-line-strong',
          )}
        >
          <Search size={16} strokeWidth={1.75} className={cn('ml-3.5 shrink-0 transition-colors', focused ? 'text-accent/85' : 'text-ink-3')} />
          <input
            ref={inputRef}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={(e) => {
              // 中文输入法确认候选词的 Enter 不应触发搜索
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) { if (canSearch) void doSearch() }
              if (e.key === 'Escape') setKeyword('')
            }}
            placeholder="描述画面或情绪，如：雨夜 · 悬疑 · 钢琴 · 30 秒"
            aria-label="搜索影视配乐"
            className="h-11 min-w-0 flex-1 bg-transparent px-3 text-[15px] text-ink-1 outline-none placeholder:text-ink-4"
          />
          {keyword && (
            <IconButton
              size="sm"
              className="mr-1"
              onClick={() => { setKeyword(''); inputRef.current?.focus() }}
              title="清空关键词"
              aria-label="清空关键词"
            >
              <X size={13} />
            </IconButton>
          )}
          <span ref={descBtnRef} className="mr-1 shrink-0">
            <IconButton
              size="sm"
              tone={descOpen ? 'accent' : 'quiet'}
              onClick={() => setDescOpen((v) => !v)}
              title="描述找歌：把画面描述转成中英检索词"
              aria-label="描述找歌"
            >
              <Wand2 size={13} />
            </IconButton>
          </span>
          <span className="mr-2 hidden shrink-0 lg:block"><Kbd>Ctrl K</Kbd></span>
          {searching ? (
            <Button
              variant="secondary"
              size="md"
              onClick={cancelSearch}
              className="mr-1.5"
            >
              停止
            </Button>
          ) : (
            <Button
              variant="primary"
              size="md"
              onClick={() => void doSearch()}
              disabled={!canSearch}
              className="mr-1.5"
            >
              搜索
            </Button>
          )}
        </div>

        {descOpen && (
          <div
            ref={descPanelRef}
            className="absolute left-0 right-0 top-[52px] z-30 animate-rise rounded-lg border border-line bg-overlay p-4 shadow-pop"
          >
            <div className="flex items-center gap-2">
              <Wand2 size={13} strokeWidth={1.75} className="shrink-0 text-accent" />
              <span className="text-meta font-medium text-ink-1">描述找歌</span>
              <span className="text-micro text-ink-4">写下画面或情绪，生成候选检索词</span>
              <IconButton className="ml-auto" onClick={() => setDescOpen(false)} title="关闭" aria-label="关闭">
                <X size={12} />
              </IconButton>
            </div>
            <textarea
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  setSuggestions(buildQuerySuggestions(draft))
                }
              }}
              rows={2}
              maxLength={200}
              placeholder="例：雨夜天台，独白留白，钢琴，42 秒"
              className="focus-ring mt-3 w-full resize-none rounded-md border border-line bg-surface px-2.5 py-2 text-meta leading-relaxed text-ink-1 outline-none placeholder:text-ink-4 hover:border-line-strong focus:border-accent/45"
            />
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-micro text-ink-4">支持画面、情绪、乐器、节奏与「42 秒」这类时长</span>
              <Button size="xs" onClick={() => setSuggestions(buildQuerySuggestions(draft))} disabled={!draft.trim()}>
                生成候选词
              </Button>
            </div>
            {suggestions.length > 0 && (
              <div className="mt-3 space-y-1 border-t border-line-soft pt-3">
                {suggestions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => { searchWithQuery(s.zh, s.duration); setDescOpen(false) }}
                    className="focus-ring flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-white/[0.04]"
                  >
                    <span className="shrink-0 rounded-sm border border-line-soft px-1.5 py-0.5 text-[11px] text-ink-3">{s.label}</span>
                    <span className="min-w-0 flex-1 truncate text-meta text-ink-1" title={s.zh}>{s.zh}</span>
                    <span className="hidden min-w-0 max-w-[280px] truncate font-mono text-[11px] text-ink-4 md:block" title={s.en}>{s.en}</span>
                    <span className="shrink-0 text-micro text-ink-4">{s.duration ? `${s.duration}s` : s.hint}</span>
                  </button>
                ))}
              </div>
            )}
            <p className="mt-2 text-micro text-ink-4">本地词典生成，描述不会上传；候选词可自行改写后再搜索。</p>
          </div>
        )}

        <SceneRail activeId={scoreIntent?.id || null} onPick={(preset) => void applyScenePreset(preset)} />

        {scoreIntent && (
          <div className="mt-1 flex h-7 min-w-0 items-center gap-2 border-l-2 border-accent/40 pl-2.5">
            <Clapperboard size={11} strokeWidth={1.75} className="shrink-0 text-accent/75" />
            <span className="shrink-0 text-meta font-medium text-ink-1">{scoreIntent.label}</span>
            <span className="min-w-0 truncate font-mono text-[11px] text-ink-4" title={scoreIntent.enQuery}>
              {scoreIntent.enQuery}
            </span>
            <span className="hidden shrink-0 text-micro text-ink-4 sm:inline">{scoreIntent.bpmHint} · {scoreIntent.durationHint}</span>
            <Button
              variant="ghost"
              size="xs"
              className="ml-auto shrink-0 text-ink-3"
              onClick={clearScoreIntent}
              title="退出场景意图，保留当前关键词"
            >
              退出
            </Button>
          </div>
        )}

        <div className="mt-2 flex h-7 items-center gap-2">
          <Segmented
            ariaLabel="搜索范围"
            value={scope}
            onChange={(next) => { setSearchScope(next); if (keyword.trim().length >= 2) void doSearch() }}
            options={SCOPE_SEGMENTS}
          />
          <span className="h-3.5 w-px shrink-0 bg-line" />
          <Segmented
            ariaLabel="搜索视角"
            value={searchProfile}
            onChange={setSearchProfile}
            options={PROFILE_SEGMENTS}
          />
          <BilingualToggle
            checked={bilingual}
            onChange={() => { toggleBilingual(); if (keyword.trim().length >= 2) void doSearch() }}
          />

          <div className="ml-auto flex shrink-0 items-center gap-2 text-micro text-ink-4">
            {lastTook >= 50 && !searching && (
              <span className="font-mono tabular text-ink-4">耗时 {(lastTook / 1000).toFixed(2)}s</span>
            )}
            {scope !== 'domestic' && <ConnectionStatus />}
          </div>
        </div>

        <TranslationLine />
      </div>
    </div>
  )
}
