import type { ApiField, ToolSpec } from '@mira/contracts/authoring'
import { blankSpec, fieldTypes } from '@mira/domain/tool-spec'
import { check, credential, list, text } from '../../domain/core.ts'

function clean(value: unknown, limit: number) {
  const result = text(value ?? '', limit, 0)
  check(!credential.test(result) && !/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(result), '请移除访问凭据和控制字符')
  return result
}

export function cleanSpec(value: unknown) {
  check(value && typeof value === 'object' && !Array.isArray(value), '请提供接口定义')
  const data = value as Record<string, unknown>
  const result = blankSpec()
  check(data.method === 'GET' || data.method === 'POST', '仅支持 GET 查询和 POST JSON 请求')
  result.name = clean(data.name, 64)
  result.path = clean(data.path, 300)
  result.method = data.method
  result.description = clean(data.description, 300)
  result.errors = clean(data.errors, 400)
  result.evidence = clean(data.evidence, 600)
  result.questions = list(data.questions || [], (q) => text(q, 200), 20)
  for (const group of ['inputs', 'outputs'] as const) {
    result[group] = list(data[group] || [], (f): ApiField => {
      check(f && typeof f === 'object' && fieldTypes.includes(f.type), '请使用字符串、整数、数字或布尔类型')
      check(f.required === undefined || typeof f.required === 'boolean', '请确认参数是否必填')
      return {
        name: clean(f.name, 64),
        field: clean(f.field ?? f.name, 160),
        description: clean(f.description, 150),
        type: f.type,
        required: f.required === true,
      }
    })
  }
  check(!credential.test(JSON.stringify(result)), '请从接口说明中移除访问凭据')
  return result satisfies ToolSpec
}
