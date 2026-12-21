export type AlternatePhoneRelationship =
  | 'madre'
  | 'padre'
  | 'hijo_a'
  | 'hermano_a'
  | 'esposo_a'
  | 'otros'

export type DriverLicenseCategory = 'A' | 'B' | 'C'

export const ALTERNATE_PHONE_RELATIONSHIP_VALUES: ReadonlyArray<AlternatePhoneRelationship> = [
  'madre',
  'padre',
  'hijo_a',
  'hermano_a',
  'esposo_a',
  'otros',
]

export const ALTERNATE_PHONE_RELATIONSHIP_OPTIONS: ReadonlyArray<{
  value: AlternatePhoneRelationship
  label: string
}> = [
  { value: 'madre', label: 'Madre' },
  { value: 'padre', label: 'Padre' },
  { value: 'hijo_a', label: 'Hijo/a' },
  { value: 'hermano_a', label: 'Hermano/a' },
  { value: 'esposo_a', label: 'Esposo/a' },
  { value: 'otros', label: 'Otros' },
]

export const DRIVER_LICENSE_CATEGORY_OPTIONS: ReadonlyArray<{
  value: '' | DriverLicenseCategory
  label: string
}> = [
  { value: '', label: 'No registrada' },
  { value: 'A', label: 'Categoría A' },
  { value: 'B', label: 'Categoría B' },
  { value: 'C', label: 'Categoría C' },
]

export function getAlternatePhoneRelationshipLabel(
  relationship?: AlternatePhoneRelationship | '' | null,
  other?: string | null,
): string {
  switch (relationship) {
    case 'madre': return 'Madre'
    case 'padre': return 'Padre'
    case 'hijo_a': return 'Hijo/a'
    case 'hermano_a': return 'Hermano/a'
    case 'esposo_a': return 'Esposo/a'
    case 'otros': {
      const cleanOther = (other || '').trim()
      return cleanOther ? `Otros (${cleanOther})` : 'Otros'
    }
    default: return ''
  }
}

export function formatAlternateContact(
  phone?: string | null,
  relationship?: AlternatePhoneRelationship | '' | null,
  other?: string | null,
): string {
  const cleanPhone = (phone || '').trim()
  if (!cleanPhone) return 'No registrado'
  const label = getAlternatePhoneRelationshipLabel(relationship, other)
  return label ? `${cleanPhone} — ${label}` : `${cleanPhone} — No especificado`
}

export function formatDriverLicenseCategory(
  category?: DriverLicenseCategory | '' | null,
): string {
  const normalized = typeof category === 'string' ? category.trim().toUpperCase() : ''
  if (normalized === 'A' || normalized === 'B' || normalized === 'C') {
    return `Categoría ${normalized}`
  }
  return 'No registrada'
}
