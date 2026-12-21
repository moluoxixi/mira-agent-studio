export type Model = {
  id: string
  name: string
  provider: 'local' | 'responses' | 'chat'
  free?: boolean
  inputPrice?: number
  outputPrice?: number
  ready: boolean
  context: number
}

export type ModelSelection = { models: string[]; defaultModel: string }
export type UpdateModels = ModelSelection & { op: 'model.update'; previous?: ModelSelection }
