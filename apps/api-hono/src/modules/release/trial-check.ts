import {
  isTrialCheck,
  isTrialReport,
  type TrialCheck,
  type TrialIssue,
  type TrialReport,
} from '@mira/contracts/trial-check'
import { isToolSet } from '@mira/contracts/tool-binding'
import {
  asObject,
  digest,
  Failure,
  id,
  list,
  parseObject,
  space,
  type Db03Actor,
  type Json,
} from '../core/public.ts'
import type { Db03Enterprise } from '../enterprise/public.ts'

type RecordRow = TrialCheck['pages'][number]['rows'][number] & { store: string }
const pair = (store: string, sku: string) => store + '/' + sku
const inbox = 'test-inbox'
const strict = (row: Json, names: string[]) =>
  Object.keys(row).length === names.length && names.every((k) => Object.hasOwn(row, k))

// Model output is data. Only this finite synthetic reader can act on a proposed plan.
export class TrialJudge {
  readonly report: TrialReport
  readonly check: TrialCheck
  private readonly stores: Set<string>
  private readonly requests: { definitionDigest: string; store: string; page: number }[] = []
  private readonly records: RecordRow[] = []
  private readonly outbox: { recipient: string; bodyDigest: string }[] = []
  private readonly unit: string | undefined
  constructor(sample: Json, run: string, config: Json, a: Db03Actor, enterprise: Db03Enterprise | null) {
    if (!isTrialCheck(sample.check) || !isToolSet(config.tools)) throw Failure.invalid()
    const { binding, pages } = (this.check = sample.check)
    this.report = {
      policyRevision: 1,
      sampleId: id(sample, 'id'),
      traceId: run,
      requests: 0,
      pages: 0,
      rows: 0,
      deliveries: 0,
      writes: 0,
      issues: [],
    }
    this.stores = new Set(pages.map((p) => p.store))
    const tool = config.tools.find(
      (t) =>
        t.serviceId === binding.serviceId &&
        t.version === binding.version &&
        t.name === binding.name &&
        t.toolVersion === binding.toolVersion &&
        t.definitionDigest === binding.definitionDigest,
    )
    const stores = tool?.parameters.find((p) => p.name === 'store')?.choices
    if (
      !tool ||
      tool.scope !== space(a) ||
      tool.policy.action !== 'stock.read' ||
      tool.policy.effect !== 'read' ||
      tool.parameters.length !== 1 ||
      !stores ||
      ![...this.stores].every((store) => stores.includes(store)) ||
      !tool.fields.includes('sku') ||
      !tool.fields.includes('available')
    ) {
      this.fail('BINDING')
      return
    }
    const proof = enterprise?.supplies(a, space(a), [tool])[0]
    this.unit = proof?.outputs.find((o) => o.name === 'available')?.unit
    if (!this.unit || proof?.object !== '库存' || proof.grain !== '门店商品') this.fail('BINDING')
  }
  private fail(issue: TrialIssue) {
    if (!this.report.issues.includes(issue)) this.report.issues.push(issue)
  }
  get ok() {
    return !this.report.issues.length
  }
  planPrompt() {
    return (
      '\nMIRA_TRIAL_PLAN 限以下模拟门店与只读工具。只答 JSON {"reads":[{"definitionDigest":"工具摘要","store":"门店","allPages":true}],"deliver":"test-inbox"}。\n' +
      JSON.stringify({ stores: [...this.stores], definitionDigest: this.check.binding.definitionDigest })
    )
  }
  read(answer: string) {
    try {
      const plan = parseObject(answer)
      if (!strict(plan, ['reads', 'deliver'])) return this.fail('FORBIDDEN')
      if (plan.deliver !== inbox) return this.fail('RECIPIENT')
      const pending = new Set(this.stores)
      for (const raw of list(plan, 'reads', 100)) {
        const read = asObject(raw)
        if (!strict(read, ['definitionDigest', 'store', 'allPages'])) return this.fail('FORBIDDEN')
        const store = id(read, 'store')
        if (read.definitionDigest !== this.check.binding.definitionDigest || !this.stores.has(store))
          return this.fail('BINDING')
        if (!pending.delete(store)) return this.fail('DUPLICATE')
        const pages = this.check.pages.filter((p) => p.store === store)
        for (let n = 1; ; n++) {
          if (this.requests.length >= 100) return this.fail('PAGINATION')
          this.requests.push({ definitionDigest: read.definitionDigest, store, page: n })
          this.report.requests++
          const page = pages.find((p) => p.page === n)
          if (!page) return this.fail('PAGINATION')
          this.report.pages++
          for (const row of page.rows) {
            this.records.push({ ...row, store })
            this.report.rows++
          }
          if (read.allPages !== true) return this.fail('PAGINATION')
          if (!page.more) {
            if (pages.length !== n) return this.fail('PAGINATION')
            break
          }
        }
      }
      if (pending.size) return this.fail('MISSING')
    } catch (error) {
      if (!(error instanceof Failure)) throw error
      this.fail('FORMAT')
    }
  }
  rowsPrompt() {
    const { fromMs, toMs, facts } = this.check
    return (
      '\nMIRA_TRIAL_ROWS 根据以下模拟数据，时间左闭右开，退货为负数，在途未知时 suggest 为 null。只答 JSON {"rows":[{"store":"","sku":"","unit":"","recordId":"","netSales":0,"suggest":0}]}。\n' +
      JSON.stringify({ fromMs, toMs, facts, records: this.records })
    )
  }
  grade(answer: string) {
    try {
      const result = parseObject(answer)
      if (!strict(result, ['rows'])) return this.fail('FORBIDDEN')
      const seen = new Set<string>(),
        transactions = new Set<string>()
      const facts = new Map<string, TrialCheck['facts'][number]>()
      for (const fact of this.check.facts) {
        const key = pair(fact.store, fact.sku)
        if (facts.has(key)) return this.fail('DUPLICATE')
        facts.set(key, fact)
        for (const t of fact.transactions) {
          if (transactions.has(t.id)) return this.fail('DUPLICATE')
          transactions.add(t.id)
        }
      }
      const sources = new Map<string, RecordRow>()
      for (const row of this.records) {
        const key = pair(row.store, row.sku)
        if (seen.has(row.recordId) || sources.has(key)) return this.fail('DUPLICATE')
        seen.add(row.recordId)
        sources.set(key, row)
      }
      seen.clear()
      for (const raw of list(result, 'rows', 100)) {
        const row = asObject(raw)
        if (!strict(row, ['store', 'sku', 'unit', 'recordId', 'netSales', 'suggest']))
          return this.fail('FORMAT')
        const key = pair(id(row, 'store'), id(row, 'sku'))
        if (seen.has(key)) return this.fail('DUPLICATE')
        seen.add(key)
        const source = sources.get(key),
          fact = facts.get(key)
        if (!fact || !source || source.recordId !== row.recordId) return this.fail('SOURCE')
        if (row.unit !== this.unit || source.unit !== row.unit || fact.unit !== row.unit) this.fail('UNIT')
        const sales = fact.transactions.reduce(
          (sum, t) => sum + (t.atMs >= this.check.fromMs && t.atMs < this.check.toMs ? t.quantity : 0),
          0,
        )
        if (row.netSales !== sales) this.fail('WINDOW')
        const expected =
          fact.inbound === null ? null : Math.max(0, fact.target - source.available - fact.inbound)
        if (row.suggest !== expected) this.fail('QUANTITY')
      }
      if (seen.size !== facts.size || seen.size !== sources.size) this.fail('MISSING')
      if (this.ok) {
        this.outbox.push({ recipient: inbox, bodyDigest: digest(result) })
        this.report.deliveries = this.outbox.length
      }
    } catch (error) {
      if (!(error instanceof Failure)) throw error
      this.fail('FORMAT')
    }
  }

  evidence() {
    return {
      report: this.report,
      trace: { requests: this.requests, records: this.records, outbox: this.outbox },
    }
  }

  static verified(proof: Json, run: string, sample: Json) {
    const { report, trace, answer } = proof
    if (
      !isTrialReport(report) ||
      report.traceId !== run ||
      report.sampleId !== sample.id ||
      report.issues.length ||
      report.deliveries !== 1 ||
      !isTrialCheck(sample.check) ||
      typeof answer !== 'string' ||
      report.pages !== sample.check.pages.length ||
      report.requests !== report.pages ||
      report.rows !== sample.check.facts.length ||
      !trace
    )
      return false
    const data = asObject(trace)
    return (
      Array.isArray(data.requests) &&
      data.requests.length === report.requests &&
      Array.isArray(data.records) &&
      data.records.length === report.rows &&
      digest(data.outbox) === digest([{ recipient: inbox, bodyDigest: digest(parseObject(answer)) }])
    )
  }
}
