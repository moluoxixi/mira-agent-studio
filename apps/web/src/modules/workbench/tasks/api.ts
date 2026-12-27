import { endpoint } from '../../../utils/request/session.ts'

export const requestJobs = endpoint('jobs')

export const jobEndpoints = {
  list: '/api/v1/jobs/list',
  read: '/api/v1/jobs/read',
  download: '/api/v1/jobs/download',
  archive: '/api/v1/jobs/export',
  delivery: '/api/v1/jobs/delivery',
  deliver: '/api/v1/jobs/deliver',
  inbox: '/api/v1/jobs/inbox',
  receive: '/api/v1/jobs/receive',
  upload: '/api/v1/jobs/upload',
  submit: '/api/jobs',
  steps: '/api/v1/agents/collab/read',
  events: '/api/v1/jobs/events',
  stream: (job: string) => '/api/jobs/' + encodeURIComponent(job) + '/events',
  commands: '/api/v1/jobs/',
}
