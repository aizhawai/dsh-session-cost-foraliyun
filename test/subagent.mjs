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
  check('complete listing reports no unreadable child', result.omitted?.unreadable, 0)
  check('complete listing reports no truncated child', result.omitted?.truncated, 0)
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
  check('broken child is counted as omitted', result.omitted?.unreadable, 1)
}

// More than the 40-child display cap: the extra rows are reported, not hidden.
{
  const many = Array.from({ length: 43 }, (_, index) => ({ session: headerOf(`bulk-${index}`, 'subagent'), descendants: [] }))
  const observe = async () => ({
    projections: { values: { sessionCost: { currency: 'CNY', defaultCard: null, models: buckets(0, 1_000_000, 0) } } },
    [Symbol.dispose]() {},
  })
  const result = await collectChildren(ctxWith({ trace: async () => ({ descendants: many }), observe, catalog: async () => [] }), 'root', CARD)
  check('child listing keeps the 40-row cap', result.children.length, 40)
  check('children beyond the cap are reported as truncated', result.omitted?.truncated, 3)
  check('truncated listing reports no unreadable child', result.omitted?.unreadable, 0)
}

// Empty children skipped before the cap must not be reported as truncated.
{
  const many = Array.from({ length: 42 }, (_, index) => ({ session: headerOf(`sparse-${index}`, 'subagent'), descendants: [] }))
  const observe = async (id) => {
    const empty = id === 'sparse-0' || id === 'sparse-1'
    return {
      projections: { values: { sessionCost: { currency: 'CNY', defaultCard: null, models: empty ? [] : buckets(0, 1_000_000, 0) } } },
      [Symbol.dispose]() {},
    }
  }
  const result = await collectChildren(ctxWith({ trace: async () => ({ descendants: many }), observe, catalog: async () => [] }), 'root', CARD)
  check('empty children before the cap leave room for every billable child', result.children.length, 40)
  check('skipped empty children are not mislabeled as truncated', result.omitted?.truncated, 0)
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
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  useState: (value) => [value, () => {}],
  useEffect: () => {},
  useMemo: (factory) => factory(),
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
const {
  summarizeTree, normalizeCard, priceSession, presentTotal,
  treePollDelay, initialTreeState, nextTreeState,
} = handle.__test
const readTotal = (...args) => (typeof presentTotal === 'function'
  ? presentTotal(...args)
  : { kind: undefined, text: undefined, amount: undefined, partialCount: undefined })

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
check('displayed main total is carried into the tree', tree.display?.mainCost, 2)
check('displayed child rows add to displayed child total', tree.rows.reduce((total, row) => total + row.displayCost, 0), tree.display?.childCost)
check('displayed child total is 8.5', tree.display?.childCost, 8.5)
check('displayed grand total adds displayed main and child totals', tree.display?.grandTotal, 10.5)
check('fully priced tree has no unpriced children', tree.unpricedChildren, 0)
}

// An unpriced child model keeps its row but reports no money.
{
  const children = [{ id: 'child-9', name: 'mystery', depth: 1, models: [{ model: 'mystery-1', name: 'mystery-1', minutes: [[PEAK, 0, 10_000, 0]] }] }]
  const tree = summarizeTree(PARENT, children, card)
  check('unpriced child kept', tree.rows.length, 1)
  check('unpriced child flagged', tree.rows[0].priced, false)
  check('unpriced child adds nothing', tree.childCost, 0)
  check('grand total stays parent-only', tree.grandTotal, OWN)
  check('unpriced child is counted for the total status', tree.unpricedChildren, 1)
  check('displayed grand total stays parent-only', tree.display?.grandTotal, 2)
}

// Displayed sub-agent rows are rounded first and their displayed sum is the subtotal.
{
  const tiny = 1_000 // 0.00004 CNY at peak cache-hit rates.
  const tinyParent = { currency: 'CNY', models: buckets(tiny, 0, 0) }
  const tinyChildren = [
    { id: 'tiny-1', name: 'tiny-1', depth: 1, models: buckets(tiny, 0, 0) },
    { id: 'tiny-2', name: 'tiny-2', depth: 1, models: buckets(tiny, 0, 0) },
  ]
  const tree = summarizeTree(tinyParent, tinyChildren, card)
  check('tiny exact parent cost stays available', Math.abs(tree.self.totalCost - 0.00004) < 1e-12, true)
  check('tiny displayed main rounds to zero', tree.display?.mainCost, 0)
  check('tiny displayed child rows each round to zero', tree.rows[0].displayCost, 0)
  check('tiny displayed child subtotal is the sum of displayed rows', tree.display?.childCost, 0)
  check('tiny displayed grand total closes from displayed parts', tree.display?.grandTotal, 0)
}

// ---------------------------------------------------- status-bar presentation

{
  const view = {
    currency: 'CNY',
    unpricedModels: 0,
    display: { totalCost: 10.2759, peakCost: 10.2759, offPeakCost: 0, flatCost: 0 },
  }
  const tree = {
    unpricedChildren: 0,
    display: { mainCost: 10.2759, childCost: 0.6186, grandTotal: 10.8945 },
    rows: [{ cost: 0.6186 }],
  }

  const ready = readTotal({ view, tree, status: 'ready', omitted: 0 })
  check('complete tree shows one four-decimal combined total', ready.text, '¥10.8945')
  check('complete total is marked ready', ready.kind, 'ready')
  check('complete total has nothing partial', ready.partialCount, 0)

  const noChildren = readTotal({
    view,
    tree: { unpricedChildren: 0, display: { mainCost: 10.2759, childCost: 0, grandTotal: 10.2759 }, rows: [] },
    status: 'ready',
    omitted: 0,
  })
  check('session without children keeps its main total', noChildren.text, '¥10.2759')
  check('session without children stays unadorned', noChildren.kind, 'ready')

  const loading = readTotal({ view, tree: null, status: 'loading', omitted: 0 })
  check('initial loading never claims a precise amount', loading.text, '…')
  check('initial loading has its own presentation kind', loading.kind, 'loading')

  const unavailable = readTotal({ view, tree: null, status: 'error', omitted: 0 })
  check('failed first child read marks the main amount as a lower bound', unavailable.text, '¥10.2759+')
  check('failed first child read is not presented as complete', unavailable.kind, 'unavailable')

  const unpriced = readTotal({
    view,
    tree: { ...tree, unpricedChildren: 1 },
    status: 'ready',
    omitted: 0,
  })
  check('unpriced child adds a partial marker to the single amount', unpriced.text, '¥10.8945+')
  check('unpriced child is reported as partial', unpriced.kind, 'partial')
  check('unpriced child is counted', unpriced.partialCount, 1)

  const mixed = readTotal({
    view: { ...view, unpricedModels: 1 },
    tree: { ...tree, unpricedChildren: 2 },
    status: 'ready',
    omitted: 3,
  })
  check('all missing-cost sources add to the partial count', mixed.partialCount, 6)
  check('mixed missing-cost sources still show one amount', mixed.text, '¥10.8945+')

  const stale = readTotal({ view, tree, status: 'stale', omitted: 0 })
  check('failed refresh keeps the last combined total', stale.text, '¥10.8945…')
  check('failed refresh is marked stale', stale.kind, 'stale')

  const stalePartial = readTotal({
    view,
    tree: { ...tree, unpricedChildren: 1 },
    status: 'stale',
    omitted: 2,
  })
  check('stale partial total keeps both honesty markers', stalePartial.text, '¥10.8945+…')
  check('stale partial total counts every omission', stalePartial.partialCount, 3)

  const usd = readTotal({ view: { ...view, currency: 'USD' }, tree, status: 'ready', omitted: 0 })
  check('non-CNY total keeps its currency prefix', usd.text, 'USD 10.8945')
}

// --------------------------------------------------- always-on child polling

{
  const delayOf = (input) => (typeof treePollDelay === 'function' ? treePollDelay(input) : undefined)
  check('open panel refreshes children every 6 seconds', delayOf({ open: true, running: false }), 6000)
  check('closed pill with a running child refreshes every 6 seconds', delayOf({ open: false, running: true }), 6000)
  check('closed pill with no running child backs off to 15 seconds', delayOf({ open: false, running: false }), 15000)
  check('open panel with a running child stays at 6 seconds', delayOf({ open: true, running: true }), 6000)

  if (typeof initialTreeState === 'function' && typeof nextTreeState === 'function') {
    const start = initialTreeState('s1')
    check('a new pill starts in loading state', start.status, 'loading')
    check('a new pill starts with no claimed children', start.children.length, 0)

    const child = { id: 'child-1', name: 'agent-1', depth: 1, models: buckets(0, 0, 1_000_000) }
    const ok = nextTreeState(start, { ok: true, children: [child], omitted: 0 }, 's1')
    check('first successful read becomes ready', ok.status, 'ready')
    check('first successful read keeps the child rows', ok.children.length, 1)
    check('first successful read records host omissions', ok.omitted, 0)

    const same = nextTreeState(ok, { ok: true, children: [JSON.parse(JSON.stringify(child))], omitted: 0 }, 's1')
    check('an unchanged poll keeps the same state object', same === ok, true)

    const omitted = nextTreeState(ok, { ok: true, children: [child], omitted: 2 }, 's1')
    check('a changed omission count produces a new ready state', omitted.status, 'ready')
    check('a changed omission count is carried', omitted.omitted, 2)

    const stale = nextTreeState(ok, { ok: false, reason: 'network' }, 's1')
    check('a failed refresh keeps the last good children', stale.children.length, 1)
    check('a failed refresh becomes stale', stale.status, 'stale')
    check('a failed refresh records its reason', stale.reason, 'network')
    check('a repeated failure keeps the same stale state', nextTreeState(stale, { ok: false, reason: 'network' }, 's1') === stale, true)

    const recovered = nextTreeState(stale, { ok: true, children: [child], omitted: 0 }, 's1')
    check('a successful refresh recovers to ready', recovered.status, 'ready')

    const emptyReady = nextTreeState(start, { ok: true, children: [], omitted: 0 }, 's1')
    const emptyStale = nextTreeState(emptyReady, { ok: false, reason: 'network' }, 's1')
    check('a failed refresh after a zero-child reading is still stale', emptyStale.status, 'stale')

    const failedFirst = nextTreeState(start, { ok: false, reason: 'session-query-unavailable' }, 's1')
    check('a failed first read becomes an explicit error state', failedFirst.status, 'error')
    check('a failed first read never invents children', failedFirst.children.length, 0)
    check('a failed first read records its reason', failedFirst.reason, 'session-query-unavailable')

    const reset = initialTreeState('s2')
    const late = nextTreeState(reset, { ok: false, reason: 'network' }, 's1')
    check('a late response for another session is ignored', late === reset, true)
    check('a late response cannot backfill old children into a new session', late.children.length, 0)
    const lateOk = nextTreeState(reset, { ok: true, children: [child], omitted: 0 }, 's1')
    check('a late success for another session is ignored too', lateOk === reset, true)

    const readyS2 = nextTreeState(reset, { ok: true, children: [], omitted: 0 }, 's2')
    check('the matching session id is accepted', readyS2.status, 'ready')
  } else {
    check('tree polling helpers exist', false, true)
  }
}

// ---------------------------------------------------------- summary layout

function flattenText(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (Array.isArray(node)) {
    for (const item of node) flattenText(item, out)
    return out
  }
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (typeof node === 'object') flattenText(node.children, out)
  return out
}

function findNodes(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) findNodes(item, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  findNodes(node.children, predicate, out)
  return out
}

{
  const renderSummary = handle.__test.Summary
  if (typeof renderSummary === 'function') {
    const view = priceSession(PARENT, card)
    const children = [
      { id: 'child-1', name: 'agent-1', depth: 1, activity: 'running', models: buckets(0, 0, 1_000_000) },
      { id: 'child-2', name: 'reviewer', depth: 2, path: 'lead/agent-1/reviewer', activity: 'inactive', models: buckets(0, 250_000, 0) },
    ]
    const tree = summarizeTree(PARENT, children, card, view)
    const element = renderSummary({ t: key => key, view, tree, onEdit: () => {} })
    const texts = flattenText(element)
    const childDetail = texts.indexOf('panel.subagentDetail')
    const mainPricing = texts.indexOf('panel.mainPricing')
    const mainModels = texts.indexOf('panel.mainModels')
    check('summary puts sub-agent detail before main-session pricing', childDetail !== -1 && childDetail < mainPricing, true)
    check('summary puts sub-agent detail before the main-session model breakdown', mainPricing !== -1 && mainPricing < mainModels, true)
    check('summary keeps the edit action last', texts.indexOf('panel.edit') > mainModels, true)
    check('summary shows main-session displayed total', texts.includes('¥2.0000'), true)
    check('summary shows sub-agent displayed total', texts.includes('¥8.5000'), true)
    check('summary labels owner of the pricing split', texts.includes('detail.peak') && texts.includes('panel.mainPricing'), true)

    const tokens = findNodes(element, node => node.props['data-sc-part'] === 'tokens')
    check('summary renders one token strip', tokens.length, 1)
    check('token strip has three aligned cells', tokens[0]?.children.filter(child => child && typeof child === 'object').length, 3)
    check('token labels are separate cells, not one dot-joined line', texts.includes('detail.hit') && texts.includes('detail.miss') && texts.includes('detail.output'), true)
    check('no combined dot-joined token sentence remains', texts.some(text => text.includes(' · ')), false)

    const mix = findNodes(element, node => node.props['data-sc-part'] === 'mix')
    check('summary draws one cost-share bar when children cost money', mix.length, 1)
    check('cost-share bar is decorative for assistive tech', mix[0]?.props['aria-hidden'], true)
    check('cost-share bar is not focusable', mix[0]?.props.tabIndex, undefined)

    const noChildren = renderSummary({ t: key => key, view, tree: null, onEdit: () => {} })
    const plainTexts = flattenText(noChildren)
    check('no-child summary has no sub-agent detail section', plainTexts.includes('panel.subagentDetail'), false)
    check('no-child summary has no main-session ownership label', plainTexts.includes('panel.mainPricing'), false)
    check('no-child summary still shows the model group', plainTexts.includes('panel.models'), true)
    check('plain summary renders tokens as a strip too', findNodes(noChildren, node => node.props['data-sc-part'] === 'tokens').length, 1)
    check('plain summary has no cost-share bar', findNodes(noChildren, node => node.props['data-sc-part'] === 'mix').length, 0)
  } else {
    check('Summary is exposed for structure checks', true, false)
  }
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
