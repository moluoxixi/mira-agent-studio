import { lazyView } from '../../../router/lazyView'

export { default as ConfigDiff } from './components/ConfigDiff/index.vue'
export const Releases = lazyView(() => import('./components/Releases/index.vue'), 'dialog')
export const Checks = lazyView(() => import('./components/Checks/index.vue'), 'dialog')
export const TransferDialog = lazyView(() => import('./components/TransferDialog/index.vue'), 'dialog')
export const TrialDialog = lazyView(() => import('./components/TrialDialog/index.vue'), 'dialog')
