export type Role = 'owner' | 'publisher' | 'editor' | 'member'
type Team = { id: string; name: string; role: Role }
export type Member = {
  id: string
  name: string
  role: Role
  access?: string
  digital?: boolean
  staffVisible?: boolean
  staffCode?: string
}
export type Profile = {
  id: string
  name: string
  login: string
  teams: Team[]
  operator?: boolean
  sso?: boolean
}
