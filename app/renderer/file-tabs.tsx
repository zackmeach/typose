import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Button, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components'
import { fileName, parentName } from './card'
import { AppIcon, FileIcon } from './file-icon'
import { Icon } from './icons'
import type { TabId, WorkspaceTab } from './workspace'
import './file-tabs.css'

/** Permanent files on the canvas, and a Start tab after them; the selected card alone owns a document lens. */
export function FileTabs({ tabs, selected, onSelect, onClose, panelId = 'file-card', start }: {
  tabs: readonly WorkspaceTab[]
  selected: TabId | null
  onSelect(id: TabId): void
  onClose(id: TabId): void
  panelId?: string
  start?: { active: boolean; onSelect(): void; onClose(): void }
}) {
  const row = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  const hasStart = start !== undefined
  useLayoutEffect(() => {
    const element = row.current!
    const measure = () => setOverflow(element.scrollWidth > element.clientWidth)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [tabs, hasStart])
  useLayoutEffect(() => {
    row.current?.querySelector<HTMLElement>('.file-pill[data-selected]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected, start?.active, overflow])
  const names = new Map<string, number>()
  for (const tab of tabs) names.set(fileName(tab.path), (names.get(fileName(tab.path)) ?? 0) + 1)
  const count = tabs.length + (start ? 1 : 0) // Start is the last
  const move = (event: KeyboardEvent, index: number) => {
    let next: number
    if (event.key === 'ArrowRight') next = (index + 1) % count
    else if (event.key === 'ArrowLeft') next = (index + count - 1) % count
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = count - 1
    else return
    event.preventDefault()
    if (next < tabs.length) onSelect(tabs[next].id)
    else start?.onSelect()
    row.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus()
  }
  const shows = (id: TabId) => id === selected && !start?.active
  return (
    <nav className="file-tabs" aria-label="File tabs">
      {/* ARIA ownership groups only tabs; their visually paired close controls remain separate native buttons. */}
      {tabs.length ? <div className="file-tab-list" role="tablist" aria-label="Files" aria-owns={[...tabs.map((tab) => `file-${tab.id}`), ...(start ? ['start-tab-' + panelId] : [])].join(' ')} /> : null}
      <div className="file-tab-scroll" ref={row}>
        {tabs.map((tab, index) => (
          <div className="file-pill" data-selected={shows(tab.id) || undefined} key={tab.id}>
            <button type="button" className="file-tab" role="tab" id={`file-${tab.id}`}
              aria-controls={tab.id === selected ? panelId : undefined} aria-labelledby={`file-label-${tab.id}`}
              aria-selected={shows(tab.id)} tabIndex={shows(tab.id) ? 0 : -1} title={tab.path}
              onClick={() => onSelect(tab.id)} onKeyDown={(event) => {
                if (event.key === 'Delete') {
                  event.preventDefault()
                  onClose(tab.id)
                } else move(event, index) // Enter and Space use the button's native click activation
              }}>
              <span className="file-tab-label" id={`file-label-${tab.id}`}>
                <FileIcon path={tab.path} />
                <span className="file-tab-name">{fileName(tab.path)}</span>
                {(names.get(fileName(tab.path)) ?? 0) > 1 ? <span className="file-tab-parent"> · {parentName(tab.path)}</span> : null}
              </span>
            </button>
            <button type="button" className="file-tab-close" aria-label={`Close ${fileName(tab.path)}`} title="Close tab"
              onClick={(event) => { event.stopPropagation(); onClose(tab.id) }}><Icon name="close" /></button>
          </div>
        ))}
        {start ? <div className="file-pill" data-selected={start.active || undefined}>
          <button type="button" className="file-tab" role="tab" id={'start-tab-' + panelId} aria-selected={start.active} tabIndex={start.active ? 0 : -1} onClick={start.onSelect}
            onKeyDown={(event) => { if (event.key === 'Delete') { event.preventDefault(); start.onClose() } else move(event, tabs.length) }}>
            <span className="file-tab-label"><AppIcon className="file-icon" />Start</span>
          </button>
          <button type="button" className="file-tab-close" aria-label="Close Start" title="Close tab" onClick={start.onClose}><Icon name="close" /></button>
        </div> : null}
      </div>
      {overflow ? (
        <MenuTrigger>
          <Button className="file-tab-chooser" aria-label="All open files"><Icon name="chevron-down" /></Button>
          <Popover className="menu-popover" placement="bottom end">
            <Menu className="menu" aria-label="Open files" onAction={(key) => onSelect(String(key))}>
              {tabs.map((tab) => <MenuItem id={tab.id} key={tab.id} className="menu-item" textValue={tab.path} aria-label={(shows(tab.id) ? 'Current file, ' : '') + fileName(tab.path) + ' · ' + parentName(tab.path)}>
                {shows(tab.id) ? <Icon name="check" className="menu-check" /> : null}{fileName(tab.path)} · {parentName(tab.path)}
              </MenuItem>)}
            </Menu>
          </Popover>
        </MenuTrigger>
      ) : null}
    </nav>
  )
}
