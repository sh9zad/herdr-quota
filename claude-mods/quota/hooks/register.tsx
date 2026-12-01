// Quota: what is left of each Claude and Codex subscription window.
// A pane of arc gauges (Claude desktop app, editor, mobile) or text bars (terminal),
// and a status-line readout "CL 89 · CX 100". /quota opens the pane and resyncs.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Reading, Snapshot, Win } from '../types'

import { CONFIG_PATH, PROVIDER_TAG, loadAccounts, pace, read as readAccount, remainOf, span, windowLabel } from './data'
import type { Loaded } from './data'
import { ACCENT, C, cardSvg, level } from './gauge'

const PANE = 'quota'
const TITLE = 'Quota'
const TICK_MS = 30_000

const EMPTY: Snapshot = { accounts: [], readings: {}, source: 'auto' }
// Change the tag when Snapshot's fields change: it declines what an older version stored.
const snapshot = atom({ plugin: 'quota', key: 'snapshot' } as const, EMPTY, { shape: 'snapshot-1' })

const STATE_COLOR = { NOMINAL: C.ok, ELEVATED: C.warn, OVERBURN: C.crit, DEPLETED: C.crit }

// The lowest "% left" across a provider's accounts and windows.
function lowest(s: Snapshot, provider: 'claude' | 'codex') {
  let min: number | null = null
  for (const a of s.accounts) {
    if (a.provider !== provider) continue
    const r = s.readings[a.id]
    for (const w of r?.ok ? r.windows ?? [] : []) {
      const left = remainOf(w)
      min = min == null ? left : Math.min(min, left)
    }
  }
  return min
}

function statusText(s: Snapshot) {
  const bits = (['claude', 'codex'] as const)
    .filter(p => s.accounts.some(a => a.provider === p))
    .map(p => {
      const v = lowest(s, p)
      return `${PROVIDER_TAG[p]} ${v == null ? '--' : Math.round(v)}`
    })
  return bits.length ? `◔ ${bits.join(' · ')}` : undefined
}

let loaded: Loaded | null = null
const last = { claude: 0, codex: 0 }

// Reads the accounts whose provider is due (or all, when forced) and publishes.
async function poll($: EngineInterface, force = false) {
  const now = await $.clock.now()
  loaded = await loadAccounts($)
  const due = {
    claude: force || now - last.claude >= loaded.poll.claudeSeconds * 1000,
    codex: force || now - last.codex >= loaded.poll.codexSeconds * 1000,
  }
  if (due.claude) last.claude = now
  if (due.codex) last.codex = now
  const accounts = loaded.accounts.map(({ id, provider, name }) => ({ id, provider, name }))
  await update($, snapshot, s => ({
    ...s,
    accounts,
    source: loaded!.source,
    configError: loaded!.error,
    busy: true,
  }))
  const fresh: Record<string, Reading> = {}
  await Promise.all(
    loaded.accounts
      .filter(a => due[a.provider])
      .map(async a => {
        fresh[a.id] = await readAccount($, a, loaded!.poll)
      }),
  )
  const next = await update($, snapshot, s => {
    const readings: Record<string, Reading> = {}
    for (const a of accounts) {
      const r = fresh[a.id] ?? s.readings[a.id]
      if (r) readings[a.id] = r
    }
    return { ...s, readings, busy: false }
  })
  await $.ui.status(statusText(next ?? (await read($, snapshot))))
}


export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'quota',
      description: 'Show Claude and Codex subscription limits left, and resync',
    })
    void poll($, true).catch(() => undefined)
    $.clock.every(TICK_MS, () => poll($).catch(() => undefined))
    // Open the pane unasked only where it has room for gauges; the terminal uses /quota.
    if (e.surface !== 'terminal') void $.ui.open({ id: PANE, title: TITLE })
    return started
  })

  on('command.run', { command: 'quota' }, async $ => {
    const { isPlaced } = await $.ui.open({ id: PANE, title: TITLE })
    await poll($, true)
    const s = await read($, snapshot)
    // Each account's error or note, so the reason reaches the transcript too.
    const why = s.accounts
      .map(a => {
        const r = s.readings[a.id]
        const msg = r && !r.ok ? `⚠ ${r.error ?? 'NO SIGNAL'}` : r?.note ? `◇ ${r.note}` : ''
        return msg && `${a.name}: ${msg}`
      })
      .filter(Boolean)
    const head = `${statusText(s) ?? 'No accounts found.'}${isPlaced ? '' : ' (the pane waits for more room)'}`
    return { text: [head, ...why].join('\n') }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const s = await read($, snapshot)
    const now = await $.clock.now()
    const vector = e.surface !== 'terminal'
    const Svg = vector ? ($.ui.resolve(e) as any).Svg : null
    const cols = e.props.bodyColumns ?? 40

    const row = (k: string, v: string, color?: string) => (
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Text dimColor mono>{k}</Text>
        <Text mono tabular color={color}>{v}</Text>
      </Box>
    )

    const readout = (w: Win) => {
      const p = pace(w, now)
      const reset = w.resetsAt ? `T−${span(w.resetsAt - now)}` : w.stale ? 'ROLLED' : '--'
      return (
        <Box flexDirection="column" flexGrow={1} minWidth={18}>
          <Text mono weight="semibold">{`${w.label} · ${windowLabel(w.minutes)}`}</Text>
          {row('LEFT', `${Math.round(remainOf(w))}%`)}
          {row('RESET', reset)}
          {row('PACE', p.state, STATE_COLOR[p.state])}
          {p.projected != null &&
            row('AT RESET', `≈${Math.min(999, Math.round(p.projected))}%`, p.projected >= 100 ? C.crit : undefined)}
        </Box>
      )
    }

    // Terminal: a text bar per window, as wide as the pane allows.
    const textBar = (w: Win, accent: string) => {
      const width = Math.max(8, Math.min(30, cols - 22))
      const left = remainOf(w)
      const fill = Math.round((width * left) / 100)
      return (
        <Box flexDirection="row" gap={1}>
          <Text mono>{windowLabel(w.minutes).padStart(3)}</Text>
          <Text color={level(left, accent)}>{'█'.repeat(fill)}</Text>
          <Text dimColor>{'░'.repeat(width - fill)}</Text>
          <Text mono tabular>{`${String(Math.round(left)).padStart(3)}%`}</Text>
        </Box>
      )
    }

    const extraBar = (w: Win, accent: string) => (
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Text dimColor mono>{w.label}</Text>
        <Text mono tabular color={level(remainOf(w), accent)}>{`${Math.round(remainOf(w))}% left`}</Text>
      </Box>
    )

    const card = (a: Snapshot['accounts'][number]) => {
      const r = s.readings[a.id]
      const accent = ACCENT[a.provider]
      const windows = r?.ok ? r.windows ?? [] : []
      const stale = r?.seen != null && now - r.seen > 3_600_000
      const head = [a.name.toUpperCase(), r?.plan].filter(Boolean).join(' · ')
      return (
        <Box flexDirection="column" gap={1} paddingBottom={1}>
          <Box flexDirection="row" justifyContent="space-between" gap={1}>
            <Text mono weight="bold" color={accent}>{`▍${head}`}</Text>
            {stale && <Text mono color={C.warn}>{`CACHED · ${span(now - r!.seen!)} AGO`}</Text>}
          </Box>
          {!r && <Text dimColor mono>ACQUIRING…</Text>}
          {r && !r.ok && <Text mono color={C.crit}>{`⚠ ${r.error ?? 'NO SIGNAL'}`}</Text>}
          {r?.ok && r.note && <Text mono color={C.warn}>{`◇ ${r.note}`}</Text>}
          {windows.length > 0 && vector && Svg && (
            <Svg
              source={cardSvg(windows, a.provider, now)}
              alt={windows
                .map(w => `${a.name} ${windowLabel(w.minutes)} window: ${Math.round(remainOf(w))}% left, pace ${pace(w, now).state}`)
                .join('; ')}
            />
          )}
          {windows.length > 0 && !vector && windows.map(w => textBar(w, accent))}
          {windows.length > 0 && (
            <Box flexDirection="row" flexWrap="wrap" gap={2}>
              {windows.map(readout)}
            </Box>
          )}
          {r?.ok && (r.extra ?? []).map(w => extraBar(w, accent))}
        </Box>
      )
    }

    const synced = Object.values(s.readings).reduce((m, r) => Math.max(m, r.at), 0)
    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
          <Text mono dimColor>
            {`${s.busy ? 'SYNCING…' : synced ? `SYNC ${span(now - synced)} AGO` : 'NO SYNC'} · ${s.source === 'file' ? 'CONFIG' : 'AUTO'}`}
          </Text>
          <Button label="↻ Resync" plain onPress={() => poll($, true)} />
        </Box>
        {s.configError && <Text mono color={C.crit}>{`⚠ ${s.configError}`}</Text>}
        {s.accounts.length === 0 && !s.configError && (
          <Text dimColor>{`No accounts yet. Accounts come from this session's login, ~/.codex, or ${CONFIG_PATH}.`}</Text>
        )}
        {s.accounts.map(card)}
        <Text dimColor>Grey tick: where an even burn would be now.</Text>
      </Box>
    )
  })
}
