import type { RouteContext } from '../router/routes'
export const canEdit = ({ edit }: RouteContext) => edit
export const canRead = ({ state }: RouteContext) => !!state.authorization?.actions.includes('platform.read')
export const isOperator = ({ state }: RouteContext) => !!state.me.operator
