import type { Role, Member, Profile } from '@mira/contracts/identity'
export type { Role, Team, Member, Profile } from '@mira/contracts/identity'
import type { Model } from '@mira/contracts/models'
export type { Model } from '@mira/contracts/models'
import type { Skill } from '@mira/contracts/skills'
export type { SkillVersion, SkillRight, Skill } from '@mira/contracts/skills'
import type { Source, Service } from '@mira/contracts/mcp'
export type { Capability, Source, Service } from '@mira/contracts/mcp'
import type { AgentConfig, Audience, Sample, Score, AgentDirectory } from '@mira/contracts/agents'
export type { Binding, AgentConfig, Audience, Sample, Score } from '@mira/contracts/agents'
import type { SandboxMode } from '@mira/contracts/execution'
export type { SandboxMode } from '@mira/contracts/execution'
export type { Turn, ChatRequest } from '@mira/contracts/sessions'
import type { Review, Quota, Prompt } from './web.ts'
export const roles = {
  owner: '管理员',
  publisher: '发布人',
  editor: '编辑者',
  member: '使用者',
} as const
export type TestProof = {
  hash: string
  rev: number
  checkRev: number
  ruleVersion?: string
  runId?: string
  score?: Score
  checks: {
    id: string
    runId?: string
    passed?: boolean
    required: boolean
    stamp: string
    // Only non-batch questions lack a retained trial report. Never copy a model answer here.
    question?: string
    expected?: string
    misses?: string[]
    hits?: string[]
  }[]
}
export type Release = {
  v: number
  config: AgentConfig
  by: string
  at: number
  note: string
  audience: Audience
  members: string[]
  restored?: number
  proof?: TestProof
  runId?: string
  score?: Score
}
export type Agent = {
  id: string
  owner: string
  draft: AgentConfig
  rev: number
  releaseRev?: number
  pilot?: { v: number; members: string[] }
  releases: Release[]
  live: number | null
  updated: number
  sample?: boolean
  created: number
  revoked?: string[]
  checks?: Sample[]
  checkRev?: number
}
export type IsolationRecord = {
  engine?: import('./execution.ts').Harness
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
export type Run = import('./quality.ts').QualityRunFields & {
  environmentCheck?: { id: string; chunks?: number; tool?: string }
  isolation?: IsolationRecord
  telemetryId?: string
  parentSpan?: string
  id: string
  at: number
  user: string
  by: string
  agentId: string
  agent: string
  v: number | null
  rev: number
  model: string
  modelId?: string
  inputTokens?: number
  outputTokens?: number
  cost?: number
  estimated?: boolean
  reservedTokens?: number
  reservedCost?: number
  trace?: string
  parent?: string
  job?: string
  staffCase?: string
  commissionedBy?: string
  steps?: { label: string; ms: number }[]
  skills: string[]
  mcp: string[]
  ms: number
  tokens: number
  status: 'running' | 'done' | 'error' | 'cancelled' | 'waiting'
  calls?: number
  error?: string
  hash?: string
  rating?: 'good' | 'bad'
  currentDraft?: boolean
  checkId?: string
  checkStamp?: string
  currentCheck?: boolean
  passed?: boolean
}
export type Audit = { at: number; by: string; action: string; target: string; detail: string }
export type Space = {
  mcpServers?: import('@mira/contracts/mcp').McpServer[]
  toolDrafts?: import('@mira/contracts/authoring').ToolDraft[]
  environmentHistory?: import('./execution.ts').Environment[]
  environments?: import('./execution.ts').Environment[]
  id: string
  name: string
  agents: Agent[]
  skills: Skill[]
  services: Service[]
  members: Member[]
  employees?: import('./staff.ts').Employee[]
  models: string[]
  modelStamps?: Record<string, number>
  defaultModel: string
  budget: number
  ceiling?: number
  requireReview?: boolean
  egress?: import('./egress.ts').EgressSettings
  business?: import('./business.ts').BusinessSettings
  absences?: { user: string; until: number; delegate?: string }[]
  reviewHours?: number
  requireTests?: boolean
  approveTasks?: boolean
  reviews?: Review[]
  quotas?: Quota[]
  prompts?: Prompt[]
  directory?: AgentDirectory[]
}
export type State = {
  authorization?: { tenant: string; admin: boolean; actions: string[]; approve: boolean; configure: boolean }
  enterprise?: { enabled: false } | { enabled: true; label: string; scope: string }
  gatewayLab?: boolean
  libraryPlatform?: {
    state: 'empty' | 'active' | 'conflict'
    canManage: boolean
    home?: string
    choices?: { id: string; team: string; name: string }[]
  }
  originals?: boolean
  staffStamp?: string
  stamp?: string
  me: Profile
  role: Role
  team: Space
  providers: Model[]
  sources: Source[]
  runs: Run[]
  audits: Audit[]
  today: number
  inviteOnly?: boolean
  badge?: { reviews: number; tasks: number; contributions: number; staff?: number }
  sso?: boolean
}
export type Action = { op: string; [key: string]: any }
import { evaluateRule } from './quality.ts'
export function examine(sample: Sample, answer: string) {
  if (sample.rule) return evaluateRule(sample, answer)
  const misses = sample.include.filter((word) => !answer.includes(word))
  const hits = sample.exclude.filter((word) => answer.includes(word))
  return { passed: !misses.length && !hits.length, misses, hits }
}
// Use only the latest attempt for a question and this exact revision.
export function scoreChecks(checks: Sample[] | undefined, eligible: Run[]): Score | undefined {
  if (!checks?.length) return
  const score = { passed: 0, failed: 0, untested: 0 }
  for (const check of checks) {
    const result = eligible.find((r) => r.checkId === check.id)
    if (result?.passed === true) score.passed++
    else if (result?.passed === false) score.failed++
    else score.untested++
  }
  return score
}
export const effectiveBudget = (s: Pick<Space, 'ceiling' | 'budget'>) =>
  Math.min(s.budget, s.ceiling || 10000)
export const liveOf = (agent: Agent) => agent.releases.find((r) => r.v === agent.live)
export const serving = (agent: Agent, user: string) =>
  agent.live && agent.pilot?.members.includes(user)
    ? agent.releases.find((r) => r.v === agent.pilot?.v)
    : liveOf(agent)
export const statusOf = (agent: Agent) => (agent.live ? '已发布' : agent.releases.length ? '已下架' : '草稿')
export const isEditor = (role: Role) => role !== 'member'
export const canPublish = (role: Role) => role === 'publisher' || role === 'owner'
export const emptyConfig = (model: string): AgentConfig => ({
  name: '',
  icon: 0,
  description: '',
  prompt: '',
  model,
  skills: [],
  services: [],
  starter: '',
})
// The editor appends optional properties as they are selected. A round trip
// through validation can reorder object keys without changing a draft.
const comparable = (value: unknown) =>
  JSON.stringify(value, (_, v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, v[k]]),
    )
  })
export const same = (a: unknown, b: unknown) => comparable(a) === comparable(b)
export const last = <T>(arr: T[]) => arr[arr.length - 1]
export const skillVersion = (s: Skill, v: number) => s.versions.find((x) => x.v === v)
export const formatVersion = (v: number) => 'v' + v + '.0'
export function configDiff(a?: AgentConfig, b?: AgentConfig) {
  const labels = {
    delivery: '回复方式',
    requireLookup: '查询依据',
    library: '知识库',
    execution: '执行模式',
    environment: '运行环境',
    approve: '运行前审批',
    name: '名称',
    icon: '头像',
    description: '描述',
    prompt: '角色提示词',
    soul: 'Soul 版本',
    model: '模型',
    skills: 'Skills',
    services: 'MCP',
    starter: '示例问题',
    links: '协作 Agent',
  }
  return (Object.keys(labels) as (keyof AgentConfig)[])
    .filter((k) => !same(a?.[k], b?.[k]))
    .map((k) => labels[k])
}
