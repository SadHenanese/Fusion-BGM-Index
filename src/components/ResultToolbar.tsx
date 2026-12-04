import type { ReactNode } from 'react'
import { ArrowDownUp, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { useStore } from '@/store/useStore'
import type { KeyMode, SortKey } from '@/types'
import { activeFilterCount } from '@/lib/trackFilters'
import { PLATFORM_ROLES, ROLE_FILTER_LABEL, ROLE_ORDER, normalizeRole } from '@/lib/platformRoles'
import {
  Dropdown, MenuItem, NumberInput, Switch, cn,
} from '@/components/ui'

const SORTS: Array<{ key: SortKey; label: string }> = [
  { key: 'relevance', label: '配乐适配优先' },
  { key: 'duration_asc', label: '时长：短 → 长' },
  { key: 'duration_desc', label: '时长：长 → 短' },
  { key: 'bpm_asc', label: 'BPM：低 → 高' },
  { key: 'bpm_desc', label: 'BPM：高 → 低' },
  { key: 'platform', label: '按来源分组' },
]

const BPM_PRESETS: Array<{ label: string; min: number | null; max: number | null }> = [
  { label: '60–90', min: 60, max: 90 },
  { label: '90–120', min: 90, max: 120 },
  { label: '120–150', min: 120, max: 150 },
  { label: '150+', min: 150, max: null },
]

const DURATION_PRESETS: Array<{ label: string; min: number | null; max: number | null }> = [
  { label: '30 秒内', min: null, max: 30 },
  { label: '30–60 秒', min: 30, max: 60 },
  { label: '1–3 分钟', min: 60, max: 180 },
  { label: '3–5 分钟', min: 180, max: 300 },
  { label: '5 分钟以上', min: 300, max: null },
]

const ROLE_FILTERS = PLATFORM_ROLES.map((key) => ({ key, label: ROLE_FILTER_LABEL[key] }))

/** 面板里的小选项：统一 24px 高、无边框、选中用白底抬升 */
function Choice({ active, onClick, children, disabled, title }: {
  active: boolean
  onClick: () => void
  children: ReactNode
  disabled?: boolean
  title?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-pressed={active}
      className={cn(
        'focus-ring h-6 rounded-sm px-2 text-meta transition-colors duration-100 disabled:opacity-30',
        active ? 'bg-white/[0.07] text-ink-1' : 'text-ink-3 hover:bg-white/[0.035] hover:text-ink-2',
      )}
    >
      {children}
    </button>
  )
}

export function ResultToolbar({ count, total }: { count: number; total: number }) {
  const states = useStore((s) => s.platformStates)
  const platformFilter = useStore((s) => s.platformFilter)
  const setPlatformFilter = useStore((s) => s.setPlatformFilter)
  const clearPlatformFilter = useStore((s) => s.clearPlatformFilter)
  const sort = useStore((s) => s.sort)
  const setSort = useStore((s) => s.setSort)
  const filters = useStore((s) => s.advancedFilters)
  const setAdvancedFilters = useStore((s) => s.setAdvancedFilters)
  const resetAdvancedFilters = useStore((s) => s.resetAdvancedFilters)

  const activeCount = activeFilterCount(filters)
  const availablePlatforms = [...states]
    .filter((p) => p.count > 0)
    .sort((a, b) => {
      const roleDiff = ROLE_ORDER[normalizeRole(a.role)] - ROLE_ORDER[normalizeRole(b.role)]
      if (roleDiff) return roleDiff
      if (b.count !== a.count) return b.count - a.count
      return a.name.localeCompare(b.name)
    })

  const summary = [
    filters.bpmMin != null || filters.bpmMax != null
      ? `BPM ${filters.bpmMin ?? '不限'}–${filters.bpmMax ?? '不限'}`
      : '',
    filters.durationMin != null || filters.durationMax != null
      ? `时长 ${filters.durationMin != null ? Math.round(filters.durationMin / 60) : '不限'}–${filters.durationMax != null ? Math.round(filters.durationMax / 60) : '不限'} 分`
      : '',
    filters.keyMode === 'minor' ? '小调' : filters.keyMode === 'major' ? '大调' : '',
    filters.onlyPlayable ? '可试听' : '',
  ].filter(Boolean).join(' · ')

  if (!states.length && !total) return null

  return (
    <div className="relative z-10 flex h-10 shrink-0 items-center gap-3 border-b border-line-soft px-6">
      <div className="mx-auto flex h-full w-full max-w-content items-center gap-3">
        <div className="flex shrink-0 items-baseline gap-1.5">
          <span className="text-micro text-ink-4">候选</span>
          <span className="font-mono text-[15px] font-medium leading-none tabular text-ink-1">{count}</span>
          {total !== count && <span className="font-mono text-[11px] leading-none tabular text-ink-4">/ {total}</span>}
        </div>

        {availablePlatforms.length > 0 && (
          <div className="flex shrink-0 items-baseline gap-1 text-micro text-ink-4">
            <span>来自</span>
            <span className="font-mono text-[11px] tabular text-ink-3">{availablePlatforms.length}</span>
            <span>个来源</span>
          </div>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-2">
        <Dropdown
          label="筛选"
          icon={<SlidersHorizontal size={12} strokeWidth={1.75} />}
          active={activeCount > 0}
          title={summary ? `已生效：${summary}` : '按镜头时长、BPM、调性、可试听状态收窄配乐候选'}
          width={420}
          align="right"
          panelClassName="p-3"
        >
          {(close) => (
            <div>
              <div className="flex items-center justify-between">
                <span className="text-meta font-medium text-ink-1">高级筛选</span>
                <ButtonReset disabled={!activeCount} onReset={resetAdvancedFilters} />
              </div>

              <div className="mt-3 grid grid-cols-2 gap-x-4">
                <div className="space-y-3">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="text-micro text-ink-3">BPM 区间</span>
                      <span className="truncate font-mono text-[10px] tabular text-ink-4">
                        {filters.bpmMin != null || filters.bpmMax != null ? `${filters.bpmMin ?? '不限'} – ${filters.bpmMax ?? '不限'}` : '未限制'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <NumberInput ariaLabel="最低 BPM" value={filters.bpmMin} placeholder="最低" onChange={(v) => setAdvancedFilters({ bpmMin: v })} />
                      <span className="text-micro text-ink-4">–</span>
                      <NumberInput ariaLabel="最高 BPM" value={filters.bpmMax} placeholder="最高" onChange={(v) => setAdvancedFilters({ bpmMax: v })} />
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-0.5">
                      <Choice active={filters.bpmMin == null && filters.bpmMax == null} onClick={() => setAdvancedFilters({ bpmMin: null, bpmMax: null })}>
                        全部
                      </Choice>
                      {BPM_PRESETS.map((p) => (
                        <Choice key={p.label} active={filters.bpmMin === p.min && filters.bpmMax === p.max} onClick={() => setAdvancedFilters({ bpmMin: p.min, bpmMax: p.max })}>
                          {p.label}
                        </Choice>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-micro text-ink-3">调性</div>
                    <div className="grid grid-cols-3 gap-0.5">
                      {([
                        ['all', '全部'], ['minor', '小调'], ['major', '大调'],
                      ] as Array<[KeyMode, string]>).map(([key, label]) => (
                        <Choice key={key} active={filters.keyMode === key} onClick={() => setAdvancedFilters({ keyMode: key })}>
                          {label}
                        </Choice>
                      ))}
                    </div>
                  </div>

                  <Switch
                    checked={filters.onlyPlayable}
                    onChange={() => setAdvancedFilters({ onlyPlayable: !filters.onlyPlayable })}
                    label="仅显示可直接试听"
                  />
                </div>

                <div className="space-y-3">
                  <div>
                    <div className="mb-1.5 text-micro text-ink-3">镜头时长</div>
                    <div className="grid grid-cols-2 gap-0.5">
                      <Choice active={filters.durationMin == null && filters.durationMax == null} onClick={() => setAdvancedFilters({ durationMin: null, durationMax: null })}>
                        全部
                      </Choice>
                      {DURATION_PRESETS.map((p) => (
                        <Choice key={p.label} active={filters.durationMin === p.min && filters.durationMax === p.max} onClick={() => setAdvancedFilters({ durationMin: p.min, durationMax: p.max })}>
                          {p.label}
                        </Choice>
                      ))}
                    </div>
                  </div>

                  {availablePlatforms.length > 0 && (
                    <div>
                      <div className="mb-1.5 text-micro text-ink-3">来源类型 · 批量筛选</div>
                      <div className="flex flex-wrap gap-0.5">
                        {ROLE_FILTERS.map((role) => {
                          const ids = availablePlatforms
                            .filter((p) => normalizeRole(p.role) === role.key)
                            .map((p) => p.platform)
                          const roleActive = ids.length > 0 && platformFilter.length === ids.length
                            && ids.every((id) => platformFilter.includes(id))
                          return (
                            <Choice
                              key={role.key}
                              disabled={ids.length === 0}
                              active={roleActive}
                              onClick={() => roleActive ? clearPlatformFilter() : setPlatformFilter(ids)}
                              title={ids.length ? `只看${role.label}（${ids.length} 个来源）` : `本次搜索没有${role.label}来源`}
                            >
                              {role.label}
                            </Choice>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="sticky bottom-0 z-10 -mx-3 -mb-3 mt-3 flex h-9 items-center justify-between gap-3 border-t border-line-soft bg-overlay px-3">
                <p
                  className="min-w-0 flex-1 truncate text-micro text-ink-4"
                  title={activeCount > 0 ? `已生效：${summary}。仅在本机收窄候选，不会重新请求平台。` : '仅在本机收窄候选，不会重新请求平台。'}
                >
                  {activeCount > 0 ? `已生效：${summary} · 仅本机收窄` : '仅在本机收窄候选，不会重新请求平台'}
                </p>
                <button
                  type="button"
                  onClick={close}
                  className="focus-ring h-6 shrink-0 rounded-sm px-2 text-micro text-ink-3 transition-colors hover:bg-white/[0.04] hover:text-ink-1"
                >
                  收起
                </button>
              </div>
            </div>
          )}
        </Dropdown>

        <Dropdown
          label={SORTS.find((s) => s.key === sort)?.label}
          icon={<ArrowDownUp size={12} strokeWidth={1.75} />}
          active={sort !== 'relevance'}
          title="调整结果排序"
          width={176}
          align="right"
        >
          {(close) => (
            <>
              {SORTS.map((s) => (
                <MenuItem key={s.key} selected={sort === s.key} onClick={() => { setSort(s.key); close() }}>
                  {s.label}
                </MenuItem>
              ))}
            </>
          )}
        </Dropdown>
        </div>
      </div>
    </div>
  )
}

function ButtonReset({ disabled, onReset }: { disabled: boolean; onReset: () => void }) {
  return (
    <button
      type="button"
      onClick={onReset}
      disabled={disabled}
      className="focus-ring flex h-6 items-center gap-1 rounded-sm px-1.5 text-[11px] text-ink-3 transition-colors hover:bg-white/[0.04] hover:text-ink-1 disabled:pointer-events-none disabled:opacity-30"
    >
      <RotateCcw size={10} /> 重置
    </button>
  )
}
