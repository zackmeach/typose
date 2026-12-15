import { expect, it } from 'vitest'
import { LensBudget } from './lens-budget'

it('keeps worker model and mounted UI charges additive and releases a locked/disposed model', async () => {
  const budget = new LensBudget({ call: async () => true }, 1, 1, 1, 10, 10)
  await budget.growModel(1, 100)
  await budget.reserveGrid(1, 32)
  expect(budget.snapshot()).toMatchObject({ model: 100, grid: 32, total: 142 })
  await budget.reserveGrid(1, 16)
  expect(budget.snapshot()).toMatchObject({ model: 100, grid: 32, total: 142 })
  await budget.growModel(1, -100)
  expect(budget.snapshot().total).toBe(42)
})

function pending() {
  let resolve!: (value: boolean) => void
  const promise = new Promise<boolean>((done) => { resolve = done })
  return { promise, resolve }
}

const settle = () => new Promise(done => setTimeout(done))

it('serializes Raw and Rendered requests and commits only confirmed shares', async () => {
  const calls: { doc: number; gen: number; bytes: number }[] = []
  const replies = [pending(), pending()]
  const core = { call: (_: 'reserve', params: { doc: number; gen: number; bytes: number }) => {
    calls.push(params)
    return replies[calls.length - 1].promise
  } }
  const budget = new LensBudget(core, 1, 7, 1, 10, 10)
  const raw = budget.reserveRaw(1, 20)
  const rendered = budget.reserveRendered(1, 30)
  await Promise.resolve()
  expect(calls).toEqual([{ doc: 7, gen: 1, bytes: 20 }])
  expect(budget.rawReserved).toBe(10)
  replies[0].resolve(true)
  await raw
  await Promise.resolve()
  expect(calls[1]).toEqual({ doc: 7, gen: 1, bytes: 50 })
  expect(budget.snapshot()).toMatchObject({ raw: 20, rendered: 0, total: 20 })
  replies[1].resolve(false)
  expect(await rendered).toBe(false)
  expect(budget.snapshot()).toMatchObject({ raw: 20, rendered: 0, total: 20 })
})

it('a Raw resize or shrink cannot erase the retained Rendered share', async () => {
  const totals: number[] = []
  const budget = new LensBudget({ call: async (_, p) => { totals.push(p.bytes); return true } }, 1, 1, 1, 10, 10)
  await budget.reserveRendered(1, 100)
  await budget.reserveRaw(1, 20)
  await budget.reserveRaw(1, 5)
  expect(totals).toEqual([110, 120, 105])
  expect(budget.snapshot()).toMatchObject({ raw: 5, rendered: 100, total: 105 })
})

it('simultaneous image leases add, survive lens switches, and enter the retired allowance once', async () => {
  const totals: number[] = []
  const budget = new LensBudget({ call: async (_, p) => { totals.push(p.bytes); return true } }, 1, 1, 1, 10, 10)
  await budget.reserveRendered(1, 100)
  expect(await Promise.all([budget.growRendered(1, 20), budget.growRendered(1, 30)])).toEqual([true, true])
  await budget.reserveRaw(1, 5)
  await budget.ensureRendered(1, 100)
  expect(totals).toEqual([110, 130, 160, 155])
  expect(budget.snapshot().rendered).toBe(150)
  expect(budget.reloadReservation(10).bytes).toBe(310)
})

it('a generation change bypasses an old pending response without letting it alter new shares', async () => {
  const old = pending()
  const calls: { doc: number; gen: number; bytes: number }[] = []
  const budget = new LensBudget({ call: (_, p) => {
    const gen = 'view' in p ? p.view.gen : p.gen
    const doc = 'view' in p ? p.view.doc : p.doc
    calls.push({ doc, gen, bytes: p.bytes })
    return gen === 1 ? old.promise : Promise.resolve(true)
  } }, 4, 1, 1, 10, 10)
  const earlier = budget.reserveRendered(1, 30)
  await Promise.resolve()
  const plan = budget.reloadReservation(15)
  expect(budget.adopt(2, 40, plan)).toBe(true)
  expect(await budget.reserveRendered(2, 35)).toBe(true)
  expect(calls).toEqual([{ doc: 1, gen: 1, bytes: 40 }, { doc: 1, gen: 2, bytes: 50 }])
  old.resolve(true)
  expect(await earlier).toBe(false)
  expect(budget.snapshot()).toEqual({ generation: 2, raw: 15, rendered: 35, grid: 0, retired: 0, total: 50 })
  expect(await budget.reserveRaw(1, 900)).toBe(false)
  expect(budget.adopt(3, 1000, plan)).toBe(false)
})

it('a hand-off snapshots the retired tree without a grant still in flight; that one and a later one wait, and go on once it fails', async () => {
  const delayed = pending(), totals: number[] = []
  let delay = false
  const budget = new LensBudget({ call: async (_, p) => { totals.push(p.bytes); return delay ? delayed.promise : true } }, 1, 1, 1, 10, 10)
  await budget.reserveRendered(1, 100)
  delay = true
  const growing = budget.growRendered(1, 50)
  await Promise.resolve()
  const plan = budget.reloadReservation(10)
  delayed.resolve(true)
  delay = false
  const later = budget.growRendered(1, 30)
  await settle()
  expect(plan.retiredTreeMax).toBe(100)
  expect(budget.snapshot().rendered).toBe(100)
  expect(totals).toEqual([110, 160])
  budget.cancelTransition(plan)
  expect(await Promise.all([growing, later])).toEqual([true, true])
  expect(totals).toEqual([110, 160, 190])
  expect(budget.snapshot().rendered).toBe(180)
})

it('a grant that comes in a hand-off is what the core holds: asking for the figure before it reaches the core', async () => {
  const delayed = pending(), totals: number[] = []
  const budget = new LensBudget({ call: (_, p) => { totals.push(p.bytes); return totals.length === 1 ? delayed.promise : Promise.resolve(true) } }, 1, 1, 1, 10, 10)
  const asked = budget.reserveRaw(1, 20)
  await settle()
  const plan = budget.reloadReservation(10)
  expect(await asked).toBe(false)
  delayed.resolve(true)
  await settle()
  expect(budget.snapshot()).toMatchObject({ raw: 10, total: 20 })
  budget.cancelTransition(plan)
  expect(await budget.reserveRaw(1, 10)).toBe(true)
  expect(totals).toEqual([20, 10])
  expect(budget.snapshot()).toMatchObject({ raw: 10, total: 10 })
})

it('a Raw shrink the core grants in a hand-off is Raw\'s share after it, so a later Raw never takes the old one as held', async () => {
  const delayed = pending(), totals: number[] = []
  const budget = new LensBudget({ call: (_, p) => { totals.push(p.bytes); return totals.length === 1 ? delayed.promise : Promise.resolve(true) } }, 1, 1, 1, 20, 20)
  const asked = budget.reserveRaw(1, 10)
  await settle()
  const plan = budget.reloadReservation(10)
  expect(await asked).toBe(false)
  delayed.resolve(true)
  await settle()
  budget.cancelTransition(plan)
  expect(budget.snapshot()).toMatchObject({ raw: 10, total: 10 })
  expect(totals).toEqual([10])
})

it('what a holder gives back while a hand-off that fails is out is off the ledger after it', async () => {
  const totals: number[] = []
  const budget = new LensBudget({ call: async (_, p) => { totals.push(p.bytes); return true } }, 1, 1, 1, 10, 10)
  await budget.growModel(1, 64)
  await budget.reserveCopy(1, 32)
  const plan = budget.reloadReservation(10)
  const given = [budget.growModel(1, -64), budget.reserveCopy(1, 0)]
  budget.cancelTransition(plan)
  expect(await Promise.all(given)).toEqual([true, true])
  expect(totals.at(-1)).toBe(10)
  expect(budget.snapshot().total).toBe(10)
})

it.each(['adopted', 'invalidated'])('a share asked for in a hand-off is refused, and never asked of the ledger, once its generation is %s', async end => {
  const totals: number[] = []
  const budget = new LensBudget({ call: async (_, p) => { totals.push(p.bytes); return true } }, 1, 1, 1, 10, 10)
  const plan = budget.reloadReservation(10)
  const asked = [budget.growRendered(1, 50), budget.reserveCopy(1, 5)]
  await settle()
  if (end === 'adopted') expect(budget.adopt(2, plan.bytes, plan)).toBe(true)
  else budget.invalidate()
  expect(await Promise.all(asked)).toEqual([false, false])
  expect(totals).toEqual([])
})

it("a hand-off refuses Raw's share at once, behind one that waits too, and one whose answer comes in it: Raw shows what it holds", async () => {
  const delayed = pending()
  const budget = new LensBudget({ call: () => delayed.promise }, 1, 1, 1, 10, 10)
  const asked = budget.reserveRaw(1, 20)
  await settle()
  const plan = budget.reloadReservation(10)
  delayed.resolve(true)
  expect(await asked).toBe(false)
  const image = budget.growRendered(1, 50)
  expect(await budget.reserveRaw(1, 20)).toBe(false)
  budget.cancelTransition(plan)
  expect(await image).toBe(true)
  expect(await budget.reserveRaw(1, 20)).toBe(true)
  expect(budget.snapshot()).toMatchObject({ raw: 20, rendered: 50, total: 70 })
})

it('is frozen while a hand-off is out and once its generation is gone, not when the ledger refuses a share', async () => {
  const budget = new LensBudget({ call: async () => false }, 1, 1, 1, 10, 10)
  expect(await budget.reserveGrid(1, 32)).toBe(false)
  expect(budget.frozen(1)).toBe(false)
  const refused = budget.reloadReservation(10)
  expect(budget.frozen(1)).toBe(true)
  budget.cancelTransition(refused)
  expect(budget.frozen(1)).toBe(false)
  const next = budget.reloadReservation(10)
  expect(budget.adopt(2, next.bytes, next)).toBe(true)
  expect([budget.frozen(1), budget.frozen(2)]).toEqual([true, false])
  budget.invalidate()
  expect(budget.frozen(2)).toBe(true)
})

it('stays frozen until every hand-off plan out has ended, whichever ends first', async () => {
  const totals: number[] = []
  const budget = new LensBudget({ call: async (_, p) => { totals.push(p.bytes); return true } }, 1, 1, 1, 10, 10)
  for (const [first, second, bytes] of [[0, 1, 32], [1, 0, 64]]) {
    const before = [...totals], plans = [budget.reloadReservation(10)], asked = budget.reserveGrid(1, bytes)
    await settle() // it waits on the first plan when the second goes out
    plans.push(budget.reloadReservation(10))
    budget.cancelTransition(plans[first])
    budget.cancelTransition(plans[first])
    await settle()
    expect(budget.frozen(1)).toBe(true)
    expect(totals).toEqual(before)
    budget.cancelTransition(plans[second])
    expect(budget.frozen(1)).toBe(false)
    expect(await asked).toBe(true)
    expect(totals).toEqual([...before, 10 + bytes])
  }
})

it('an adopted Reload ends every plan of its generation; an earlier plan neither adopts nor thaws the next one', () => {
  const budget = new LensBudget({ call: async () => true }, 1, 1, 1, 10, 10)
  const earlier = budget.reloadReservation(10)
  const later = budget.reloadReservation(10)
  expect(budget.adopt(2, later.bytes, earlier)).toBe(false)
  expect(budget.adopt(2, later.bytes, later)).toBe(true)
  expect(budget.frozen(2)).toBe(false)
  const next = budget.reloadReservation(10)
  budget.cancelTransition(earlier)
  expect(budget.frozen(2)).toBe(true)
  budget.cancelTransition(next)
  expect(budget.frozen(2)).toBe(false)
})

it('repeated Reload keeps Raw and the maximum retired tree separate, with bounded totals', async () => {
  const budget = new LensBudget({ call: async () => true }, 1, 1, 1, 10, 10)
  await budget.reserveRendered(1, 100)
  for (let gen = 2; gen <= 6; gen++) {
    const plan = budget.reloadReservation(10)
    expect(plan.bytes).toBe(210)
    expect(budget.adopt(gen, budget.snapshot().total, plan)).toBe(true)
    expect(budget.rawReserved).toBe(10)
    await budget.reserveRendered(gen, 100)
    expect(budget.retiredTreeMax).toBe(100)
    expect(budget.snapshot()).toEqual({ generation: gen, raw: 10, rendered: 100, grid: 0, retired: 200, total: 310 })
  }
  budget.invalidate()
  expect(await budget.reserveRaw(6, 50)).toBe(false)
})

it('a replacement carries the maximum Rendered allowance separately from Raw through resize and Reload', async () => {
  const totals: number[] = []
  const budget = new LensBudget({ call: async (_, p) => { totals.push(p.bytes); return true } }, 2, 1, 1, 10, 210, 100)
  expect(budget.snapshot()).toEqual({ generation: 1, raw: 10, rendered: 0, grid: 0, retired: 200, total: 210 })
  await budget.reserveRaw(1, 5)
  await budget.reserveRendered(1, 30)
  const plan = budget.reloadReservation(10)
  expect(plan.bytes).toBe(210)
  expect(budget.adopt(2, 235, plan)).toBe(true)
  await budget.reserveRaw(2, 5)
  expect(totals).toEqual([205, 235, 205])
  expect(budget.snapshot()).toEqual({ generation: 2, raw: 5, rendered: 0, grid: 0, retired: 200, total: 205 })
})

it('Grid peak stays paid through Raw switches and a refused Reload, then enters retirement on adoption', async () => {
  const totals: number[] = []
  const budget = new LensBudget({ call: async (_, p) => { totals.push(p.bytes); return true } }, 1, 4, 1, 10, 10)
  await budget.reserveGrid(1, 80)
  await budget.reserveRaw(1, 15)
  await budget.reserveGrid(1, 20)
  expect(budget.snapshot()).toMatchObject({ raw: 15, grid: 80, total: 95 })
  const refused = budget.reloadReservation(20)
  expect(refused.bytes).toBe(180)
  budget.cancelTransition(refused)
  expect(budget.snapshot()).toMatchObject({ grid: 80, total: 95 })
  await budget.reserveRaw(1, 10)
  const next = budget.reloadReservation(20)
  expect(budget.adopt(2, next.bytes, next)).toBe(true)
  expect(budget.snapshot()).toMatchObject({ raw: 20, grid: 0, retired: 160, total: 180 })
  await budget.reserveGrid(2, 60)
  expect(budget.snapshot()).toMatchObject({ raw: 20, grid: 60, retired: 160, total: 240 })
  expect(totals).toEqual([90, 95, 90, 240])
})

it('Find has an independent charged share and retires with the replaced view', async () => {
  const totals: number[] = []
  const budget = new LensBudget({ call: async (_, params) => { totals.push(params.bytes); return true } }, 1, 1, 1, 10, 10)
  expect(await budget.reserveSearch(1, 40)).toBe(true)
  await budget.reserveRaw(1, 20)
  await budget.reserveRendered(1, 30)
  expect(budget.snapshot()).toMatchObject({ raw: 20, rendered: 30, search: 40, total: 90 })
  const transition = budget.reloadReservation(10)
  expect(transition.bytes).toBe(150)
  const closed = budget.reserveSearch(1, 0)
  budget.cancelTransition(transition)
  expect(await closed).toBe(true)
  expect(budget.snapshot().total).toBe(50)
  expect(totals).toEqual([50, 60, 90, 50])
})

it('large copies reserve a transient share, release it, and retire only while buffers are pending', async () => {
  const totals: number[] = []
  const budget = new LensBudget({ call: async (_, params) => { totals.push(params.bytes); return true } }, 1, 1, 1, 20, 20)
  await budget.reserveGrid(1, 100)
  expect(await budget.reserveCopy(1, 12 << 20)).toBe(true)
  expect(budget.snapshot()).toMatchObject({ grid: 100, copy: 12 << 20, total: 20 + 100 + (12 << 20) })
  expect(await budget.reserveCopy(1, 13 << 20)).toBe(true)
  expect(budget.snapshot().total).toBe(20 + 100 + (13 << 20))
  expect(await budget.reserveCopy(1, 0)).toBe(true)
  expect(budget.snapshot().total).toBe(120)
  expect(await budget.reserveCopy(1, 13 << 20)).toBe(true)
  expect(budget.reloadReservation(20).retiredTreeMax).toBe(100 + (13 << 20))
  const given = budget.reserveCopy(1, 0)
  const next = budget.reloadReservation(20)
  expect(budget.adopt(2, next.bytes, next)).toBe(true)
  expect(await given).toBe(false)
  expect(budget.snapshot()).toMatchObject({ grid: 0, retired: 2 * (100 + (13 << 20)) })
  expect(budget.snapshot()).not.toHaveProperty('copy')
  expect(totals).toEqual([120, 20 + 100 + (12 << 20), 20 + 100 + (13 << 20), 120, 20 + 100 + (13 << 20)])
})

it("a hand-off refuses Raw's share at once when it is still queued behind one that waits, and what Raw gives back there counts after it", async () => {
  const delayed = pending()
  const budget = new LensBudget({ call: () => delayed.promise }, 1, 1, 1, 10, 10)
  const model = budget.growModel(1, 50)
  const sized = budget.reserveRaw(1, 20)
  const released = budget.reserveRaw(1, 0)
  await settle()
  const plan = budget.reloadReservation(10)
  delayed.resolve(true)
  expect(await Promise.all([sized, released])).toEqual([false, false]) // the plan is still out
  budget.cancelTransition(plan)
  expect(await model).toBe(true)
  await settle()
  expect(budget.snapshot()).toMatchObject({ raw: 0, model: 50, total: 50 })
})

it('a print refused half-way gives back what it held, not what it asked for', async () => {
  const budget = new LensBudget({ call: async (_, p) => p.bytes <= 100 }, 1, 1, 1, 10, 10)
  const reserve = budget.printCharge(1)
  expect([await reserve(50), await reserve(200), await reserve(0)]).toEqual([true, false, true])
  expect(budget.snapshot().total).toBe(10)
})
