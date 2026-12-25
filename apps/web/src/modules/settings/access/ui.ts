import { lazyView } from '../../../router/lazyView'

export const AccountDialog = lazyView(() => import('./components/AccountDialog/index.vue'), 'dialog')
