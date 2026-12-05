import type { UnionMember } from '../../types/index.ts'

export type UnionMemberCategory = UnionMember['category']

export const UNION_MEMBER_CATEGORY_OPTIONS: ReadonlyArray<{
  value: Exclude<UnionMemberCategory, 'socio_general'>
  label: string
}> = [
  { value: 'propietario_transporte', label: 'Propietario' },
  { value: 'hijo_propietario', label: 'Hijo de propietario' },
  { value: 'conductor', label: 'Chofer' },
]

export function getUnionMemberCategoryOptions(currentCategory?: UnionMemberCategory) {
  if (currentCategory !== 'socio_general') return UNION_MEMBER_CATEGORY_OPTIONS
  return [...UNION_MEMBER_CATEGORY_OPTIONS, { value: 'socio_general' as const, label: 'General (histórico)' }]
}

export function getUnionMemberCategoryLabel(category: UnionMemberCategory): string {
  switch (category) {
    case 'propietario_transporte': return 'Propietario'
    case 'hijo_propietario': return 'Hijo de propietario'
    case 'conductor': return 'Chofer'
    case 'socio_general': return 'General'
  }
}
