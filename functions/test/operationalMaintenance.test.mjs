import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { assertOperationalWritersDrained, createOperationalMaintenanceFunctions, createOperationalWriteCallable, OPERATIONAL_MAINTENANCE_PATH, OPERATIONAL_WRITE_CALLABLE_NAMES, OPERATIONAL_WRITE_LEASES } from '../operationalMaintenance.js'

if (getApps().length === 0) initializeApp()
const db = getFirestore()
const adminUid = 'maintenance-admin'
const operatorUid = 'maintenance-operator'
const auth = uid => ({ uid, token: { auth_time: Math.floor(Date.now() / 1000) } })
const request = (uid, data = {}) => ({ auth: auth(uid), data })
const maintenance = createOperationalMaintenanceFunctions(db)
const productionMaintenance = createOperationalMaintenanceFunctions(db, { GCLOUD_PROJECT: 'expreso-punata-dev' })

test('el manifiesto de escritores cubre cada callable de mutación comercial identificado', async () => {
  const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
  const backupSource = await readFile(new URL('../recursiveFirestoreBackup.js', import.meta.url), 'utf8')
  const resetSource = await readFile(new URL('../fullOperationalReset.js', import.meta.url), 'utf8')
  const dispatchSource = await readFile(new URL('../../src/services/dispatchService.ts', import.meta.url), 'utf8')
  const storageRules = await readFile(new URL('../../storage.rules', import.meta.url), 'utf8')
  assert.equal(OPERATIONAL_WRITE_CALLABLE_NAMES.length, 50)
  for (const name of OPERATIONAL_WRITE_CALLABLE_NAMES) {
    assert.match(source, new RegExp(`export const ${name} = createOperationalWriteCallable\\(db, '${name}',`), `${name} debe tomar un lease antes de escribir`)
  }
  assert.match(backupSource, /assertOperationalWritersDrained\(db\)/, 'el respaldo integral debe bloquear todos los leases vivos')
  assert.match(resetSource, /assertOperationalWritersDrained\(db\)/, 'el restablecimiento integral debe bloquear todos los leases vivos')
  assert.doesNotMatch(dispatchSource, /uploadBytes\s*\(/, 'el cliente no debe subir evidencia directamente a Storage')
  assert.match(storageRules, /allow create: if false;/, 'Storage debe denegar uploads directos que no toman lease')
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
  const [liveLease] = (await db.collection(OPERATIONAL_WRITE_LEASES).where('functionName', '==', 'syntheticBusinessWrite').get()).docs
  await liveLease.ref.update({ leaseUntilMs: Date.now() - 1, heartbeatAtMs: Date.now() - 91_000 })
  const draining = await startDrain()
  assert.equal(draining.state, 'draining')
  assert.equal(draining.activeWriters, 1)
  assert.equal(draining.activeWriterDetails[0].heartbeatStale, true)
  assert.equal(draining.activeWriterDetails[0].recoverable, false)
  await assert.rejects(() => assertOperationalWritersDrained(db), { code: 'failed-precondition' })
  await assert.rejects(() => write.run(request(operatorUid)), { code: 'failed-precondition' })
  const earlyConfirm = await maintenance.confirmOperationalMaintenance.run(request(adminUid, { operationId: draining.operationId, confirmation: `CONFIRMAR MANTENIMIENTO ${draining.operationId}` }))
  assert.equal(earlyConfirm.state, 'draining')
  assert.equal(earlyConfirm.activeWriters, 1)
  finishWrite()
  assert.deepEqual(await running, { written: true })
  assert.equal((await liveLease.ref.get()).exists, false)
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

test('Production permite consultar el estado, pero no iniciar ni confirmar mantenimiento destructivo', async () => {
  const status = await productionMaintenance.getOperationalMaintenanceStatus.run(request(adminUid))
  assert.equal(status.environment, 'Production')
  assert.equal(status.maintenanceActivationAvailable, false)
  await assert.rejects(() => productionMaintenance.beginOperationalMaintenance.run(request(adminUid, {
    reason: 'Intento de inicio bloqueado por Production', confirmation: 'ACTIVAR MANTENIMIENTO',
  })), { code: 'failed-precondition' })
  assert.equal((await db.doc(OPERATIONAL_MAINTENANCE_PATH).get()).exists, false)
  await db.doc(OPERATIONAL_MAINTENANCE_PATH).set({ state: 'draining', operationId: 'legacy-prod-drain' })
  await assert.rejects(() => productionMaintenance.confirmOperationalMaintenance.run(request(adminUid, {
    operationId: 'legacy-prod-drain', confirmation: 'CONFIRMAR MANTENIMIENTO legacy-prod-drain',
  })), { code: 'failed-precondition' })
  assert.equal((await db.doc(OPERATIONAL_MAINTENANCE_PATH).get()).data().state, 'draining')
})

test('lease vencido solo se recupera tras el hard deadline y la recuperación queda auditada', async () => {
  const startedAtMs = Date.now() - 20 * 60_000
  const leaseRef = db.collection(OPERATIONAL_WRITE_LEASES).doc('expired-synthetic-lease')
  await leaseRef.set({ functionName: 'syntheticCrashedWriter', state: 'running', startedAtMs,
    startedAtIso: new Date(startedAtMs).toISOString(), heartbeatAtMs: startedAtMs,
    leaseUntilMs: startedAtMs + 90_000, hardDeadlineMs: Date.now() - 180_001, timeoutSeconds: 1 })
  const draining = await startDrain()
  assert.equal(draining.activeWriters, 1)
  assert.equal(draining.activeWriterDetails[0].recoverable, true)
  const recoveryRequest = { operationId: draining.operationId, leaseId: leaseRef.id,
    reason: 'Instancia excedió su límite máximo y el margen de recuperación.', confirmation: `RECUPERAR LEASE ${leaseRef.id}` }
  await assert.rejects(() => maintenance.recoverExpiredOperationalWriteLease.run(request(operatorUid, recoveryRequest)), { code: 'permission-denied' })
  const recovered = await maintenance.recoverExpiredOperationalWriteLease.run(request(adminUid, recoveryRequest))
  assert.equal(recovered.state, 'recovered')
  assert.equal((await leaseRef.get()).exists, false)
  const audit = await db.collection('audit_logs').where('action', '==', 'OPERATIONAL_WRITE_LEASE_RECOVERED').where('leaseId', '==', leaseRef.id).get()
  assert.equal(audit.size, 1)
  const active = await maintenance.confirmOperationalMaintenance.run(request(adminUid, {
    operationId: draining.operationId, confirmation: `CONFIRMAR MANTENIMIENTO ${draining.operationId}`,
  }))
  assert.equal(active.state, 'active')
})

test('lease legacy con TTL vencido sigue bloqueando hasta superar timeout máximo y margen', async () => {
  const startedAtMs = Date.now() - 13 * 60_000
  const leaseRef = db.collection(OPERATIONAL_WRITE_LEASES).doc('legacy-expired-synthetic-lease')
  await leaseRef.set({ functionName: 'legacyWriter', startedAtIso: new Date(startedAtMs).toISOString(),
    expiresAtMs: startedAtMs + 12 * 60_000 })
  const draining = await startDrain()
  assert.equal(draining.activeWriters, 1)
  assert.equal(draining.activeWriterDetails[0].legacy, true)
  assert.equal(draining.activeWriterDetails[0].recoverable, false)
  await assert.rejects(() => maintenance.recoverExpiredOperationalWriteLease.run(request(adminUid, {
    operationId: draining.operationId, leaseId: leaseRef.id,
    reason: 'Legacy lease TTL vencido, pero el límite de función no venció.',
    confirmation: `RECUPERAR LEASE ${leaseRef.id}`,
  })), { code: 'failed-precondition' })
  assert.equal((await leaseRef.get()).exists, true)
})
