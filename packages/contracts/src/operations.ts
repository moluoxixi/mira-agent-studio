// A receipt lookup preserves the original request and can never initiate a write.
export type ResourceCommand = { readonly requestId: string; readonly lookupOnly?: true }
