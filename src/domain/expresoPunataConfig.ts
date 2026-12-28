import { EXPRESO_PUNATA_LOGO_DATA_URL, EXPRESO_PUNATA_LOGO_PATH } from '../assets/expresoPunataLogo.ts'
import type { Branch } from '../types/index.ts'

export { EXPRESO_PUNATA_LOGO_DATA_URL, EXPRESO_PUNATA_LOGO_PATH }
export const EXPRESO_PUNATA_LOGO_THERMAL_PATH = '/brand/expreso-punata-logo-thermal.png'

export const EXPRESO_PUNATA_COMPANY = {
  name: 'EXPRESO PUNATA',
  tradeName: 'EXPRESO PUNATA',
  legalName: 'Expreso Punata',
  acronym: 'EP',
  legalNotice: 'DOCUMENTO OPERATIVO INTERNO — NO CONSTITUYE FACTURA FISCAL',
  logoUrl: EXPRESO_PUNATA_LOGO_DATA_URL,
}

export const OFFICIAL_AGENCY_CONTACTS = [
  { id: 'punata', name: 'Oficina Punata', address: 'Calle Bolívar y Antofagasta.', phone: '4577050' },
  { id: 'cochabamba', name: 'Oficina Cochabamba', address: 'Av. República, esquina Guayaramerín.', phone: '4569662' },
] as const

export const OFFICIAL_MOBILE_PHONES = ['67401648', '68581654', '67402367'] as const

export const INITIAL_BRANCHES: Branch[] = [
  {
    id: 'punata',
    code: 'PUN',
    name: 'Agencia Central Punata',
    city: 'Punata',
    department: 'Cochabamba',
    address: 'Calle Bolívar y Antofagasta.',
    phone: '4577050',
    isActive: true,
  },
  {
    id: 'cochabamba',
    code: 'CBB',
    name: 'Agencia Cochabamba',
    city: 'Cochabamba',
    department: 'Cochabamba',
    address: 'Av. República, esquina Guayaramerín.',
    phone: '4569662',
    isActive: true,
  },
]

// TARIFAS REFERENCIALES DE DESARROLLO (NO OFICIALES NI CONFIRMADAS POR EXPRESO PUNATA)
export const EXPRESO_PUNATA_TARIFFS = {
  isDevReference: true,
  notice: 'Valores referenciales de desarrollo — Sujeto a tarifario oficial de Expreso Punata',
  baseFeeBob: 15,
  baseFeeCents: 1500,
  freeWeightKg: 3,
  extraKgRateBob: 2,
  extraKgRateCents: 200,
  homeDeliveryFeeBob: 12,
  homeDeliveryFeeCents: 1200,
}

export const EXPRESO_PUNATA_THEME = {
  primary: '#064e3b',
  primaryHover: '#065f46',
  accent: '#facc15',
  accentHover: '#ca8a04',
  darkGreen: '#064e3b',
  slateDark: '#0f172a',
  white: '#ffffff',
}
