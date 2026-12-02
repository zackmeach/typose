import { type Dispatch, type SetStateAction, useCallback } from 'react'
import type { HandoffSubject } from '../shared/protocol'
export { OPEN_WITH, SHOW_IN_FOLDER } from './menu'

export type HandoffKind = 'copy' | 'show' | 'open'

/** What to do with a hand-off's message: `setNotice` shows it. Only a failure has one, and it stays. */
export function useHandOffNotice(setNotice: Dispatch<SetStateAction<string>>): (message: string) => void {
  return useCallback((message: string) => { if (message) setNotice(message) }, [setNotice])
}

/** One hand-off, and what to tell the user: '' when there is nothing to say. Main checks every subject itself. */
export async function handOff(kind: HandoffKind, subject: HandoffSubject, path: string): Promise<string> {
  try {
    if (kind === 'copy') { await navigator.clipboard.writeText(path); return '' }
    const result = await (kind === 'show' ? window.typose.showInFolder(subject) : window.typose.openWithDefault(subject))
    return result.ok ? '' : result.reason
  } catch (e) {
    return (kind === 'copy' ? 'Copy failed · ' : '') + (e instanceof Error ? e.message : String(e))
  }
}
