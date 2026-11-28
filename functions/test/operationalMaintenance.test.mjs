import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { createOperationalMaintenanceFunctions, createOperationalWriteCallable, OPERATIONAL_MAINTENANCE_PATH, OPERATIONAL_WRITE_CALLABLE_NAMES, OPERATIONAL_WRITE_LEASES } from '../operationalMaintenance.js'

if (getApps().length === 0) initializeApp()
const db = getFirestore()
const adminUid = 'maintenance-admin'
const operatorUid = 'maintenance-operator'
const auth = uid => ({ uid, token: { auth_time: Math.floor(Date.now() / 1000) } })
const request = (uid, data = {}) => ({ auth: auth(uid), data })
const maintenance = createOperationalMaintenanceFunctions(db)

test('el manifiesto de escritores cubre cada callable de mutación comercial identificado', async () => {
  const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
  assert.equal(OPERATIONAL_WRITE_CALLABLE_NAMES.length, 49)
  for (const name of OPERATIONAL_WRITE_CALLABLE_NAMES) {
    assert.match(source, new RegExp(`export const ${name} = createOperationalWriteCallable\\(db, '${name}',`), `${name} debe tomar un lease antes de escribir`)
  }
})

beforeEach(async () => {
  await Promise.all([db.doc(OPERATIONAL_MAINTENANCE_PATH).delete(), db.collection(OPERATIONAL_WRITE_LEASES).get().then(s => Promise.all(s.docs.map(d => d.ref.delete())))])
  for (const uid of [adminUid, operatorUid]) await db.collection('users').doc(uid).delete()
  await db.collection('users').doc(adminUid).set({ role: 'afiliado_admin', isActive: true, primaryBranchId: 'punata', allowedBranchIds: ['punata', 'cochabamba'], fullName: 'Admin de prueba' })
  await db.collection('users').doc(operatorUid).set({ role: 'secretaria', isActive: true, primaryBranchId: 'punata', allowedBranchIds: ['punata'] })
  const logs = await db.collection('audit_logs').where('action', 'in', ['OPERATIONAL_MAINTENANCE_DRAINING', 'OPERATIONAL_MAINTENANCE_ACTIVATED', 'OPERATIONAL_MAINTENANCE_ABORTED']).get()
  await Promise.all(logs.docs.map(doc => doc.ref.delete()))
})

after(async () => {
  await db.doc(OPERATIONAL_MAINTENANCE_PATH).delete().catch(() => {})
  const leases = await db.collection(OPERATIONAL_WRITE_LEASES).get()
  await Promise.all(leases.docs.map(doc => doc.ref.delete()))
})

async function startDrain() {
  return maintenance.beginOperationalMaintenance.run(request(adminUid, { reason: 'Verificación de barrera de escrituras concurrentes', confirmation: 'ACTIVAR MANTENIMIENTO' }))
}

test('maintenance gate drains active business writes, blocks new calls, and requires explicit confirmation', async () => {
  let finishWrite
  let entered
  const enteredPromise = new Promise(resolve => { entered = resolve })
  const finishPromise = new Promise(resolve => { finishWrite = resolve })
  const write = createOperationalWriteCallable(db, 'syntheticBusinessWrite', { cors: true }, async () => {
    entered()
    await finishPromise
    await db.collection('shipments').doc('maintenance-after-drain').set({ status: 'created' })
    return { written: true }
  })
  const running = write.run(request(operatorUid))
  await enteredPromise
  const draining = await startDrain()
  assert.equal(draining.state, 'draining')
  assert.equal(draining.activeWriters, 1)
  await assert.rejects(() => write.run(request(operatorUid)), { code: 'failed-precondition' })
  const earlyConfirm = await maintenance.confirmOperationalMaintenance.run(request(adminUid, { operationId: draining.operationId, confirmation: `CONFIRMAR MANTENIMIENTO ${draining.operationId}` }))
  assert.equal(earlyConfirm.state, 'draining')
  assert.equal(earlyConfirm.activeWriters, 1)
  finishWrite()
  assert.deepEqual(await running, { written: true })
  const active = await maintenance.confirmOperationalMaintenance.run(request(adminUid, { operationId: draining.operationId, confirmation: `CONFIRMAR MANTENIMIENTO ${draining.operationId}` }))
  assert.equal(active.state, 'active')
  assert.equal((await db.collection('shipments').doc('maintenance-after-drain').get()).exists, true)
  await assert.rejects(() => write.run(request(operatorUid)), { code: 'failed-precondition' })
  assert.equal((await db.collection('shipments').where('status', '==', 'created').get()).size, 1)
})

test('a transaction already in course finishes atomically before maintenance becomes active', async () => {
  let finishWrite
  let entered
  const enteredPromise = new Promise(resolve => { entered = resolve })
  const finishPromise = new Promise(resolve => { finishWrite = resolve })
  const write = createOperationalWriteCallable(db, 'syntheticAtomicWrite', { cors: true }, async () => {
    entered()
    await finishPromise
    await db.runTransaction(async tx => {
      tx.create(db.collection('shipments').doc('atomic-first'), { status: 'atomic' })
      tx.create(db.collection('financial_movements').doc('atomic-second'), { amountCents: 100 })
    })
    return true
  })
  const running = write.run(request(operatorUid))
  await enteredPromise
  const draining = await startDrain()
  const attemptedConfirmation = await maintenance.confirmOperationalMaintenance.run(request(adminUid, { operationId: draining.operationId, confirmation: `CONFIRMAR MANTENIMIENTO ${draining.operationId}` }))
  assert.equal(attemptedConfirmation.activeWriters, 1)
  finishWrite()
  assert.equal(await running, true)
  const active = await maintenance.confirmOperationalMaintenance.run(request(adminUid, { operationId: draining.operationId, confirmation: `CONFIRMAR MANTENIMIENTO ${draining.operationId}` }))
  assert.equal(active.state, 'active')
  assert.equal((await db.collection('shipments').doc('atomic-first').get()).exists, true)
  assert.equal((await db.collection('financial_movements').doc('atomic-second').get()).exists, true)
  await assert.rejects(() => write.run(request(operatorUid)), { code: 'failed-precondition' })
})

test('only a current institutional administrator can activate maintenance; draining may be safely aborted', async () => {
  await assert.rejects(() => maintenance.beginOperationalMaintenance.run(request(operatorUid, { reason: 'Intento sin autorización suficiente', confirmation: 'ACTIVAR MANTENIMIENTO' })), { code: 'permission-denied' })
  await assert.rejects(() => maintenance.beginOperationalMaintenance.run(request(adminUid, { reason: 'Motivo suficientemente explicativo', confirmation: 'incorrecto' })), { code: 'invalid-argument' })
  const draining = await startDrain()
  const aborted = await maintenance.abortOperationalMaintenance.run(request(adminUid, { operationId: draining.operationId, confirmation: `ABORTAR MANTENIMIENTO ${draining.operationId}` }))
  assert.equal(aborted.state, 'aborted')
  assert.equal((await maintenance.getOperationalMaintenanceStatus.run(request(operatorUid))).state, 'aborted')
})
