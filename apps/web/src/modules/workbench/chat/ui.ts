import { lazyView } from '../../../router/lazyView'

export const SessionDetail = lazyView(() => import('./components/SessionDetail/index.vue'))
