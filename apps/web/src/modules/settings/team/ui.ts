import { lazyView } from '../../../router/lazyView'

export const TeamDialog = lazyView(() => import('./components/TeamDialog/index.vue'), 'dialog')
