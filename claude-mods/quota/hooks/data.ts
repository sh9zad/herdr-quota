// Where the numbers come from: a port of mods/quota/data.js (the Herdr mod) to the
// Claude Code mod API. Same config file, same readings, same pace maths.
//
// Differences from the Herdr mod:
// - With no config file, the Claude account is the login of this Claude session itself,
//   through $.session.authorize(): the token never reaches the mod, and no keychain prompt.
// - Accounts listed in ~/.config/herdr-quota/accounts.json still read their own logins.
import type { EngineInterface } from 'claude-code'

import type { AccountRef, Provider, Reading, Win } from '../types'

type $T = EngineInterface

export const CONFIG_PATH = '~/.config/herdr-quota/accounts.json'
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
const DEFAULT_POLL = { claudeSeconds: 180, codexSeconds: 60 }

export type Account = AccountRef & {
  credentials?: { keychain?: string; keychainAccount?: string; file?: string; session?: boolean }
  home?: string
}

export type Loaded = {
  accounts: Account[]
  poll: { claudeSeconds: number; codexSeconds: number }
  source: 'file' | 'auto'
  error?: string
}

const slug = (s: string) =>
  String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

async function homeDir($: $T) {
  return (await $.env.get('HOME')) ?? ''
}

async function expand($: $T, p: string) {
  return p.startsWith('~/') ? `${await homeDir($)}/${p.slice(2)}` : p
}

async function readText($: $T, p: string): Promise<string | null> {
  try {
    return await $.fs.read(await expand($, p))
  } catch {
    return null
  }
}

// ---- Accounts ----

export async function loadAccounts($: $T): Promise<Loaded> {
  const raw = await readText($, CONFIG_PATH)
  if (raw != null && raw.trim()) {
    try {
      const cfg = JSON.parse(raw)
      const seen: Record<string, number> = {}
      const accounts: Account[] = (cfg.accounts ?? [])
        .filter(
          (a: any) =>
            a && (a.provider === 'claude' || a.provider === 'codex') && a.enabled !== false,
        )
        .map((a: any) => {
          let id = slug(`${a.provider}-${a.name ?? a.provider}`)
          const n = (seen[id] ?? 0) + 1
          seen[id] = n
          if (n > 1) id += `-${n}`
          return { ...a, id, name: a.name ?? a.provider }
        })
      return { accounts, poll: { ...DEFAULT_POLL, ...(cfg.poll ?? {}) }, source: 'file' }
    } catch {
      return { accounts: [], poll: DEFAULT_POLL, source: 'file', error: `BAD CONFIG · ${CONFIG_PATH}` }
    }
  }
  return { accounts: await detect($), poll: DEFAULT_POLL, source: 'auto' }
}

// No config: this session's own Claude login, and the default Codex home if it has sessions.
async function detect($: $T): Promise<Account[]> {
  const out: Account[] = [
    { id: 'claude', provider: 'claude', name: 'Claude', credentials: { session: true } },
  ]
  const codexHome = (await $.env.get('CODEX_HOME')) ?? `${await homeDir($)}/.codex`
  try {
    const st = await $.fs.stat(`${codexHome}/sessions`)
    if (st) out.push({ id: 'codex', provider: 'codex', name: 'Codex', home: codexHome })
  } catch {
    // no Codex on this machine
  }
  return out
}

export function read($: $T, account: Account, poll = DEFAULT_POLL): Promise<Reading> {
  return account.provider === 'claude' ? readClaude($, account, poll.claudeSeconds) : readCodex($, account)
}

// ---- Claude: Anthropic's usage endpoint (the data /usage shows; undocumented) ----

type Auth = { header?: Record<string, string>; handle?: string; plan?: string; error?: string }

async function claudeAuth($: $T, c: Account['credentials'] = {}, now: number): Promise<Auth> {
  if (c.session || (!c.file && !c.keychain)) {
    const a = await $.session.authorize().catch(() => null)
    if (!a) return { error: 'NO CLAUDE LOGIN IN THIS SESSION' }
    if (a.kind !== 'bearer') return { error: 'API KEY LOGIN · NO SUBSCRIPTION LIMITS' }
    return { handle: a.handle }
  }
  let oauth: any
  try {
    if (c.file) {
      oauth = JSON.parse((await readText($, c.file)) ?? '').claudeAiOauth
    } else {
      const argv = ['security', 'find-generic-password', '-s', c.keychain!, '-w']
      if (c.keychainAccount) argv.splice(2, 0, '-a', c.keychainAccount)
      const r = await $.process.run(argv, { timeoutMs: 10000 })
      if (r.exitCode !== 0) throw new Error('keychain')
      oauth = JSON.parse(r.stdout.trim()).claudeAiOauth
    }
  } catch {
    return { error: 'NO CLAUDE LOGIN FOUND' }
  }
  if (!oauth?.accessToken) return { error: 'NO CLAUDE TOKEN' }
  const plan = String(oauth.subscriptionType ?? '').toUpperCase() || undefined
  if (oauth.expiresAt && Number(oauth.expiresAt) < now)
    return { plan, error: 'TOKEN EXPIRED · OPEN CLAUDE TO RENEW' }
  return { plan, header: { Authorization: `Bearer ${oauth.accessToken}` } }
}

async function sessionPlan($: $T): Promise<string | undefined> {
  try {
    const id: any = await $.session.identity()
    const p = id?.plan ?? id?.subscriptionType
    return p ? String(p).toUpperCase() : undefined
  } catch {
    return undefined
  }
}

// One shared reading per account for every reader on this machine: the Herdr mod and
// this mod in each session. The usage endpoint answers 429 (too many requests) when they
// all poll it, so a fresh reading is reused, and after a 429 nobody asks until blockedUntil.
const CACHE_DIR = '~/.cache/herdr-quota'
const MIN_BACKOFF = 5 * 60_000
const MAX_BACKOFF = 30 * 60_000
type Cache = { reading?: Reading | null; blockedUntil?: number; backoffMs?: number; plan?: string }

async function readCache($: $T, path: string): Promise<Cache> {
  try {
    return JSON.parse((await readText($, path)) ?? '{}') ?? {}
  } catch {
    return {}
  }
}

async function writeCache($: $T, path: string, c: Cache) {
  try {
    await $.fs.write(await expand($, path), JSON.stringify(c))
  } catch {
    // the next reader asks again
  }
}

export async function readClaude($: $T, account: Account, pollSeconds = DEFAULT_POLL.claudeSeconds): Promise<Reading> {
  const at = await $.clock.now()
  const path = `${CACHE_DIR}/claude-${account.id}.json`
  const c = await readCache($, path)
  const good = c.reading?.ok ? c.reading : null
  if (good && at - good.at < pollSeconds * 900) return good

  const auth = await claudeAuth($, account.credentials, at)
  const plan = auth.plan ?? (auth.handle ? await sessionPlan($) : undefined) ?? c.plan ?? 'CLAUDE'
  let error = auth.error
  if (!error && (c.blockedUntil ?? 0) > at) error = `UPLINK 429 · RETRY ${span(c.blockedUntil! - at)}`
  else if (!error) {
    const live = await fetchUsage($, auth, at, plan)
    if (live.ok) {
      await writeCache($, path, { reading: live })
      return live
    }
    error = live.error ?? 'NO SIGNAL'
    if (live.status === 429) {
      const backoffMs = live.retryAfter
        ? Math.min(MAX_BACKOFF, live.retryAfter * 1000)
        : Math.min(MAX_BACKOFF, Math.max(MIN_BACKOFF, 2 * (c.backoffMs ?? 0)))
      await writeCache($, path, { reading: good, blockedUntil: at + backoffMs, backoffMs, plan })
      error = `UPLINK 429 · RETRY ${span(backoffMs)}`
    }
  }
  // Next best: the windows this session's last model reply reported, then the last good reading.
  if (auth.handle) {
    const fromReply = await sessionWindows($, at, plan)
    if (fromReply) return { ...fromReply, note: `LAST REPLY · LIVE READ: ${error}` }
  }
  if (good) return { ...good, at, seen: good.at, note: `CACHED · ${error}` }
  return { ok: false, at, plan, error: error ?? 'NO SIGNAL' }
}

type Live = Reading & { status?: number; retryAfter?: number }

async function fetchUsage($: $T, auth: Auth, at: number, plan: string): Promise<Live> {
  try {
    const res = await $.http.fetch(USAGE_URL, {
      headers: { 'anthropic-beta': 'oauth-2025-04-20', ...(auth.header ?? {}) },
      ...(auth.handle ? { auth: auth.handle } : {}),
    })
    if (res.status === 401) return { ok: false, at, plan, error: 'TOKEN EXPIRED · OPEN CLAUDE TO RENEW' }
    if (res.status === 429) {
      const h = res.headers ?? {}
      const retryAfter = Number(h['retry-after'] ?? h['Retry-After']) || 0
      return { ok: false, at, plan, error: 'UPLINK 429', status: 429, retryAfter }
    }
    if (!res.ok) return { ok: false, at, plan, error: `UPLINK ${res.status}` }
    const d = JSON.parse(res.text)
    const win = (key: string, label: string, minutes: number, w: any): Win | null =>
      w && w.utilization != null
        ? {
            key,
            label,
            minutes,
            used: Number(w.utilization),
            resetsAt: w.resets_at ? Date.parse(w.resets_at) : null,
          }
        : null
    const windows = [win('5h', 'SESSION', 300, d.five_hour), win('7d', 'WEEKLY', 10080, d.seven_day)]
      .filter((w): w is Win => !!w)
    const extra = [
      win('opus', 'OPUS · 7D', 10080, d.seven_day_opus),
      win('sonnet', 'SONNET · 7D', 10080, d.seven_day_sonnet),
    ].filter((w): w is Win => !!w)
    if (!windows.length) return { ok: false, at, plan, error: 'NO WINDOWS IN REPLY' }
    return { ok: true, at, plan, windows, extra }
  } catch (err) {
    const why = String((err as any)?.message ?? err ?? '').slice(0, 60).toUpperCase()
    return { ok: false, at, plan, error: why ? `UPLINK UNREACHABLE · ${why}` : 'UPLINK UNREACHABLE' }
  }
}

// The rate-limit windows the status line shows: no request, empty before the first reply.
const SESSION_WINDOWS: Record<string, { key: string; label: string; minutes: number }> = {
  five_hour: { key: '5h', label: 'SESSION', minutes: 300 },
  seven_day: { key: '7d', label: 'WEEKLY', minutes: 10080 },
}

async function sessionWindows($: $T, at: number, plan: string): Promise<Reading | null> {
  try {
    const { rateLimits } = await $.session.usage()
    const windows: Win[] = []
    for (const r of rateLimits ?? []) {
      const k = SESSION_WINDOWS[r.kind]
      if (!k) continue
      const resetsAt = r.resetsAt ? Date.parse(r.resetsAt) : null
      windows.push({ ...k, used: Number(r.percentUsed), resetsAt: resetsAt && resetsAt > at ? resetsAt : null })
    }
    return windows.length ? { ok: true, at, plan, windows: windows.sort((a, b) => a.minutes - b.minutes), extra: [] } : null
  } catch {
    return null
  }
}

// ---- Codex: the last rate-limit snapshot Codex wrote into its session logs ----

const CODEX_SCRIPT = `
d="$1/sessions"
[ -d "$d" ] || exit 3
for f in $(find "$d" -name 'rollout-*.jsonl' -mtime -8 2>/dev/null | xargs ls -t 2>/dev/null | head -8); do
  line=$(grep -h '"rate_limits":{"limit_id":"codex"' "$f" 2>/dev/null | tail -1)
  [ -z "$line" ] && line=$(grep -h '"rate_limits":{' "$f" 2>/dev/null | tail -1)
  if [ -n "$line" ]; then printf '%s\\n' "$line"; exit 0; fi
done
exit 4`

export async function readCodex($: $T, account: Account): Promise<Reading> {
  const at = await $.clock.now()
  const dir = await expand($, account.home ?? '~/.codex')
  let r
  try {
    r = await $.process.run(['sh', '-c', CODEX_SCRIPT, 'quota', dir], { timeoutMs: 15000 })
  } catch {
    return { ok: false, at, error: 'LOG SCAN FAILED' }
  }
  if (r.exitCode === 3) return { ok: false, at, error: `NO CODEX SESSIONS AT ${account.home ?? '~/.codex'}` }
  if (r.exitCode !== 0 || !r.stdout.trim()) return { ok: false, at, error: 'NO TELEMETRY IN LAST 8 DAYS' }
  let ev: any
  try {
    ev = JSON.parse(r.stdout.trim())
  } catch {
    return { ok: false, at, error: 'LOG UNREADABLE' }
  }
  const rl = ev?.payload?.rate_limits ?? ev?.rate_limits ?? findKey(ev, 'rate_limits')
  if (!rl) return { ok: false, at, error: 'NO RATE LIMITS IN LOG' }
  const seen = ev.timestamp ? Date.parse(ev.timestamp) : at
  const win = (key: string, w: any): Win | null => {
    if (!w) return null
    const minutes = Number(w.window_minutes) || (key === 'p' ? 300 : 10080)
    let resetsAt: number | null = w.resets_at ? Number(w.resets_at) * 1000 : null
    let used = Number(w.used_percent) || 0
    let stale = false
    // The window rolled over since Codex last reported: it is full again.
    if (resetsAt && resetsAt < at) {
      used = 0
      stale = true
      resetsAt = null
    }
    return { key, label: minutes <= 600 ? 'SESSION' : 'WEEKLY', minutes, used, resetsAt, stale }
  }
  const windows = [win('p', rl.primary), win('s', rl.secondary)]
    .filter((w): w is Win => !!w)
    .sort((a, b) => a.minutes - b.minutes)
  const plan = String(rl.plan_type ?? 'CHATGPT').toUpperCase()
  return { ok: true, at, plan, seen, windows, extra: [] }
}

function findKey(o: any, k: string): any {
  if (!o || typeof o !== 'object') return null
  if (k in o) return o[k]
  for (const v of Object.values(o)) {
    const f = findKey(v, k)
    if (f) return f
  }
  return null
}

// ---- Derived readings ----

export const windowLabel = (m: number) =>
  m >= 1440 ? `${Math.round(m / 1440)}D` : `${Math.round(m / 60)}H`

export function span(ms: number | null | undefined) {
  if (ms == null || ms < 0) return '--'
  const m = Math.floor(ms / 60000)
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  const mm = m % 60
  if (d > 0) return `${d}D ${String(h).padStart(2, '0')}H`
  if (h > 0) return `${h}H ${String(mm).padStart(2, '0')}M`
  return `${mm}M`
}

export type PaceState = 'NOMINAL' | 'ELEVATED' | 'OVERBURN' | 'DEPLETED'

// expected: where an even burn would be now; projected: where this pace lands at reset.
export function pace(w: Win, now: number) {
  if (!w.resetsAt)
    return { expected: null, projected: null, state: (w.used >= 100 ? 'DEPLETED' : 'NOMINAL') as PaceState }
  const total = w.minutes * 60000
  const left = Math.max(0, w.resetsAt - now)
  const f = Math.min(1, Math.max(0, 1 - left / total))
  const expected = f * 100
  const projected = f > 0.04 ? w.used / f : null
  let state: PaceState = 'NOMINAL'
  if (w.used >= 100) state = 'DEPLETED'
  else if (projected != null && projected >= 100) state = 'OVERBURN'
  else if (w.used > expected + 10) state = 'ELEVATED'
  return { expected, projected, state }
}

export const remainOf = (w: Win) => Math.max(0, Math.min(100, 100 - w.used))

export const PROVIDER_TAG: Record<Provider, string> = { claude: 'CL', codex: 'CX' }
