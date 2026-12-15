// The lists that name the file types Typose opens are in four languages. This reads the others as text and fails when a
// type is on one list and missing from another. `app/shared/handoff.ts` stays its own list, since it says what may leave
// Typose: a type Typose opens is on one of its lists, or on `NOT_HANDED_OFF` here, and nothing puts it there by itself.
// install-check.ps1 checks the installer's list against the registry. A type missing from file-icon.tsx gets the plain icon.
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { canOpen, isExecutable, isWarned } from '../shared/handoff'

/** What `pattern` captures in a file of the repository, which has to match: a list that moved fails here. */
function captured(file: string, pattern: RegExp): string {
  const found = pattern.exec(readFileSync(new URL('../../' + file, import.meta.url), 'utf8'))
  if (!found) throw new Error(`${file} no longer holds ${pattern}`)
  return found[1]
}
const all = (text: string, each: RegExp): string[] => [...text.matchAll(each)].map((match) => match[1]).sort()

const opens = all(captured('core/typose-core/src/local/folder.rs', /fn supported\(name: &str\) -> bool \{[^[]*\[([^\]]*)\]/), /"(\w+)"/g)
const formats = [
  ...all(captured('core/typose-core/src/md.rs', /pub fn is_markdown\([^{]*\{([^}]*)\}/), /"(\w+)"/g),
  ...all(captured('core/typose-node/src/csv.rs', /fn supported\([^{]*\{([^}]*)\}/), /"(\w+)"/g),
  ...all(captured('core/typose-node/src/structured.rs', /fn format\([^{]*\{([\s\S]*?)_ => None/).replace(/=>.*/g, ''), /"(\w+)"/g)
].sort()

/** Source and settings files Typose shows as text. Open with… takes documents and media only (Z89), so it refuses these. */
const NOT_HANDED_OFF = ['c', 'cfg', 'cpp', 'css', 'h', 'hpp', 'ini', 'java', 'rs', 'sql', 'ts']
/** The programs and scripts Typose shows as text, which Open with… refuses as programs: one moved onto its list fails here. */
const PROGRAMS = ['js', 'ps1', 'py', 'sh']

it('every type with a view of its own is a type Typose opens, with a badge, and the installer registers it', () => {
  expect(formats.filter((type) => !opens.includes(type))).toEqual([])
  expect(all(captured('app/renderer/WorkspaceOverlay.tsx', /const BADGES[^{]*\{([^}]*)\}/), /(\w+):/g)).toEqual(formats)
  expect(all(captured('app/build/installer.nsh', /!macro typoseTypes MACRO([\s\S]*?)!macroend/), /\} (\w+)/g)).toEqual([...formats, 'log', 'txt'].sort())
})

it('a tool call’s path is drawn as a link for exactly the types the core opens', () => {
  expect(all(captured('app/renderer/card.ts', /TEXT_NAMES = \/\\\.\(([^)]*)\)\$\/i/), /(\w+)/g)).toEqual(opens)
})

it('Open with… takes every type Typose opens, but for programs, the warned types and the ones named here', () => {
  const refused = opens.filter((type) => !canOpen('a.' + type) && !isWarned('a.' + type))
  expect(refused).toEqual([...NOT_HANDED_OFF, ...PROGRAMS].sort())
  expect(refused.filter((type) => isExecutable('a.' + type))).toEqual(PROGRAMS)
})
