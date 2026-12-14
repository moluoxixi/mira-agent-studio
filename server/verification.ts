// Runtime: pass the full exec.files and only steps on program.ctx.route.
//   const plan = prepareVerification(message, files, steps)
//   Include plan?.prompt with authorised references. Buffer output if plan exists.
//   Refresh the plan after any automatic tool calls, then:
//   const dataVerification = verifyAnswer(plan, output.text)
//   const text = dataVerification?.safeAnswer ?? output.text
//   const verification = verificationSummary(dataVerification, policySummary)
// Jobs: save dataVerification only on the private WorkItem, clear it on
// withholding/retry. Workroom: <VerificationPanel :item="j" @changed="load" />.
// HTTP: POST /api/verification uses the existing jobs and quality tables.
export { prepareVerification, type VerificationPlan, type ScanOptions } from './verification-plan.ts'
export { verifyAnswer } from './verification-answer.ts'
export { verificationApi } from './verification-api.ts'

export { verificationSummary } from '../shared/verification.ts'
