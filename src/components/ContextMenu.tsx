/**
 * 通用右键菜单。
 *
 * 用 portal 挂到 body，避免被列表的 overflow / 虚拟滚动容器裁切；
 * 定位按鼠标落点，超出视口时自动向上 / 向左翻转。
 * 只承担菜单的显示与导航，具体动作由调用方在 onSelect 里决定。
 */
import {
  useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/components/ui'

export interface ContextMenuItem {
  id: string
  label: ReactNode
  icon?: ReactNode
  hint?: string
  title?: string
  disabled?: boolean
  danger?: boolean
  /** 勾选态（收藏状态、多选状态等） */
  selected?: boolean
  /** 二级菜单，仅支持一层 */
  children?: ContextMenuItem[]
  onSelect?: () => void
}

export interface ContextMenuSeparator {
  type: 'separator'
}

export type ContextMenuEntry = ContextMenuItem | ContextMenuSeparator

export const menuSeparator = (): ContextMenuSeparator => ({ type: 'separator' })

export interface ContextMenuAnchor {
  x: number
  y: number
}

const MENU_WIDTH = 216
const SUB_WIDTH = 168
const EDGE = 8

function isSeparator(entry: ContextMenuEntry): entry is ContextMenuSeparator {
  return 'type' in entry && entry.type === 'separator'
}

interface MenuListProps {
  items: ContextMenuEntry[]
  onPick: (item: ContextMenuItem) => void
  onHover: (item: ContextMenuItem, trigger: HTMLElement) => void
  submenuId: string | null
  nested?: boolean
}

function MenuButton({ item, onPick, onHover, nested, expanded }: {
  item: ContextMenuItem
  onPick: (item: ContextMenuItem) => void
  onHover: (item: ContextMenuItem, trigger: HTMLElement) => void
  nested?: boolean
  expanded?: boolean
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-menu-item
      data-item-id={item.id}
      data-has-submenu={item.children ? 'true' : undefined}
      aria-haspopup={item.children ? 'menu' : undefined}
      aria-expanded={item.children ? !!expanded : undefined}
      aria-checked={item.selected}
      title={item.title}
      disabled={item.disabled}
      onMouseEnter={(e) => { if (item.children) onHover(item, e.currentTarget) }}
      onClick={(e) => {
        if (item.children) { onHover(item, e.currentTarget); return }
        onPick(item)
      }}
      className={cn(
        'focus-ring flex h-7 w-full items-center gap-2 rounded-sm px-1.5 text-left text-meta transition-colors duration-100',
        item.disabled
          ? 'pointer-events-none text-ink-4'
          : item.danger
            ? 'text-danger hover:bg-danger/10'
            : 'text-ink-2 hover:bg-white/[0.05] hover:text-ink-1',
        !item.disabled && item.selected && 'text-ink-1',
      )}
    >
      <span className="flex w-[14px] shrink-0 items-center justify-center text-ink-3">
        {item.icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.hint && (
        <span className="shrink-0 font-mono text-[11px] tabular text-ink-4">{item.hint}</span>
      )}
      {item.children ? (
        <svg width="9" height="9" viewBox="0 0 10 10" fill="none" aria-hidden className="shrink-0 text-ink-3">
          <path d="M3.5 2L6.5 5L3.5 8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      ) : item.selected ? (
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden className="shrink-0 text-accent">
          <path d="M2 5.2L4 7.2L8 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      ) : nested ? <span className="w-[10px] shrink-0" /> : null}
    </button>
  )
}

function MenuList({ items, onPick, onHover, submenuId, nested }: MenuListProps) {
  return (
    <div role="menu" className="animate-rise rounded-lg border border-line bg-overlay p-1 shadow-pop">
      {items.map((entry, index) => isSeparator(entry)
        ? <div key={`sep-${index}`} className="my-1 h-px bg-line-soft" />
        : (
          <MenuButton
            key={entry.id}
            item={entry}
            onPick={onPick}
            onHover={onHover}
            nested={nested}
            expanded={submenuId === entry.id}
          />
        ))}
    </div>
  )
}

export function ContextMenu({ anchor, items, onClose }: {
  anchor: ContextMenuAnchor
  items: ContextMenuEntry[]
  onClose: () => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const [position, setPosition] = useState({ left: anchor.x, top: anchor.y })
  const [submenu, setSubmenu] = useState<{
    items: ContextMenuItem[]
    left: number
    top: number
  } | null>(null)
  const [submenuId, setSubmenuId] = useState<string | null>(null)

  const flatItems = useMemo(() => items.filter((e): e is ContextMenuItem => !isSeparator(e)), [items])

  useLayoutEffect(() => {
    previousFocus.current = document.activeElement as HTMLElement | null
    const el = rootRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const left = anchor.x + MENU_WIDTH + EDGE > window.innerWidth
      ? Math.max(EDGE, anchor.x - MENU_WIDTH)
      : anchor.x
    const top = anchor.y + rect.height + EDGE > window.innerHeight
      ? Math.max(EDGE, anchor.y - rect.height)
      : anchor.y
    setPosition({ left, top })
    el.focus({ preventScroll: true })
    return () => { previousFocus.current?.focus?.({ preventScroll: true }) }
  }, [anchor.x, anchor.y])

  const openSubmenu = (item: ContextMenuItem, trigger?: HTMLElement) => {
    const rect = trigger?.getBoundingClientRect()
    if (!rect || !item.children?.length) return
    const left = rect.right + SUB_WIDTH + EDGE > window.innerWidth
      ? Math.max(EDGE, rect.left - SUB_WIDTH - 4)
      : rect.right + 4
    const height = item.children.length * 28 + 10
    const top = rect.top + height + EDGE > window.innerHeight
      ? Math.max(EDGE, window.innerHeight - height - EDGE)
      : rect.top - 4
    setSubmenuId(item.id)
    setSubmenu({ items: item.children, left, top })
  }

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) onClose()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (submenu) { setSubmenu(null); setSubmenuId(null); return }
        onClose()
        return
      }
      const root = rootRef.current
      if (!root) return
      const nodes = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-menu-item]:not(:disabled)'))
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const current = nodes.indexOf(document.activeElement as HTMLButtonElement)
        const step = e.key === 'ArrowDown' ? 1 : -1
        const next = (current + step + nodes.length) % nodes.length
        nodes[next]?.focus()
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const current = document.activeElement as HTMLButtonElement
        if (current?.dataset.hasSubmenu) {
          e.preventDefault()
          if (e.key === 'ArrowRight') {
            const item = flatItems.find((it) => it.id === current.dataset.itemId)
            if (item) openSubmenu(item, current)
          } else {
            setSubmenu(null)
            setSubmenuId(null)
          }
        }
      }
    }
    const onScroll = (e: Event) => {
      if (!rootRef.current?.contains(e.target as Node)) onClose()
    }
    const onBlur = () => onClose()

    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('wheel', onScroll, { capture: true, passive: true })
    window.addEventListener('blur', onBlur)
    window.addEventListener('resize', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('wheel', onScroll, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('resize', onBlur)
    }
  }, [onClose, flatItems, submenu])

  const pick = (item: ContextMenuItem) => {
    item.onSelect?.()
    onClose()
  }

  return createPortal(
    <div
      ref={rootRef}
      tabIndex={-1}
      className="fixed z-[100] outline-none"
      style={{ left: position.left, top: position.top, width: MENU_WIDTH }}
    >
      <MenuList
        items={items}
        submenuId={submenuId}
        onHover={(item, trigger) => openSubmenu(item, trigger)}
        onPick={pick}
      />
      {submenu && (
        <div
          className="fixed animate-fade"
          style={{ left: submenu.left, top: submenu.top, width: SUB_WIDTH }}
        >
          <MenuList
            items={submenu.items}
            submenuId={null}
            nested
            onHover={() => undefined}
            onPick={pick}
          />
        </div>
      )}
    </div>,
    document.body,
  )
}
