import { lazyView } from '../../../router/lazyView'

export { default as SkillDistribution } from './components/SkillDistribution/index.vue'
export const SkillForm = lazyView(() => import('./components/SkillForm/index.vue'), 'dialog')
