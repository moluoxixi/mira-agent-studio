import type { Route } from '../../../router/routes'

export default [
  { key: 'directory', load: () => import('./index.vue'), activeMenu: 'agents', title: '协作目录' },
] satisfies Route[]
