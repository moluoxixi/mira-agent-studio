// A migration domain is an installation unit. Several can belong to one business module.
export function moduleFor(domain: string) {
  if (domain === 'sp1') return 'access'
  if (['intake', 'sites', 'siteedit'].includes(domain)) return 'authoring'
  return domain
}
