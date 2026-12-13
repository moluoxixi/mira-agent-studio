import type { Link, AgentDirectory, DocumentMeta, Review, Quota, Prompt, ResourceFile } from './web.ts'
export const roles = {
  owner: '管理员',
  publisher: '发布人',
  editor: '编辑者',
  member: '使用者',
} as const
export type Role = keyof typeof roles
export type Team = { id: string; name: string; role: Role }
export type Member = {
  id: string
  name: string
  role: Role
  access?: string
  digital?: boolean
  staffVisible?: boolean
}
export type Model = {
  id: string
  name: string
  provider: 'local' | 'responses' | 'chat'
  inputPrice?: number
  outputPrice?: number
  ready: boolean
  context: number
}
export type Profile = {
  id: string
  name: string
  login: string
  teams: Team[]
  operator?: boolean
  sso?: boolean
}

export type SkillVersion = {
  v: number
  content: string
  files?: ResourceFile[]
  origin?: string
  checksum?: string
  description: string
  at: number
  by: string
}
export type Skill = {
  id: string
  name: string
  slug: string
  versions: SkillVersion[]
  owner: string
  scope: 'team' | 'personal'
  enabled: boolean
  sample?: boolean
}
export type Capability = {
  id: string
  name: string
  desc: string
  kind: 'resource' | 'tool'
  schema?: Record<string, unknown>
}
export type Source = {
  id: string
  name: string
  type: 'sample' | 'http' | 'document' | 'knowledge' | 'ragflow'
  description: string
}
export type Service = {
  policy?: import('./knowledge.ts').LibraryPolicy
  // Projection for the current viewer. This is never accepted from API input.
  knowledgeAccess?: import('./knowledge.ts').LibraryLevel
  knowledgeRevision?: number
  remoteIndex?: boolean
  index?: import('./knowledge.ts').IndexBinding
  id: string
  source: string
  name: string
  description: string
  enabled: boolean
  capabilities: Capability[]
  allowed: string[]
  at: number
  type: Source['type']
  documents?: DocumentMeta[]
  offersSkills?: boolean
  allowSkills?: boolean
  approval?: boolean
  document?: { text: string; version: number }
}
export type Binding = { id: string; caps: string[] }
export type AgentConfig = {
  execution?: import('./execution.ts').ExecutionMode
  environment?: string
  approve?: boolean
  name: string
  icon: number
  description: string
  prompt: string
  model: string
  skills: { id: string; v: number }[]
  services: Binding[]
  links?: Link[]
  starter: string
}
export type Audience = 'team' | 'private' | 'selected'
export type Sample = { id: string; question: string; include: string[]; exclude: string[] }
export type Score = { passed: number; failed: number; untested: number }
export type Release = {
  v: number
  config: AgentConfig
  by: string
  at: number
  note: string
  audience: Audience
  members: string[]
  restored?: number
  runId?: string
  score?: Score
}
export type Agent = {
  id: string
  owner: string
  draft: AgentConfig
  rev: number
  releases: Release[]
  live: number | null
  updated: number
  sample?: boolean
  created: number
  revoked?: string[]
  checks?: Sample[]
  checkRev?: number
}
export type SandboxMode = 'opensandbox' | 'docker' | 'text'
export type IsolationRecord = {
  engine?: import('./execution.ts').Harness
  engineVersion?: string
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
  requireTests?: boolean
  approveTasks?: boolean
  reviews?: Review[]
  quotas?: Quota[]
  prompts?: Prompt[]
  directory?: AgentDirectory[]
}
export type State = {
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
export type Turn = { role: 'user' | 'assistant'; text: string }
export type ChatRequest = {
  team: string
  id: string
  mode: 'draft' | 'live'
  text: string
  thread?: string
  rev: number
  operation?: { service: string; cap: string; args: Record<string, unknown> }
  confirmed?: boolean
  checkId?: string
  checkRev?: number
}
export function examine(sample: Sample, answer: string) {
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
    execution: '执行模式',
    environment: '运行环境',
    approve: '运行前审批',
    name: '名称',
    icon: '头像',
    description: '描述',
    prompt: '角色提示词',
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
