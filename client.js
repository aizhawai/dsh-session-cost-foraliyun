/**
 * Client half of the session cost bundle.
 *
 * Reads the host `sessionCost` projection (per-model token buckets stamped with
 * the minute they settled), prices them with an editable rate card, and shows
 * the result in a composer dock button. Each model carries its own peak and
 * holiday settings, edited in the button's panel.
 */

window.__ModuleLoader__.load({
  id: 'dsh-session-cost-foraliyun',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    let createPortal = null
    try {
      const reactDom = require('react-dom')
      createPortal = typeof reactDom.createPortal === 'function' ? reactDom.createPortal : null
    } catch {
      createPortal = null
    }

    const NS = 'session-cost'
    const STORAGE_KEY = 'dsh.session-cost.card.v2'
    const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6]

    const ZH = {
      'pill.amount': '{amount}',
      'pill.unpriced': '{amount}—',
      'pill.aria': '会话费用 {amount}，点击查看明细与配置',
      'detail.peak': '峰时',
      'detail.offPeak': '谷时',
      'detail.flat': '统一价',
      'detail.hit': '缓存命中',
      'detail.miss': '未命中输入',
      'detail.output': '输出',
      'detail.tokens': '{count} tokens',
      'panel.title': '本会话费用',
      'panel.models': '按模型',
      'panel.total': '费用合计',
      'panel.main': '主会话',
      'panel.mainModels': '主会话 · 按模型',
      'panel.subagentDetail': '子 agent 明细',
      'panel.subagents': '子 agent',
      'panel.subagentRunning': '运行中',
      'panel.grandTotal': '含子 agent 总计',
      'panel.childUnpriced': '无价目',
      'panel.none': '本会话还没有计费记录',
      'panel.noPrice': '无价目',
      'panel.edit': '配置价目',
      'panel.save': '保存',
      'panel.cancel': '取消',
      'panel.reset': '恢复默认',
      'panel.addModel': '添加模型',
      'panel.remove': '删除',
      'panel.label': '显示名',
      'panel.match': '模型匹配',
      'panel.matchHint': '模型 id 的子串，例如 flash',
      'panel.peakSwitch': '峰谷计价',
      'panel.holidaySwitch': '节假日按谷价',
      'panel.holidayHint': '选中视为节假日：全天按谷价',
      'panel.peakWindow': '高峰时段',
      'panel.peakPrices': '高峰价',
      'panel.offPeakPrices': '谷时价',
      'panel.flatPrices': '单价',
      'panel.hitPrice': '命中',
      'panel.missPrice': '未命中',
      'panel.outPrice': '输出',
      'panel.offset': '时区偏移（分钟）',
      'panel.unit': '元 / 百万 tokens',
      'panel.hint': '价目保存在本浏览器，保存后立即生效。',
      'panel.needMatch': '每个模型都要填写「模型匹配」才能保存。',
      'panel.saved': '已保存',
      'weekday.0': '日',
      'weekday.1': '一',
      'weekday.2': '二',
      'weekday.3': '三',
      'weekday.4': '四',
      'weekday.5': '五',
      'weekday.6': '六',
    }

    const EN = {
      'pill.amount': '{amount}',
      'pill.unpriced': '{amount}—',
      'pill.aria': 'Session cost {amount}, open details and settings',
      'detail.peak': 'Peak',
      'detail.offPeak': 'Off-peak',
      'detail.flat': 'Flat',
      'detail.hit': 'Cache hit',
      'detail.miss': 'Cache miss',
      'detail.output': 'Output',
      'detail.tokens': '{count} tokens',
      'panel.title': 'Session cost',
      'panel.models': 'By model',
      'panel.total': 'Cost total',
      'panel.main': 'Main session',
      'panel.mainModels': 'Main session · by model',
      'panel.subagentDetail': 'Sub-agent detail',
      'panel.subagents': 'Sub-agents',
      'panel.subagentRunning': 'running',
      'panel.grandTotal': 'Total incl. sub-agents',
      'panel.childUnpriced': 'no rate',
      'panel.none': 'Nothing billed in this session yet',
      'panel.noPrice': 'no rate',
      'panel.edit': 'Configure rates',
      'panel.save': 'Save',
      'panel.cancel': 'Cancel',
      'panel.reset': 'Restore defaults',
      'panel.addModel': 'Add model',
      'panel.remove': 'Remove',
      'panel.label': 'Label',
      'panel.match': 'Model match',
      'panel.matchHint': 'Substring of the model id, e.g. flash',
      'panel.peakSwitch': 'Peak pricing',
      'panel.holidaySwitch': 'Holidays off-peak',
      'panel.holidayHint': 'Selected days bill off-peak all day',
      'panel.peakWindow': 'Peak windows',
      'panel.peakPrices': 'Peak price',
      'panel.offPeakPrices': 'Off-peak price',
      'panel.flatPrices': 'Flat price',
      'panel.hitPrice': 'hit',
      'panel.missPrice': 'miss',
      'panel.outPrice': 'output',
      'panel.offset': 'UTC offset (minutes)',
      'panel.unit': 'CNY per M tokens',
      'panel.hint': 'Rates are stored in this browser and apply as soon as you save.',
      'panel.needMatch': 'Every model needs a model match before saving.',
      'panel.saved': 'Saved',
      'weekday.0': 'Su',
      'weekday.1': 'Mo',
      'weekday.2': 'Tu',
      'weekday.3': 'We',
      'weekday.4': 'Th',
      'weekday.5': 'Fr',
      'weekday.6': 'Sa',
    }

    // ---------------------------------------------------------------- pricing

    /**
     * Parse one `HH:MM-HH:MM` window.
     * @param text - window text.
     * @returns `{ start, end }` in minutes, or null.
     */
    function parseWindow(text) {
      const match = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(String(text).trim())
      if (match === null) return null
      const start = Number(match[1]) * 60 + Number(match[2])
      const end = Number(match[3]) * 60 + Number(match[4])
      // A window whose end is before its start wraps past midnight.
      return start >= 0 && end <= 1440 && start !== end ? { start, end } : null
    }

    /**
     * The rate entry for one model id.
     * @param model - model id.
     * @param card - rate card.
     * @returns the entry, or null.
     */
    function rateFor(model, card) {
      if (typeof model !== 'string' || model === '') return null
      const lower = model.toLowerCase()
      for (const entry of card.models) {
        const match = typeof entry.match === 'string' ? entry.match : ''
        // An empty match is not a wildcard; the editor drops such rows on save.
        if (match === '') continue
        if (lower.includes(match.toLowerCase())) return entry
      }
      return null
    }

    /**
     * Which price segment one settled minute belongs to for one model.
     * @param minute - Unix epoch minutes.
     * @param entry - rate entry.
     * @param card - rate card.
     * @param windows - parsed peak windows of that entry.
     * @returns 'peak', 'offPeak', or 'flat' when peak pricing is off.
     */
    function segmentOf(minute, entry, card, windows) {
      if (entry.peakEnabled === false) return 'flat'
      const shifted = new Date(minute * 60_000 + card.utcOffsetMinutes * 60_000)
      if (entry.holidayEnabled !== false && entry.holidays.indexOf(shifted.getUTCDay()) !== -1) return 'offPeak'
      const minutesOfDay = shifted.getUTCHours() * 60 + shifted.getUTCMinutes()
      const within = (window) => (window.start < window.end
        ? minutesOfDay >= window.start && minutesOfDay < window.end
        : minutesOfDay >= window.start || minutesOfDay < window.end)
      return windows.some(within) ? 'peak' : 'offPeak'
    }

    /**
     * Price one token bucket.
     * @param hit - cache-hit input tokens.
     * @param miss - cache-miss input tokens.
     * @param out - output tokens.
     * @param entry - rate entry.
     * @param segment - 'peak', 'offPeak', or 'flat'.
     * @returns the cost in the card's currency.
     */
    function costOf(hit, miss, out, entry, segment) {
      const price = (pair) => (segment === 'peak' ? pair.peak : segment === 'offPeak' ? pair.offPeak : pair.peak)
      return (hit * price(entry.cacheHit) + miss * price(entry.cacheMiss) + out * price(entry.output)) / 1e6
    }

    /**
     * Price a whole session payload under one card.
     * @param payload - the `sessionCost` projection value.
     * @param card - rate card in effect.
     * @returns totals, per-model rows, and the share of each segment.
     */
    function priceSession(payload, card) {
      const rows = []
      let peakCost = 0
      let offPeakCost = 0
      let flatCost = 0
      let peakEnabled = false
      const models = Array.isArray(payload.models) ? payload.models : []
      for (const model of models) {
        const entry = rateFor(model.model, card)
        const windows = entry === null ? [] : entry.peakWindows.map(parseWindow).filter(window => window !== null)
        let cost = 0
        let hit = 0
        let miss = 0
        let out = 0
        let modelPeak = 0
        let modelOffPeak = 0
        let modelFlat = 0
        const minutes = Array.isArray(model.minutes) ? model.minutes : []
        for (const [minute, bucketHit, bucketMiss, bucketOut] of minutes) {
          hit += bucketHit
          miss += bucketMiss
          out += bucketOut
          if (entry === null) continue
          const segment = segmentOf(minute, entry, card, windows)
          if (segment === 'peak') peakEnabled = true
          const part = costOf(bucketHit, bucketMiss, bucketOut, entry, segment)
          cost += part
          if (segment === 'peak') modelPeak += part
          else if (segment === 'flat') modelFlat += part
          else modelOffPeak += part
        }
        peakCost += modelPeak
        offPeakCost += modelOffPeak
        flatCost += modelFlat
        rows.push({
          model: model.name !== '' ? model.name : model.model,
          id: model.model,
          priced: entry !== null,
          cost,
          hitTokens: hit,
          missTokens: miss,
          outputTokens: out,
        })
      }
      rows.sort((left, right) => right.cost - left.cost)
      return {
        currency: card.currency,
        totalCost: peakCost + offPeakCost + flatCost,
        peakCost,
        offPeakCost,
        flatCost,
        peakEnabled,
        hitTokens: rows.reduce((total, row) => total + row.hitTokens, 0),
        missTokens: rows.reduce((total, row) => total + row.missTokens, 0),
        outputTokens: rows.reduce((total, row) => total + row.outputTokens, 0),
        priced: rows.some(row => row.priced),
        models: rows,
      }
    }

    /**
 * Price this session together with the child sessions under it.
 *
 * The parent payload and every child payload carry the same minute buckets, so
 * one card prices them all: nothing is re-derived and the parent's own total
 * is untouched. Children already priced inside the parent are never added —
 * a child session bills in its own log, so its buckets are disjoint.
 * @param payload - this session's `sessionCost` projection value.
 * @param children - child payloads served by the Host.
 * @param card - rate card in effect.
 * @returns the parent view, one row per child, and the tree totals.
 */
function summarizeTree(payload, children, card) {
  const self = priceSession(payload, card)
  const rows = []
  for (const child of Array.isArray(children) ? children : []) {
    if (child === null || typeof child !== 'object') continue
    if (!Array.isArray(child.models) || child.models.length === 0) continue
    const view = priceSession({ models: child.models }, card)
    const id = typeof child.id === 'string' ? child.id : ''
    rows.push({
      id,
      name: typeof child.name === 'string' && child.name !== '' ? child.name : id,
      path: typeof child.path === 'string' ? child.path : undefined,
      depth: Number.isInteger(child.depth) && child.depth > 0 ? child.depth : 1,
      running: child.activity === 'running',
      cost: view.totalCost,
      priced: view.priced,
    })
  }
  const childCost = rows.reduce((total, row) => total + row.cost, 0)
  return { self, rows, childCost, grandTotal: self.totalCost + childCost }
}

// ------------------------------------------------------------- card store

    /**
     * Normalize a stored or edited card.
     * @param input - candidate card.
     * @param fallback - card to borrow missing fields from.
     * @returns a usable card.
     */
    function normalizeCard(input, fallback) {
      const source = input !== null && typeof input === 'object' ? input : {}
      // Prices arrive as numbers from the host and as raw text from the editor,
      // so an in-progress "0." or "-480" survives until the save normalizes it.
      const pick = (value, or) => {
        const number = typeof value === 'string' ? (value.trim() === '' ? Number.NaN : Number(value)) : value
        return Number.isFinite(number) && number >= 0 ? number : or
      }
      const pair = (value, or) => ({
        peak: typeof value === 'object' && value !== null ? pick(value.peak, or.peak) : or.peak,
        offPeak: typeof value === 'object' && value !== null ? pick(value.offPeak, or.offPeak) : or.offPeak,
      })
      const models = []
      const sourceModels = Array.isArray(source.models) ? source.models : []
      for (const entry of sourceModels) {
        if (entry === null || typeof entry !== 'object') continue
        if (typeof entry.match !== 'string' || entry.match === '') continue
        const base = (fallback.models || []).find(candidate => candidate.match === entry.match) || { cacheHit: { peak: 0, offPeak: 0 }, cacheMiss: { peak: 0, offPeak: 0 }, output: { peak: 0, offPeak: 0 } }
        models.push({
          match: entry.match,
          label: typeof entry.label === 'string' && entry.label !== '' ? entry.label : entry.match,
          peakEnabled: entry.peakEnabled !== false,
          peakWindows: Array.isArray(entry.peakWindows) ? entry.peakWindows.filter(text => typeof text === 'string') : ['08:00-22:00'],
          holidayEnabled: entry.holidayEnabled !== false,
          holidays: Array.isArray(entry.holidays)
            ? entry.holidays.filter(day => Number.isInteger(day) && day >= 0 && day <= 6)
            : [0, 6],
          cacheHit: pair(entry.cacheHit, base.cacheHit),
          cacheMiss: pair(entry.cacheMiss, base.cacheMiss),
          output: pair(entry.output, base.output),
        })
      }
      const offset = typeof source.utcOffsetMinutes === 'string' ? Number(source.utcOffsetMinutes) : source.utcOffsetMinutes
      return {
        preset: typeof source.preset === 'string' ? source.preset : fallback.preset,
        currency: typeof source.currency === 'string' && source.currency !== '' ? source.currency : fallback.currency,
        utcOffsetMinutes: Number.isFinite(offset) ? Math.max(-840, Math.min(840, offset)) : fallback.utcOffsetMinutes,
        models: models.length > 0 ? models : (fallback.models || []).map(entry => ({ ...entry })),
      }
    }

    /**
     * The card this browser saved, else the host default.
     * @param fallback - host default card.
     * @returns the card in effect.
     */
    function loadCard(fallback) {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        if (raw === null) return normalizeCard(fallback, fallback)
        return normalizeCard(JSON.parse(raw), fallback)
      } catch {
        return normalizeCard(fallback, fallback)
      }
    }

    /**
     * Persist a card in this browser.
     * @param card - card to store.
     */
    function storeCard(card) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(card))
      } catch {
        // A blocked storage keeps the card for this page only.
      }
    }

    /** Forget the saved card. */
    function forgetCard() {
      try {
        window.localStorage.removeItem(STORAGE_KEY)
      } catch {
        // Nothing to forget.
      }
    }

    const CARD_ROUTE = '/api/session-cost/card'

    /**
     * Read the card shared through the Host, if the profile has one.
     * @returns the stored card, or null.
     */
    async function fetchSharedCard() {
      try {
        const response = await fetch(CARD_ROUTE, { credentials: 'same-origin' })
        if (!response.ok) return null
        const body = await response.json()
        return body !== null && typeof body === 'object' && body.card ? body.card : null
      } catch {
        return null
      }
    }

    /**
     * Store (or clear, with null) the card shared through the Host.
     * @param card - card to store, or null to clear it.
     */
    function pushSharedCard(card) {
      try {
        void fetch(CARD_ROUTE, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ card }),
        }).catch(() => {})
      } catch {
        // The local copy stays authoritative when the route is unreachable.
      }
    }

    // ----------------------------------------------------------- child tree

    const CHILDREN_ROUTE = '/api/session-cost/children'

    /**
     * Read the priced child payloads of one session from the Host.
     * @param sessionId - the session whose tree is read.
     * @returns the child list, or null when the tree is unavailable.
     */
    async function fetchChildren(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return null
      try {
        const response = await fetch(`${CHILDREN_ROUTE}?session=${encodeURIComponent(sessionId)}`, { credentials: 'same-origin' })
        if (!response.ok) return null
        const body = await response.json()
        if (body === null || typeof body !== 'object' || !Array.isArray(body.children)) return null
        return body.children
      } catch {
        return null
      }
    }

    /**
     * Whether two child lists carry the same payload, so a poll that changed
     * nothing leaves the panel alone.
     * @param left - previous list.
     * @param right - incoming list.
     * @returns true when nothing visible changed.
     */
    function sameChildren(left, right) {
      try {
        return JSON.stringify(left) === JSON.stringify(right)
      } catch {
        return false
      }
    }

    // ------------------------------------------------------------- formatting

    /**
     * Money text with more precision for small amounts.
     * @param value - cost.
     * @returns display text.
     */
    function formatAmount(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      if (value >= 1) return value.toFixed(2)
      if (value >= 0.1) return value.toFixed(3)
      if (value > 0) return value.toFixed(4)
      return '0.00'
    }

    /**
     * Compact token count.
     * @param value - token count.
     * @returns display text.
     */
    function formatTokens(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '0'
      if (value >= 1e6) return `${(value / 1e6).toFixed(value >= 1e7 ? 0 : 1)}M`
      if (value >= 1e3) return `${(value / 1e3).toFixed(value >= 1e5 ? 0 : 1)}K`
      return String(Math.round(value))
    }

    /** The currency prefix of the configured currency. */
    function moneyPrefix(currency) {
      return currency === 'CNY' || currency === undefined || currency === null || currency === ''
        ? '¥'
        : `${currency} `
    }

    // ------------------------------------------------------------------ style

    const anchorStyle = {
      display: 'inline-flex',
      position: 'relative',
      minWidth: 0,
      fontSize: 'calc(var(--dsh-content-font-size-secondary, 13px) - 1px)',
      lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
    }

    const pillStyle = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '6px',
      boxSizing: 'border-box',
      maxWidth: '100%',
      padding: '2px 8px',
      border: 'none',
      borderRadius: '7px',
      background: 'transparent',
      color: 'var(--dsw-alias-label-tertiary)',
      font: 'inherit',
      fontVariantNumeric: 'tabular-nums',
      lineHeight: 'inherit',
      whiteSpace: 'nowrap',
      cursor: 'pointer',
      transition: 'background 120ms ease, color 120ms ease',
    }

    // Same treatment as the shipped pills: no outline, only a light grey fill
    // while hovered or while the panel is open.
    const pillActiveStyle = {
      ...pillStyle,
      background: 'var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2))',
      color: 'var(--dsw-alias-label-secondary)',
    }

    const panelStyle = {
      position: 'fixed',
      zIndex: 1100,
      boxSizing: 'border-box',
      width: '356px',
      maxWidth: 'calc(100vw - 24px)',
      maxHeight: 'min(74vh, 640px)',
      overflowY: 'auto',
      padding: '0',
      borderRadius: '14px',
      border: '0.5px solid var(--dsw-alias-border-l1)',
      background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-secondary)',
      fontSize: '13px',
      lineHeight: '20px',
      cursor: 'default',
    }

    const headerStyle = {
      display: 'flex',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: '12px',
      padding: '12px 16px 10px',
      borderBottom: '0.5px solid var(--dsw-alias-border-l1)',
    }

    const headerTitleStyle = { color: 'var(--dsw-alias-label-tertiary)', fontSize: '12px' }
    const headerValueStyle = {
      color: 'var(--dsw-alias-label-primary)',
      fontSize: '16px',
      fontWeight: 600,
      fontVariantNumeric: 'tabular-nums',
    }

    const bodyStyle = { padding: '10px 16px 14px' }

    const groupStyle = { marginTop: '14px' }
    const groupTitleStyle = {
      marginBottom: '6px',
      color: 'var(--dsw-alias-label-tertiary)',
      fontSize: '11px',
      letterSpacing: '0.02em',
    }

    const rowStyle = {
      display: 'grid',
      gridTemplateColumns: 'minmax(0, 1fr) auto',
      alignItems: 'baseline',
      gap: '12px',
      padding: '1px 0',
    }

    const rowLabelStyle = { color: 'var(--dsw-alias-label-tertiary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
    const rowValueStyle = { color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums', textAlign: 'right' }
    const mutedStyle = { color: 'var(--dsw-alias-label-tertiary)' }

    const linkButtonStyle = {
      padding: '2px 0',
      border: 'none',
      background: 'transparent',
      color: 'var(--dsw-alias-brand-primary)',
      font: 'inherit',
      cursor: 'pointer',
    }

    const smallButtonStyle = {
      padding: '3px 10px',
      border: '0.5px solid var(--dsw-alias-border-l1)',
      borderRadius: '7px',
      background: 'transparent',
      color: 'var(--dsw-alias-label-secondary)',
      font: 'inherit',
      fontSize: '12px',
      cursor: 'pointer',
    }

    const primaryButtonStyle = {
      ...smallButtonStyle,
      borderColor: 'var(--dsw-alias-brand-primary)',
      color: 'var(--dsw-alias-brand-primary)',
      fontWeight: 600,
    }

    const cardStyle = {
      marginTop: '8px',
      padding: '10px',
      border: '0.5px solid var(--dsw-alias-border-l1)',
      borderRadius: '10px',
      background: 'transparent',
    }

    const inputStyle = {
      boxSizing: 'border-box',
      width: '100%',
      minWidth: 0,
      padding: '3px 7px',
      border: '0.5px solid var(--dsw-alias-border-l1)',
      borderRadius: '6px',
      background: 'var(--dsw-alias-bg-base)',
      color: 'var(--dsw-alias-label-primary)',
      font: 'inherit',
      fontSize: '12px',
      fontVariantNumeric: 'tabular-nums',
    }

    const fieldStyle = { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 }
    const fieldLabelStyle = { ...mutedStyle, fontSize: '11px' }
    const priceGrid = { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '6px' }

    /** The coin glyph that marks a priced reading. */
    function CoinIcon() {
      return h('svg', {
        viewBox: '0 0 36 36',
        width: 14,
        height: 14,
        'aria-hidden': true,
        style: { flex: 'none' },
      },
      h('circle', { cx: 18, cy: 18, r: 13, fill: 'none', stroke: 'currentColor', strokeWidth: 2.5 }),
      h('path', {
        d: 'M12 11.5 L18 18 L24 11.5 M18 18 L18 26 M13.5 19.4 H22.5 M13.5 22.6 H22.5',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    /** Identity translate used only when the framework injected no locale seat. */
    const fallbackTranslate = (key) => key

    /** Projection seat used only when the slot supplied no reader; returns no value. */
    const noProjection = () => undefined

    /**
     * A labelled input.
     * @param props - label, value, change handler, input type and step.
     * @returns the field.
     */
    function Field({ label, value, onChange, type = 'text', step, hint }) {
      return h('label', { style: fieldStyle },
        h('span', { style: fieldLabelStyle }, label),
        h('input', { type, step, value, style: inputStyle, onChange: event => onChange(event.target.value) }),
        hint !== undefined && h('span', { style: { ...fieldLabelStyle, opacity: 0.8 } }, hint))
    }

    /**
     * A pill switch.
     * @param props - label, checked flag, change handler, optional hint.
     * @returns the switch row.
     */
    function Switch({ label, checked, onChange, hint }) {
      return h('div', { style: { ...rowStyle, alignItems: 'center', marginTop: '6px' } },
        h('span', { style: { minWidth: 0 } },
          h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, label),
          hint !== undefined && h('span', { style: { ...fieldLabelStyle, display: 'block' } }, hint)),
        h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': checked,
          'aria-label': label,
          onClick: () => onChange(!checked),
          style: {
            position: 'relative',
            flex: 'none',
            width: '30px',
            height: '17px',
            padding: 0,
            border: 'none',
            borderRadius: '9px',
            background: checked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)',
            cursor: 'pointer',
            transition: 'background 120ms ease',
          },
        }, h('span', {
          style: {
            position: 'absolute',
            top: '2px',
            left: checked ? '15px' : '2px',
            width: '13px',
            height: '13px',
            borderRadius: '50%',
            background: 'var(--dsw-alias-bg-base)',
            transition: 'left 120ms ease',
          },
        })))
    }

    /**
     * Weekday chips.
     * @param props - selected days and a toggle handler.
     * @returns the chip row.
     */
    function DayChips({ t, selected, onToggle }) {
      return h('div', { style: { display: 'flex', gap: '4px', marginTop: '6px' } },
        WEEKDAYS.map(day => h('button', {
          key: day,
          type: 'button',
          'aria-pressed': selected.indexOf(day) !== -1,
          onClick: () => onToggle(day),
          style: {
            width: '22px',
            height: '22px',
            padding: 0,
            border: '0.5px solid var(--dsw-alias-border-l1)',
            borderRadius: '6px',
            background: selected.indexOf(day) !== -1 ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
            color: selected.indexOf(day) !== -1 ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)',
            font: 'inherit',
            fontSize: '11px',
            cursor: 'pointer',
          },
        }, t(`weekday.${day}`))))
    }

    /**
     * The read-only summary.
     * @param props - translate seat, priced view, and the edit callback.
     * @returns the summary body.
     */
    function Summary({ t, view, onEdit, tree }) {
      const prefix = moneyPrefix(view.currency)
      const parts = []
      if (view.peakEnabled) parts.push([t('detail.peak'), view.peakCost], [t('detail.offPeak'), view.offPeakCost])
      if (view.flatCost > 0) parts.push([t('detail.flat'), view.flatCost])
      const tokenRows = [
        [t('detail.hit'), view.hitTokens],
        [t('detail.miss'), view.missTokens],
        [t('detail.output'), view.outputTokens],
      ]

      return h('div', null,
        // With children the panel answers "who spent it": the main session and
        // the whole sub-agent tree are two separate numbers, and the header
        // above carries their sum.
        tree !== null && h('div', null,
          h('div', { style: rowStyle },
            h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, t('panel.main')),
            h('span', { style: rowValueStyle }, prefix + formatAmount(view.totalCost))),
          h('div', { style: rowStyle },
            h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, `${t('panel.subagents')} (${tree.rows.length})`),
            h('span', { style: rowValueStyle }, prefix + formatAmount(tree.childCost)))),
        parts.length > 0 && h('div', { style: rowStyle },
          h('span', { style: rowLabelStyle }, parts[0][0]),
          h('span', { style: rowValueStyle }, prefix + formatAmount(parts[0][1]))),
        parts.length > 1 && parts.slice(1).map(([label, value], index) => h('div', { key: `p${index}`, style: rowStyle },
          h('span', { style: rowLabelStyle }, label),
          h('span', { style: rowValueStyle }, prefix + formatAmount(value)))),
        h('div', { style: groupStyle },
          h('div', { style: groupTitleStyle }, t('detail.hit') + ' / ' + t('detail.miss') + ' / ' + t('detail.output')),
          h('div', { style: rowStyle },
            h('span', { style: rowLabelStyle }, tokenRows.map(([label, value]) => `${label} ${formatTokens(value)}`).join(' · ')),
            h('span', { style: rowValueStyle }, ''))),
        h('div', { style: groupStyle },
          h('div', { style: groupTitleStyle }, tree !== null ? t('panel.mainModels') : t('panel.models')),
          view.models.length === 0
            ? h('div', { style: mutedStyle }, t('panel.none'))
            : view.models.map((row, index) => h('div', { key: `m${index}`, style: rowStyle },
              h('span', { style: rowLabelStyle }, row.model),
              h('span', { style: { ...rowValueStyle, color: row.priced ? undefined : 'var(--dsw-alias-state-warn-primary)' } },
                row.priced ? `${prefix}${formatAmount(row.cost)}` : t('panel.noPrice'))))),
        tree !== null && h('div', { style: groupStyle },
          h('div', { style: groupTitleStyle }, t('panel.subagentDetail')),
          tree.rows.map((row, index) => h('div', { key: `c${index}`, style: rowStyle, title: row.path },
            h('span', { style: { ...rowLabelStyle, paddingLeft: `${Math.max(0, row.depth - 1) * 12}px` } },
              row.name,
              row.running && h('span', { style: { ...mutedStyle, marginLeft: '6px', fontSize: '11px' } }, t('panel.subagentRunning'))),
            h('span', { style: { ...rowValueStyle, color: row.priced ? undefined : 'var(--dsw-alias-state-warn-primary)' } },
              row.priced ? `${prefix}${formatAmount(row.cost)}` : t('panel.childUnpriced'))))),
        h('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '12px' } },
          h('button', { type: 'button', style: linkButtonStyle, onClick: onEdit }, t('panel.edit'))))
    }

    /**
     * The rate editor: per-model cards with peak and holiday sections that only
     * appear once their switch is on.
     * @param props - translate seat, draft card, and handlers.
     * @returns the editor body.
     */
    function Editor({ t, draft, onCard, onSave, onCancel, onReset, onAdd, onRemove }) {
      const updateModel = (index, patch) => {
        onCard({ ...draft, models: draft.models.map((entry, position) => (position === index ? { ...entry, ...patch } : entry)) })
      }
      const setPrice = (index, key, segment, raw) => {
        const entry = draft.models[index]
        // The raw text is kept so "0." and mid-typing values survive; the save
        // path normalizes it into a number.
        updateModel(index, { [key]: { ...entry[key], [segment]: raw } })
      }

      const blocks = draft.models.map((entry, index) => {
        const priceRow = (label, segment) => h('div', { key: segment },
          h('div', { style: fieldLabelStyle }, label),
          h('div', { style: priceGrid },
            h(Field, {
              label: t('panel.hitPrice'),
              type: 'number',
              step: '0.01',
              value: entry.cacheHit[segment],
              onChange: value => setPrice(index, 'cacheHit', segment, value),
            }),
            h(Field, {
              label: t('panel.missPrice'),
              type: 'number',
              step: '0.01',
              value: entry.cacheMiss[segment],
              onChange: value => setPrice(index, 'cacheMiss', segment, value),
            }),
            h(Field, {
              label: t('panel.outPrice'),
              type: 'number',
              step: '0.01',
              value: entry.output[segment],
              onChange: value => setPrice(index, 'output', segment, value),
            })))

        return h('div', { key: `e${index}`, style: cardStyle },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            h('input', {
              value: entry.label,
              style: { ...inputStyle, flex: '1 1 auto', fontWeight: 600 },
              onChange: event => updateModel(index, { label: event.target.value }),
              'aria-label': t('panel.label'),
            }),
            h('button', {
              type: 'button',
              style: draft.models.length === 1 ? { ...linkButtonStyle, opacity: 0.4, cursor: 'not-allowed' } : linkButtonStyle,
              disabled: draft.models.length === 1,
              onClick: () => onRemove(index),
            }, t('panel.remove'))),
          h('div', { style: { ...fieldStyle, marginTop: '6px' } },
            h('span', { style: fieldLabelStyle }, t('panel.match')),
            h('input', {
              value: entry.match,
              style: inputStyle,
              placeholder: 'flash',
              onChange: event => updateModel(index, { match: event.target.value }),
            }),
            h('span', { style: { ...fieldLabelStyle, opacity: 0.8 } }, t('panel.matchHint'))),
          h(Switch, {
            label: t('panel.peakSwitch'),
            checked: entry.peakEnabled !== false,
            onChange: checked => updateModel(index, { peakEnabled: checked }),
          }),
          entry.peakEnabled !== false && h('div', { style: { marginTop: '8px', paddingLeft: '10px', borderLeft: '1px solid var(--dsw-alias-border-l1)' } },
            h('div', { style: fieldStyle },
              h('span', { style: fieldLabelStyle }, t('panel.peakWindow')),
              h('input', {
                value: entry.peakWindows.join(', '),
                style: inputStyle,
                placeholder: '08:00-22:00',
                onChange: event => updateModel(index, {
                  peakWindows: event.target.value.split(',').map(text => text.trim()).filter(text => text !== ''),
                }),
              })),
            h('div', { style: { ...fieldStyle, marginTop: '8px' } }, priceRow(t('panel.peakPrices') + ' · ' + t('panel.unit'), 'peak')),
            h('div', { style: { ...fieldStyle, marginTop: '8px' } }, priceRow(t('panel.offPeakPrices') + ' · ' + t('panel.unit'), 'offPeak'))),
          h(Switch, {
            label: t('panel.holidaySwitch'),
            checked: entry.holidayEnabled !== false,
            onChange: checked => updateModel(index, { holidayEnabled: checked }),
          }),
          entry.holidayEnabled !== false && h('div', { style: { marginTop: '6px', paddingLeft: '10px', borderLeft: '1px solid var(--dsw-alias-border-l1)' } },
            h('div', { style: fieldLabelStyle }, t('panel.holidayHint')),
            h(DayChips, {
              t,
              selected: entry.holidays,
              onToggle: (day) => {
                const next = entry.holidays.indexOf(day) === -1
                  ? [...entry.holidays, day].sort((left, right) => left - right)
                  : entry.holidays.filter(item => item !== day)
                updateModel(index, { holidays: next })
              },
            })),
          entry.peakEnabled === false && h('div', { style: { ...fieldStyle, marginTop: '8px' } }, priceRow(t('panel.flatPrices') + ' · ' + t('panel.unit'), 'peak')))
      })

      const incomplete = draft.models.length === 0
        || draft.models.some(entry => String(entry.match === undefined ? '' : entry.match).trim() === '')

      return h('div', null,
        blocks,
        h('button', { type: 'button', style: { ...smallButtonStyle, marginTop: '8px', width: '100%' }, onClick: onAdd }, t('panel.addModel')),
        h('div', { style: { ...fieldStyle, marginTop: '12px' } },
          h('span', { style: fieldLabelStyle }, t('panel.offset')),
          h('input', {
            type: 'text',
            inputMode: 'numeric',
            value: draft.utcOffsetMinutes,
            style: inputStyle,
            onChange: event => onCard({ ...draft, utcOffsetMinutes: event.target.value }),
          })),
        h('div', { style: { ...mutedStyle, fontSize: '11px', marginTop: '8px' } },
          incomplete ? t('panel.needMatch') : t('panel.hint')),
        h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' } },
          h('button', { type: 'button', style: smallButtonStyle, onClick: onReset }, t('panel.reset')),
          h('button', { type: 'button', style: smallButtonStyle, onClick: onCancel }, t('panel.cancel')),
          h('button', {
            type: 'button',
            style: incomplete ? { ...primaryButtonStyle, opacity: 0.5, cursor: 'not-allowed' } : primaryButtonStyle,
            disabled: incomplete,
            onClick: onSave,
          }, t('panel.save'))))
    }

    /**
     * The composer dock entry: a button that opens the panel.
     * @param props - slot props.
     * @returns the entry.
     */
    function CostPill(props) {
      const t = typeof props.t === 'function' ? props.t : fallbackTranslate
      const readProjection = typeof props.useProjection === 'function' ? props.useProjection : noProjection
      const payload = readProjection('sessionCost')
      const [open, setOpen] = React.useState(false)
      const [hovered, setHovered] = React.useState(false)
      const [editing, setEditing] = React.useState(false)
      const [anchor, setAnchor] = React.useState(null)
      const [draft, setDraft] = React.useState(null)
      const [saved, setSaved] = React.useState(false)
      const [card, setCard] = React.useState(null)
      const [children, setChildren] = React.useState([])
      const rootRef = React.useRef(null)
      const panelRef = React.useRef(null)
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''

      const defaultCard = payload !== undefined && payload !== null && payload.defaultCard !== undefined
        ? payload.defaultCard
        : null

      React.useEffect(() => {
        if (defaultCard === null) return undefined
        const base = normalizeCard(defaultCard, defaultCard)
        // Show the local copy immediately, then prefer the profile-shared card.
        setCard(previous => (previous !== null ? previous : loadCard(base)))
        let cancelled = false
        fetchSharedCard().then((shared) => {
          if (!cancelled && shared !== null) setCard(normalizeCard(shared, base))
        })
        return () => {
          cancelled = true
        }
      }, [defaultCard])

      React.useEffect(() => {
        if (!open) return undefined
        let cancelled = false
        let timer = null
        // The tree is only read while the panel is open: a running child costs
        // change as it streams, so poll, but never wake the Host for a closed pill.
        const load = () => {
          fetchChildren(sessionId).then((list) => {
            if (cancelled || list === null) return
            setChildren((previous) => (sameChildren(previous, list) ? previous : list))
          })
        }
        load()
        if (typeof window !== 'undefined' && typeof window.setInterval === 'function') {
          timer = window.setInterval(load, 6000)
        }
        return () => {
          cancelled = true
          if (timer !== null) window.clearInterval(timer)
        }
      }, [open, sessionId])

      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          if (editing) setEditing(false)
          else setOpen(false)
        }
        const onDown = (event) => {
          const root = rootRef.current
          const panel = panelRef.current
          if (root !== null && root.contains(event.target)) return
          if (panel !== null && panel.contains(event.target)) return
          setOpen(false)
          setEditing(false)
        }
        document.addEventListener('keydown', onKey)
        document.addEventListener('pointerdown', onDown, true)
        return () => {
          document.removeEventListener('keydown', onKey)
          document.removeEventListener('pointerdown', onDown, true)
        }
      }, [open, editing])

      if (payload === undefined || payload === null || card === null) return null

      const view = priceSession(payload, card)
      const billed = view.hitTokens + view.missTokens + view.outputTokens
      const tree = summarizeTree(payload, children, card)
      // A tree whose children all billed nothing has no row worth a heading.
      const pricedTree = tree.rows.length > 0 ? tree : null
      // The button stays reachable before the first billed call so the rate card
      // can still be edited (or repaired) from an empty session.
      const amount = moneyPrefix(view.currency) + formatAmount(view.totalCost)
      const text = t(view.priced && billed > 0 ? 'pill.amount' : 'pill.unpriced', { amount })

      const toggle = () => {
        const root = rootRef.current
        if (root !== null) setAnchor({ left: root.getBoundingClientRect().left, top: root.getBoundingClientRect().top })
        setOpen(!open)
        setEditing(false)
        setSaved(false)
      }

      const startEdit = () => {
        setDraft(JSON.parse(JSON.stringify(card)))
        setSaved(false)
        setEditing(true)
      }

      const save = () => {
        if (draft === null) return
        if (draft.models.length === 0) return
        if (draft.models.some(entry => String(entry.match === undefined ? '' : entry.match).trim() === '')) return
        const base = normalizeCard(defaultCard, defaultCard)
        const next = normalizeCard(draft, base)
        setCard(next)
        storeCard(next)
        pushSharedCard(next)
        setSaved(true)
        setEditing(false)
      }

      const reset = () => {
        forgetCard()
        pushSharedCard(null)
        const base = normalizeCard(defaultCard, defaultCard)
        setCard(base)
        setDraft(JSON.parse(JSON.stringify(base)))
        setSaved(true)
      }

      let panelPosition = {}
      if (open && anchor !== null) {
        const width = Math.min(356, window.innerWidth - 24)
        panelPosition = {
          left: `${Math.max(12, Math.min(anchor.left, window.innerWidth - width - 12))}px`,
          bottom: `${Math.max(12, window.innerHeight - anchor.top + 8)}px`,
        }
      }

      const body = editing && draft !== null
        ? h(Editor, {
          t,
          draft,
          onCard: setDraft,
          onSave: save,
          onCancel: () => setEditing(false),
          onReset: reset,
          onAdd: () => setDraft({
            ...draft,
            models: [...draft.models, {
              match: '',
              label: 'New model',
              peakEnabled: true,
              peakWindows: ['08:00-22:00'],
              holidayEnabled: true,
              holidays: [0, 6],
              cacheHit: { peak: 0, offPeak: 0 },
              cacheMiss: { peak: 0, offPeak: 0 },
              output: { peak: 0, offPeak: 0 },
            }],
          }),
          onRemove: (index) => setDraft({ ...draft, models: draft.models.filter((entry, position) => position !== index) }),
        })
        : h(Summary, { t, view, onEdit: startEdit, tree: pricedTree })

      const panelElement = open
        ? h('div', {
          role: 'dialog',
          'aria-label': t('panel.title'),
          style: { ...panelStyle, ...(createPortal !== null ? panelPosition : { position: 'static', width: '100%' }) },
        },
        h('div', { style: headerStyle },
          h('span', { style: headerTitleStyle }, pricedTree !== null ? t('panel.total') : t('panel.title')),
          h('span', { style: headerValueStyle }, pricedTree !== null ? moneyPrefix(view.currency) + formatAmount(pricedTree.grandTotal) : amount)),
        h('div', { style: bodyStyle },
          saved && h('div', { style: { ...mutedStyle, fontSize: '11px', marginBottom: '6px' } }, t('panel.saved')),
          body))
        : null

      const floating = panelElement === null
        ? null
        : createPortal !== null
          ? createPortal(h('div', { ref: panelRef }, panelElement), document.body)
          : h('div', { ref: panelRef, style: { position: 'absolute', bottom: '100%', left: 0, zIndex: 5, width: '340px' } }, panelElement)

      return h('span', { ref: rootRef, 'data-composer-stat': 'cost', style: anchorStyle },
        h('button', {
          type: 'button',
          style: open || hovered ? pillActiveStyle : pillStyle,
          'aria-expanded': open,
          'aria-haspopup': 'dialog',
          'aria-label': t('pill.aria', { amount }),
          onClick: toggle,
          onPointerEnter: () => setHovered(true),
          onPointerLeave: () => setHovered(false),
          onFocus: () => setHovered(true),
          onBlur: () => setHovered(false),
        }, h(CoinIcon, null), text),
        floating)
    }

    /**
     * Keep one failed render from blanking the whole composer row.
     * @param Component - the entry component.
     * @returns an error boundary rendering it.
     */
    function guarded(Component) {
      class Guard extends React.Component {
        constructor(props) {
          super(props)
          this.state = { failed: false }
        }

        static getDerivedStateFromError() {
          return { failed: true }
        }

        componentDidUpdate(previous) {
          // A later render with fresh props gets a chance to recover.
          if (this.state.failed && previous !== this.props) this.setState({ failed: false })
        }

        render() {
          return this.state.failed ? null : h(Component, this.props)
        }
      }
      return Guard
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, 'zh', ZH))
        ctx.effect(() => ctx.locale.register(NS, 'en', EN))
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'cost',
          order: 2,
          locale: NS,
        }, guarded(CostPill)))
      },
      // Exposed for `test/pricing.mjs`; not part of the runtime contract.
      __test: { priceSession, normalizeCard, segmentOf, parseWindow, summarizeTree },
    }
  },
})