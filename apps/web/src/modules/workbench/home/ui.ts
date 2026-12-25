import { lazyView } from '../../../router/lazyView'

export const GuideDialog = lazyView(() => import('./components/GuideDialog/index.vue'), 'dialog')
