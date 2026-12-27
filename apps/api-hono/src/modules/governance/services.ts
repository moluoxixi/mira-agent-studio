import type { Db03Actor, Views } from '../core/public.ts'
import type { Db03Jobs } from '../jobs/public.ts'
import type { Db03Model } from '../model/public.ts'

export type GovernanceJobs = Pick<Db03Jobs, 'quality' | 'answer' | 'material'> & {
  requireJob(actor: Db03Actor, id: string): Views['JobGetView']
}

export type GovernanceModel = Pick<Db03Model, 'authorize' | 'generate'>
