import { posix } from 'node:path'
import { compileView } from './vue.ts'
import { readFileSync } from 'node:fs'
import type { TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import ts from 'typescript'
import * as vue from 'vue'
import { compileScript } from 'vue/compiler-sfc'
import * as types from '@mira/domain/types'
import * as gateway from '@mira/domain/gateway'
import * as quality from '@mira/domain/quality-report'
import * as web from '@mira/domain/web'
import * as presentation from '../../src/features/tasks/presentation.ts'
import * as choices from '../../src/features/operations/operation-choices.ts'
import * as jobEvents from '@mira/domain/job-events'

// Mount the real page setup, watchers and lifecycle hooks in memory. The
// renderer needs only a comment node, no DOM, network, account or files.
const noop = () => {}

import { mountSetup } from './setup.ts'
const compiled = new Map<string, string>()
function source(filename: string) {
  const old = compiled.get(filename)
  if (old) return old
  const text = filename.endsWith('.vue')
    ? compileScript(compileView(filename).descriptor, { id: filename }).content
    : readFileSync(new URL('../../src/' + filename, import.meta.url), 'utf8')
  const js = ts.transpileModule(text, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ESNext,
    },
  }).outputText
  compiled.set(filename, js)
  return js
}
export type Row = Record<string, any>
export function visit(t: TestContext, path: string, reply: Row | Row[], reviews: Row[] = []) {
  const state = vue.ref({
    me: { id: 'me' },
    role: 'publisher',
    stamp: 'v1',
    providers: [],
    team: {
      id: 'A',
      agents: [
        {
          id: 'first',
          live: 1,
          releases: [{ v: 1, audience: 'team', config: { services: [] } }],
        },
        { id: 'second', releases: [] },
      ],
      members: [],
      services: [],
      skills: [],
      reviews,
    },
  })
  const calls: Row[] = []
  const current = vue.ref(path)
  const studio = {
    current,
    state,
    data: state,
    team: vue.computed(() => state.value.team),
    now: vue.ref(0),
    ui: vue.reactive({ modalCount: 0, pending: 0, dirty: false }),
    admin: vue.ref(false),
    publish: vue.ref(true),
    edit: vue.ref(true),
    clone: (v: unknown) => JSON.parse(JSON.stringify(v)),
    refresh: async () => {},
    toast: noop,
    act: async (input: Row) => {
      calls.push({ name: 'action', ...input })
      return true
    },
    attempt: async (fn: () => Promise<unknown>) => fn(),
    api: async (name: string, input: Row) => {
      calls.push({ name, ...input })
      if (input.op === 'evidence')
        return {
          runId: input.runId,
          accessStamp: 'approved',
          answer: '获准回答',
        }
      if (input.op === 'sync') return { changed: true }
      return structuredClone(reply)
    },
  }
  type Follow = typeof import('../../src/features/tasks/job-stream.ts').followJob
  const streams: {
    id: string
    signal: AbortSignal
    receive: Parameters<Follow>[5]
  }[] = []
  const followJob: Follow = async (_team, id, _user, _after, signal, receive) => {
    streams.push({ id, signal, receive })
  }
  const imports: Row = {
    vue,
    'app/studio': studio,
    '@mira/domain/types': types,
    '@mira/domain/web': web,
    '@mira/domain/job-events': jobEvents,
    '@mira/domain/gateway': gateway,
    '@mira/domain/quality-report': quality,
    'features/tasks/presentation': presentation,
    'features/operations/public': choices,
    'features/tasks/public': { ...presentation },
    'features/tasks/job-stream': { followJob },
    'features/staff/presentation': { pending: () => '', canAssign: () => '' },
  }
  const browser = Object.assign(new EventTarget(), { setTimeout: noop, setInterval: noop })
  function read(filename: string) {
    const exports: Row = {}
    const load = new Function(
      'exports',
      'require',
      'document',
      'window',
      'confirm',
      'location',
      source(filename),
    )
    load(
      exports,
      (id: string) => {
        const resolved = id.startsWith('.') ? posix.join(posix.dirname(filename), id) : id
        return imports[resolved.replace(/\.ts$/, '')] || {}
      },
      new EventTarget(),
      browser,
      () => true,
      { origin: 'http://localhost' },
    )
    return exports
  }
  imports['features/inbox/ui'] = read('features/inbox/components/InboxTarget.vue')
  for (const key of [
    'shared/composables/useAttachments',
    'features/staff/api',
    'features/staff/composables/useRoster',
    'app/web',
    'features/staff/composables/useAssignment',
    'features/tasks/composables/useJobFeed',
    'features/tasks/composables/useWork',
    'features/tasks/composables/useTaskDetail',
    'features/workroom/composables/useDraft',
  ]) {
    imports[key] = { ...read(key + '.ts') }
    if (key === 'features/tasks/composables/useWork')
      Object.assign(imports['features/tasks/public'], imports[key])
  }
  async function mount<Args extends unknown[] = []>(
    file: string,
    props: Row = {},
    emit: (...args: Args) => void = noop,
  ) {
    const component = read(file + '.vue').default
    const { result } = mountSetup<Row>(t, () => component.setup(props, { expose: noop, emit }))
    await setImmediate()
    return result
  }
  return { mount, state, current, calls, studio, streams, imports, read, browser }
}

export { deferred } from './deferred.ts'
