import { expect, it } from 'vitest'
import { linkGesture } from './reader-window'

it('Ctrl or Cmd opens a link as a tab, with Shift held too; Shift alone opens it to the side', () => {
  const mode = (ctrlKey: boolean, metaKey: boolean, shiftKey: boolean) => linkGesture({ ctrlKey, metaKey, shiftKey }, {} as HTMLElement).mode
  expect([mode(false, false, false), mode(true, false, false), mode(false, true, false), mode(false, false, true), mode(true, false, true), mode(false, true, true)])
    .toEqual(['peek', 'tab', 'tab', 'side', 'tab', 'tab'])
})
