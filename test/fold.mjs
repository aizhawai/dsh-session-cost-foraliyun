// Fold-level checks for the session-cost projection (run with `node test/fold.mjs`).
import { apply } from '../index.js'

let failures = 0

function capture() {
  const captured = {}
  const ctx = {
    sessionProjections: {
      register: async (definition) => {
        captured.definition = definition
        return { dispose: async () => {} }
      },
    },
  }
  return { ctx, captured }
}

async function definitionFor(config) {
  const { ctx, captured } = capture()
  await apply(ctx, config)
  return captured.definition
}

function event(type, data, time) {
  return { type, seq: 0, time, data }
}

function header(provider, model, time) {
  return event('request/header', { header: { config: { provider, model } }, reason: 'initial' }, time)
}

function message(turn, step, usage, time) {
  return event('assistant/message', { turn, step, message: {}, stream: [], usage }, time)
}

function fold(definition, events) {
  let state = definition.init({}, 0)
  for (const item of events) state = definition.apply(state, item)
  return { state, view: definition.wire.view(state) }
}

function check(name, actual, expected) {
  const ok = Math.abs(actual - expected) < 1e-9
  if (!ok) {
    failures += 1
    console.log(`FAIL ${name}: expected ${expected}, got ${actual}`)
  } else {
    console.log(`ok   ${name}: ${actual}`)
  }
}

function checkFlag(name, actual, expected) {
  const ok = actual === expected
  if (!ok) failures += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${actual}`)
}

const PEAK_TIME = Date.UTC(2026, 11, 3, 2, 0, 0) // Thursday 10:00 Beijing
const NOON_TIME = Date.UTC(2026, 11, 3, 4, 0, 0) // Thursday 12:00 Beijing
const EDGE_START = Date.UTC(2026, 11, 3, 0, 0, 0) // Thursday 08:00 Beijing
const EDGE_END = Date.UTC(2026, 11, 3, 14, 0, 0) // Thursday 22:00 Beijing
const LATE = Date.UTC(2026, 11, 3, 13, 59, 0) // Thursday 21:59 Beijing
const EARLY = Date.UTC(2026, 11, 2, 23, 59, 0) // Thursday 07:59 Beijing
const SATURDAY = Date.UTC(2026, 11, 5, 2, 0, 0) // Saturday 10:00 Beijing

const flash = header('aliyun', 'deepseek-v4.1-flash-1017', PEAK_TIME)
const MISS_1M = { inputTokens: 1_000_000, outputTokens: 0 }

const def = await definitionFor(undefined)

// Default preset: 1M cache-miss input at 2 CNY/M in peak.
{
  const { view } = fold(def, [flash, message(0, 0, MISS_1M, PEAK_TIME)])
  check('peak miss input', view.totalCost, 2)
  check('peak bucket', view.peakCost, 2)
  checkFlag('priced', view.priced, true)
  checkFlag('preset', view.preset, 'aliyun-payg')
  check('model row cost', view.models[0].cost, 2)
}

// Peak runs every day 08:00-22:00; start is inclusive, end exclusive.
for (const [name, time] of [
  ['noon', NOON_TIME],
  ['peak start 08:00', EDGE_START],
  ['21:59', LATE],
  ['saturday', SATURDAY],
]) {
  const { view } = fold(def, [flash, message(0, 0, MISS_1M, time)])
  check(`${name} peak input`, view.peakCost, 2)
}

for (const [name, time] of [
  ['22:00', EDGE_END],
  ['07:59', EARLY],
]) {
  const { view } = fold(def, [flash, message(0, 0, MISS_1M, time)])
  check(`${name} off-peak input`, view.offPeakCost, 1)
}

// Cache hits and output use their own prices.
{
  const hitView = fold(def, [flash, message(0, 0, { inputTokens: 0, cacheReadTokens: 1_000_000, outputTokens: 0 }, PEAK_TIME)]).view
  check('peak cache hit input', hitView.totalCost, 0.04)
  const outView = fold(def, [flash, message(0, 0, { inputTokens: 0, outputTokens: 1_000_000 }, PEAK_TIME)]).view
  check('peak output', outView.totalCost, 8)
}

// A streaming attempt sample is replaced by the settlement of the same step.
{
  const attempted = event('assistant/attempt', {
    turn: 0,
    step: 0,
    stream: [{ type: 'chunk', time: PEAK_TIME, chunk: { type: 'usage', usage: { inputTokens: 500_000, outputTokens: 0 } } }],
  }, PEAK_TIME)
  const { view } = fold(def, [flash, attempted, message(0, 0, MISS_1M, PEAK_TIME)])
  check('settlement replaces streaming sample', view.totalCost, 2)
  check('replaced sample tokens', view.missTokens, 1_000_000)
}

// A retried attempt is billed again.
{
  const attempted = event('assistant/attempt', {
    turn: 0,
    step: 0,
    stream: [{ type: 'chunk', time: PEAK_TIME, chunk: { type: 'usage', usage: { inputTokens: 1_000_000, outputTokens: 0 } } }],
  }, PEAK_TIME)
  const retry = event('llm/retry-started', { retryId: 'r1', turn: 0, step: 0, retry: 1 }, PEAK_TIME)
  const { view } = fold(def, [flash, attempted, retry, message(0, 0, MISS_1M, PEAK_TIME)])
  check('retry billed twice', view.totalCost, 4)
}

// An unknown model is recorded but never guessed at.
{
  const { view } = fold(def, [header('acme', 'mystery-1', PEAK_TIME), message(0, 0, MISS_1M, PEAK_TIME)])
  check('unknown model cost', view.totalCost, 0)
  checkFlag('unknown model unpriced', view.priced, false)
  checkFlag('unknown model row priced', view.models[0].priced, false)
  check('unknown model tokens kept', view.missTokens, 1_000_000)
}

// A configured second model gets its own rate card and its own row.
{
  const twoModels = await definitionFor({
    models: [
      { match: 'flash', cacheHit: { peak: 0.04, offPeak: 0.02 }, cacheMiss: { peak: 2, offPeak: 1 }, output: { peak: 8, offPeak: 4 } },
      { match: 'pro', label: 'DeepSeek Pro', cacheHit: { peak: 0.3, offPeak: 0.15 }, cacheMiss: { peak: 9, offPeak: 4.5 }, output: { peak: 27, offPeak: 13.5 } },
    ],
  })
  const { view } = fold(twoModels, [
    flash,
    message(0, 0, MISS_1M, PEAK_TIME),
    header('aliyun', 'deepseek-v4-pro-0813', PEAK_TIME),
    message(0, 1, MISS_1M, PEAK_TIME),
  ])
  check('two models total', view.totalCost, 11)
  checkFlag('two model rows', view.models.length, 2)
  check('most expensive row first', view.models[0].cost, 9)
  checkFlag('label used', view.models[0].model, 'DeepSeek Pro')
}

// A model can carry its own peak clock.
{
  const ownClock = await definitionFor({
    models: [
      { match: 'flash', cacheHit: { peak: 0.04, offPeak: 0.02 }, cacheMiss: { peak: 2, offPeak: 1 }, output: { peak: 8, offPeak: 4 } },
      {
        match: 'qwen',
        weekdays: [1, 2, 3, 4, 5],
        peakWindows: ['09:00-18:00'],
        cacheHit: { peak: 0.2, offPeak: 0.1 },
        cacheMiss: { peak: 4, offPeak: 2 },
        output: { peak: 12, offPeak: 6 },
      },
    ],
  })
  const saturdayQwen = fold(ownClock, [
    header('aliyun', 'qwen-plus', SATURDAY),
    message(0, 0, MISS_1M, SATURDAY),
  ]).view
  check('qwen weekend off-peak', saturdayQwen.offPeakCost, 2)
  const saturdayFlash = fold(ownClock, [flash, message(0, 0, MISS_1M, SATURDAY)]).view
  check('flash weekend still peak', saturdayFlash.peakCost, 2)
}

// An unknown preset falls back to the default card instead of pricing nothing.
{
  const fallback = await definitionFor({ preset: 'no-such-preset' })
  const { view } = fold(fallback, [flash, message(0, 0, MISS_1M, PEAK_TIME)])
  check('unknown preset falls back', view.totalCost, 2)
  checkFlag('fallback preset name', view.preset, 'aliyun-payg')
}

// A configured holiday is billed off-peak.
{
  const holiday = await definitionFor({ holidays: ['2026-12-03'] })
  const { view } = fold(holiday, [flash, message(0, 0, MISS_1M, PEAK_TIME)])
  check('holiday off-peak input', view.offPeakCost, 1)
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)