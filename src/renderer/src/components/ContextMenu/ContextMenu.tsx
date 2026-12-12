import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import styles from './ContextMenu.module.css'

export type MenuEntry =
  | { label: string; onSelect: () => void; icon?: ReactNode; danger?: boolean }
  | { heading: string }
  | { separator: true }

interface ContextMenuProps {
  label: string
  x: number
  y: number
  entries: MenuEntry[]
  onClose: () => void
}

const EDGE = 8
// How long after a finger lifts its tap's click may still arrive.
const CLICK_WAIT_MS = 400

// Stops the click the tap that's under way is about to send, however long the finger stays down. A tap that turns
// into a scroll sends no click, so then nothing is stopped and the next tap works as usual.
function swallowTapClick(): void {
  let timer = 0
  const swallow = (event: MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    stop()
  }
  const lifted = (): void => {
    window.removeEventListener('pointerup', lifted, true)
    timer = window.setTimeout(stop, CLICK_WAIT_MS)
  }
  const stop = (): void => {
    window.clearTimeout(timer)
    window.removeEventListener('click', swallow, true)
    window.removeEventListener('pointerup', lifted, true)
    window.removeEventListener('pointercancel', stop, true)
  }
  window.addEventListener('click', swallow, true)
  window.addEventListener('pointerup', lifted, true)
  window.addEventListener('pointercancel', stop, true)
}

// A right-click menu at the pointer. It stays inside the window, closes on Escape or a click elsewhere,
// and the arrow keys move between items.
export function ContextMenu({ label, x, y, entries, onClose }: ContextMenuProps) {
  const menu = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: x, top: y })

  // Keeps the menu inside the window, from where it was opened.
  const fit = useCallback(() => {
    const box = menu.current?.getBoundingClientRect()
    if (!box) return
    setPosition({
      left: Math.max(EDGE, Math.min(x, window.innerWidth - box.width - EDGE)),
      top: Math.max(EDGE, Math.min(y, window.innerHeight - box.height - EDGE))
    })
  }, [x, y])

  useLayoutEffect(() => {
    fit()
    menu.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus()
  }, [fit])

  useEffect(() => {
    const closeOutside = (event: PointerEvent): void => {
      if (menu.current?.contains(event.target as Node)) return
      // On a touch screen a tap outside only closes the menu, as phones do, so tapping another song to dismiss it
      // doesn't play that song too. A mouse click still goes through to what it's on.
      if (event.pointerType !== 'mouse') swallowTapClick()
      onClose()
    }
    // A phone's toolbar sliding in or out while the menu scrolls changes only the height, so that keeps it open and
    // just fits it to the new height.
    const width = window.innerWidth
    const closeOnResize = (): void => {
      if (window.innerWidth !== width) onClose()
      else fit()
    }
    window.addEventListener('pointerdown', closeOutside, true)
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', closeOnResize)
    return () => {
      window.removeEventListener('pointerdown', closeOutside, true)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', closeOnResize)
    }
  }, [onClose, fit])

  const onKeyDown = (event: KeyboardEvent): void => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
    const index = items.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'Escape') onClose()
    else if (event.key === 'ArrowDown') items[(index + 1) % items.length]?.focus()
    else if (event.key === 'ArrowUp') items[(index - 1 + items.length) % items.length]?.focus()
    else return
    event.preventDefault()
  }

  return createPortal(
    <div ref={menu} role="menu" aria-label={label} className={styles.menu} style={position} onKeyDown={onKeyDown}>
      {entries.map((entry, i) => {
        if ('separator' in entry) return <div key={i} role="separator" className={styles.separator} />
        if ('heading' in entry) return <div key={i} className={styles.heading}>{entry.heading}</div>
        return (
          <button
            key={i}
            role="menuitem"
            className={styles.item}
            data-danger={entry.danger || undefined}
            onClick={() => {
              onClose()
              entry.onSelect()
            }}
          >
            <span className={styles.icon}>{entry.icon}</span>
            {entry.label}
          </button>
        )
      })}
    </div>,
    document.body
  )
}
