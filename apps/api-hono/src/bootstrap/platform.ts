import { Platform } from '../http/platform.ts'
import { Access, openJournal } from '../modules/access/public.ts'
import { IntakeHistory } from '../modules/authoring/public.ts'
import { Budget, BudgetHistory } from '../modules/budget/public.ts'
import { DelegationHistory } from '../modules/collaboration/public.ts'
import { ContentCatalog, Publication } from '../modules/content/public.ts'
import { Database, Failure, id, type Env } from '../modules/core/public.ts'
import { PlanHistory } from '../modules/creation/public.ts'
import { OrderHistory } from '../modules/enterprise/public.ts'
import { JobHistory } from '../modules/jobs/public.ts'
import { KnowledgeHistory, KnowledgeUsage } from '../modules/knowledge/public.ts'
import { ModelUsage } from '../modules/model/public.ts'
import { OrderIntents } from '../modules/onboarding/public.ts'
import { ReleaseCatalog } from '../modules/release/public.ts'
import { StaffHistory } from '../modules/staff/public.ts'
import { UpgradeTrials } from '../modules/upgrade/public.ts'
import { billing } from './billing.ts'

export async function openInstallation(env: Env) {
  const db = Database.open(openJournal, env)
  const timers: NodeJS.Timeout[] = []
  function schedule(service: { tick(): void | Promise<void> }) {
    let running = false
    async function tick() {
      if (running) return
      running = true
      try {
        await service.tick()
      } catch {
        console.error('MIRA_PLATFORM_TICK_UNAVAILABLE')
      } finally {
        running = false
      }
    }
    const timer = setInterval(() => void tick(), 30000)
    timers.push(timer.unref())
  }
  function close() {
    for (const timer of timers) clearInterval(timer)
    db.close()
  }
  try {
    const enabled = (name: string) => db.enabled(name)
    const authoring = ['intake', 'sites', 'siteedit'].some(enabled)
    const access = enabled('access') ? new Access(db) : null
    const platform = new Platform(db, access)
    if (!access) return { platform, close }
    platform.register(access.routes, access)
    const budget = new Budget(db, access, billing(db))
    if (enabled('budget')) platform.register(Budget.ROUTES, budget)
    const jobHistory = new JobHistory(db)
    const staffHistory = new StaffHistory(db)
    const releaseCatalog = new ReleaseCatalog(db)
    const knowledgeUsage = new KnowledgeUsage(db)
    let content = null,
      runtime = null,
      enterprise = null,
      connections = null,
      models = null,
      knowledge = null
    if (enabled('content')) {
      const { Content } = await import('../modules/content/public.ts')
      content = new Content(db, access)
      platform.register(Content.ROUTES, content)
    }
    if (enabled('runtime')) {
      const { RuntimeControl } = await import('../modules/runtime/public.ts')
      runtime = new RuntimeControl(db, access, budget)
      platform.register(RuntimeControl.ROUTES, runtime)
      platform.nodeOperations = RuntimeControl.NODE_OPERATIONS
    }
    if (enabled('enterprise')) {
      const { Enterprise } = await import('../modules/enterprise/public.ts')
      enterprise = new Enterprise(db, access, budget, { work: jobHistory, intents: new OrderIntents(db) })
      platform.register(Enterprise.ROUTES, enterprise)
      platform.gateway = enterprise.gateway.bind(enterprise)
      if (enabled('onboarding')) {
        const { Onboarding } = await import('../modules/onboarding/public.ts')
        platform.register(Onboarding.ROUTES, new Onboarding(db, access, enterprise))
      }
    }
    if (enabled('model')) {
      const { Connections, ModelService } = await import('../modules/model/public.ts')
      const modelUsage = new ModelUsage(db)
      // Keep the holds for deliveries interrupted before this writer acquired its lease.
      db.transaction(() => {
        const finishedMs = Date.now()
        for (const entry of db.config.tenants) {
          const tenantId = id(entry, 'tenant')
          modelUsage.interruptPending({ tenantId, finishedMs })
          if (enabled('knowledge')) knowledgeUsage.interruptPending({ tenantId })
        }
      })
      connections = new Connections(db, access)
      models = new ModelService(db, access, budget, connections, {
        releases: releaseCatalog,
        jobs: jobHistory,
        staff: staffHistory,
      })
      platform.register(Connections.ROUTES, connections)
      platform.register(ModelService.ROUTES, models)
      if (enabled('knowledge')) {
        const { Knowledge } = await import('../modules/knowledge/public.ts')
        knowledge = new Knowledge(db, access, budget, connections, models)
        platform.register(Knowledge.ROUTES, knowledge)
      }
    }
    let capabilities = null
    if (enabled('capabilities')) {
      const { Capabilities } = await import('../modules/capabilities/public.ts')
      capabilities = new Capabilities(db, access, content, knowledge, enterprise)
      platform.register(Capabilities.ROUTES, capabilities)
    }
    let catalogOps = null
    if (enabled('catalogops')) {
      if (!capabilities) throw Failure.unavailable()
      const { CatalogOps } = await import('../modules/catalogops/public.ts')
      catalogOps = new CatalogOps(db, access, capabilities)
      capabilities.attachDescriptions(catalogOps.approved.bind(catalogOps))
      platform.register(CatalogOps.ROUTES, catalogOps)
    }
    let catalog = null
    if (enabled('catalog')) {
      if (!capabilities) throw Failure.unavailable()
      const { Catalog } = await import('../modules/catalog/public.ts')
      catalog = new Catalog(db, access, capabilities, catalogOps, {
        assets: new ContentCatalog(db),
        agents: releaseCatalog,
        knowledge: knowledgeUsage,
      })
      catalogOps?.attachRepair(catalog.repair.bind(catalog))
      platform.register(Catalog.ROUTES, catalog)
      schedule(catalog)
    }
    if (!enabled('release')) return { platform, close }
    if (!content || !runtime || !models || !connections) throw Failure.unavailable()
    const { AgentContent, Agents, Releases, Bindings, Deployments } =
      await import('../modules/release/public.ts')
    const assets = new AgentContent(access, content, enterprise)
    const publication = new Publication(db)
    const bindings = new Bindings(db, access, publication, jobHistory)
    const deployments = new Deployments(db, access, assets, bindings, models, runtime)
    const { Collaborators } = await import('../modules/collaboration/public.ts')
    const collaborators = new Collaborators(db, deployments)
    const agents = new Agents(
      db,
      access,
      assets,
      models,
      runtime,
      knowledge,
      collaborators,
      budget,
      new PlanHistory(db),
    )
    const releases = new Releases(db, access, agents, runtime, models, publication, new UpgradeTrials(db))
    capabilities?.attach(deployments)
    platform.register(Agents.ROUTES, agents)
    platform.register(Releases.ROUTES, releases)
    platform.register(Bindings.ROUTES, bindings)
    platform.register(Deployments.ROUTES, deployments)
    if (enabled('creation')) {
      const { Creation, CreationDependencies } = await import('../modules/creation/public.ts')
      const creation = new Creation(db, access, budget, models, agents, content)
      agents.attachSamples(creation.verifySample.bind(creation))
      platform.register(Creation.ROUTES, creation)
      if (catalog && capabilities) {
        const { Matching } = await import('../modules/matching/public.ts')
        const matching = new Matching(db, access, budget, capabilities, catalog, creation, enterprise)
        platform.register(Matching.ROUTES, matching)
        const dependencies = new CreationDependencies(
          db,
          access,
          agents,
          matching,
          capabilities,
          enterprise,
          deployments,
        )
        platform.register(CreationDependencies.ROUTES, dependencies)
        if (catalogOps) {
          const { CatalogFeedback } = await import('../modules/catalogfeedback/public.ts')
          platform.register(CatalogFeedback.ROUTES, new CatalogFeedback(db, access, matching, catalogOps))
        }
      }
    }
    if (enabled('upgrade')) {
      if (!capabilities) throw Failure.unavailable()
      const { Upgrades } = await import('../modules/upgrade/public.ts')
      platform.register(Upgrades.ROUTES, new Upgrades(db, access, agents, capabilities, enterprise))
    }
    if (!enabled('jobs')) return { platform, close }
    const { Jobs } = await import('../modules/jobs/public.ts')
    const jobs = new Jobs(db, access, deployments, assets, collaborators, runtime, models, knowledge)
    platform.register(Jobs.ROUTES, jobs)
    runtime.attach(jobs)
    enterprise?.attach(jobs)
    if (enabled('collaboration')) {
      const { Collaboration } = await import('../modules/collaboration/public.ts')
      const collaboration = jobs.collaboration()
      platform.register(Collaboration.ROUTES, collaboration)
      schedule(collaboration)
    }
    const budgetHistory = new BudgetHistory(db)
    const delegationHistory = new DelegationHistory(db)
    const orderHistory = new OrderHistory(db)
    if (enabled('staff')) {
      const { Staff } = await import('../modules/staff/public.ts')
      const staff = new Staff(db, access, budget, deployments, jobs, enterprise, {
        budget: budgetHistory,
        collaboration: delegationHistory,
        enterprise: orderHistory,
      })
      platform.register(Staff.ROUTES, staff)
      schedule(staff)
    }
    if (enabled('governance')) {
      const knowledgeHistory = new KnowledgeHistory(db)
      const { Governance } = await import('../modules/governance/public.ts')
      const governance = new Governance(
        db,
        access,
        models,
        jobs,
        {
          jobs: jobHistory,
          budget: budgetHistory,
          enterprise: orderHistory,
          collaboration: delegationHistory,
          knowledge: knowledgeHistory,
        },
        {
          intake: new IntakeHistory(db),
          staff: staffHistory,
          enterprise: orderHistory,
          knowledge: knowledgeHistory,
        },
      )
      platform.register(Governance.ROUTES, governance)
      schedule(governance)
    }
    if (authoring) {
      const { Authoring } = await import('../modules/authoring/public.ts')
      const editor = new Authoring(db, access, runtime, models, jobs, enterprise, publication, deployments)
      platform.register(Authoring.ROUTES, editor)
      if (enabled('intake')) jobs.manifest((actor, job) => Authoring.requireManifest(db, actor, job))
    }
    if (enabled('a2a')) {
      const { A2a } = await import('../modules/a2a/public.ts')
      const a2a = new A2a(db, access, budget, connections, deployments, jobs, jobs.collaboration())
      platform.register(A2a.ROUTES, a2a)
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
