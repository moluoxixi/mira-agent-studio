export type OperationKind = 'query' | 'write' | 'critical'
export type OperationState =
  'sending' | 'accepted' | 'done' | 'denied' | 'invalid' | 'unknown' | 'unavailable'

// A receipt lookup preserves the original request and can never initiate a write.
export type ResourceCommand = { readonly requestId: string; readonly lookupOnly?: true }
