/**
 * Host half of the session cost bundle.
 *
 * Registers one client-visible Session projection, `sessionCost`, that prices
 * every billed model request by a peak / off-peak rate card and serves the
 * Session total to the Web UI.
 *
 * The fold reads only committed session events: the latest `request/header`
 * names the route, and the usage sample carried by `assistant/message` /
 * `assistant/attempt` is billed at the price segment of that event's own
 * timestamp. A route is priced by the first entry of the active preset or the
 * configured `models` array whose `match` is a case-insensitive substring of
 * the model id, so adding a model is one config entry.
 */

/**
 * Built-in rate cards. A preset owns the whole shape of one vendor's billing:
 * its currency, the peak schedule in a fixed UTC offset, and its models.
 *
 * `aliyun-payg` describes Aliyun Model Studio (百炼) pay-as-you-go DeepSeek
 * billing as configured for this deployment: every day 08:00-22:00 Beijing
 * time is peak, the remaining hours cost half, and peak prices are 0.04 CNY
 * per million cache-hit input tokens, 2 CNY per million cache-miss input
 * tokens and 8 CNY per million output tokens. `cacheWrite` is not a separate
 * bucket on this route: those tokens are billed as cache-miss input.
 */
const PRESETS = {
  'aliyun-payg': {
    currency: 'CNY',
    utcOffsetMinutes: 480,
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    peakWindows: ['08:00-22:00'],
    holidays: [],
    models: [
      {
        match: 'flash',
        label: 'DeepSeek Flash',
        cacheHit: { peak: 0.04, offPeak: 0.02 },
        cacheMiss: { peak: 2, offPeak: 1 },
        output: { peak: 8, offPeak: 4 },
      },
    ],
  },
}

/** Preset used when the plugin row names none. */
const DEFAULT_PRESET = 'aliyun-payg'

/** Pass-through schema: the registry only calls `parse`, and both shapes are ours. */
const passthrough = { parse: (value) => value }

/**
 * Parse one `HH:MM-HH:MM` peak window into minutes of the day.
 * @param text - candidate window.
 * @returns `{ start, end }` in minutes, or null when the text is not a valid window.
 */
function parseWindow(text) {
  const match = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(String(text).trim())
  if (match === null) return null
  const start = Number(match[1]) * 60 + Number(match[2])
  const end = Number(match[3]) * 60 + Number(match[4])
  if (!(start >= 0 && end <= 1440 && start < end)) return null
  return { start, end }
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
 * Build one peak schedule from raw fields over a fallback schedule.
 * @param source - object that may carry `utcOffsetMinutes`, `weekdays`, `peakWindows`, `holidays`.
 * @param fallback - schedule used for fields the source omits.
 * @returns the effective schedule.
 */
function buildSchedule(source, fallback) {
  const input = source !== null && typeof source === 'object' ? source : {}
  const windows = Array.isArray(input.peakWindows)
    ? input.peakWindows.map(parseWindow).filter(window => window !== null)
    : fallback.windows
  const weekdays = Array.isArray(input.weekdays)
    ? input.weekdays.filter(day => Number.isInteger(day) && day >= 0 && day <= 6)
    : [...fallback.weekdays]
  const holidays = Array.isArray(input.holidays)
    ? input.holidays.filter(day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day))
    : [...fallback.holidays]
  return {
    utcOffsetMinutes: Number.isFinite(input.utcOffsetMinutes) ? input.utcOffsetMinutes : fallback.utcOffsetMinutes,
    weekdays: new Set(weekdays),
    windows,
    holidays: new Set(holidays),
  }
}

/**
 * Normalize the plugin row's config into the pricing the fold reads.
 *
 * Precedence: the named preset (or the default one) supplies the base rate
 * card; config fields override it one by one; `models`, when present, replaces
 * the preset's model list entirely.
 * @param raw - the loader row's config, possibly undefined.
 * @returns the effective pricing.
 */
function resolvePricing(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  const presetName = typeof input.preset === 'string' && input.preset !== '' ? input.preset : DEFAULT_PRESET
  const preset = PRESETS[presetName] !== undefined ? PRESETS[presetName] : PRESETS[DEFAULT_PRESET]
  const base = buildSchedule(preset, {
    utcOffsetMinutes: 0,
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    windows: [],
    holidays: [],
  })
  const schedule = buildSchedule(input, base)
  const models = []
  const configured = Array.isArray(input.models) && input.models.length > 0 ? input.models : preset.models
  for (const entry of configured) {
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.match !== 'string' || entry.match === '') continue
    models.push({
      match: entry.match.toLowerCase(),
      label: typeof entry.label === 'string' && entry.label !== '' ? entry.label : null,
      cacheHit: pricePair(entry.cacheHit, { peak: 0, offPeak: 0 }),
      cacheMiss: pricePair(entry.cacheMiss, { peak: 0, offPeak: 0 }),
      output: pricePair(entry.output, { peak: 0, offPeak: 0 }),
      // A model may bill on its own clock; absent fields inherit the preset.
      schedule: buildSchedule(entry, schedule),
    })
  }
  return {
    preset: PRESETS[presetName] !== undefined ? presetName : DEFAULT_PRESET,
    currency: typeof input.currency === 'string' && input.currency !== '' ? input.currency : preset.currency,
    schedule,
    models,
  }
}

/**
 * The rate entry for one model id.
 * @param model - model id from the latest request header.
 * @param models - effective rate cards.
 * @returns the matching entry, or null when no card matches.
 */
function priceFor(model, models) {
  if (typeof model !== 'string' || model === '') return null
  const lower = model.toLowerCase()
  for (const entry of models) {
    if (lower.includes(entry.match)) return entry
  }
  return null
}

/**
 * Whether one instant falls in a peak window.
 * @param time - Unix epoch milliseconds of the billed event.
 * @param schedule - effective peak schedule.
 * @returns true for a peak-time request.
 */
function isPeak(time, schedule) {
  const shifted = new Date(time + schedule.utcOffsetMinutes * 60_000)
  if (!schedule.weekdays.has(shifted.getUTCDay())) return false
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const day = String(shifted.getUTCDate()).padStart(2, '0')
  if (schedule.holidays.has(`${shifted.getUTCFullYear()}-${month}-${day}`)) return false
  const minutes = shifted.getUTCHours() * 60 + shifted.getUTCMinutes()
  return schedule.windows.some(window => minutes >= window.start && minutes < window.end)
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

/**
 * Price one sample.
 * @param buckets - token buckets.
 * @param entry - matching rate card.
 * @param segment - 'peak' or 'offPeak'.
 * @returns the cost in the preset's currency.
 */
function costOf(buckets, entry, segment) {
  const perMillion = buckets.hit * entry.cacheHit[segment]
    + buckets.miss * entry.cacheMiss[segment]
    + buckets.out * entry.output[segment]
  return perMillion / 1e6
}

/** An empty per-segment tally. */
const zeroTally = () => ({ cost: 0, hit: 0, miss: 0, out: 0 })

/** Add one contribution to a tally, returning a new tally. */
const addTally = (tally, part) => ({
  cost: tally.cost + part.cost,
  hit: tally.hit + part.hit,
  miss: tally.miss + part.miss,
  out: tally.out + part.out,
})

/** Remove one contribution from a tally, returning a new tally. */
const subtractTally = (tally, part) => ({
  cost: tally.cost - part.cost,
  hit: tally.hit - part.hit,
  miss: tally.miss - part.miss,
  out: tally.out - part.out,
})

/** Whether a tally carries no billed activity. */
const isZeroTally = (tally) => tally.cost === 0 && tally.hit === 0 && tally.miss === 0 && tally.out === 0

/**
 * Add one contribution to the per-model map, returning a new map.
 * @param map - current map keyed by model id.
 * @param key - model id (empty string when the log names none).
 * @param part - contribution with `name` and `priced`.
 * @returns the next map.
 */
function addModel(map, key, part) {
  const previous = map[key]
  return {
    ...map,
    [key]: {
      name: part.name,
      cost: (previous === undefined ? 0 : previous.cost) + part.cost,
      hit: (previous === undefined ? 0 : previous.hit) + part.hit,
      miss: (previous === undefined ? 0 : previous.miss) + part.miss,
      out: (previous === undefined ? 0 : previous.out) + part.out,
      priced: (previous !== undefined && previous.priced) || part.priced,
    },
  }
}

/**
 * Remove one earlier contribution from the per-model map, dropping an emptied entry.
 * @param map - current map keyed by model id.
 * @param key - model id the contribution was booked under.
 * @param part - the booked contribution.
 * @returns the next map.
 */
function removeModel(map, key, part) {
  const previous = map[key]
  if (previous === undefined) return map
  const next = { ...previous }
  next.cost -= part.cost
  next.hit -= part.hit
  next.miss -= part.miss
  next.out -= part.out
  const rest = { ...map }
  if (isZeroTally(next)) delete rest[key]
  else rest[key] = next
  return rest
}

/**
 * Build the projection definition for one effective pricing.
 * @param pricing - effective pricing.
 * @returns the `sessionCost` projection definition.
 */
function defineSessionCost(pricing) {
  return {
    key: 'sessionCost',
    stateVersion: 3,
    stateSchema: passthrough,
    init: () => ({
      route: null,
      peak: zeroTally(),
      offPeak: zeroTally(),
      byModel: {},
      last: null,
    }),
    apply: (state, event) => {
      if (event.type === 'request/header') {
        const header = event.data !== null && typeof event.data === 'object' ? event.data.header : undefined
        const call = header !== null && typeof header === 'object' ? header.config : undefined
        if (call === null || typeof call !== 'object') return state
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
      if (buckets.hit === 0 && buckets.miss === 0 && buckets.out === 0) return state

      const data = event.data
      const turn = data.turn
      const step = data.step
      const model = state.route === null ? '' : state.route.model
      const name = model === '' ? '' : model
      const entry = priceFor(model, pricing.models)
      const segment = entry !== null && isPeak(event.time, entry.schedule) ? 'peak' : 'offPeak'
      const contribution = {
        turn,
        step,
        segment,
        model,
        name: entry !== null && entry.label !== null ? entry.label : name,
        cost: entry === null ? 0 : costOf(buckets, entry, segment),
        hit: buckets.hit,
        miss: buckets.miss,
        out: buckets.out,
        priced: entry !== null,
      }

      let peak = state.peak
      let offPeak = state.offPeak
      let byModel = state.byModel
      const previous = state.last !== null && state.last.turn === turn && state.last.step === step
        ? state.last
        : null
      // A streaming sample and the settlement of the same step describe one
      // attempt's usage; the later sample replaces the earlier one.
      if (previous !== null) {
        if (previous.segment === 'peak') peak = subtractTally(peak, previous)
        else offPeak = subtractTally(offPeak, previous)
        byModel = removeModel(byModel, previous.model, previous)
      }
      if (segment === 'peak') peak = addTally(peak, contribution)
      else offPeak = addTally(offPeak, contribution)
      byModel = addModel(byModel, model, contribution)

      return {
        ...state,
        peak,
        offPeak,
        byModel,
        last: contribution,
      }
    },
    wire: {
      summary: false,
      viewSchema: passthrough,
      view: (state) => {
        const rows = Object.keys(state.byModel)
          .map((key) => {
            const tally = state.byModel[key]
            return {
              model: tally.name !== '' ? tally.name : key,
              cost: tally.cost,
              hitTokens: tally.hit,
              missTokens: tally.miss,
              outputTokens: tally.out,
              priced: tally.priced,
            }
          })
          .sort((left, right) => right.cost - left.cost)
        return {
          currency: pricing.currency,
          preset: pricing.preset,
          totalCost: state.peak.cost + state.offPeak.cost,
          peakCost: state.peak.cost,
          offPeakCost: state.offPeak.cost,
          hitTokens: state.peak.hit + state.offPeak.hit,
          missTokens: state.peak.miss + state.offPeak.miss,
          outputTokens: state.peak.out + state.offPeak.out,
          priced: rows.some(row => row.priced),
          models: rows.slice(0, 5),
          modelsMore: Math.max(0, rows.length - 5),
        }
      },
    },
  }
}

export const inject = ['sessionProjections']

/**
 * Register the session-cost projection.
 * @param ctx - plugin context.
 * @param config - the loader row's config.
 */
export async function apply(ctx, config) {
  await ctx.sessionProjections.register(defineSessionCost(resolvePricing(config)))
}