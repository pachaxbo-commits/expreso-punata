import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { initializeApp, getApps } from 'firebase-admin/app'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'
import { openCashShift, closeCashShift, handoverCashShift, listCashHandoverOperators } from '../index.js'

if (getApps().length === 0) initializeApp({ projectId: process.env.GCLOUD_PROJECT })
const db = getFirestore()
const adminAuth = getAuth()
const authUids = new Set()

async function clearCollections() {
  for (const name of ['users', 'cash_shifts', 'cash_shift_active_locks', 'cashbox_active_locks', 'cashbox_sessions', 'cash_shift_handovers', 'financial_movements', 'counters', 'audit_logs']) {
    const snapshot = await db.collection(name).get()
    for (let start = 0; start < snapshot.docs.length; start += 400) {
      const batch = db.batch()
      snapshot.docs.slice(start, start + 400).forEach((item) => batch.delete(item.ref))
      await batch.commit()
    }
  }
  for (const uid of authUids) await adminAuth.deleteUser(uid).catch(() => undefined)
  authUids.clear()
}

beforeEach(clearCollections)

async function seedProfile(uid, role = 'secretaria', branchId = 'punata', allowedBranchIds = [branchId]) {
  const profile = { uid, fullName: `Operador ${uid}`, email: `${uid}@example.test`, role, primaryBranchId: branchId, allowedBranchIds, isActive: true }
  await db.collection('users').doc(uid).set(profile)
  return profile
}

async function createAuthenticatedUser(uid, email = `${uid}@example.test`) {
  await adminAuth.createUser({ uid, email, password: 'CambioCaja!2026' })
  authUids.add(uid)
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST
  assert.ok(authHost, 'Functions suite must run with Auth Emulator')
  const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'CambioCaja!2026', returnSecureToken: true }),
  })
  const body = await response.json()
  assert.equal(response.ok, true, JSON.stringify(body))
  return body.idToken
}

async function open(branchId = 'punata', uid = 'saliente') {
  await seedProfile(uid)
  return openCashShift.run({
    auth: { uid, token: { email: `${uid}@example.test` } },
    data: { branchId, initialCashCents: 10000, initialCashBreakdown: { '100': 1 } },
  })
}

async function transfer({ outgoingUid = 'saliente', incomingUid = 'entrante', shiftId, receivedCashCents = 10000, idempotencyKey = 'handover-key-0001', incomingIdToken }) {
  const token = incomingIdToken || await createAuthenticatedUser(incomingUid)
  await seedProfile(incomingUid)
  return handoverCashShift.run({
    auth: { uid: outgoingUid, token: { email: `${outgoingUid}@example.test` } },
    data: { branchId: 'punata', shiftId, incomingOperatorUid: incomingUid, incomingIdToken: token, receivedCashCents, idempotencyKey },
  })
}

test('Relevo sin conteo conserva el saldo y no certifica una diferencia', async () => {
  const opened = await open()
  await seedProfile('entrante')
  const result = await transfer({ shiftId: opened.shift.id, receivedCashCents: null })
  assert.equal(result.incomingShift.initialCashCents, 10000)
  assert.equal(result.handover.receivedCashCents, null)
  assert.equal(result.handover.differenceCents, null)
  assert.equal((await db.collection('cash_shifts').doc(opened.shift.id).get()).data().actualCashCents, null)
})

test('Cambio de turno conserva una sola caja activa, confirma al entrante y no registra el traspaso como movimiento', async () => {
  const opened = await open()
  await seedProfile('entrante')
  const token = await createAuthenticatedUser('entrante')
  const result = await transfer({ shiftId: opened.shift.id, incomingIdToken: token })

  assert.equal(result.success, true)
  assert.equal(result.handover.outgoingOperatorName, 'Operador saliente')
  assert.equal(result.handover.incomingOperatorUid, 'entrante')
  assert.equal(result.incomingShift.operatorUid, 'entrante')
  assert.equal(result.incomingShift.initialCashCents, 10000)
  assert.equal((await db.collection('cash_shifts').where('branchId', '==', 'punata').where('status', '==', 'open').get()).size, 1)
  assert.equal((await db.collection('financial_movements').get()).size, 1, 'solo el fondo inicial; el efectivo transferido no genera movimiento')
  assert.equal((await db.collection('cash_shift_handovers').get()).size, 1)
  assert.equal((await db.collection('audit_logs').where('action', '==', 'CASH_SHIFT_HANDED_OVER').get()).size, 1)
})

test('Un turno histórico sin sesión consolidada se adopta solo cuando es la única caja abierta', async () => {
  const opened = await open()
  await db.collection('cash_shifts').doc(opened.shift.id).update({ cashboxSessionId: FieldValue.delete() })
  await db.collection('cashbox_active_locks').doc('punata').delete()
  await db.collection('cashbox_sessions').doc(opened.shift.id).delete()
  await seedProfile('entrante')
  const token = await createAuthenticatedUser('entrante')

  const result = await transfer({ shiftId: opened.shift.id, incomingIdToken: token })

  assert.equal(result.success, true)
  assert.equal((await db.collection('cashbox_sessions').doc(opened.shift.id).get()).exists, true)
  assert.equal((await db.collection('cashbox_active_locks').doc('punata').get()).data().shiftId, result.incomingShift.id)
  assert.equal((await db.collection('cash_shifts').where('branchId', '==', 'punata').where('status', '==', 'open').get()).size, 1)
})

test('Cierre definitivo consolida varios turnos, ingresos, gastos, diferencias y receptores', async () => {
  const opened = await open()
  await seedProfile('entrante')
  const token = await createAuthenticatedUser('entrante')
  const transferred = await transfer({ shiftId: opened.shift.id, receivedCashCents: 9500, incomingIdToken: token })
  const close = await closeCashShift.run({
    auth: { uid: 'entrante', token: { email: 'entrante@example.test' } },
    data: { shiftId: transferred.incomingShift.id, actualCashCents: 9000, notes: 'cierre de jornada' },
  })
  const summary = close.shift.closingSummary
  assert.equal(summary.turnCount, 2)
  assert.equal(summary.handoverCount, 1)
  assert.equal(summary.openedByName, 'Operador saliente')
  assert.equal(summary.closedByName, 'Operador entrante')
  assert.equal(summary.openingCashCents, 10000)
  assert.equal(summary.handoverDifferencesCents, -500)
  assert.equal(summary.finalCloseDifferenceCents, -500)
  assert.equal(summary.finalCashCents, 9000)
  assert.equal(summary.turns.find((turn) => turn.shiftId === opened.shift.id).receivedByName, 'Operador entrante')
  assert.equal((await db.collection('cashbox_sessions').doc(opened.shift.id).get()).data().status, 'closed')
  assert.equal((await db.collection('cashbox_active_locks').doc('punata').get()).data().status, 'closed')
})

test('Idempotencia concurrente produce un solo cambio y el mismo turno entrante', async () => {
  const opened = await open()
  await seedProfile('entrante')
  const token = await createAuthenticatedUser('entrante')
  const input = { shiftId: opened.shift.id, incomingIdToken: token, idempotencyKey: 'concurrent-key-01' }
  const results = await Promise.all([
    transfer(input),
    transfer(input),
  ])
  assert.equal(results[0].incomingShift?.id || results[0].incomingShiftId, results[1].incomingShift?.id || results[1].incomingShiftId)
  assert.equal(results[0].incomingShift?.id, results[1].incomingShift?.id, 'el reintento idempotente también devuelve el turno entrante para reanudar la interfaz')
  assert.equal((await db.collection('cash_shift_handovers').get()).size, 1)
  assert.equal((await db.collection('cash_shifts').where('branchId', '==', 'punata').get()).size, 2)
  await assert.rejects(() => transfer({ shiftId: opened.shift.id, incomingIdToken: token, idempotencyKey: 'concurrent-key-01', receivedCashCents: 9900 }), (error) => error.code === 'failed-precondition')
})

test('Un usuario no autorizado no puede iniciar el relevo y el entrante debe autenticar su propia cuenta', async () => {
  const opened = await open()
  await seedProfile('affiliate', 'afiliado')
  await seedProfile('entrante')
  const token = await createAuthenticatedUser('entrante')
  await assert.rejects(() => handoverCashShift.run({
    auth: { uid: 'affiliate', token: {} },
    data: { branchId: 'punata', shiftId: opened.shift.id, incomingOperatorUid: 'entrante', incomingIdToken: token, receivedCashCents: 10000, idempotencyKey: 'unauthorized-key' },
  }), (error) => error.code === 'permission-denied')
  const otherToken = await createAuthenticatedUser('other-user')
  await assert.rejects(() => transfer({ shiftId: opened.shift.id, incomingUid: 'entrante', incomingIdToken: otherToken, idempotencyKey: 'wrong-auth-key' }), (error) => error.code === 'permission-denied')
  assert.equal((await db.collection('cash_shift_handovers').get()).size, 0)
  assert.equal((await db.collection('cash_shifts').where('branchId', '==', 'punata').where('status', '==', 'open').get()).size, 1)
})

test('Solo un turno puede abrirse por sucursal aunque los operadores sean distintos y simultáneos', async () => {
  await seedProfile('first')
  await seedProfile('second')
  const results = await Promise.allSettled([
    openCashShift.run({ auth: { uid: 'first', token: {} }, data: { branchId: 'punata', initialCashCents: 1000 } }),
    openCashShift.run({ auth: { uid: 'second', token: {} }, data: { branchId: 'punata', initialCashCents: 1000 } }),
  ])
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  assert.equal((await db.collection('cash_shifts').where('branchId', '==', 'punata').where('status', '==', 'open').get()).size, 1)
})

test('Listado de responsables filtra por rol y sucursal desde el backend', async () => {
  await seedProfile('saliente')
  await seedProfile('entrante', 'secretaria', 'punata')
  await seedProfile('cbb-only', 'secretaria', 'cochabamba')
  await seedProfile('affiliate-punata', 'afiliado', 'punata')
  const result = await listCashHandoverOperators.run({ auth: { uid: 'saliente', token: {} }, data: { branchId: 'punata' } })
  assert.deepEqual(result.operators.map((operator) => operator.uid), ['entrante'])
})
