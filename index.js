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
 * Build the projection definition for one default card.
 * @param card - the default rate card.
 * @returns the `sessionCost` projection definition.
 */
function defineSessionCost(card) {
  return {
    key: 'sessionCost',
    stateVersion: 7,
    stateSchema: passthrough,
    init: () => ({
      route: null,
      byModel: {},
      last: null,
    }),
    apply: (state, event) => {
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
      view: (state) => {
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
        return {
          currency: card.currency,
          defaultCard: card,
          models,
        }
      },
    },
  }
}

export const inject = ['sessionProjections']

/**
 * Register the session-cost projection and the shared-card route.
 * @param ctx - plugin context.
 * @param config - the loader row's config.
 */
export async function apply(ctx, config) {
  await ctx.sessionProjections.register(defineSessionCost(resolveCard(config)))
  // Optional: profiles without a browser carrier have no web server to attach to.
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  if (webServer !== undefined) {
    ctx.effect(() => webServer.register({ kind: 'exact', path: CARD_ROUTE, handler: cardHandler() }))
  }
}