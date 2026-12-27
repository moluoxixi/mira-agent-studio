import { isAgentReview, isReviewItem, type AgentReview, type ReviewItem } from '@mira/contracts/agent-studio'
import { post, requestId } from '../../../utils/request/platform.ts'
import { reviewsPath } from './api.ts'

export type ReviewAction = 'approved' | 'rejected' | 'cancel' | 'publish'
export async function listReviews() {
  const data = await post<{ items: ReviewItem[] }>(reviewsPath + 'reviewList')
  if (!Array.isArray(data.items) || !data.items.every(isReviewItem)) throw Error('审核清单不完整，请重新读取')
  return data.items
}
export async function decideReview(row: AgentReview, action: ReviewAction) {
  const { reviewId, digest, revision } = row
  const vote = action === 'approved' || action === 'rejected'
  const result = await post<AgentReview>(reviewsPath + (vote ? 'decide' : action), {
    reviewId,
    digest,
    expectedRevision: revision,
    requestId: requestId(),
    ...(vote ? { decision: action } : {}),
  })
  if (
    !isAgentReview(result) ||
    result.reviewId !== reviewId ||
    result.digest !== digest ||
    result.revision !== revision + 1 ||
    (action === 'publish' && !result.version)
  )
    throw Error('无法核实审核结果，请刷新后按原编号核对')
  return result
}
