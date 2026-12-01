import { DEFAULT_SETTINGS, READING_WIDTH } from '../shared/settings'
import './reading-width.css'

/**
 * The reading width (brief §5.2), in ch: one value for every card. Settings applies the saved value; a Width slider
 * applies its own as it moves, at most once a frame, and has Settings save it once the move ends. Rendered's column
 * and the Outline rule read `--reading-width` on the root; Raw, Rendered's Outline and the sliders hear each change here.
 */
let width = DEFAULT_SETTINGS.reading_width
const listeners = new Set<() => void>()
let save = (_width: number): void => {}

export const readingWidth = (): number => width

export function setReadingWidth(next: number): void {
  if (next === width) return
  width = next
  document.documentElement.style.setProperty('--reading-width', `${next}ch`)
  for (const listener of listeners) listener()
}

export function onReadingWidth(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Settings' controller saves the width a slider settles on. */
export function saveReadingWidthWith(saver: (width: number) => void): void {
  save = saver
}

/** The Width slider for a lens's bottom-right corner (`.lens-corner`, reading-width.css). */
export function widthSlider(): { element: HTMLElement; dispose(): void } {
  const label = Object.assign(document.createElement('label'), { className: 'reading-width' })
  const input = Object.assign(document.createElement('input'), { type: 'range', min: String(READING_WIDTH.min), max: String(READING_WIDTH.max), value: String(width) })
  label.append('Width', input)
  let frame = 0
  input.addEventListener('input', () => {
    frame ||= requestAnimationFrame(() => { frame = 0; setReadingWidth(Number(input.value)) })
  })
  input.addEventListener('change', () => {
    cancelAnimationFrame(frame)
    frame = 0
    setReadingWidth(Number(input.value))
    save(Number(input.value))
  })
  const off = onReadingWidth(() => { if (input.value !== String(width)) input.value = String(width) })
  return { element: label, dispose: () => { cancelAnimationFrame(frame); off() } }
}
