import type { RefObject } from 'react'
import type { CapturedLocation, HandoffSubject, Hello, Opened, SurfaceRef } from '../shared/protocol'
import type { CoreClient } from './core'
import type { RootView } from './folders'
import type { SavedLocation, TabId, WorkspaceMetadataQueue, WorkspaceStore, WorkspaceTab } from './workspace'
import type { WorkspaceBudget } from './workspace-budget'
import type { SessionCard } from '../shared/session'

export interface ReaderGroup { id: string; workspace: WorkspaceStore; weight: number }
export interface ClosedLocation { entry: SavedLocation; index: number; cardId: string }
export interface LocalGesture { mode: 'peek' | 'tab' | 'side'; trigger: HTMLElement }
/** Which way a link opens (brief §4.4), in every lens: Ctrl or Cmd wins over Shift. */
export const linkGesture = (event: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'>, trigger: HTMLElement): LocalGesture =>
  ({ mode: event.ctrlKey || event.metaKey ? 'tab' : event.shiftKey ? 'side' : 'peek', trigger })
export interface ReaderHandle {
  ready(): Promise<void>
  open(path: string): void
  openChild(root: string, node: string): Promise<void>
  /** `tool`: `target` is a tool call's absolute path, which opens through an open folder, not through `source`. */
  openDerived(source: Opened, target: string, path: string, tool?: true): Promise<boolean>
  navigateLocal(source: Opened, target: string, path: string, tool?: true): Promise<boolean>
  /** True when the dialog chose a file. */
  pick(): Promise<boolean>
  reload(): Promise<void>
  close(): Promise<void>
  reopen(): Promise<void>
  clearClosed(): void
  cycle(step: number): void
  find(action: 'open' | 'next' | 'previous' | 'close'): boolean
  goTo(): void
  copy(): Promise<boolean>
  print(): void
  switchLens(): void
  handOff(kind: 'copy' | 'show' | 'open'): void
  /** The warning sheet, for an HTML, SVG or XML file named elsewhere (the sidebar's Open with…). */
  warnHandOff(name: string, path: string | undefined, subject: HandoffSubject): void
  /** A notice for the tab selected now: it shows on that tab only. */
  notice(text: string): void
  captureSession(): Promise<SessionCard | null>
  restoreSession(card: SessionCard): Promise<void>
  capture(): Promise<SavedLocation | null>
  restore(entry: SavedLocation): Promise<boolean>
  detach(closing: boolean): Promise<number>
  prepareRetirement(): { bytes: number; cancel(): void }
  resume(): Promise<void>
  activateSelected(): Promise<void>
  surface(): SurfaceRef | null
  busy(): boolean
}

/** Window-owned resources shared by the current reader cards; no document payload lives here. */
export interface ReaderWindow {
  settings?: import('../shared/settings').Settings
  core: CoreClient
  hello: RefObject<Hello | null>
  groups: RefObject<readonly ReaderGroup[]>
  closed: RefObject<ClosedLocation[]>
  folders: RefObject<readonly RootView[]>
  pendingFolders: RefObject<Map<symbol, number>>
  budget: RefObject<WorkspaceBudget | null>
  queue: WorkspaceMetadataQueue
  pendingWorkspace: RefObject<Map<TabId, { units: number }>>
  pendingNative: RefObject<Set<symbol>>
  pendingHistory: Map<string, number>
  recharged: RefObject<boolean>
  paid(): Promise<boolean>
  charge(owner: WorkspaceStore | null, tabs: readonly Pick<WorkspaceTab, 'key' | 'path'>[] | null, current: () => boolean): Promise<boolean>
  release(): void
  releaseLocation(location: CapturedLocation): void
  notice(message: string): void
  opened(): void
  /** A folder a launch or drop named: added as Open folder… adds a root. */
  addFolder(path: string): Promise<void>
  openLink(cardId: string, source: Opened, target: string, path: string, gesture: LocalGesture, tool?: true): Promise<boolean>
  report(cardId: string, title: string, folderNode?: string): void
  register(cardId: string, handle: ReaderHandle): () => void
}
