export type ImpactItem = {
  kind: 'version' | 'employee' | 'plan' | 'trial' | 'review' | 'job'
  id: string
  name: string
  action: string
}
export type ImpactPreview = {
  lock: string
  changed: boolean
  title: string
  items: ImpactItem[]
  changes: ImpactChange[]
}
export type GrantKind =
  'agent' | 'tool' | 'business' | 'knowledge' | 'resource' | 'skill' | 'model' | 'environment' | 'peer'
export type ImpactChange = {
  target: string
  before: string
  after: string
}
