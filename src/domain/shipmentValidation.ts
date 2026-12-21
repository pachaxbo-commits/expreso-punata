/**
 * Validaciones compartidas del flujo simplificado de encomiendas (Acuerdos 20 de diciembre).
 * Reutilizadas por formularios de encomiendas, registro de conductores/móviles y pruebas unitarias.
 */

export interface PhoneValidationResult {
  valid: boolean
  normalized: string
  error?: string
}

export function validateOptionalPhone(rawPhone: unknown): PhoneValidationResult {
  const value = typeof rawPhone === 'string' ? rawPhone.trim() : ''
  if (!value) return { valid: true, normalized: '' }
  if (!/^[+\d()\s-]+$/.test(value)) {
    return {
      valid: false,
      normalized: value,
      error: 'El teléfono solo puede contener dígitos, espacios y los símbolos + - ( ).',
    }
  }
  const digits = value.replace(/\D/g, '')
  if (digits.length < 7 || digits.length > 15) {
    return {
      valid: false,
      normalized: value,
      error: 'El teléfono debe tener entre 7 y 15 dígitos.',
    }
  }
  return { valid: true, normalized: value }
}

export interface PersonValidationResult {
  valid: boolean
  errors: {
    name?: string
    docNumber?: string
    phone?: string
  }
}

export function validatePersonIdentity(
  person: { name?: string; docType?: string; docNumber?: string; phone?: string } | null | undefined,
  roleLabel: string,
): PersonValidationResult {
  const errors: PersonValidationResult['errors'] = {}
  const name = (person?.name || '').trim()
  const docNumber = (person?.docNumber || '').trim()
  if (name.length < 2) {
    errors.name = `Ingresa el nombre completo del ${roleLabel}.`
  }
  if (docNumber.length < 4 || docNumber.length > 25) {
    errors.docNumber = `Ingresa el documento de identidad (CI) del ${roleLabel} (mínimo 4 caracteres).`
  }
  const phoneResult = validateOptionalPhone(person?.phone)
  if (!phoneResult.valid) {
    errors.phone = phoneResult.error
  }
  return {
    valid: Object.keys(errors).length === 0,
    errors,
  }
}

export interface ContactPhonesValidationResult {
  valid: boolean
  bothEmpty: boolean
  requiresConfirmation: boolean
  error?: string
}

export function validateContactPhones(
  senderPhone: unknown,
  recipientPhone: unknown,
  noPhoneContactConfirmed: boolean,
): ContactPhonesValidationResult {
  const s = validateOptionalPhone(senderPhone)
  const r = validateOptionalPhone(recipientPhone)
  if (!s.valid) {
    return { valid: false, bothEmpty: false, requiresConfirmation: false, error: s.error }
  }
  if (!r.valid) {
    return { valid: false, bothEmpty: false, requiresConfirmation: false, error: r.error }
  }
  const bothEmpty = s.normalized === '' && r.normalized === ''
  if (bothEmpty && !noPhoneContactConfirmed) {
    return {
      valid: false,
      bothEmpty: true,
      requiresConfirmation: true,
      error: 'Confirma expresamente que deseas registrar esta encomienda sin número de teléfono de contacto.',
    }
  }
  return { valid: true, bothEmpty, requiresConfirmation: bothEmpty }
}

export const NEW_SHIPMENT_DELIVERY_TYPES = ['agency', 'home'] as const
export type NewShipmentDeliveryType = (typeof NEW_SHIPMENT_DELIVERY_TYPES)[number]

export function isAllowedNewDeliveryType(value: unknown): value is NewShipmentDeliveryType {
  return value === 'agency' || value === 'home'
}

export function normalizePlateKey(plate: string): string {
  return plate.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export function normalizeMobileKey(mobileNumber: string): string {
  return mobileNumber.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export function getFriendlyShipmentStatusLabel(
  status: string,
  options?: { isOrigin?: boolean; isDestination?: boolean },
): string {
  switch (status) {
    case 'received':
    case 'pending_dispatch':
      if (options?.isDestination && !options?.isOrigin) return 'Por recibir'
      return 'Registrada (por recibir en destino)'
    case 'dispatched':
    case 'in_transit':
      if (options?.isDestination && !options?.isOrigin) return 'Por recibir (en camino)'
      return 'En camino a destino'
    case 'received_at_dest':
    case 'arrived_at_destination':
      return 'Recibida en destino'
    case 'partially_received':
      return 'Recibida con faltante'
    case 'incident_investigation':
      return 'En revisión (observada)'
    case 'stored':
    case 'in_warehouse':
      return 'En almacén (por entregar)'
    case 'ready_for_pickup':
      return 'Lista para entregar'
    case 'in_delivery':
      return 'En entrega'
    case 'delivered':
      return 'Entregada'
    case 'damaged':
      return 'Con daño reportado'
    case 'returned':
      return 'Devuelta'
    case 'uncollected':
      return 'No recogida'
    case 'lost':
      return 'Extraviada'
    case 'cancelled':
      return 'Anulada'
    case 'final_disposition_authorized':
      return 'Disposición final'
    default:
      return status
  }
}

export function isShipmentPendingDestinationReception(status: string): boolean {
  return ['received', 'pending_dispatch', 'dispatched', 'in_transit'].includes(status)
}

export function isShipmentReadyForCounterDelivery(status: string): boolean {
  return ['received_at_dest', 'stored', 'ready_for_pickup', 'in_delivery'].includes(status)
}
