import test from 'node:test'
import assert from 'node:assert/strict'
import { verifiedSignOut } from '../../src/modules/auth/verifiedSignOut.ts'
import { hasOperationalRole } from '../../src/modules/auth/operationalRoles.ts'
import type { UserRole } from '../../src/types/index.ts'

test('cierre confirmado revoca el estado local y las rutas protegidas', async () => {
  const state: { uid: string; role: UserRole | null; branch: string; localProfile: boolean } = { uid: 'secretaria-ficticia', role: 'secretaria', branch: 'punata', localProfile: true }
  let failureMessage = ''
  const completed = await verifiedSignOut(
    async () => {},
    () => { state.uid = ''; state.role = null; state.branch = ''; state.localProfile = false },
    () => { failureMessage = 'error inesperado' },
  )
  assert.equal(completed, true)
  assert.deepEqual(state, { uid: '', role: null, branch: '', localProfile: false })
  assert.equal(Boolean(state.uid && state.role), false, 'las rutas protegidas ya no tienen identidad')
  assert.equal(failureMessage, '')
})

test('rechazo de Firebase conserva sesión, permisos y sucursal; informa el error y permite reintentar', async () => {
  const state: { uid: string; role: UserRole | null; branch: string; localProfile: boolean } = { uid: 'secretaria-ficticia', role: 'secretaria', branch: 'punata', localProfile: true }
  const messages: string[] = []
  let clearCalls = 0
  let attempts = 0
  const firebaseSignOut = async () => {
    attempts += 1
    if (attempts === 1) throw new Error('Fallo sintético de persistencia Firebase')
  }
  const clearLocalSession = () => {
    clearCalls += 1
    state.uid = ''; state.role = null; state.branch = ''; state.localProfile = false
  }
  const reportFailure = (message: string) => { messages.push(message) }

  const first = await verifiedSignOut(firebaseSignOut, clearLocalSession, reportFailure)
  assert.equal(first, false)
  assert.equal(clearCalls, 0)
  assert.deepEqual(state, { uid: 'secretaria-ficticia', role: 'secretaria', branch: 'punata', localProfile: true })
  assert.equal(Boolean(state.uid && state.role && state.localProfile), true, 'la ruta mantiene la identidad real durante el fallo')
  const activeRole = state.role
  assert.ok(activeRole)
  assert.equal(hasOperationalRole({ role: activeRole, primaryBranchId: state.branch, allowedBranchIds: [state.branch] }, ['secretaria']), true)
  assert.equal(hasOperationalRole({ role: activeRole, primaryBranchId: state.branch, allowedBranchIds: [state.branch] }, ['directiva_admin']), false)
  assert.deepEqual(messages, ['No se pudo cerrar la sesión. Inténtelo nuevamente.'])

  const second = await verifiedSignOut(firebaseSignOut, clearLocalSession, reportFailure)
  assert.equal(second, true)
  assert.equal(attempts, 2)
  assert.equal(clearCalls, 1)
  assert.deepEqual(state, { uid: '', role: null, branch: '', localProfile: false })
})
