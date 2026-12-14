export const retentionScopes = {
  chat: {
    name: '聊天记录',
    unit: '段对话',
    days: 90,
    owner: '团队管理员',
    visibility: '本人及获准的调用方',
    clock: '最后一轮更新后',
    action: '删除整段对话、任务、附件、文稿和评测副本。含业务操作的对话按业务单据期限处理。',
    exception: '执行、等待补充、审批、远端取消和待续查的任务暂缓。',
  },
  attachment: {
    name: '附件文本',
    unit: '组附件',
    days: 30,
    owner: '团队管理员',
    visibility: '提交人和获准办理人',
    clock: '附件所在任务最后更新后',
    action: '清除提取文本、文件名、引用、生成的答复和文稿。后续混合答复一并清除，保留用户问题。',
    exception: '办理中的对话和未结事项暂缓。已失效的答复无法重试或重新下载。',
  },
  memory: {
    name: '长期记忆',
    unit: '条记忆',
    days: 180,
    owner: '委托人或岗位负责人',
    visibility: '私人记忆仅本人，岗位记忆按工号授权',
    clock: '最后一次更新后',
    action: '删除记忆正文及来源索引，清除引用这条记忆的混合答复、文稿和评测副本。',
    exception: '仍有任务或未结事项依赖的记忆暂缓，复核到期仍按知识库规则限制使用。',
  },
  knowledge: {
    name: '知识版本',
    unit: '个版本',
    days: 365,
    owner: '原库负责人',
    visibility: '原库授权的成员和工号',
    clock: '版本保存后',
    action: '清除本团队旧版本、对应索引及可追溯的引用副本。最新版本继续提供检索。',
    exception: '最新版本、正式制度依据、外部索引和跨团队原库授权涉及的版本暂缓。',
  },
  business: {
    name: '业务单据',
    unit: '项业务',
    days: 365,
    owner: '办理人或岗位负责人',
    visibility: '本人委托或获准岗位，不授予管理员私人阅读权',
    clock: '业务对话或事项最后更新后',
    action: '清除已结束的业务对话和数字员工事项正文、附件、操作参数及关联副本。独立回执继续保留。',
    exception: '在途、未结事项、协办关系及有效试岗证明暂缓。已发出的操作仍可按编号核对。',
  },
  sample: {
    name: '评测样本',
    unit: '条记录',
    days: 90,
    owner: '助手负责人',
    visibility: '获准的复核人和反馈本人',
    clock: '样本最后更新后',
    action: '清除历史评测批次正文、授权副本、评语、质量索引、已结反馈及通知。保留发布核验所需的判定与摘要。',
    exception: '在测批次、待处理反馈和现用题库暂缓。原聊天仍按自己的期限处理。',
  },
  receipt: {
    name: '业务回执',
    unit: '条回执',
    days: 730,
    owner: '业务审批负责人',
    visibility: '原办理人和仍具备资格的核对人',
    clock: '核对结案后',
    action:
      '清除已结案的单号、凭证号、金额及混合了成功回执的答复和文稿。保留防重复、审批与审计依据，独立账单不受影响。',
    exception: '等待回执、已受理和结果未知的操作暂停清理，待核对结案后再计时。',
  },
} as const

export type RetentionKind = keyof typeof retentionScopes
export const retentionKinds = Object.keys(retentionScopes) as RetentionKind[]
export const holdReasons = { review: '业务复核', dispute: '争议处理', audit: '审计留存' } as const
export type RetentionPolicy = {
  kind: RetentionKind
  revision: number
  days: number
  automatic: boolean
  keepPinned: boolean
  hold?: { until: number; reason: keyof typeof holdReasons }
}
export const defaultRetention = (kind: RetentionKind): RetentionPolicy => ({
  kind,
  revision: 0,
  days: retentionScopes[kind].days,
  automatic: false,
  keepPinned: kind === 'chat' || kind === 'memory',
})
export const holdLabels = {
  exception: '按例外暂停',
  pinned: '保留置顶内容',
  active: '在途或待处理',
  protected: '现用或必要依据',
  reconciliation: '尚待核对',
} as const
export const copyLabels = {
  replies: '关联任务与答复',
  memories: '关联记忆',
  reviews: '评测和通知副本',
  catalog: '共享目录副本',
  indexes: '历史检索条目',
  runs: '运行详情脱敏',
} as const
export type RetentionResult = {
  at: number
  count: number
  held: Partial<Record<keyof typeof holdLabels, number>>
  copies: Partial<Record<keyof typeof copyLabels, number>>
}
export type RetentionPreview = RetentionResult & { token: string; cutoff: number }
export type RetentionSetting = RetentionPolicy & { due?: number; last?: RetentionResult; failed?: number }
export type RetentionView = {
  policies: RetentionSetting[]
  preview?: RetentionPreview
  logDays: [number, number]
  backupDays: number
  secureDelete: boolean
  managedKey: boolean
  central: boolean
  objects: boolean
  pendingObjects: boolean
}
