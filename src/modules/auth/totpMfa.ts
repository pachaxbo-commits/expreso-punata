import {
  getMultiFactorResolver,
  TotpMultiFactorGenerator,
  type Auth,
  type MultiFactorError,
  type MultiFactorResolver,
  type UserCredential,
} from 'firebase/auth'

export class TotpChallengeRequired extends Error {
  constructor() {
    super('Introduzca el código de seis dígitos de su aplicación autenticadora.')
    this.name = 'TotpChallengeRequired'
  }
}

export function isTotpChallengeRequired(error: unknown): error is TotpChallengeRequired {
  return error instanceof TotpChallengeRequired
}

export function isFirebaseMfaRequired(error: unknown): error is MultiFactorError {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'auth/multi-factor-auth-required'
}

export function normalizeTotpCode(value: string): string {
  const code = value.trim()
  if (!/^\d{6}$/.test(code)) throw new Error('Introduzca los seis dígitos de su aplicación autenticadora.')
  return code
}

export function supportMfaError(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
  if (code === 'auth/invalid-verification-code' || code === 'auth/invalid-mfa-pending-credential' || code === 'auth/invalid-totp-code') {
    return 'El código no es correcto. Compruebe la hora del teléfono e inténtelo de nuevo.'
  }
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password') {
    return 'La contraseña no es correcta. Revísela e inténtelo de nuevo.'
  }
  if (code === 'auth/code-expired' || code === 'auth/invalid-multi-factor-session') {
    return 'El código o la sesión caducó. Use un código nuevo o vuelva a iniciar sesión.'
  }
  if (code === 'auth/user-token-expired' || code === 'auth/requires-recent-login') {
    return 'La sesión caducó. Cierre sesión e ingrese nuevamente.'
  }
  if (code === 'auth/user-disabled') return 'Esta cuenta está deshabilitada. Contacte a la administración.'
  if (code === 'auth/too-many-requests') return 'Demasiados intentos. Espere unos minutos antes de volver a probar.'
  if (code === 'auth/operation-not-allowed' || code === 'auth/unsupported-first-factor') {
    return 'La autenticación multifactor aún no está habilitada para esta cuenta en Firebase. Contacte a la administración.'
  }
  if (code === 'auth/network-request-failed') return 'No se pudo contactar a Firebase. Compruebe la conexión e inténtelo otra vez.'
  return error instanceof Error ? error.message : 'No se pudo completar la verificación. Inténtelo nuevamente.'
}

export class TotpChallenge {
  readonly #resolver: MultiFactorResolver
  readonly #enrollmentId: string

  constructor(resolver: MultiFactorResolver) {
    const totp = resolver.hints.find(hint => hint.factorId === TotpMultiFactorGenerator.FACTOR_ID)
    if (!totp) throw new Error('Esta cuenta no tiene un segundo factor TOTP compatible. Contacte a la administración.')
    this.#resolver = resolver
    this.#enrollmentId = totp.uid
  }

  static fromFirebaseError(auth: Auth, error: MultiFactorError): TotpChallenge {
    return new TotpChallenge(getMultiFactorResolver(auth, error))
  }

  complete(code: string): Promise<UserCredential> {
    const assertion = TotpMultiFactorGenerator.assertionForSignIn(this.#enrollmentId, normalizeTotpCode(code))
    return this.#resolver.resolveSignIn(assertion)
  }
}
