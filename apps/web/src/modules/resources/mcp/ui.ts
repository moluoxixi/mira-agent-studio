import { lazyView } from '../../../router/lazyView'

export { default as ServerOptions } from './components/ServerOptions/index.vue'
export const Connect = lazyView(() => import('./components/Connect/index.vue'), 'dialog')
