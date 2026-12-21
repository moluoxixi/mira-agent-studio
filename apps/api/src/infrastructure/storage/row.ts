export const parse = <T>(r: Record<string, unknown>) => JSON.parse(r.body as string) as T
