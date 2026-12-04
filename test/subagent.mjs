// Sub-agent tree checks for both halves (`node test/subagent.mjs`).
//
// Host side: the seed floor keeps inherited fork history out of the fold, and
// `collectChildren` turns a session's lineage into priced bucket payloads,
// skipping ordinary forks, empty children and unreadable ones.
// Client side: `summarizeTree` prices those payloads with the same card and
// adds them to the parent without touching the parent's own total.
import { readFileSync } from 'node:fs'
import { apply, __test as hostTest } from '../index.js'

let failures = 0

function check(name, actual, expected) {
  const ok = typeof expected === 'number' ? Math.abs(actual - expected) < 1e-9 : actual === expected
  if (!ok) failures += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${actual}`)
}

const { collectChildren } = hostTest
const CARD = { preset: 'aliyun-payg', currency: 'CNY', utcOffsetMinutes: 480, models: [] }

const MIN = 60_000
// Thursday 10:00 Beijing: inside the default 08:00-22:00 peak window.
const PEAK = Math.floor(Date.UTC(2026, 11, 3, 2, 0, 0) / MIN)
const FLASH_MODEL = 'deepseek-v4.1-flash-1017'

function buckets(hit, miss, out) {
  return [{ model: FLASH_MODEL, name: 'DeepSeek Flash', minutes: [[PEAK, hit, miss, out]] }]
}

// ------------------------------------------------------- host fold seed floor

const captured = {}
await apply({
  get: () => undefined,
  // No browser carrier here: the route child never starts.
  inject: () => {},
  sessionProjections: {
    register: async (definition) => {
      captured.definition = definition
      return { dispose: async () => {} }
    },
  },
}, undefined)

function header(model, time) {
  return { type: 'request/header', seq: 0, time, data: { header: { config: { provider: 'aliyun', model } }, reason: 'initial' } }
}

function message(seq, usage, time) {
  return { type: 'assistant/message', seq, time, data: { turn: 0, step: seq, message: {}, stream: [], usage } }
}

{
  const def = captured.definition
  const T0 = Date.UTC(2026, 11, 3, 2, 0, 0)
  // A seeded log: events 0..2 were inherited from the ancestor that billed them.
  const seeded = def.init({}, 3)
  let state = seeded
  state = def.apply(state, { ...header(FLASH_MODEL, T0), seq: 0 })
  state = def.apply(state, message(1, { inputTokens: 1_000_000, outputTokens: 0 }, T0))
  state = def.apply(state, { ...header(FLASH_MODEL, T0), seq: 3 })
  state = def.apply(state, message(4, { inputTokens: 500_000, outputTokens: 0 }, T0))
  const view = def.wire.view(state)
  check('inherited prefix is not billed again', view.models[0].minutes[0][2], 500_000)
  check('own suffix still billed', view.models[0].minutes.length, 1)
  check('state version bumped for the floor', def.stateVersion, 8)

  const plain = def.init({}, 0)
  const plainState = def.apply(def.apply(plain, { ...header(FLASH_MODEL, T0), seq: 0 }), message(1, { inputTokens: 700, outputTokens: 0 }, T0))
  check('an unseeded log bills from the start', def.wire.view(plainState).models[0].minutes[0][2], 700)
}

// -------------------------------------------------------------- host listing

function headerOf(id, origin) {
  return { header: { id, origin } }
}

const TRACE = {
  descendants: [
    {
      session: headerOf('child-1', 'subagent'),
      descendants: [{ session: headerOf('child-2', 'subagent'), descendants: [] }],
    },
    // An ordinary fork leads its own tree and must not be billed here.
    { session: headerOf('fork-1', undefined), descendants: [] },
  ],
}

const VIEWS = {
  'child-1': { currency: 'CNY', defaultCard: null, models: buckets(0, 1_000_000, 0) },
  // No billed minute: the child never called a model, so it has no row to show.
  'child-2': { currency: 'CNY', defaultCard: null, models: [] },
}

let disposed = 0

function ctxWith({ trace = async () => TRACE, observe, catalog = async () => CATALOG, title = async () => undefined } = {}) {
  const query = {
    traceSession: trace,
    observeSession: observe === undefined
      ? async id => ({
        projections: { asOfSeq: 1, values: { sessionCost: VIEWS[id] } },
        [Symbol.dispose]() { disposed += 1 },
      })
      : observe,
    readTitle: title,
  }
  return {
    get: name => (name === 'sessionQuery' ? query : name === 'subagents' ? { listDescendants: catalog } : undefined),
  }
}

const CATALOG = [
  { kind: 'child', id: 'child-1', parentId: 'root', depth: 1, path: 'lead/agent-1', name: 'agent-1', activity: 'running', mode: 'continuable' },
  { kind: 'diagnostic', id: 'child-9', reason: 'corrupt' },
]

{
  const result = await collectChildren(ctxWith(), 'root', CARD)
  check('sub-agent children listed', result.children.length, 1)
  check('empty child dropped', result.children.some(child => child.id === 'child-2'), false)
  check('ordinary fork skipped', result.children.some(child => child.id === 'fork-1'), false)
  check('name from catalog', result.children[0].name, 'agent-1')
  check('path from catalog', result.children[0].path, 'lead/agent-1')
  check('activity from catalog', result.children[0].activity, 'running')
  check('depth kept', result.children[0].depth, 1)
  check('buckets kept', result.children[0].models[0].minutes[0][2], 1_000_000)
  check('currency reported', result.currency, 'CNY')
  check('every observation released', disposed, 2)
}

// A child the catalog does not name falls back to its session title.
{
  disposed = 0
  const ctx = ctxWith({ catalog: async () => [], title: async id => ({ title: `title of ${id}` }) })
  const result = await collectChildren(ctx, 'root', CARD)
  check('title fallback names the child', result.children[0].name, 'title of child-1')
}

// One unreadable child must not hide the others.
{
  const observe = async (id) => {
    if (id === 'child-1') throw new Error('corrupt log')
    return { projections: { values: { sessionCost: VIEWS[id] } }, [Symbol.dispose]() {} }
  }
  const result = await collectChildren(ctxWith({ observe }), 'root', CARD)
  check('broken child skipped', result.children.length, 0)
}

// Discovery degrades without the sub-agent services or the lineage read.
{
  const bare = { get: () => undefined }
  const result = await collectChildren(bare, 'root', CARD)
  check('no services yields no children', result.children.length, 0)
  check('no services yields a reason', result.reason, 'session-query-unavailable')

  const down = ctxWith({ trace: async () => { throw new Error('corpus unreadable') } })
  const failed = await collectChildren(down, 'root', CARD)
  check('lineage failure reported', failed.reason, 'lineage-unavailable')

  // The catalog is optional enrichment only.
  const noCatalog = {
    get: name => (name === 'sessionQuery'
      ? {
        traceSession: async () => TRACE,
        observeSession: async id => ({ projections: { values: { sessionCost: VIEWS[id] } }, [Symbol.dispose]() {} }),
        readTitle: async () => undefined,
      }
      : undefined),
  }
  const enriched = await collectChildren(noCatalog, 'root', CARD)
  check('catalog-less profile still lists the child', enriched.children.length, 1)
  check('catalog-less profile falls back to a short id', enriched.children[0].name, 'child-1')
}

// ------------------------------------------------------------ route wiring

{
  const services = {
    sessionQuery: {
      traceSession: async () => TRACE,
      observeSession: async id => ({ projections: { values: { sessionCost: VIEWS[id] } }, [Symbol.dispose]() {} }),
      readTitle: async () => undefined,
    },
    subagents: { listDescendants: async () => CATALOG },
  }
  const routes = []
  const webServer = { register: route => { routes.push(route); return () => {} } }
  const injected = []
  const applyCtx = {
    get: name => services[name],
    effect: run => run(),
    sessionProjections: { register: async () => ({ dispose: async () => {} }) },
    // The routes live behind an injected child so a late web carrier still binds.
    inject: (deps, callback) => {
      injected.push(deps)
      callback({ webServer, effect: run => run(), get: name => services[name] })
    },
  }
  await apply(applyCtx, undefined)
  check('routes wait for the web carrier', injected.length, 1)
  check('web carrier injected', injected[0].join(','), 'webServer')
  check('routes registered', routes.length, 2)
  check('card route registered', routes[0].path, '/api/session-cost/card')
  check('children route registered', routes[1].path, '/api/session-cost/children')
  check('children route is exact', routes[1].kind, 'exact')

  const call = async (method, url) => {
    let status = 0
    let body = ''
    const response = {
      set statusCode(value) { status = value },
      get statusCode() { return status },
      setHeader() {},
      end(payload) { body = payload },
    }
    await routes[1].handler({ method, url }, response)
    return { status, body }
  }

  const ok = await call('GET', '/api/session-cost/children?session=root')
  check('children handler answers 200', ok.status, 200)
  const parsed = JSON.parse(ok.body)
  check('children handler returns the child', parsed.children.length, 1)
  check('children handler names the child', parsed.children[0].name, 'agent-1')

  const missing = await call('GET', '/api/session-cost/children')
  check('missing session rejects', missing.status, 400)

  const wrongMethod = await call('POST', '/api/session-cost/children?session=root')
  check('write method rejects', wrongMethod.status, 405)
}

// --------------------------------------------------------- client summation

const fakeReact = {
  createElement: () => null,
  useState: (value) => [value, () => {}],
  useEffect: () => {},
  useRef: (value) => ({ current: value === undefined ? null : value }),
  Component: class { constructor(props) { this.props = props } },
}

let handle = null

function requireStub(id) {
  if (id === 'react') return fakeReact
  throw new Error(`unexpected require: ${id}`)
}

const windowStub = {
  __ModuleLoader__: { load: ({ factory }) => { handle = factory(requireStub) } },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
}

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
// eslint-disable-next-line no-new-func
new Function('window', source)(windowStub)
const { summarizeTree, normalizeCard, priceSession } = handle.__test

const card = normalizeCard({
  preset: 'aliyun-payg',
  currency: 'CNY',
  utcOffsetMinutes: 480,
  models: [{
    match: 'flash',
    label: 'Flash',
    peakEnabled: true,
    peakWindows: ['08:00-22:00'],
    holidayEnabled: true,
    holidays: [0, 6],
    cacheHit: { peak: 0.04, offPeak: 0.02 },
    cacheMiss: { peak: 2, offPeak: 1 },
    output: { peak: 8, offPeak: 4 },
  }],
}, { currency: 'CNY', utcOffsetMinutes: 480, models: [] })

const PARENT = { currency: 'CNY', models: buckets(0, 1_000_000, 0) }
const OWN = priceSession(PARENT, card).totalCost
check('parent priced alone', OWN, 2)

{
  const tree = summarizeTree(PARENT, [], card)
  check('no children keeps one row set', tree.rows.length, 0)
  check('no children leaves the total unchanged', tree.grandTotal, tree.self.totalCost)
}

{
  const children = [
    { id: 'child-1', name: 'agent-1', depth: 1, activity: 'running', models: buckets(0, 0, 1_000_000) },
    { id: 'child-2', name: 'reviewer', depth: 2, path: 'lead/agent-1/reviewer', activity: 'inactive', models: buckets(0, 250_000, 0) },
    { id: 'child-3', name: 'empty', depth: 1, activity: 'inactive', models: [] },
  ]
  const tree = summarizeTree(PARENT, children, card)
  check('child rows priced', tree.rows.length, 2)
  check('child output cost', tree.rows[0].cost, 8)
  check('nested child keeps its depth', tree.rows[1].depth, 2)
  check('nested child cost', tree.rows[1].cost, 0.5)
  check('running flag carried', tree.rows[0].running, true)
  check('empty child dropped', tree.rows.some(row => row.id === 'child-3'), false)
  check('child total', tree.childCost, 8.5)
  check('grand total adds children', tree.grandTotal, 10.5)
  check('parent total untouched', tree.self.totalCost, OWN)
}

// An unpriced child model keeps its row but reports no money.
{
  const children = [{ id: 'child-9', name: 'mystery', depth: 1, models: [{ model: 'mystery-1', name: 'mystery-1', minutes: [[PEAK, 0, 10_000, 0]] }] }]
  const tree = summarizeTree(PARENT, children, card)
  check('unpriced child kept', tree.rows.length, 1)
  check('unpriced child flagged', tree.rows[0].priced, false)
  check('unpriced child adds nothing', tree.childCost, 0)
  check('grand total stays parent-only', tree.grandTotal, OWN)
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)