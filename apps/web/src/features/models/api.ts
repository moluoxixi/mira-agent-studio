import { act, refresh, toast } from '../../app/studio'
import type { ModelSelection, UpdateModels } from '@mira/contracts/models'

export function saveModelSelection(next: ModelSelection, previous: ModelSelection) {
  const update: UpdateModels = { op: 'model.update', ...next, previous }
  return act(update, '设置已保存', async () => {
    await refresh()
    toast('模型设置已被其他管理员修改。请核对最新设置后再保存。', true)
  })
}
