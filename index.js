/**
 * Host half of the session cost bundle.
 *
 * Registers one client-visible Session projection, `sessionCost`, that folds
 * billed usage out of the durable log as per-model token buckets stamped with
 * the minute they settled in. Money is NOT computed here: the Client owns the
 * editable rate card and prices these buckets, so a rate, peak-hours or holiday
 * change takes effect immediately and needs no refold.
 *
 * The fold therefore carries no schedule-dependent state, which keeps the
 * projection replayable and its checkpoint stable across config edits.
 */

/**
 * Built-in defaults for the rate card the Client starts from. `aliyun-payg`
 * describes Aliyun Model Studio (百炼) pay-as-you-go DeepSeek billing: every day
 * 08:00-22:00 Beijing time is peak, the remaining hours cost half, and peak
 * prices are 0.04 CNY per million cache-hit input tokens, 2 CNY per million
 * cache-miss input tokens and 8 CNY per million output tokens.
 *
 * The row config may override any of it; the Client may then override that in
 * its own editor, which is persisted in the browser.
 */
const DEFAULT_CARD = {
  preset: 'aliyun-payg',
  currency: 'CNY',
  utcOffsetMinutes: 480,
  models: [
    {
      match: 'flash',
      label: 'DeepSeek Flash',
      peakEnabled: true,
      peakWindows: ['08:00-22:00'],
      holidayEnabled: true,
      // Weekday numbers that bill off-peak all day; 0 = Sunday.
      holidays: [0, 6],
      cacheHit: { peak: 0.04, offPeak: 0.02 },
      cacheMiss: { peak: 2, offPeak: 1 },
      output: { peak: 8, offPeak: 4 },
    },
  ],
}

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Pass-through schema: the registry only calls `parse`, and both shapes are ours. */
const passthrough = { parse: (value) => value }

/** Route the Client uses to read and write the shared rate card. */
const CARD_ROUTE = '/api/session-cost/card'

/** Route the Client uses to read the priced sub-agent tree of one session. */
const CHILDREN_ROUTE = '/api/session-cost/children'

/** Upper bound on children reported for one tree, so one wide fan-out stays cheap. */
const MAX_CHILDREN = 40

/**
 * Absolute path of the shared card file. It lives beside the profile so the
 * card follows the profile across browsers and restarts.
 * @returns the file path.
 */
function cardPath() {
  const root = process.env.DSH_PROFILE_DIR || join(homedir(), '.dsh')
  return join(root, 'session-cost.card.json')
}

/**
 * Read the shared card, if one was saved.
 * @returns the stored card, or null.
 */
async function readSharedCard() {
  try {
    return JSON.parse(await readFile(cardPath(), 'utf8'))
  } catch {
    return null
  }
}

/**
 * Replace or clear the shared card.
 * @param card - card to store, or null to clear it.
 */
async function writeSharedCard(card) {
  const target = cardPath()
  if (card === null) {
    try {
      await rm(target, { force: true })
    } catch {
      // Nothing to clear.
    }
    return
  }
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, `${JSON.stringify(card, null, 2)}\n`, 'utf8')
}

/**
 * Build the HTTP handler serving the shared card to the page that shows the
 * rate editor. GET reads it, PUT replaces it, and a body carrying `card: null`
 * clears it. A handler route (not a resource) owns the response because writes
 * need methods other than GET.
 * @returns a `webServer` route handler.
 */
function cardHandler() {
  return async (request, response) => {
    const send = (status, payload) => {
      response.statusCode = status
      response.setHeader('content-type', 'application/json; charset=utf-8')
      response.end(JSON.stringify(payload))
    }
    try {
      if (request.method === 'GET' || request.method === 'HEAD') {
        send(200, { card: await readSharedCard() })
        return
      }
      if (request.method !== 'PUT') {
        response.setHeader('allow', 'GET, HEAD, PUT')
        send(405, { error: 'method not allowed' })
        return
      }
      const chunks = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > 256 * 1024) {
          send(413, { error: 'too large' })
          return
        }
        chunks.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      const card = body !== null && typeof body === 'object' && 'card' in body ? body.card : body
      if (card !== null && (typeof card !== 'object' || JSON.stringify(card).length > 128 * 1024)) {
        send(400, { error: 'invalid card' })
        return
      }
      await writeSharedCard(card)
      send(200, { ok: true })
    } catch {
      send(400, { error: 'invalid json' })
    }
  }
}

/**
 * Read one price pair, accepting only finite non-negative numbers.
 * @param input - configured pair.
 * @param fallback - defaults for a missing field.
 * @returns the pair.
 */
function pricePair(input, fallback) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const pick = (value, or) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : or)
  return { peak: pick(source.peak, fallback.peak), offPeak: pick(source.offPeak, fallback.offPeak) }
}

/**
 * Normalize the plugin row's config into the default card handed to the Client.
 * @param raw - the loader row's config, possibly undefined.
 * @returns the effective default card.
 */
function resolveCard(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  const baseWindows = Array.isArray(input.peakWindows)
    ? input.peakWindows.filter(text => typeof text === 'string')
    : ['08:00-22:00']
  const baseHolidays = Array.isArray(input.holidays)
    ? input.holidays.filter(day => Number.isInteger(day) && day >= 0 && day <= 6)
    : [0, 6]
  const card = {
    preset: typeof input.preset === 'string' && input.preset !== '' ? input.preset : DEFAULT_CARD.preset,
    currency: typeof input.currency === 'string' && input.currency !== '' ? input.currency : DEFAULT_CARD.currency,
    utcOffsetMinutes: Number.isFinite(input.utcOffsetMinutes) ? input.utcOffsetMinutes : DEFAULT_CARD.utcOffsetMinutes,
    models: [],
  }
  const configured = Array.isArray(input.models) && input.models.length > 0 ? input.models : DEFAULT_CARD.models
  for (const entry of configured) {
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.match !== 'string' || entry.match === '') continue
    // A partial config inherits the built-in rates of the same model rather than
    // silently zeroing the prices it did not mention.
    const base = DEFAULT_CARD.models.find(candidate => candidate.match === entry.match.toLowerCase())
      || { cacheHit: { peak: 0, offPeak: 0 }, cacheMiss: { peak: 0, offPeak: 0 }, output: { peak: 0, offPeak: 0 } }
    card.models.push({
      match: entry.match.toLowerCase(),
      label: typeof entry.label === 'string' && entry.label !== '' ? entry.label : entry.match,
      peakEnabled: entry.peakEnabled !== false,
      peakWindows: Array.isArray(entry.peakWindows)
        ? entry.peakWindows.filter(text => typeof text === 'string')
        : [...baseWindows],
      holidayEnabled: entry.holidayEnabled !== false,
      holidays: Array.isArray(entry.holidays)
        ? entry.holidays.filter(day => Number.isInteger(day) && day >= 0 && day <= 6)
        : [...baseHolidays],
      cacheHit: pricePair(entry.cacheHit, base.cacheHit),
      cacheMiss: pricePair(entry.cacheMiss, base.cacheMiss),
      output: pricePair(entry.output, base.output),
    })
  }
  if (card.models.length === 0) {
    card.models = JSON.parse(JSON.stringify(DEFAULT_CARD.models))
  }
  return card
}

/**
 * The usage one durable Assistant settlement reports for its attempt.
 * @param event - a committed session event.
 * @returns the provider usage, or undefined when the event bills nothing.
 */
function usageOf(event) {
  const data = event.data
  if (data === null || typeof data !== 'object') return undefined
  if (event.type === 'assistant/message' && data.usage !== undefined) return data.usage
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return undefined
  const stream = data.stream
  if (!Array.isArray(stream)) return undefined
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index]
    if (record === null || typeof record !== 'object') continue
    if (record.type !== 'chunk') continue
    const chunk = record.chunk
    if (chunk !== null && typeof chunk === 'object' && chunk.type === 'usage' && chunk.usage !== undefined) {
      return chunk.usage
    }
  }
  return undefined
}

/**
 * Split one usage sample into the three billed buckets.
 * @param usage - provider usage.
 * @returns disjoint hit / miss / output token counts.
 */
function bucketsOf(usage) {
  const count = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
  return {
    hit: count(usage.cacheReadTokens),
    // A provider without a separate cache-write price bills those tokens as input.
    miss: count(usage.inputTokens) + count(usage.cacheWriteTokens),
    out: count(usage.outputTokens),
  }
}

/** Add one bucket set to another. */
const addBuckets = (left, right) => ({
  hit: left.hit + right.hit,
  miss: left.miss + right.miss,
  out: left.out + right.out,
})

/** Subtract one bucket set from another. */
const subtractBuckets = (left, right) => ({
  hit: left.hit - right.hit,
  miss: left.miss - right.miss,
  out: left.out - right.out,
})

/** Whether a bucket set carries no tokens. */
const isZeroBuckets = (bucket) => bucket.hit === 0 && bucket.miss === 0 && bucket.out === 0

/**
 * Book one sample into the per-model minute map.
 * @param byModel - current map keyed by model id.
 * @param part - contribution with `model`, `name`, `minute` and token buckets.
 * @returns the next map.
 */
function bookModel(byModel, part) {
  const previous = byModel[part.model]
  const minutes = { ...(previous === undefined ? {} : previous.minutes) }
  const current = minutes[part.minute]
  // A removal with nothing booked under that minute is a no-op.
  if (current === undefined && (part.hit < 0 || part.miss < 0 || part.out < 0)) return byModel
  const next = current === undefined ? part : addBuckets(current, part)
  if (isZeroBuckets(next)) delete minutes[part.minute]
  else minutes[part.minute] = { hit: next.hit, miss: next.miss, out: next.out }
  const rest = { ...byModel }
  if (Object.keys(minutes).length === 0) delete rest[part.model]
  else rest[part.model] = { name: part.name, minutes }
  return rest
}

/**
 * Shape one folded state into the client-visible bucket payload.
 *
 * Both this session's own projection and the per-child payloads served to the
 * Client go through here, so a child's cost is read exactly like the parent's:
 * the Host never prices anything, it only exports the same minute buckets.
 * @param state - folded projection state.
 * @param card - the default rate card (only its currency is reported).
 * @returns the client-facing payload without a rate card.
 */
function usageView(state, card) {
  const models = Object.keys(state.byModel).map((key) => {
    const model = state.byModel[key]
    const minutes = Object.keys(model.minutes)
      .map(minute => Number(minute))
      .sort((left, right) => left - right)
      .map((minute) => {
        const bucket = model.minutes[String(minute)]
        return [minute, bucket.hit, bucket.miss, bucket.out]
      })
    return { model: key, name: model.name, minutes }
  })
  return { currency: card.currency, models }
}

/**
 * Build the projection definition for one default card.
 * @param card - the default rate card.
 * @returns the `sessionCost` projection definition.
 */
function defineSessionCost(card) {
  return {
    key: 'sessionCost',
    stateVersion: 8,
    stateSchema: passthrough,
    init: (_header, inheritedEventCount) => ({
      route: null,
      byModel: {},
      last: null,
      // A seeded Session (a fork, or a fork of a sub-agent) replays its
      // ancestor's events through this fold. Those events were billed in the
      // ancestor's own Session, so folding them again would count the same
      // tokens twice; only the log's own suffix is billable here.
      floor: typeof inheritedEventCount === 'number' && inheritedEventCount > 0 ? inheritedEventCount : 0,
    }),
    apply: (state, event) => {
      if (event.seq < state.floor) return state

      if (event.type === 'request/header') {
        const header = event.data !== null && typeof event.data === 'object' ? event.data.header : undefined
        const call = header !== null && typeof header === 'object' ? header.config : undefined
        // An unusable header must not leave the previous route pricing later usage.
        if (call === null || typeof call !== 'object') return state.route === null ? state : { ...state, route: null }
        const provider = typeof call.provider === 'string' ? call.provider : ''
        const model = typeof call.model === 'string' ? call.model : ''
        if (state.route !== null && state.route.provider === provider && state.route.model === model) return state
        return { ...state, route: { provider, model } }
      }

      // A retried attempt is billed again: the earlier sample stops being the
      // settlement that a later event of the same step may replace.
      if (event.type === 'llm/retry-started') {
        const data = event.data !== null && typeof event.data === 'object' ? event.data : {}
        const retried = state.last !== null && state.last.turn === data.turn && state.last.step === data.step
        return retried ? { ...state, last: null } : state
      }

      if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return state
      const usage = usageOf(event)
      if (usage === undefined) return state
      const buckets = bucketsOf(usage)
      if (isZeroBuckets(buckets)) return state

      const data = event.data
      const turn = data.turn
      const step = data.step
      const model = state.route === null ? '' : state.route.model
      const entry = card.models.find(candidate => model !== '' && model.toLowerCase().includes(candidate.match))
      const name = entry === undefined ? (model === '' ? '(unknown model)' : model) : entry.label
      const contribution = {
        turn,
        step,
        model,
        name,
        minute: String(Math.floor(event.time / 60_000)),
        hit: buckets.hit,
        miss: buckets.miss,
        out: buckets.out,
      }

      let byModel = state.byModel
      const previous = state.last !== null && state.last.turn === turn && state.last.step === step
        ? state.last
        : null
      // A streaming sample and the settlement of the same step describe one
      // attempt's usage; the later sample replaces the earlier one.
      if (previous !== null) {
        byModel = bookModel(byModel, { ...previous, hit: -previous.hit, miss: -previous.miss, out: -previous.out })
      }
      byModel = bookModel(byModel, contribution)
      return { ...state, byModel, last: contribution }
    },
    wire: {
      summary: false,
      viewSchema: passthrough,
      view: (state) => ({ ...usageView(state, card), defaultCard: card }),
    },
  }
}

/**
 * A readable label for one catalog row.
 * @param entry - descendant list entry.
 * @param id - the child's session id.
 * @returns a non-empty display name.
 */
function childNameOf(entry, id) {
  const path = typeof entry.path === 'string' ? entry.path.trim() : ''
  // A path is the model-facing address from the root; its last segment is the
  // child's own name, while the full path stays available to the tooltip.
  const own = path === '' ? '' : path.slice(path.lastIndexOf('/') + 1)
  const candidates = [own, entry.name, entry.label]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim()
  }
  return id.length > 12 ? `${id.slice(0, 8)}…` : id
}

/**
 * Flatten a lineage tree into billable sub-agent rows in pre-order.
 *
 * Only sessions whose header records `origin: 'subagent'` count: an ordinary
 * fork copies its source's history and leads an independent tree, so billing
 * it here would report someone else's work twice.
 * @param nodes - lineage nodes of one tree.
 * @param depth - depth of these nodes below the root.
 * @param parentId - the session these nodes hang under.
 * @returns the flattened rows.
 */
function flattenDescendants(nodes, depth, parentId) {
  const rows = []
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (node === null || typeof node !== 'object') continue
    const session = node.session !== null && typeof node.session === 'object' ? node.session : undefined
    const header = session === undefined ? undefined : session.header
    const id = header !== null && typeof header === 'object' ? header.id : undefined
    const childParent = typeof id === 'string' ? id : parentId
    if (typeof id === 'string' && id !== '' && header.origin === 'subagent') {
      rows.push({ id, depth, parentId })
    }
    rows.push(...flattenDescendants(node.descendants, depth + 1, childParent))
  }
  return rows
}

/**
 * Index the durable sub-agent catalog of one root session.
 *
 * The catalog supplies the model-facing names and the live activity flag that
 * a session header does not carry. It is optional enrichment: a profile
 * without the sub-agent service still reports billable children by lineage.
 * @param get - service resolver.
 * @param rootId - the session whose catalog is read.
 * @returns a map from child session id to its catalog facts.
 */
async function catalogIndex(get, rootId) {
  const index = new Map()
  let subagents
  try {
    subagents = get('subagents')
  } catch {
    return index
  }
  if (subagents === undefined || subagents === null || typeof subagents.listDescendants !== 'function') return index
  let entries
  try {
    entries = await subagents.listDescendants(rootId)
  } catch {
    return index
  }
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry === null || typeof entry !== 'object' || entry.kind !== 'child') continue
    if (typeof entry.id !== 'string' || entry.id === '') continue
    index.set(entry.id, {
      name: childNameOf(entry, entry.id),
      path: typeof entry.path === 'string' ? entry.path : undefined,
      activity: entry.activity === 'running' ? 'running' : 'inactive',
    })
  }
  return index
}

/**
 * The label of a child the catalog does not name.
 * @param query - the session query service.
 * @param id - child session id.
 * @returns the session title when it has one, else a short id.
 */
async function fallbackName(query, id) {
  try {
    if (typeof query.readTitle === 'function') {
      const title = await query.readTitle(id)
      const text = title !== null && typeof title === 'object' ? title.title : undefined
      if (typeof text === 'string' && text.trim() !== '') return text.trim()
    }
  } catch {
    // An unreadable title is not worth failing the row over.
  }
  return id.length > 12 ? `${id.slice(0, 8)}…` : id
}

/**
 * Collect the priced bucket payload of every sub-agent session under one root.
 *
 * Discovery walks the session lineage (`ctx.sessionQuery.traceSession`), so a
 * finished child is reported long after its Agent is gone, and a forked
 * sub-agent that never entered the catalog still counts. Each child's own
 * `sessionCost` buckets are read through the same service, which folds a live
 * or stored log without attaching or resuming an Agent. Nothing is priced
 * here: the Client applies the one rate card to every payload.
 * @param ctx - plugin context.
 * @param rootId - the session whose tree is read.
 * @param card - the default rate card.
 * @returns `{ currency, children }` or a reason why nothing could be listed.
 */
async function collectChildren(ctx, rootId, card) {
  const get = typeof ctx.get === 'function' ? name => ctx.get(name) : () => undefined
  let query
  try {
    query = get('sessionQuery')
  } catch {
    return { children: [], reason: 'services-unavailable' }
  }
  if (query === undefined || query === null
    || typeof query.traceSession !== 'function'
    || typeof query.observeSession !== 'function') {
    return { children: [], reason: 'session-query-unavailable' }
  }

  let trace
  try {
    trace = await query.traceSession(rootId)
  } catch {
    return { children: [], reason: 'lineage-unavailable' }
  }
  const rows = flattenDescendants(trace === null || typeof trace !== 'object' ? [] : trace.descendants, 1, rootId)
  const omitted = { unreadable: 0, truncated: 0 }
  if (rows.length === 0) return { currency: card.currency, children: [], omitted }
  const catalog = await catalogIndex(get, rootId)

  const children = []
  for (let index = 0; index < rows.length; index += 1) {
    if (children.length >= MAX_CHILDREN) {
      omitted.truncated = rows.length - index
      break
    }
    const row = rows[index]
    let observation
    try {
      observation = await query.observeSession(row.id, { projectionMode: 'all' })
      const snapshot = observation === null || typeof observation !== 'object' ? undefined : observation.projections
      const values = snapshot === null || typeof snapshot !== 'object' ? undefined : snapshot.values
      const view = values === null || typeof values !== 'object' ? undefined : values.sessionCost
      const models = view !== null && typeof view === 'object' && Array.isArray(view.models) ? view.models : []
      // A child that never billed has nothing to add, and no row to explain.
      if (models.length === 0) continue
      const known = catalog.get(row.id)
      children.push({
        id: row.id,
        parentId: row.parentId,
        depth: row.depth,
        name: known === undefined ? await fallbackName(query, row.id) : known.name,
        path: known === undefined ? undefined : known.path,
        activity: known === undefined ? 'inactive' : known.activity,
        models,
      })
    } catch {
      // One unreadable child must not hide the rest of the tree.
      omitted.unreadable += 1
    } finally {
      const release = observation === undefined || observation === null ? undefined : observation[Symbol.dispose]
      if (typeof release === 'function') release.call(observation)
    }
  }
  return { currency: card.currency, children, omitted }
}

/**
 * Serve the sub-agent tree of one session to the page.
 * @param ctx - plugin context.
 * @param card - the default rate card.
 * @returns a `webServer` route handler.
 */
function childrenHandler(ctx, card) {
  return async (request, response) => {
    const send = (status, payload) => {
      response.statusCode = status
      response.setHeader('content-type', 'application/json; charset=utf-8')
      response.setHeader('cache-control', 'no-store')
      response.end(JSON.stringify(payload))
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('allow', 'GET, HEAD')
      send(405, { error: 'method not allowed' })
      return
    }
    let session
    try {
      session = new URL(request.url === undefined ? '/' : request.url, 'http://localhost').searchParams.get('session')
    } catch {
      send(400, { error: 'invalid url' })
      return
    }
    if (typeof session !== 'string' || session.trim() === '' || session.length > 200) {
      send(400, { error: 'missing session' })
      return
    }
    send(200, await collectChildren(ctx, session.trim(), card))
  }
}

export const inject = ['sessionProjections']

/**
 * Register the session-cost projection and the two read/write routes.
 *
 * The routes live in an injected child plugin rather than a `ctx.get` guard:
 * the web carrier may mount after this row, and a guard would silently drop
 * both routes for that whole boot.
 * @param ctx - plugin context.
 * @param config - the loader row's config.
 */
export async function apply(ctx, config) {
  const card = resolveCard(config)
  await ctx.sessionProjections.register(defineSessionCost(card))
  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => scope.webServer.register({ kind: 'exact', path: CARD_ROUTE, handler: cardHandler() }))
    scope.effect(() => scope.webServer.register({ kind: 'exact', path: CHILDREN_ROUTE, handler: childrenHandler(ctx, card) }))
  })
}

/** Exposed for `test/subagent.mjs`; not part of the runtime contract. */
export const __test = { collectChildren, usageView }
