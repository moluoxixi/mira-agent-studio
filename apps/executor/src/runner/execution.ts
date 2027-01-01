export type Harness = 'dsh' | 'codex' | 'example'

export type Environment = {
  id: string
  name: string
  engine: Harness
  // Omitted from team-facing views. A stored execution profile must always specify a sandbox.
  sandbox?: 'default' | 'opensandbox' | 'docker'
  steps: number
  enabled: boolean
  revision: number
  checked?: number
  image?: string
  // Any model-directed external operation still requires an independent review.
  enforceAll?: boolean
  allowTools: boolean
  allowExternal: boolean
}

export type SandboxMode = 'opensandbox' | 'docker' | 'text'

export type SandboxInfo = {
  workers?: { total: number; online: number }
  warm?: { idle: number; preparing: number; hits: number; min: number; max: number; deferred: boolean }
  mode: SandboxMode
  active: number
  cleanup?: number
  limit: number
  online: boolean
  problem?: string
}

export const codexVersion = '0.177.3'
export const runtimeVersion = { dsh: '0.2.3a3', codex: codexVersion, example: '1.0.0' }

export const standardEnvironment: Environment = {
  id: 'standard',
  name: '标准办公',
  engine: 'dsh',
  sandbox: 'default',
  steps: 5,
  revision: 1,
  enabled: true,
  allowTools: false,
  allowExternal: false,
}

export type IsolationRecord = {
  engine?: Harness
  engineVersion?: string
  protocol?: number
  prewarmed?: boolean
  remote?: { node: string; id: string; scope: string; cursor: number; opened?: boolean; closed?: boolean }[]
  environment?: string
  revision?: number
  rounds?: number
  image?: string
  // Only deployment operators receive the sandbox provider in the web UI.
  provider?: Exclude<SandboxMode, 'text'>
  state: 'creating' | 'active' | 'released' | 'cleanup-pending' | 'failed'
  worker?: string
  receipt?: string
  recovered?: boolean
  policyChecked?: boolean
  harnessCompleted?: boolean
  ms?: number
}

export type Run = {
  id?: string
  job?: string
  isolation?: IsolationRecord
}
