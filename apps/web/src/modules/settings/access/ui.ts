import { lazyView } from '../../../router/lazyView'

export const AccountDialog = lazyView(() => import('./components/AccountDialog/index.vue'), 'dialog')
export const EnterpriseLogin = lazyView(() => import('./components/EnterpriseLogin/index.vue'))
