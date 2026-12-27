import { Platform } from '../http/platform.ts'
import { Database, Failure, type Env } from '../modules/core/public.ts'
import { Db03Access } from '../modules/access/public.ts'
import { Db03Budget } from '../modules/budget/public.ts'

export async function openInstallation(env: Env) {
  const db = Database.open(env)
  const timers: NodeJS.Timeout[] = []
  function schedule(service: { tick(): void | Promise<void> }) {
    let running = false
    const timer = setInterval(async () => {
      if (running) return
      running = true
      try {
        await service.tick()
      } catch {
        console.error('MIRA_PLATFORM_TICK_UNAVAILABLE')
      } finally {
        running = false
      }
    }, 30000)
    timers.push(timer.unref())
  }
  function close() {
    for (const timer of timers) clearInterval(timer)
    db.close()
  }
  try {
    const enabled = (name: string) => db.enabled(name)
    const authoring = ['intake', 'sites', 'siteedit'].some(enabled)
    if (
      (!enabled('access') && db.config.capabilities.size > 1) ||
      (enabled('a2a') && !enabled('collaboration')) ||
      (enabled('runtime') && !enabled('budget')) ||
      (enabled('knowledge') && !enabled('model')) ||
      (enabled('jobs') && !enabled('release')) ||
      ((authoring || ['governance', 'staff', 'collaboration'].some(enabled)) && !enabled('jobs'))
    )
      throw Failure.invalid()
    const access = enabled('access') ? new Db03Access(db, env) : null
    const platform = new Platform(db, access)
    if (!access) return { platform, close }
    platform.register(access.routes, access)
    const budget = new Db03Budget(db, access)
    if (enabled('budget')) platform.register(Db03Budget.ROUTES, budget)
    let content = null,
      runtime = null,
      enterprise = null,
      connections = null,
      models = null,
      knowledge = null
    if (enabled('content')) {
      const { Db03Content } = await import('../modules/content/public.ts')
      content = new Db03Content(db, access, budget)
      platform.register(Db03Content.ROUTES, content)
    }
    if (enabled('runtime')) {
      const { Db03Runtime } = await import('../modules/runtime/public.ts')
      runtime = new Db03Runtime(db, access, budget)
      platform.register(Db03Runtime.ROUTES, runtime)
      platform.nodeOperations = Db03Runtime.NODE_OPERATIONS
    }
    if (enabled('enterprise')) {
      const { Db03Enterprise } = await import('../modules/enterprise/public.ts')
      enterprise = new Db03Enterprise(db, access, budget)
      platform.register(Db03Enterprise.ROUTES, enterprise)
      platform.gateway = enterprise.gateway.bind(enterprise)
    }
    if (enabled('model')) {
      const { Db03Connections, Db03Model } = await import('../modules/model/public.ts')
      // Keep the holds for deliveries interrupted before this writer acquired its lease.
      db.transaction(() => {
        db.update('model.interrupted', Date.now())
        if (enabled('knowledge')) db.update('kb.interrupted')
      })
      connections = new Db03Connections(db, access)
      models = new Db03Model(db, access, budget, connections)
      platform.register(Db03Connections.ROUTES, connections)
      platform.register(Db03Model.ROUTES, models)
      if (enabled('knowledge')) {
        const { Db03Knowledge } = await import('../modules/knowledge/public.ts')
        knowledge = new Db03Knowledge(db, access, budget, connections)
        platform.register(Db03Knowledge.ROUTES, knowledge)
      }
    }
    if (!enabled('release')) return { platform, close }
    if (!content || !runtime || !models || !connections) throw Failure.invalid()
    const { Db03Agents, Db03Releases, Db03Bindings, Db03Deployments } =
      await import('../modules/release/public.ts')
    const agents = new Db03Agents(db, access, content, models, runtime, knowledge, enterprise)
    const releases = new Db03Releases(db, access, agents, runtime, models)
    const bindings = new Db03Bindings(db, access)
    const deployments = new Db03Deployments(db, access, agents, bindings, models, runtime)
    platform.register(Db03Agents.ROUTES, agents)
    platform.register(Db03Releases.ROUTES, releases)
    platform.register(Db03Bindings.ROUTES, bindings)
    platform.register(Db03Deployments.ROUTES, deployments)
    if (!enabled('jobs')) return { platform, close }
    const { Db03Jobs } = await import('../modules/jobs/public.ts')
    const jobs = new Db03Jobs(db, access, deployments, agents, runtime, models, knowledge, enterprise)
    platform.register(Db03Jobs.ROUTES, jobs)
    runtime.attach(jobs)
    enterprise?.attach(jobs)
    if (enabled('collaboration')) {
      const { Db03Collaboration } = await import('../modules/collaboration/public.ts')
      const collaboration = new Db03Collaboration(db, access, deployments, agents, jobs, models, runtime)
      agents.attach(collaboration)
      platform.register(Db03Collaboration.ROUTES, collaboration)
      schedule(collaboration)
    }
    if (enabled('staff')) {
      const { Db03Staff } = await import('../modules/staff/public.ts')
      const staff = new Db03Staff(db, access, budget, deployments, jobs, enterprise)
      platform.register(Db03Staff.ROUTES, staff)
      schedule(staff)
    }
    if (enabled('governance')) {
      const { Db03Governance } = await import('../modules/governance/public.ts')
      const governance = new Db03Governance(db, access, budget, models, jobs)
      platform.register(Db03Governance.ROUTES, governance)
      schedule(governance)
    }
    if (authoring) {
      const { Db03Authoring } = await import('../modules/authoring/public.ts')
      const editor = new Db03Authoring(db, access, budget, runtime, models, jobs, enterprise)
      platform.register(Db03Authoring.ROUTES, editor)
      if (enabled('intake')) jobs.manifest((actor, job) => Db03Authoring.requireManifest(db, actor, job))
    }
    if (enabled('a2a')) {
      const { Db03A2a } = await import('../modules/a2a/public.ts')
      const a2a = new Db03A2a(db, access, budget, connections, deployments, jobs)
      platform.register(Db03A2a.ROUTES, a2a)
      platform.a2a = async (request) => {
        const proof = await access.delivery(request, 'a2a')
        return a2a.receive(proof, new URL(request.url).pathname, proof.input)
      }
    }
    return { platform, close }
  } catch (error) {
    close()
    throw error
  }
}
