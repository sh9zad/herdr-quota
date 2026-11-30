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
function engine(on: any, opts: { status?: string[]; usage?: string; auth?: any } = {}) {
  const now = Date.parse('2026-11-29T12:00:00Z')
  on('clock.now', () => ({ value: now }))
  on('clock.every', () => ({ value: undefined }))
  on('env.get', () => ({ value: '/home/test' }))
  on('fs.read', () => ({ deny: 'missing' }))
  on('fs.stat', () => ({ deny: 'missing' }))
  on('session.authorize', () => ({ value: opts.auth === undefined ? { handle: 'h1', kind: 'bearer' } : opts.auth }))
  on('session.identity', () => ({ value: { kind: 'oauth', plan: 'max' } }))
  on('http.fetch', () => ({ value: {
    status: 200,
    ok: true,
    headers: {},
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
