import { z } from 'zod'
import { code } from './session.ts'
export const action = z.enum(['stock.read', 'stock.submit', 'stock.receipt', 'stock.cancel'])
const sku = z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}$/)
export const inputs = {
  'stock.read': z.strictObject({ sku }),
  'stock.submit': z.strictObject({ sku, quantity: z.int().min(1).max(20) }),
  'stock.receipt': z.strictObject({ operationId: code }),
  'stock.cancel': z.strictObject({ original: code }),
}
