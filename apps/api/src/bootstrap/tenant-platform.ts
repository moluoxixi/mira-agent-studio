import 'reflect-metadata'
import { Workbench } from '../modules/authorization/public.ts'
import { fileURLToPath } from 'node:url'
import { isAbsolute, join } from 'node:path'
import {
  Deployment,
  PlatformDatabase,
  TenantKnowledge,
  DirectoryService,
  EnvironmentsService,
  ApprovalsService,
  ConversationsService,
  JobFacts,
  RuntimeJobsService,
  RuntimeService,
  WorkspaceService,
  requireThat,
} from '../modules/tenant-knowledge/public.ts'

async function start() {
  const env = process.env
  const root = env.MIRA_PLATFORM_ROOT ?? process.cwd()
  const cfg = env.MIRA_PLATFORM_CONFIG
  const path = env.MIRA_PLATFORM_DB
  const port = Number(env.MIRA_PLATFORM_PORT ?? 4310)
  requireThat(
    cfg &&
      path &&
      isAbsolute(cfg) &&
      isAbsolute(root) &&
      Number.isInteger(port) &&
      port >= 0 &&
      port <= 65535,
  )
  const unregister = import.meta.url.endsWith('.ts')
    ? (await import('tsx/esm/api')).register({
        tsconfig: fileURLToPath(new URL('../../tsconfig.json', import.meta.url)),
      })
    : undefined
  const { tenantApplication } = await import('../http/tenant-platform.ts').finally(unregister)
  const config = new Deployment(cfg)
  const db = new PlatformDatabase(join(root, 'platform/v1'), path, config)
  let app: Awaited<ReturnType<typeof tenantApplication>> | undefined
  let workbench: Workbench | undefined
  let scheduler: DirectoryService | undefined
  try {
    const directory = new DirectoryService(config, db)
    scheduler = directory
    const knowledge = new TenantKnowledge(db, config)
    const environments = new EnvironmentsService(config, db, knowledge)
    const facts = new JobFacts(config, db, environments, knowledge)
    const approvals = new ApprovalsService(config, db, facts)
    const conversations = new ConversationsService(config, db, facts, approvals)
    const workspace = new WorkspaceService(config, db, facts)
    const jobs = new RuntimeJobsService(config, db, facts, approvals, workspace)
    const runtime = new RuntimeService(config, db, facts, knowledge, jobs, workspace)
    if (env.MIRA_AUTHORIZATION_CONFIG)
      workbench = new Workbench(root, path, env.MIRA_AUTHORIZATION_CONFIG, config, db, facts, approvals)
    app = await tenantApplication(
      knowledge,
      runtime,
      { directory, environments, conversations, approvals },
      workbench,
    )
    await app.listen(port, '127.0.0.1')
    directory.start()
    const server = app
    let closing = false
    const close = async () => {
      if (closing) return
      closing = true
      try {
        await server.close()
      } finally {
        workbench?.close()
        directory.close()
        db.close()
      }
    }
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
      process.once(sig, () => {
        void close().catch(() => {
          process.exitCode = 1
        })
      })
    console.log('MIRA_PLATFORM_READY ' + (await app.getUrl()))
  } catch (err) {
    try {
      await app?.close()
    } finally {
      workbench?.close()
      scheduler?.close()
      db.close()
    }
    throw err
  }
}
start().catch(() => {
  console.error('MIRA_PLATFORM_START_FAILED 请检查平台配置、数据库归属、迁移清单与写入锁。')
  process.exitCode = 1
})
