import type { AgentConfiguration, DraftContent } from '../../src/agent-studio.ts'
import type { RuntimeCheckRequest, RuntimeCheckReceipt } from '../../src/execution.ts'
import type { FirstTurn, Progress, ProgressPage } from '../../src/jobs/platform.ts'
import type { ToolConnection } from '../../src/mcp.ts'
import type { PlatformPrincipal } from '../../src/platform.ts'
import type { ToolBinding } from '../../src/tool-binding.ts'

type Assert<T extends true> = T
type NoFields<T, K extends string> = Extract<keyof T, K> extends never ? true : false
type ServerOnly = 'owner' | 'approvedBy' | 'resourceStamp' | 'approvalSeal' | 'assignment'
type Secret = 'key' | 'token' | 'cookie' | 'credential' | 'password'
export type WireChecks = [
  Assert<NoFields<FirstTurn, ServerOnly>>,
  Assert<NoFields<DraftContent, ServerOnly>>,
  Assert<NoFields<RuntimeCheckRequest, ServerOnly | Secret | 'ticket' | 'signature'>>,
  Assert<RuntimeCheckReceipt extends { jobId: string; revision: number; sequence: number } ? true : false>,
  Assert<NoFields<PlatformPrincipal, Secret>>,
  Assert<NoFields<ToolConnection, Secret>>,
  Assert<NoFields<Progress, 'text' | 'answer' | ServerOnly>>,
  Assert<ProgressPage['items'][number] extends Progress ? true : false>,
  Assert<AgentConfiguration['tools'][number] extends ToolBinding ? true : false>,
]
