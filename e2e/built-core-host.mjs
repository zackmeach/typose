// Drives a built core host (a chunk under app/out/main) outside Electron, with stand-ins for the two ports the app gives
// it: main's parent port, which carries hand-off asks, and the page's MessagePort. Vitest runs the core host's
// TypeScript, so only a run like this sees what the bundler kept.
// node built-core-host.mjs <chunk> <Markdown file> <JSON list of inputs>
// It opens and renders the file, then sends each input to every input check: the reply from each, as JSON.
// A path input is a relative name, so a valid one is refused by nothing here but the file system.
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'

const [chunk, file, inputs] = process.argv.slice(2)
const waiting = new Map()
const settle = (key, reply) => { waiting.get(key)?.(reply); waiting.delete(key) }
const port = Object.assign(new EventEmitter(), { start() {}, postMessage: (reply) => settle(reply?.id, reply) })
process.parentPort = Object.assign(new EventEmitter(), { postMessage: (reply) => settle(`ask ${reply.handoff}`, reply) })
createRequire(import.meta.url)(chunk)
process.parentPort.emit('message', { data: { session: 1 }, ports: [port] })

let next = 0
const wait = (key, send) => new Promise((ok) => { waiting.set(key, ok); send() })
const call = (method, params) => { const id = ++next; return wait(id, () => port.emit('message', { data: { id, method, params } })) }
const handoff = (subject) => { const n = ++next; return wait(`ask ${n}`, () => process.parentPort.emit('message', { data: { handoff: n, subject } })) }

const surface = (await call('createSurface', {})).result
const { doc, gen, view } = (await call('open', { surface, path: file, count: 1, bytes: 0 })).result
await call('render', { doc, gen })
const replies = []
for (const input of JSON.parse(inputs)) replies.push({
  openLocal: await call('openLocal', { surface, doc, gen, count: 1, bytes: 0, target: input }),
  resolve: await call('resolve', { doc, gen, href: input }),
  fragment: await call('resolve', { doc, gen, href: `#typose-footnote:${input}` }),
  prepareImage: await call('prepareImage', { doc, gen, src: input }),
  handoffHref: await handoff({ session: 1, doc, gen, href: input }),
  handoffSrc: await handoff({ session: 1, doc, gen, src: input }),
  find: await call('sourceFindStart', { view, query: input, matchCase: false }),
  openPath: await call('open', { surface, path: input, count: 1, bytes: 0 }),
  addRoot: await call('addRoot', { path: input }),
  networkPath: await call('networkPath', { path: input })
})
// JSON escapes an unpaired surrogate (\ud800), so the replies cross the pipe intact.
process.stdout.write(JSON.stringify(replies))
