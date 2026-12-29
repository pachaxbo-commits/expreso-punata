import type { ParcelItem } from '../../types'

export const parcelLabels: Record<ParcelItem['category'], string> = {
  bundle: 'Bulto', jewelry: 'Bisutería', envelope: 'Sobre', box: 'Caja', food: 'Alimentos',
  documents: 'Documentos', clothing: 'Ropa', electronics: 'Electrónica', parts: 'Repuestos',
  fragile: 'Frágil', perishable: 'Perecedero', general: 'Encomienda general', other: 'Otro',
}
