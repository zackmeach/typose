// Live tail (Z95, brief §7.9 "File still being written"): the card on screen asks the core, about once a second, to
// grow its document to the file's length. The core host's `refresh` does the work; this is when to ask, and what the
// answer changes on the card.
import { type Card, SNAPSHOT_LENSES } from './card'
import { type CoreClient, CoreCallError } from './core'
import type { Opened, ViewRef } from '../shared/protocol'

type OpenCard = Extract<Card, { kind: 'open' }>

/** What a refresh told a card: the document's length now, that the budget couldn't hold the growth, or a freeze. */
export type Told = { size: number } | { memory: true } | { frozen: string }

/** Whether the card is asked about its file: Raw, or a JSONL file's Rows, Table or Transcript, on screen, the first index
 *  done, not frozen, and not stopped for memory, which only the banner's Retry (`retry`) asks about. Rendered, Grid and
 *  Tree are asked too, only to learn that the file grew: they keep what they have until Refresh. */
export function follows(card: Card, retry = false): card is OpenCard {
  return card.kind === 'open' && !card.frozen && !card.opened.blank && (card.indexed || !!card.indexedOnce) &&
    (['raw', 'rows', 'table', 'transcript'].includes(card.lens ?? 'raw') || !retry && SNAPSHOT_LENSES.includes(card.lens ?? 'raw')) && !!card.cantFollow === retry
}

/** The card after an answer, or the same card when nothing changed: a file that doesn't grow re-renders nothing. */
export function followed(card: OpenCard, told: Told): OpenCard {
  if ('frozen' in told) return card.frozen ? card : { ...card, frozen: told.frozen }
  if ('memory' in told) return card.cantFollow ? card : { ...card, cantFollow: true }
  const was = card.size ?? card.opened.size, size = Math.max(was, told.size)
  return size === was && !card.cantFollow ? card : { ...card, size, cantFollow: undefined }
}

/**
 * A card's poll: each call is a tick, which asks `refresh` for the card on screen while the window is visible, when
 * `follows` says so, and only through the live view of that card's document. One request at a time. Never for a path
 * `networkPath` says is on a share: on Windows a UNC path or a mapped network drive, the decided rule; elsewhere it says
 * no path is. `tell` hears each answer; a Cancelled or Stale one asks again at the next tick.
 */
export function follower(core: Pick<CoreClient, 'call'>, shown: () => { card: Card; view?: ViewRef; visible: boolean },
  tell: (opened: Opened, told: Told) => void): (retry?: boolean) => Promise<void> {
  let busy = false
  const network = new WeakMap<Opened, Promise<boolean>>()
  return async (retry = false) => {
    const { card, view, visible } = shown()
    if (busy || !visible || !follows(card, retry) || !view || view.doc !== card.opened.doc || view.gen !== card.opened.gen) return
    busy = true
    const opened = card.opened
    try {
      let share = network.get(opened)
      if (!share) network.set(opened, share = core.call('networkPath', { path: card.path }).catch(() => true))
      if ((await share) && !retry) return // a click on Retry is one refresh, not polling
      tell(opened, await core.call('refresh', retry ? { view, retry } : { view }))
    } catch (e) {
      if (e instanceof CoreCallError && e.code === 'Memory') tell(opened, { memory: true })
      else if (e instanceof CoreCallError && e.code === 'Frozen') tell(opened, { frozen: e.message })
    } finally {
      busy = false
    }
  }
}
