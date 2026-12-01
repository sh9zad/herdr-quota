export type Provider = 'claude' | 'codex'

// used is 0..100; resetsAt is epoch ms, or null when unknown or rolled over.
export type Win = {
  key: string
  label: string
  minutes: number
  used: number
  resetsAt: number | null
  stale?: boolean
}

export type Reading = {
  ok: boolean
  at: number
  plan?: string
  seen?: number
  windows?: Win[]
  extra?: Win[]
  error?: string
  // Shown under the card: where an ok reading came from when not live.
  note?: string
}

export type AccountRef = { id: string; provider: Provider; name: string }

export type Snapshot = {
  accounts: AccountRef[]
  readings: Record<string, Reading>
  source: 'file' | 'auto'
  configError?: string
  busy?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    quota: { snapshot: Shaped<Snapshot> }
  }
}
