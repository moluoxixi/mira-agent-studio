import type { RouteContext } from '../../../router/routes'
export const canConnect = ({ state, admin, path }: RouteContext) =>
  !!state.me.operator && (admin || !!path.split('/')[1])
