import test from 'node:test'
import assert from 'node:assert/strict'
import { TotpMultiFactorGenerator, type MultiFactorResolver } from 'firebase/auth'
import { isFirebaseMfaRequired, normalizeTotpCode, supportMfaError, TotpChallenge } from '../../src/modules/auth/totpMfa.ts'

test('TOTP exige exactamente seis dígitos y no acepta contenido arbitrario', () => {
  assert.equal(normalizeTotpCode(' 123456 '), '123456')
  for (const value of ['12345', '1234567', '12a456', '', '123 456']) {
    assert.throws(() => normalizeTotpCode(value), /seis dígitos/)
  }
})

test('la petición de segundo factor se identifica sin confundirla con otros errores', () => {
  assert.equal(isFirebaseMfaRequired({ code: 'auth/multi-factor-auth-required' }), true)
  assert.equal(isFirebaseMfaRequired({ code: 'auth/wrong-password' }), false)
  assert.equal(isFirebaseMfaRequired(null), false)
})

test('el resolver oficial completa TOTP y conserva el reto ante código rechazado', async () => {
  let attempts = 0
  const expected = { user: { uid: 'support-ficticio' } }
  const resolver = {
    hints: [{ factorId: TotpMultiFactorGenerator.FACTOR_ID, uid: 'factor-ficticio' }],
    resolveSignIn: async () => {
      attempts += 1
      if (attempts === 1) throw Object.assign(new Error('Código inválido'), { code: 'auth/invalid-verification-code' })
      return expected
    },
  } as unknown as MultiFactorResolver
  const challenge = new TotpChallenge(resolver)
  await assert.rejects(challenge.complete('123456'), { code: 'auth/invalid-verification-code' })
  assert.equal(await challenge.complete('654321'), expected)
  assert.equal(attempts, 2)
  assert.throws(() => new TotpChallenge({ hints: [{ factorId: 'phone', uid: 'phone-factor' }] } as MultiFactorResolver), /TOTP compatible/)
})

test('errores de código, caducidad, red y configuración tienen mensajes comprensibles', () => {
  assert.match(supportMfaError({ code: 'auth/invalid-verification-code' }), /código no es correcto/)
  assert.match(supportMfaError({ code: 'auth/code-expired' }), /caducó/)
  assert.match(supportMfaError({ code: 'auth/invalid-credential' }), /contraseña no es correcta/)
  assert.match(supportMfaError({ code: 'auth/requires-recent-login' }), /sesión caducó/)
  assert.match(supportMfaError({ code: 'auth/network-request-failed' }), /conexión/)
  assert.match(supportMfaError({ code: 'auth/operation-not-allowed' }), /no está habilitada/)
})
