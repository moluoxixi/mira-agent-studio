import type { RouteContext } from '../../../router/routes'
export const canApprove = ({ state }: RouteContext) => !!state.authorization?.approve
