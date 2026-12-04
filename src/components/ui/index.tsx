/**
 * BGM Finder design system primitives.
 *
 * 设计约束：
 * - 颜色、字号、圆角、动效只允许来自 tailwind.config.js 的令牌，组件内不写任意色值。
 * - 一个组件只承担一件事；页面不允许再各自拼一套按钮 / 菜单 / 输入框。
 * - 焦点态统一为 accent 1px ring，浮层统一为 overlay + line + shadow-pop。
 */
import {
  useEffect, useLayoutEffect, useRef, useState,
  type ButtonHTMLAttributes, type CSSProperties, type InputHTMLAttributes, type ReactNode,
} from 'react'

export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ')
}

/* ---------------------------------- Button --------------------------------- */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
type ButtonSize = 'xs' | 'sm' | 'md' | 'lg'

const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-bone text-canvas hover:bg-bone-hover active:bg-[#dcd8cd]',
  secondary: 'border border-line bg-white/[0.025] text-ink-2 hover:border-line-strong hover:bg-white/[0.05] hover:text-ink-1',
  ghost: 'text-ink-2 hover:bg-white/[0.05] hover:text-ink-1',
  danger: 'border border-danger/30 bg-danger/[0.06] text-danger hover:bg-danger/[0.12]',
}

const BUTTON_SIZE: Record<ButtonSize, string> = {
  xs: 'h-6 gap-1 rounded-sm px-1.5 text-micro',
  sm: 'h-7 gap-1.5 rounded-md px-2.5 text-meta',
  md: 'h-8 gap-1.5 rounded-md px-3 text-meta',
  lg: 'h-9 gap-2 rounded-md px-4 text-meta',
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: ReactNode
  trailing?: ReactNode
}

export function Button({ variant = 'secondary', size = 'sm', icon, trailing, className, children, ...rest }: ButtonProps) {
  return (
    <button
      className={cn(
        'focus-ring inline-flex select-none items-center justify-center whitespace-nowrap font-medium transition-[background-color,border-color,color,box-shadow] duration-150 ease-out disabled:pointer-events-none disabled:opacity-40',
        BUTTON_VARIANT[variant],
        BUTTON_SIZE[size],
        variant === 'primary' && 'font-semibold',
        className,
      )}
      {...rest}
    >
      {icon}
      {children}
      {trailing}
    </button>
  )
}

type IconButtonSize = 'sm' | 'md'

const ICON_BUTTON_SIZE: Record<IconButtonSize, string> = {
  sm: 'h-6 w-6 rounded-sm',
  md: 'h-7 w-7 rounded-md',
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: IconButtonSize
  tone?: 'quiet' | 'accent' | 'danger'
}

export function IconButton({ size = 'sm', tone = 'quiet', className, children, ...rest }: IconButtonProps) {
  return (
    <button
      className={cn(
        'focus-ring inline-flex shrink-0 items-center justify-center transition-colors duration-150 ease-out disabled:pointer-events-none disabled:opacity-30',
        ICON_BUTTON_SIZE[size],
        tone === 'accent' ? 'text-accent hover:bg-accent/10' : tone === 'danger' ? 'text-ink-3 hover:bg-danger/10 hover:text-danger' : 'text-ink-3 hover:bg-white/[0.06] hover:text-ink-1',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  )
}

/* ---------------------------------- Badge ---------------------------------- */

type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'quiet'

const BADGE_TONE: Record<BadgeTone, string> = {
  neutral: 'bg-white/[0.055] text-ink-2',
  accent: 'bg-accent/10 text-accent',
  success: 'bg-success/10 text-success',
  warning: 'bg-warning/10 text-warning',
  danger: 'bg-danger/10 text-danger',
  quiet: 'text-ink-4',
}

export function Badge({ tone = 'neutral', dot, children, className, title }: {
  tone?: BadgeTone
  dot?: boolean
  children: ReactNode
  className?: string
  title?: string
}) {
  return (
    <span
      title={title}
      className={cn('inline-flex h-[18px] shrink-0 items-center gap-1 rounded-sm px-1.5 text-[11px] font-medium leading-none', BADGE_TONE[tone], className)}
    >
      {dot && <span className="h-[4px] w-[4px] shrink-0 rounded-full bg-current opacity-80" />}
      {children}
    </span>
  )
}

/* ---------------------------------- Kbd ----------------------------------- */

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-[18px] items-center rounded-sm border border-line px-1.5 font-mono text-[10px] leading-none text-ink-4">
      {children}
    </kbd>
  )
}

/* --------------------------------- Spinner -------------------------------- */

export function Spinner({ size = 12, className }: { size?: number; className?: string }) {
  return (
    <span
      className={cn('inline-block shrink-0 animate-spin rounded-full border border-current border-t-transparent opacity-70', className)}
      style={{ width: size, height: size }}
    />
  )
}

/* --------------------------------- Section -------------------------------- */

export function Section({ icon, title, meta, children, className }: {
  icon?: ReactNode
  title: ReactNode
  meta?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn('border-t border-line-soft pt-4', className)}>
      <header className="mb-3 flex min-h-[18px] items-center gap-2">
        {icon && <span className="shrink-0 text-ink-3">{icon}</span>}
        <h3 className="text-meta font-medium text-ink-2">{title}</h3>
        {meta && <div className="ml-auto flex shrink-0 items-center gap-1.5 text-micro text-ink-4">{meta}</div>}
      </header>
      {children}
    </section>
  )
}

/* -------------------------------- EmptyState ------------------------------ */

export function EmptyState({ icon, title, description, action, className }: {
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-10 text-center', className)}>
      {icon && <div className="mb-4 text-ink-4">{icon}</div>}
      <p className="text-title font-medium text-ink-1">{title}</p>
      {description && (
        <p className="mt-2 max-w-[420px] text-meta leading-[1.75] text-ink-3 [text-wrap:balance]">{description}</p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

/* ---------------------------------- Switch -------------------------------- */

export function Switch({ checked, onChange, label, disabled, className }: {
  checked: boolean
  onChange: () => void
  label: ReactNode
  disabled?: boolean
  className?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onChange}
      className={cn(
        'focus-ring flex w-full items-center justify-between gap-3 rounded-sm py-1 text-left text-meta text-ink-2 transition-colors hover:text-ink-1 disabled:opacity-40',
        className,
      )}
    >
      <span>{label}</span>
      <span className={cn('relative h-[14px] w-[24px] shrink-0 rounded-full transition-colors duration-150', checked ? 'bg-accent/85' : 'bg-white/[0.12]')}>
        <span className={cn('absolute top-[2px] h-[10px] w-[10px] rounded-full bg-white transition-transform duration-150 ease-out', checked ? 'translate-x-[12px]' : 'translate-x-[2px]')} />
      </span>
    </button>
  )
}

/* --------------------------------- Slider --------------------------------- */

export function Slider({ value, onChange, disabled, ariaLabel, className, fill = '#9db1e8' }: {
  value: number
  onChange: (value: number) => void
  disabled?: boolean
  ariaLabel: string
  className?: string
  fill?: string
}) {
  return (
    <input
      type="range"
      min={0}
      max={100}
      step={0.5}
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={(e) => onChange(Number(e.target.value))}
      className={cn('min-w-0 cursor-pointer disabled:cursor-default', className)}
      style={{ '--range-progress': `${Math.max(0, Math.min(100, value))}%`, '--range-fill': fill } as CSSProperties}
    />
  )
}

/* --------------------------------- Inputs --------------------------------- */

interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
  icon?: ReactNode
  trailing?: ReactNode
  fieldSize?: 'sm' | 'md'
}

export function TextInput({ icon, trailing, fieldSize = 'sm', className, ...rest }: TextInputProps) {
  return (
    <div
      className={cn(
        'group flex items-center gap-2 rounded-md border border-line bg-surface transition-colors duration-150 focus-within:border-accent/45 focus-within:ring-1 focus-within:ring-accent/20',
        fieldSize === 'sm' ? 'h-7' : 'h-8',
        className,
      )}
    >
      {icon && <span className="shrink-0 pl-2 text-ink-3">{icon}</span>}
      <input
        className={cn('min-w-0 flex-1 bg-transparent text-meta text-ink-1 outline-none placeholder:text-ink-4', icon ? 'pl-0' : 'pl-2.5', trailing ? 'pr-0' : 'pr-2.5')}
        {...rest}
      />
      {trailing && <span className="shrink-0 pr-1.5">{trailing}</span>}
    </div>
  )
}

export function NumberInput({ value, placeholder, onChange, ariaLabel }: {
  value: number | null
  placeholder: string
  onChange: (v: number | null) => void
  ariaLabel: string
}) {
  return (
    <input
      type="number"
      min={0}
      value={value ?? ''}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onChange={(e) => {
        const raw = e.target.value
        if (raw === '') { onChange(null); return }
        const n = Number(raw)
        onChange(Number.isFinite(n) ? Math.max(0, Math.round(n)) : null)
      }}
      className="focus-ring h-7 w-full min-w-0 rounded-sm border border-line bg-surface px-2 text-meta tabular text-ink-1 outline-none transition-colors placeholder:text-ink-4 hover:border-line-strong focus:border-accent/45 focus:ring-1 focus:ring-accent/20"
    />
  )
}

/* -------------------------------- Segmented ------------------------------- */

export interface SegmentOption<T extends string> {
  value: T
  label: ReactNode
  title?: string
}

export function Segmented<T extends string>({ value, options, onChange, ariaLabel, className }: {
  value: T
  options: ReadonlyArray<SegmentOption<T>>
  onChange: (value: T) => void
  ariaLabel: string
  className?: string
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn('inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md bg-white/[0.025] p-0.5', className)}
    >
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            title={option.title}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'focus-ring h-6 rounded-sm px-2.5 text-meta font-medium transition-colors duration-150 ease-out',
              active ? 'bg-white/[0.065] text-ink-1' : 'text-ink-3 hover:bg-white/[0.03] hover:text-ink-2',
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

/* ---------------------------------- Tabs ---------------------------------- */

export interface TabItem {
  value: string
  label: ReactNode
  count?: number
  dotClass?: string
}

export function Tabs({ items, value, onChange, className }: {
  items: ReadonlyArray<TabItem>
  value: string
  onChange: (value: string) => void
  className?: string
}) {
  return (
    <div className={cn('flex h-9 shrink-0 items-center gap-0.5 overflow-x-auto', className)} role="tablist">
      {items.map((item) => {
        const active = item.value === value
        return (
          <button
            key={item.value}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.value)}
            className={cn(
              'focus-ring relative flex h-full shrink-0 items-center gap-1.5 rounded-sm px-2.5 text-meta transition-colors duration-150',
              active ? 'text-ink-1' : 'text-ink-3 hover:bg-white/[0.03] hover:text-ink-2',
            )}
          >
            {item.dotClass && <span className={cn('h-[4px] w-[4px] shrink-0 rounded-full', item.dotClass)} />}
            {item.label}
            {item.count != null && (
              <span className={cn('font-mono text-[11px] tabular', active ? 'text-ink-2' : 'text-ink-4')}>{item.count}</span>
            )}
            {active && <span className="absolute inset-x-1 -bottom-px h-[2px] rounded-full bg-accent/70" />}
          </button>
        )
      })}
    </div>
  )
}

/* -------------------------------- Dropdown -------------------------------- */

export function Dropdown({ label, icon, meta, active, width = 200, align = 'left', panelClassName, title, className, children }: {
  label: ReactNode
  icon?: ReactNode
  meta?: ReactNode
  active?: boolean
  width?: number
  align?: 'left' | 'right'
  panelClassName?: string
  title?: string
  className?: string
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState({ up: false, maxHeight: 420 })
  const wrapRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!open) return
    const rect = wrapRef.current?.getBoundingClientRect()
    if (!rect) return
    const below = window.innerHeight - rect.bottom - 18
    const above = rect.top - 18
    const up = below < 220 && above > below
    setPlacement({ up, maxHeight: Math.max(140, Math.min(420, up ? above : below)) })
  }, [open])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onResize = () => setOpen(false)
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onResize)
    }
  }, [open])

  return (
    <div ref={wrapRef} className={cn('relative shrink-0', className)}>
      <button
        type="button"
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'focus-ring flex h-7 items-center gap-1.5 rounded-md px-2 text-meta transition-colors duration-150',
          open || active ? 'bg-white/[0.055] text-ink-1' : 'text-ink-2 hover:bg-white/[0.045] hover:text-ink-1',
        )}
      >
        {icon && <span className={cn('shrink-0', open ? 'text-ink-2' : 'text-ink-3')}>{icon}</span>}
        {label}
        {meta}
        <svg
          width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden
          className={cn('shrink-0 text-ink-4 transition-transform duration-150', open && 'rotate-180')}
        >
          <path d="M2.5 4L5 6.5L7.5 4" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      </button>

      {open && (
        <div
          role="menu"
          className={cn(
            'absolute z-40 overflow-y-auto rounded-lg border border-line bg-overlay p-1 shadow-pop animate-rise',
            placement.up
              ? cn('bottom-[calc(100%+6px)]', align === 'right' ? 'right-0 origin-bottom-right' : 'left-0 origin-bottom-left')
              : cn('top-[calc(100%+6px)]', align === 'right' ? 'right-0 origin-top-right' : 'left-0 origin-top-left'),
            panelClassName,
          )}
          style={{ width, maxHeight: placement.maxHeight }}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  )
}

export function MenuItem({ selected, onClick, children, hint, disabled }: {
  selected?: boolean
  onClick: () => void
  children: ReactNode
  hint?: ReactNode
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'focus-ring flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left text-meta transition-colors duration-100 disabled:pointer-events-none disabled:text-ink-4',
        selected ? 'bg-white/[0.05] text-ink-1' : 'text-ink-2 hover:bg-white/[0.04] hover:text-ink-1',
      )}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint != null && <span className="shrink-0 font-mono text-[11px] tabular text-ink-4">{hint}</span>}
      <span className={cn('ml-0.5 flex w-3 shrink-0 justify-center text-accent', selected ? 'opacity-100' : 'opacity-0')}>
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden>
          <path d="M2 5.2L4 7.2L8 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </span>
    </button>
  )
}
