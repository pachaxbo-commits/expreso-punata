import test from 'node:test'
import assert from 'node:assert/strict'
import { parseUserProfile } from '../../src/modules/auth/profileValidation.ts'
import { isOperationalAdmin } from '../../src/modules/auth/operationalRoles.ts'

const identity = { uid: 'qa-user', displayName: null, email: 'qa@example.test' }

test('normaliza un perfil sin nombre usando una alternativa visual', () => {
  const profile = parseUserProfile({ role: 'secretaria', primaryBranchId: 'punata', allowedBranchIds: ['punata'], isActive: true }, identity)
  assert.equal(profile?.fullName, 'qa')
})

test('acepta Soporte PACHAX para su centro técnico sin conceder rol administrativo operativo', () => {
  const profile = parseUserProfile({
    role: 'soporte_pachax', primaryBranchId: 'punata', allowedBranchIds: ['punata'], isActive: true,
  }, identity)

  assert.equal(profile?.role, 'soporte_pachax')
  assert.equal(isOperationalAdmin(profile), false)
})

test('rechaza perfiles sin datos indispensables de autorización', () => {
  assert.equal(parseUserProfile({ fullName: 'Sin rol', primaryBranchId: 'punata', allowedBranchIds: ['punata'], isActive: true }, identity), null)
  assert.equal(parseUserProfile({ fullName: 'Sin sucursal', role: 'secretaria', allowedBranchIds: ['punata'], isActive: true }, identity), null)
  assert.equal(parseUserProfile({ fullName: 'Sucursal no autorizada', role: 'secretaria', primaryBranchId: 'punata', allowedBranchIds: ['cochabamba'], isActive: true }, identity), null)
})
