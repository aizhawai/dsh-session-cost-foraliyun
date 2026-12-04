// Host fold checks for the session cost projection (`node test/fold.mjs`).
import { apply } from '../index.js'

let failures = 0

async function definitionFor(config) {
  const captured = {}
  const ctx = {
    get: () => undefined,
    // A profile without a browser carrier never injects `webServer`, so the
    // route child never starts; this suite only exercises the projection.
    inject: () => {},
    sessionProjections: {
      register: async (definition) => {
        captured.definition = definition
        return { dispose: async () => {} }
      },
    },
  }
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
  return definition.wire.view(state)
}

function check(name, actual, expected) {
  const ok = actual === expected
  if (!ok) failures += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${actual}`)
}

const T0 = Date.UTC(2026, 11, 3, 2, 0, 0)
const MIN0 = Math.floor(T0 / 60_000)
const MIN1 = MIN0 + 7

const def = await definitionFor(undefined)
const flash = header('aliyun', 'deepseek-v4.1-flash-1017', T0)

// One settlement books one minute bucket.
{
  const view = fold(def, [flash, message(0, 0, { inputTokens: 1_000_000, outputTokens: 0 }, T0)])
  check('one model row', view.models.length, 1)
  check('bucket minute', view.models[0].minutes[0][0], MIN0)
  check('bucket miss tokens', view.models[0].minutes[0][2], 1_000_000)
  check('label from card', view.models[0].name, 'DeepSeek Flash')
}

// The settlement replaces the streaming sample of the same step.
{
  const attempted = event('assistant/attempt', {
    turn: 0,
    step: 0,
    stream: [{ type: 'chunk', time: T0, chunk: { type: 'usage', usage: { inputTokens: 500_000, outputTokens: 0 } } }],
  }, T0)
  const view = fold(def, [flash, attempted, message(0, 0, { inputTokens: 1_000_000, outputTokens: 0 }, T0)])
  check('replacement keeps one bucket', view.models[0].minutes.length, 1)
  check('replace miss tokens', view.models[0].minutes[0][2], 1_000_000)
}

// A retried attempt is billed again and lands in the same minute bucket.
{
  const attempted = event('assistant/attempt', {
    turn: 0,
    step: 0,
    stream: [{ type: 'chunk', time: T0, chunk: { type: 'usage', usage: { inputTokens: 1_000_000, outputTokens: 0 } } }],
  }, T0)
  const retry = event('llm/retry-started', { retryId: 'r1', turn: 0, step: 0, retry: 1 }, T0)
  const view = fold(def, [flash, attempted, retry, message(0, 0, { inputTokens: 1_000_000, outputTokens: 0 }, T0)])
  check('retry summed in one minute', view.models[0].minutes[0][2], 2_000_000)
}

// Steps at different minutes stay separate, in time order.
{
  const view = fold(def, [
    flash,
    message(0, 0, { inputTokens: 100, outputTokens: 0 }, T0),
    message(0, 1, { inputTokens: 200, outputTokens: 0 }, T0 + 7 * 60_000),
  ])
  check('two buckets', view.models[0].minutes.length, 2)
  check('first bucket minute', view.models[0].minutes[0][0], MIN0)
  check('second bucket minute', view.models[0].minutes[1][0], MIN1)
}

// A model with no card keeps its buckets and its own name.
{
  const view = fold(def, [header('acme', 'mystery-1', T0), message(0, 0, { inputTokens: 10, outputTokens: 0 }, T0)])
  check('unknown model name', view.models[0].name, 'mystery-1')
  check('unknown model still bucketed', view.models[0].minutes[0][2], 10)
}

// The row config overrides the default card handed to the Client.
{
  const configured = await definitionFor({
    peakWindows: ['09:00-18:00'],
    holidays: [0],
    models: [{
      match: 'pro',
      label: 'Pro',
      peakEnabled: false,
      holidayEnabled: true,
      cacheHit: { peak: 0.3, offPeak: 0.15 },
      cacheMiss: { peak: 9, offPeak: 4.5 },
      output: { peak: 27, offPeak: 13.5 },
    }],
  })
  const view = fold(configured, [flash, message(0, 0, { inputTokens: 1, outputTokens: 0 }, T0)])
  check('model window from config', view.defaultCard.models[0].peakWindows[0], '09:00-18:00')
  check('model holiday from config', view.defaultCard.models[0].holidays[0], 0)
  check('peak switch carried', view.defaultCard.models[0].peakEnabled, false)
  check('holiday switch carried', view.defaultCard.models[0].holidayEnabled, true)
  check('card label', view.defaultCard.models[0].label, 'Pro')
}

// Without config the card defaults to weekends-as-holidays and 08:00-22:00.
{
  const view = fold(def, [flash, message(0, 0, { inputTokens: 1, outputTokens: 0 }, T0)])
  check('default window', view.defaultCard.models[0].peakWindows[0], '08:00-22:00')
  check('default holidays', view.defaultCard.models[0].holidays.join(','), '0,6')
  check('default holiday switch', view.defaultCard.models[0].holidayEnabled, true)
}

// A partial config keeps the built-in off-peak price instead of zeroing it.
{
  const partial = await definitionFor({
    models: [{ match: 'flash', cacheHit: { peak: 0.04 }, cacheMiss: { peak: 2 }, output: { peak: 8 } }],
  })
  const view = fold(partial, [flash, message(0, 0, { inputTokens: 1, outputTokens: 0 }, T0)])
  check('partial config keeps off-peak hit price', view.defaultCard.models[0].cacheHit.offPeak, 0.02)
  check('partial config keeps off-peak miss price', view.defaultCard.models[0].cacheMiss.offPeak, 1)
  check('partial config keeps off-peak output price', view.defaultCard.models[0].output.offPeak, 4)
}

// Usage that arrives before any request header gets a readable label.
{
  const view = fold(def, [message(0, 0, { inputTokens: 1, outputTokens: 0 }, T0)])
  check('anonymous model label', view.models[0].name, '(unknown model)')
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)