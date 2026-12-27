import { readFileSync } from 'node:fs'
import {
  type Adapter,
  type Connection,
  ProviderError,
  scoped,
} from '@mira/domain/knowledge-providers/contract'
import { dify } from '@mira/domain/knowledge-providers/dify'
import { fastgpt } from '@mira/domain/knowledge-providers/fastgpt'
import { ragflow } from '@mira/domain/knowledge-providers/ragflow'
import { pagePath, readPage } from '@mira/domain/knowledge-providers/pages'
import { Failure, hash, sha256 } from '../core/public.ts'
import { fetchObject } from '../outbound/public.ts'
import type { ModelTarget } from '../model/public.ts'

const products: ReadonlyMap<string, Adapter> = new Map([
  ['ragflow', ragflow],
  ['dify', dify],
  ['fastgpt', fastgpt],
])
const code = (path: string) => sha256(readFileSync(new URL(path)))
export function packageDigests() {
  const part = (name: string) => code(import.meta.resolve('@mira/domain/knowledge-providers/' + name))
  const ext = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
  const common = hash(
    code(import.meta.url),
    code(new URL('../outbound/public' + ext, import.meta.url).href),
    part('contract'),
    part('pages'),
  )
  return new Map(Array.from(products.keys(), (name) => [name, hash(common, part(name))]))
}

export async function retrieve(
  target: ModelTarget,
  dataset: string,
  action: { query: string } | { page: number; document?: string },
) {
  const { baseUrl, kind, token, timeoutMs } = target
  const adapter = products.get(kind)
  if (!adapter || (kind !== 'ragflow' && kind !== 'dify' && kind !== 'fastgpt')) throw Failure.unavailable()
  const connection: Connection = { provider: kind, dataset, url: baseUrl, token, timeoutMs }
  const send = async (path: string, body?: object) =>
    scoped(await fetchObject(baseUrl.replace(/\/+$/, '') + path, token, timeoutMs, body), dataset)
  try {
    if ('query' in action) {
      const data = await send(adapter.path(dataset), adapter.request(dataset, action.query))
      return { hits: adapter.read(data, dataset) }
    }
    const { page, document } = action
    const data = await send(pagePath(connection, page, document))
    return { documents: readPage(connection, data, page, document) }
  } catch (error) {
    if (error instanceof ProviderError && error.code === 'SOURCE_MISMATCH') throw Failure.mismatch()
    if (error instanceof Failure) throw error
    throw Failure.malformed()
  }
}
