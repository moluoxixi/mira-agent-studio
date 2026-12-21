export type OperationKind = 'query' | 'write' | 'critical'
export type OperationState =
  'sending' | 'accepted' | 'done' | 'denied' | 'invalid' | 'unknown' | 'unavailable'
