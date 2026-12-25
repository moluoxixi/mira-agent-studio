import type { RouteContext } from '../../../router/routes'
export const canConfigure = ({ state }: RouteContext) => !!state.authorization?.configure
