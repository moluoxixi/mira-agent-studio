import type { SkillEvidence } from '@mira/domain/skill-requirements'
import {
  Failure,
  amount,
  asObject,
  bool,
  id,
  list,
  only,
  positive,
  shape,
  text,
  type Json,
} from '../core/public.ts'

function names(tool: Json, key: string, max: number) {
  const result = list(tool, key, max).map((item) => id(asObject(item), 'name'))
  if (!result.length || new Set(result).size !== result.length) throw Failure.mismatch()
  return result
}

// The caller just re-read the service from the installed gateway, never from a proposed configuration.
export function readEvidence(
  space: string,
  installation: string,
  serviceId: string,
  raw: unknown,
): SkillEvidence | undefined {
  const tool = asObject(raw)
  if (
    !('business' in tool) ||
    tool.installation !== installation ||
    tool.action !== 'stock.read' ||
    tool.effect !== 'read'
  )
    return
  const data = asObject(tool.business)
  only(
    data,
    'object',
    'grain',
    'vocabularyRevision',
    'ageSeconds',
    'count',
    'pageSize',
    'complete',
    'costE8',
    'basis',
    'outputs',
    'productId',
    'conversions',
  )
  if (!bool(data, 'complete')) return
  const fields = new Set(names(tool, 'fields', 24))
  const outputs = list(data, 'outputs', 24).map((value) => {
    const row = asObject(value)
    shape(row, 'name', 'meaning', 'unit')
    const name = id(row, 'name')
    if (!fields.delete(name)) throw Failure.mismatch()
    return { name, meaning: text(row, 'meaning', 96), unit: text(row, 'unit', 96) }
  })
  const count = positive(data, 'count')
  if (!outputs.length || count > 100000 || positive(data, 'pageSize') > 100 || amount(data, 'costE8') > 1e9)
    throw Failure.mismatch()
  const productId = 'productId' in data ? id(data, 'productId') : undefined
  const conversions =
    'conversions' in data
      ? list(data, 'conversions', 24).map((value) => {
          const row = asObject(value)
          shape(row, 'field', 'productId', 'from', 'to', 'approvalId', 'revision', 'numerator', 'denominator')
          const field = id(row, 'field'),
            from = text(row, 'from', 96),
            to = text(row, 'to', 96)
          if (
            !productId ||
            productId !== id(row, 'productId') ||
            from === to ||
            !outputs.some((out) => out.name === field && out.unit === from)
          )
            throw Failure.mismatch()
          return {
            field,
            productId,
            from,
            to,
            approvalId: id(row, 'approvalId'),
            revision: positive(row, 'revision'),
            numerator: positive(row, 'numerator'),
            denominator: positive(row, 'denominator'),
          }
        })
      : []
  return {
    kind: 'tool',
    installation,
    serviceId,
    action: tool.action,
    effect: tool.effect,
    scope: space,
    vocabularyRevision: positive(data, 'vocabularyRevision'),
    object: text(data, 'object', 96),
    grain: text(data, 'grain', 96),
    ageSeconds: amount(data, 'ageSeconds'),
    count,
    inputs: names(tool, 'parameters', 12),
    outputs,
    productId,
    conversions,
  }
}
