import type { RouteContext } from '../../../router/routes'
export const canTestGateway = ({ state, edit }: RouteContext) => edit && !!state.gatewayLab
export const canManageGateway = ({ state }: RouteContext) => !!state.authorization?.admin
