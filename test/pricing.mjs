// Pricing-engine checks for the Client half (`node test/pricing.mjs`).
// Loads client.js with a stub `window` and `require`, then drives `__test`.
import { readFileSync } from 'node:fs'

let failures = 0

function check(name, actual, expected) {
  const ok = typeof expected === 'number' ? Math.abs(actual - expected) < 1e-9 : actual === expected
  if (!ok) failures += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${actual}`)
}

const fakeReact = {
  createElement: () => null,
  useState: (value) => [value, () => {}],
  useEffect: () => {},
  useRef: (value) => ({ current: value === undefined ? null : value }),
  Component: class { constructor(props) { this.props = props } },
}

const storage = new Map()
let handle = null
const windowStub = {
  __ModuleLoader__: { load: ({ factory }) => { handle = factory(requireStub) } },
  localStorage: {
    getItem: key => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => { storage.set(key, value) },
    removeItem: (key) => { storage.delete(key) },
  },
}

function requireStub(id) {
  if (id === 'react') return fakeReact
  throw new Error(`unexpected require: ${id}`)
}

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
// eslint-disable-next-line no-new-func
new Function('window', source)(windowStub)
const { priceSession, normalizeCard, formatAmount } = handle.__test

const MIN = 60_000
const PEAK_MINUTE = Math.floor(Date.UTC(2026, 11, 3, 2, 0, 0) / MIN) // Thursday 10:00 Beijing
const NIGHT_MINUTE = Math.floor(Date.UTC(2026, 11, 3, 15, 0, 0) / MIN) // Thursday 23:00 Beijing
const SATURDAY_MINUTE = Math.floor(Date.UTC(2026, 11, 5, 2, 0, 0) / MIN) // Saturday 10:00 Beijing

const FLASH = {
  match: 'flash',
  label: 'Flash',
  peakEnabled: true,
  peakWindows: ['08:00-22:00'],
  holidayEnabled: true,
  holidays: [0, 6],
  cacheHit: { peak: 0.04, offPeak: 0.02 },
  cacheMiss: { peak: 2, offPeak: 1 },
  output: { peak: 8, offPeak: 4 },
}

const PRO = {
  match: 'pro',
  label: 'Pro',
  peakEnabled: true,
  peakWindows: ['08:00-22:00'],
  holidayEnabled: false,
  holidays: [],
  cacheHit: { peak: 0.3, offPeak: 0.15 },
  cacheMiss: { peak: 9, offPeak: 4.5 },
  output: { peak: 27, offPeak: 13.5 },
}

const DEFAULTS = { preset: 'aliyun-payg', currency: 'CNY', utcOffsetMinutes: 480, models: [FLASH] }

/**
 * Build an effective card the way the component does.
 * @param models - model entries.
 * @returns the normalized card.
 */
function card(models = [FLASH, PRO]) {
  return normalizeCard({ ...DEFAULTS, models }, DEFAULTS)
}

function payload(minute, hit = 0, miss = 0, out = 0, model = 'deepseek-v4.1-flash-1017') {
  return { currency: 'CNY', models: [{ model, name: 'Flash', minutes: [[minute, hit, miss, out]] }] }
}

// Peak / off-peak rates.
check('peak miss', priceSession(payload(PEAK_MINUTE, 0, 1_000_000), card()).totalCost, 2)
check('night miss', priceSession(payload(NIGHT_MINUTE, 0, 1_000_000), card()).totalCost, 1)
check('peak cache hit', priceSession(payload(PEAK_MINUTE, 1_000_000), card()).totalCost, 0.04)
check('peak output', priceSession(payload(PEAK_MINUTE, 0, 0, 1_000_000), card()).totalCost, 8)

// Weekends default to holidays, so Saturday bills off-peak.
{
  const weekend = priceSession(payload(SATURDAY_MINUTE, 0, 1_000_000), card())
  check('saturday off-peak by default', weekend.totalCost, 1)
  check('saturday counted as off-peak', weekend.offPeakCost, 1)
  const noHoliday = priceSession(payload(SATURDAY_MINUTE, 0, 1_000_000), card([{ ...FLASH, holidayEnabled: false }]))
  check('saturday peak when holiday off', noHoliday.totalCost, 2)
}

// Turning peak pricing off bills one flat rate around the clock.
{
  const flat = priceSession(payload(NIGHT_MINUTE, 0, 1_000_000), card([{ ...FLASH, peakEnabled: false }]))
  check('flat price at night', flat.totalCost, 2)
  check('flat bucket reported', flat.flatCost, 2)
  check('flat leaves peak empty', flat.peakCost, 0)
  check('flat disables peak rows', flat.peakEnabled, false)
}

// A per-model window overrides the shared one.
{
  const narrow = card([{ ...FLASH, peakWindows: ['09:00-10:00'] }])
  check('outside the model window is off-peak', priceSession(payload(PEAK_MINUTE, 0, 1_000_000), narrow).totalCost, 1)
}

// Two models in one session are priced and listed separately.
{
  const view = priceSession({
    currency: 'CNY',
    models: [
      { model: 'deepseek-v4.1-flash-1017', name: 'Flash', minutes: [[PEAK_MINUTE, 0, 1_000_000, 0]] },
      { model: 'deepseek-v4-pro-0813', name: 'Pro', minutes: [[PEAK_MINUTE, 0, 1_000_000, 0]] },
    ],
  }, card())
  check('two rows', view.models.length, 2)
  check('total across models', view.totalCost, 11)
  check('most expensive first', view.models[0].cost, 9)
  check('pro row name', view.models[0].model, 'Pro')
}

// A model with no rate entry is reported but costs nothing.
{
  const view = priceSession({ currency: 'CNY', models: [{ model: 'mystery-1', name: 'mystery-1', minutes: [[PEAK_MINUTE, 0, 1_000, 0]] }] }, card())
  check('unknown model cost', view.totalCost, 0)
  check('unknown model flagged', view.models[0].priced, false)
  check('unknown model tokens kept', view.missTokens, 1_000)
  check('session not priced', view.priced, false)
}

// Bad config never reaches the engine.
{
  const cleaned = normalizeCard({
    models: [
      { match: '', cacheMiss: { peak: 1 } },
      { match: 'flash', cacheMiss: { peak: -5, offPeak: 2 }, peakWindows: ['bad'], holidays: [9, 1] },
    ],
  }, card())
  check('empty match dropped', cleaned.models.length, 1)
  check('negative rate falls back to the base rate', cleaned.models[0].cacheMiss.peak, 2)
  check('invalid holiday day dropped', cleaned.models[0].holidays.length, 1)
  check('windows kept as text', cleaned.models[0].peakWindows.length, 1)
}

// A window that wraps past midnight still marks its hours as peak.
{
  const wrap = card([{ ...FLASH, peakWindows: ['22:00-02:00'] }])
  check('wrapping window covers 23:00', priceSession(payload(NIGHT_MINUTE, 0, 1_000_000), wrap).totalCost, 2)
  check('wrapping window excludes noon', priceSession(payload(PEAK_MINUTE, 0, 1_000_000), wrap).totalCost, 1)
}

// Editor text reaches the engine as text and is coerced on save.
{
  const typed = normalizeCard({ models: [{ match: 'flash', cacheMiss: { peak: '0.05', offPeak: '0.5' } }] }, card())
  check('typed decimal price survives', typed.models[0].cacheMiss.peak, 0.05)
check('typed decimal off-peak survives', typed.models[0].cacheMiss.offPeak, 0.5)
const negativeOffset = normalizeCard({ utcOffsetMinutes: '-480', models: [FLASH] }, card())
check('negative offset survives', negativeOffset.utcOffsetMinutes, -480)
}

// ------------------------------------------------------- display precision

check('display keeps four decimals for a total', formatAmount(10.8945), '10.8945')
check('display keeps four decimals for a whole number', formatAmount(8), '8.0000')
check('display prints a real zero as four decimals', formatAmount(0), '0.0000')
check('display marks a missing amount with a dash', formatAmount(Number.NaN), '—')
check('display rounds half up at the fourth decimal', formatAmount(0.00005), '0.0001')

// Displayed parts are rounded first, then added, so what the eye adds up closes.
{
  const tiny = 1_000 // 1,000 peak cache-hit tokens cost 0.00004 with FLASH rates.
  const view = priceSession({
    currency: 'CNY',
    models: [
      { model: 'deepseek-v4.1-flash-a', name: 'Flash A', minutes: [[PEAK_MINUTE, tiny, 0, 0], [NIGHT_MINUTE, 0, 0, 1]] },
      { model: 'deepseek-v4.1-flash-b', name: 'Flash B', minutes: [[PEAK_MINUTE, tiny, 0, 0], [NIGHT_MINUTE, 0, 0, 1]] },
    ],
  }, card())
  const rowSum = view.models.map(row => row.displayCost).reduce((total, value) => total + value, 0)
  const segmentSum = view.display.peakCost + view.display.offPeakCost + view.display.flatCost
  check('each model row carries its displayed cost', typeof view.models[0].displayCost, 'number')
  check('displayed model rows add to displayed main total', Math.round(rowSum * 1e4) / 1e4, view.display.totalCost)
  check('displayed peak, off-peak and flat add to displayed main total', Math.round(segmentSum * 1e4) / 1e4, view.display.totalCost)
  check('exact total is still the unrounded sum', Math.abs(view.totalCost - rowSum) > 1e-12, true)
  check('two sub-unit rows display as one closed zero total', view.display.totalCost, 0)
}

{
  const view = priceSession({
    currency: 'CNY',
    models: [{ model: 'mystery-1', name: 'mystery-1', minutes: [[PEAK_MINUTE, 0, 1_000, 0]] }],
  }, card())
  check('unpriced model count is reported for the total', view.unpricedModels, 1)
  check('priced model leaves unpriced count at zero', priceSession(payload(PEAK_MINUTE, 0, 1_000_000), card()).unpricedModels, 0)
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
