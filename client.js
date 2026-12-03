/**
 * Client half of the session cost bundle: one composer dock pill that reads the
 * host `sessionCost` projection. The host prices every billed request; this file
 * only formats the current Session's total, its peak / off-peak split, and the
 * per-model breakdown.
 */

window.__ModuleLoader__.load({
  id: 'dsh-session-cost-foraliyun',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'session-cost'

    const ZH = {
      'pill.amount': '{amount}',
      'pill.unpriced': '{amount}—',
      'detail.title': '本会话费用 {amount}',
      'detail.peak': '峰时费用',
      'detail.offPeak': '谷时费用',
      'detail.hit': '输入（缓存命中）',
      'detail.miss': '输入（缓存未命中）',
      'detail.output': '输出',
      'detail.tokens': '{count} tokens',
      'detail.modelCost': '{model}：{amount}',
      'detail.modelUnpriced': '{model}：无价目，未计入',
      'detail.moreModels': '另有 {count} 个模型未列出',
      'detail.note': '按所选价目表的峰谷价计费；时段与单价可在插件配置中调整。',
      'detail.unpriced': '没有匹配的价目，请在插件配置的 models 中补充该模型的单价。',
    }

    const EN = {
      'pill.amount': '{amount}',
      'pill.unpriced': '{amount}—',
      'detail.title': 'Session cost {amount}',
      'detail.peak': 'Peak price',
      'detail.offPeak': 'Off-peak price',
      'detail.hit': 'Input (cache hit)',
      'detail.miss': 'Input (cache miss)',
      'detail.output': 'Output',
      'detail.tokens': '{count} tokens',
      'detail.modelCost': '{model}: {amount}',
      'detail.modelUnpriced': '{model}: no rate card, not counted',
      'detail.moreModels': '{count} more models not listed',
      'detail.note': 'Priced with the selected rate card; windows and rates are configurable on the plugin row.',
      'detail.unpriced': 'No rate card matched; add the model rates to the plugin config key models.',
    }

    /**
     * Money text with more precision for small amounts.
     * @param value - cost in the configured currency.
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
     * Compact token count: 987, 12.4K, 3.1M.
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

    /**
     * The full reading behind the pill, as plain text for the hover tooltip and
     * the accessible text.
     * @param t - translate seat.
     * @param value - the sessionCost projection value.
     * @returns one multi-line string.
     */
    function detailText(t, value) {
      const prefix = moneyPrefix(value.currency)
      const lines = [t('detail.title', { amount: prefix + formatAmount(value.totalCost) })]
      lines.push(`${t('detail.peak')}: ${prefix}${formatAmount(value.peakCost)}`)
      lines.push(`${t('detail.offPeak')}: ${prefix}${formatAmount(value.offPeakCost)}`)
      lines.push(`${t('detail.hit')}: ${t('detail.tokens', { count: formatTokens(value.hitTokens) })}`)
      lines.push(`${t('detail.miss')}: ${t('detail.tokens', { count: formatTokens(value.missTokens) })}`)
      lines.push(`${t('detail.output')}: ${t('detail.tokens', { count: formatTokens(value.outputTokens) })}`)
      const models = Array.isArray(value.models) ? value.models : []
      for (const row of models) {
        lines.push(row.priced
          ? t('detail.modelCost', { model: row.model, amount: prefix + formatAmount(row.cost) })
          : t('detail.modelUnpriced', { model: row.model }))
      }
      if (typeof value.modelsMore === 'number' && value.modelsMore > 0) {
        lines.push(t('detail.moreModels', { count: value.modelsMore }))
      }
      lines.push(value.priced ? t('detail.note') : t('detail.unpriced'))
      return lines.join('\n')
    }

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
      padding: '1px 8px',
      borderRadius: 'var(--dsw-radius-sm, 6px)',
      color: 'var(--dsw-alias-label-tertiary)',
      fontVariantNumeric: 'tabular-nums',
      whiteSpace: 'nowrap',
      cursor: 'default',
    }

    /** The reading is also the pill's accessible text, so it stays out of flow but readable. */
    const srOnlyStyle = {
      position: 'absolute',
      width: '1px',
      height: '1px',
      padding: 0,
      margin: '-1px',
      overflow: 'hidden',
      clip: 'rect(0 0 0 0)',
      whiteSpace: 'nowrap',
      border: 0,
    }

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

    function CostPill(props) {
      const t = typeof props.t === 'function' ? props.t : fallbackTranslate
      // The dock's standard props always carry the projection seat; the
      // fallback keeps a partially composed slot from throwing.
      const readProjection = typeof props.useProjection === 'function' ? props.useProjection : noProjection
      const value = readProjection('sessionCost')
      if (value === undefined || value === null) return null
      const billed = value.hitTokens + value.missTokens + value.outputTokens
      if (billed === 0) return null
      const amount = moneyPrefix(value.currency) + formatAmount(value.totalCost)
      const text = t(value.priced ? 'pill.amount' : 'pill.unpriced', { amount })
      const detail = detailText(t, value)
      return h('span', {
        'data-composer-stat': 'cost',
        style: anchorStyle,
        title: detail,
      },
      h('span', { style: pillStyle }, h(CoinIcon, null), text),
      h('span', { style: srOnlyStyle }, detail))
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
        }, CostPill))
      },
    }
  },
})