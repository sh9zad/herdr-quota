import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'quota',
  component: 'Pane',
  requestId: 'quota',
  props: {
    title: 'Quota',
    isFocused: false,
    bodyColumns: 48,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const HOUR = 3_600_000

// The engine beneath the mod, answered from memory: no config, a session login, no Codex.
function engine(on: any, opts: { status?: string[]; usage?: string; auth?: any; httpStatus?: number; rateLimits?: any[]; fetches?: string[]; files?: Record<string, string> } = {}) {
  const now = Date.parse('2026-11-29T12:00:00Z')
  on('clock.now', () => ({ value: now }))
  on('clock.every', () => ({ value: undefined }))
  on('env.get', () => ({ value: '/home/test' }))
  const files = opts.files ?? {}
  on('fs.read', (_: any, e: any) => (e.path in files ? { value: files[e.path] } : { deny: 'missing' }))
  on('fs.write', (_: any, e: any) => {
    files[e.path] = e.text
    return { value: undefined }
  })
  on('fs.stat', () => ({ deny: 'missing' }))
  on('session.authorize', () => ({ value: opts.auth === undefined ? { handle: 'h1', kind: 'bearer' } : opts.auth }))
  on('session.identity', () => ({ value: { kind: 'oauth', plan: 'max' } }))
  on('session.usage', () => ({ value: { startedAt: now, context: {}, rateLimits: opts.rateLimits ?? [] } }))
  on('http.fetch', (_: any, e: any) => (opts.fetches?.push(e.url), { value: {
    status: opts.httpStatus ?? 200,
    ok: (opts.httpStatus ?? 200) < 300,
    headers: opts.httpStatus === 429 ? { 'retry-after': '600' } : {},
    text:
      opts.usage ??
      JSON.stringify({
        five_hour: { utilization: 38, resets_at: new Date(now + 2 * HOUR).toISOString() },
        seven_day: { utilization: 70, resets_at: new Date(now + 24 * HOUR).toISOString() },
      }),
  } }))
  on('ui.status', (_: any, e: any) => {
    opts.status?.push(e.text)
    return { value: undefined }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'quota' } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
}

test('/quota reads the session login and shows % left on every surface', async ($, on) => {
  const status: string[] = []
  engine(on, { status })
  const out = await $.command.run({ command: 'quota', args: '' } as any)
  expect((out as any).text).toContain('CL 30')
  expect(status.at(-1)).toBe('◔ CL 30')

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /CLAUDE · MAX/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^62%$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^30%$/ })).toBeDefined()
    await ui.unmount()
  }
})

test('an API-key session says it has no subscription limits', async ($, on) => {
  engine(on, { auth: { handle: 'k', kind: 'api-key' } })
  await $.command.run({ command: 'quota', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /API KEY LOGIN/ })).toBeDefined()
  await ui.unmount()
})

test('a failed live read falls back to the last reply and says why', async ($, on) => {
  const status: string[] = []
  engine(on, {
    status,
    httpStatus: 429,
    rateLimits: [
      { kind: 'five_hour', percentUsed: 40, resetsAt: '2026-11-29T14:00:00Z' },
      { kind: 'seven_day', percentUsed: 75, resetsAt: '2026-11-30T12:00:00Z' },
    ],
  })
  await $.command.run({ command: 'quota', args: '' } as any)
  expect(status.at(-1)).toBe('◔ CL 25')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /LAST REPLY · LIVE READ: UPLINK 429/ })).toBeDefined()
  await ui.unmount()
})

test('a failed live read with no reply yet shows the error', async ($, on) => {
  engine(on, { httpStatus: 403 })
  const out = await $.command.run({ command: 'quota', args: '' } as any)
  expect((out as any).text).toContain('Claude: ⚠ UPLINK 403')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /UPLINK 403/ })).toBeDefined()
  await ui.unmount()
})

test('a 429 blocks further live reads, shared through the cache file', async ($, on) => {
  const fetches: string[] = []
  const files: Record<string, string> = {}
  engine(on, { httpStatus: 429, fetches, files })
  await $.command.run({ command: 'quota', args: '' } as any)
  await $.command.run({ command: 'quota', args: '' } as any)
  expect(fetches.length).toBe(1)
  const cache = JSON.parse(files['/home/test/.cache/herdr-quota/claude-claude.json'] ?? '{}')
  expect(cache.backoffMs).toBe(600_000)
})

test('a fresh reading in the cache file is reused without a request', async ($, on) => {
  const fetches: string[] = []
  const at = Date.parse('2026-11-29T11:59:00Z')
  const reading = { ok: true, at, plan: 'PRO', windows: [{ key: '5h', label: 'SESSION', minutes: 300, used: 10, resetsAt: null }], extra: [] }
  const files = { '/home/test/.cache/herdr-quota/claude-claude.json': JSON.stringify({ reading }) }
  const status: string[] = []
  engine(on, { fetches, files, status })
  await $.command.run({ command: 'quota', args: '' } as any)
  expect(fetches.length).toBe(0)
  expect(status.at(-1)).toBe('◔ CL 90')
})
