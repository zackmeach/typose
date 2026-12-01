import { useEffect, useRef, useState } from 'react'
import { Keyboard, Menu, MenuItem, MenuTrigger, Popover, Pressable, Separator } from 'react-aria-components'
import type { Command } from '../shared/protocol'
import { COMMANDS, MENUS, commandShortcut } from '../shared/commands'
import { openWithLabel } from '../shared/handoff'

/** Linux says Quit, and binds Ctrl+Q to it (brief §3.2, §7.2). */
export const LINUX = navigator.platform.startsWith('Linux')

/** Z79's names for revealing a file, per platform. */
export const SHOW_IN_FOLDER = navigator.platform.startsWith('Mac') ? 'Show in Finder' : LINUX ? 'Show in folder' : 'Show in Explorer'
/** Z79's name for opening a file in another app: the system's own Open-with flow on Windows and macOS. */
export const OPEN_WITH = openWithLabel(!LINUX)

type Open = { index: number; focus?: 'first' | true } | null

/**
 * Brief §3.2's menu bar on Windows and Linux: File, Edit, View and Help, as a WAI-ARIA menubar. React Aria draws each
 * menu; the bar's own keys are here. Left and Right move along it, and from an open menu open the next one; pointing
 * at another name while a menu is open opens it; F10 or a lone Alt goes to File, and again goes back. A row's shortcut
 * describes it, and is no part of its name.
 */
export function MenuBar({ run, enabled }: { run(command: Command): void; enabled(command: Command): boolean }) {
  // Opening renders this again, so each row's state is read then: App doesn't render when a card's document opens.
  const [open, setOpenState] = useState<Open>(null)
  const openRef = useRef<Open>(null) // the latest, for an event before the next render
  const setOpen = (next: Open) => { openRef.current = next; setOpenState(next) }
  const [current, setCurrent] = useState(0) // the bar's one tab stop
  const bar = useRef<HTMLDivElement>(null)
  const name = (index: number) => bar.current?.querySelectorAll<HTMLElement>('.menu-bar-item')[index]
  /** To menu `index`'s name, opening its menu if `focus`: the name has the focus first, so Escape goes back to it. */
  const show = (index: number, focus?: 'first' | true) => {
    name(index)?.focus()
    setCurrent(index)
    if (focus) setOpen({ index, focus })
  }
  const move = (from: number, step: number, opened: boolean) => show((from + step + MENUS.length) % MENUS.length, opened ? 'first' : undefined)
  useEffect(() => {
    let alone = false, back: HTMLElement | null = null
    const toggle = () => {
      if (bar.current?.contains(document.activeElement)) { (document.activeElement as HTMLElement).blur(); back?.focus(); return }
      if (!openRef.current) back = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
      setOpen(null)
      setCurrent(0)
      name(0)?.focus()
    }
    const down = (event: KeyboardEvent) => {
      alone = event.key === 'Alt' && !event.ctrlKey && !event.shiftKey && !event.metaKey && !event.repeat
      if (event.key === 'F10' && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && !event.defaultPrevented) { event.preventDefault(); toggle() }
    }
    const up = (event: KeyboardEvent) => { if (event.key === 'Alt' && alone && !event.isComposing) { event.preventDefault(); toggle() } alone = false }
    const reset = () => { alone = false }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('pointerdown', reset)
    window.addEventListener('blur', reset)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('pointerdown', reset); window.removeEventListener('blur', reset) }
  }, [])
  // While one of its menus is open, a top layer for React Aria: the menu makes the rest of the window inert, but not the
  // bar, so another name can be pointed at. (Any other overlay makes the bar inert too.) Left, Right and Escape reach
  // it from a name, and from an open menu, whose keys come here first through React's tree.
  return <div ref={bar} className="menu-bar" role="menubar" data-react-aria-top-layer={open ? '' : undefined} onKeyDownCapture={event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const inMenu = !bar.current?.contains(event.target as Node), opened = openRef.current
    if (event.key === 'Escape' && inMenu && opened) {
      // To the open menu's own name: after a quick switch React Aria's restore can pick the first menu's.
      event.preventDefault()
      event.stopPropagation()
      name(opened.index)?.focus()
      setOpen(null)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      move(inMenu ? opened?.index ?? current : current, event.key === 'ArrowRight' ? 1 : -1, inMenu)
    }
  }}>
    {MENUS.map((menu, index) => <MenuTrigger key={menu.title} isOpen={open?.index === index}
      onOpenChange={isOpen => setOpen(isOpen ? { index } : openRef.current?.index === index ? null : openRef.current)}>
      <Pressable>
        {/* React Aria's own press only opens: its underlay, under this bar, would have closed the menu. */}
        <button type="button" role="menuitem" className="menu-bar-item" tabIndex={index === current ? 0 : -1} onFocus={() => setCurrent(index)}
          onPointerEnter={() => { if (openRef.current && openRef.current.index !== index) show(index, true) }}
          onPointerDownCapture={event => { if (event.button === 0 && openRef.current?.index === index) { event.stopPropagation(); setOpen(null) } }}>
          {menu.title}
        </button>
      </Pressable>
      <Popover className="menu-popover" placement="bottom start">
        <Menu className="menu menu-bar-menu" autoFocus={open?.index === index ? open.focus : undefined} onAction={key => run(key as Command)}>
          {menu.sections.flatMap((section, at) => [...(at ? [<Separator key={at} className="menu-separator" />] : []), ...section.map(id => {
            const command = COMMANDS.find(item => item.id === id)!
            const label = id === 'exit' && LINUX ? 'Quit' : id === 'show-in-folder' ? SHOW_IN_FOLDER : id === 'open-default' ? OPEN_WITH : command.label
            return <MenuItem key={id} id={id} className="menu-item" textValue={label} isDisabled={!enabled(id)} data-clipboard-copy={id === 'copy' ? 'true' : undefined}
              data-handoff={id === 'show-in-folder' || id === 'open-default' ? 'true' : undefined}>
              {label}{command.shortcut ? <Keyboard className="menu-shortcut" aria-hidden>{commandShortcut(command.shortcut)}</Keyboard> : null}
            </MenuItem>
          })])}
        </Menu>
      </Popover>
    </MenuTrigger>)}
  </div>
}
