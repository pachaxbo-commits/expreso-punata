import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { OPERATIONAL_MAINTENANCE_PATH, createOperationalMaintenanceFunctions, createOperationalWriteCallable } from '../operationalMaintenance.js'
import { createRecursiveFirestoreBackup, restoreRecursiveFirestoreBackup } from '../recursiveFirestoreBackup.js'
import { createFullOperationalResetFunctions } from '../fullOperationalReset.js'
import { CLEANUP_INVENTORY } from '../cleanupInventory.js'
import { getStorageBucketName } from '../storageConfig.js'
import { uploadShipmentStoragePhoto } from '../index.js'

if (getApps().length === 0) initializeApp()
const db = getFirestore()
const storageBucket = getStorage().bucket(getStorageBucketName())
const adminUid = 'full-reset-admin'
const operationId = 'full-reset-maintenance'
const auth = { uid: adminUid, token: { auth_time: Math.floor(Date.now() / 1000) } }
const request = data => ({ auth, data })
const maintenanceFunctions = createOperationalMaintenanceFunctions(db)
const resetFunctions = createFullOperationalResetFunctions(db)
const writer = createOperationalWriteCallable(db, 'newBusinessWrite', { cors: true }, async () => {
  await db.collection('shipments').doc('new-after-reset').set({ trackingCode: 'new-after-reset', status: 'created' })
  return { success: true }
})
const backupIds = []

async function clearRoots() {
  const roots = new Set([...CLEANUP_INVENTORY.map(item => item.collection), 'support_cleanup_backup_logs', 'support_cleanup_restores', 'union_sports_events', 'system_locks', 'full_reset_unknown_root'])
  for (const root of roots) {
    for (const doc of (await db.collection(root).get()).docs) await db.recursiveDelete(doc.ref)
  }
}

async function clearStorage() {
  const [files] = await storageBucket.getFiles()
  await Promise.all(files.map(file => file.delete().catch(() => {})))
}

beforeEach(async () => {
  await clearStorage()
  await clearRoots()
  await db.collection('users').doc(adminUid).set({ role: 'directiva_admin', isActive: true, fullName: 'Admin Institucional' })
})

after(async () => {
  await clearStorage()
  await clearRoots()
})

async function activateMaintenance() {
  const begun = await maintenanceFunctions.beginOperationalMaintenance.run(request({ reason: 'Preparación de datos de prueba para una operación nueva', confirmation: 'ACTIVAR MANTENIMIENTO' }))
  await maintenanceFunctions.confirmOperationalMaintenance.run(request({ operationId: begun.operationId, confirmation: `CONFIRMAR MANTENIMIENTO ${begun.operationId}` }))
  return begun.operationId
}

test('restablecimiento integral limpia dependencias operativas y sus subcolecciones, conserva configuración y restaura el conjunto completo', async () => {
  const shipmentPunata = db.collection('shipments').doc('shipment-punata')
  const shipmentCbba = db.collection('shipments').doc('shipment-cochabamba')
  await shipmentPunata.set({ trackingCode: shipmentPunata.id, originBranchId: 'punata', destinationBranchId: 'cochabamba', status: 'paid', paymentStatus: 'paid' })
  await shipmentCbba.set({ trackingCode: shipmentCbba.id, originBranchId: 'cochabamba', destinationBranchId: 'punata', status: 'pending', paymentStatus: 'pending' })
  await shipmentPunata.collection('status_logs').doc('created').set({ status: 'created' })
  await shipmentPunata.collection('audit_logs').doc('history').set({ action: 'issued', actorUid: 'operator' })
  await db.collection('manifests').doc('manifest-1').set({ manifestNumber: 'M-1', shipmentIds: [shipmentPunata.id], originBranchId: 'punata', status: 'closed' })
  await db.collection('financial_movements').doc('movement-1').set({ shipmentId: shipmentPunata.id, shiftId: 'closed-shift', branchId: 'punata', amountCents: 2500 })
  await db.collection('cash_shifts').doc('closed-shift').set({ branchId: 'punata', status: 'closed', expectedCashCents: 2500 })
  await db.collection('cash_shift_active_locks').doc('punata').set({ shiftId: 'closed-shift' })
  await db.collection('passenger_ticket_operations').doc('ticket-1').set({ branchId: 'cochabamba', paymentStatus: 'paid', totalAmountCents: 3500 })
  await db.collection('passenger_ticket_validations').doc('validation-1').set({ operationId: 'ticket-1', branchId: 'cochabamba' })
  await db.collection('union_members').doc('member-1').set({ branchId: 'punata', status: 'active' })
  await db.collection('union_dues').doc('due-1').set({ memberId: 'member-1', branchId: 'punata', balanceCents: 5000 })
  await db.collection('union_dues').doc('due-1').collection('payments').doc('payment-1').set({ amountCents: 1000 })
  await db.collection('union_loans').doc('loan-1').set({ memberId: 'member-1', branchId: 'punata', balanceCents: 8000 })
  await db.collection('union_loans').doc('loan-1').collection('installments').doc('installment-1').set({ balanceCents: 8000 })
  await db.collection('branch_consumables').doc('paper').set({ branchId: 'cochabamba', stock: 4 })
  await db.collection('branch_consumables').doc('paper').collection('movements').doc('stock-1').set({ quantity: -1 })
  await db.collection('driver_custody_accounts').doc('driver-1').set({ balanceCents: 1900 })
  await db.collection('driver_commission_accounts').doc('driver-1').set({ balanceCents: 700 })
  await db.collection('driver_directory').doc('driver-1').set({ uid: 'driver-user', fullName: 'Chofer oficial' })
  await db.collection('vehicles').doc('vehicle-1').set({ plate: '123ABC' })
  await db.collection('shelves').doc('punata-shelf').set({ branchId: 'punata' })
  await db.collection('counters').doc('shipments').set({ next: 151 })
  await db.collection('passenger_ticket_counters').doc('cochabamba').set({ next: 88 })
  await db.collection('users').doc('operator-secretary').set({ role: 'secretaria', isActive: true, primaryBranchId: 'punata' })
  await db.collection('branches').doc('punata').set({ address: 'Dirección oficial Punata' })
  await db.collection('branches').doc('cochabamba').set({ address: 'Dirección oficial Cochabamba' })
  await db.collection('printer_policies').doc('punata').set({ defaultPaperFormat: '80mm' })
  await db.collection('ticket_templates').doc('shipment_guide').set({ version: 4 })
  await db.collection('audit_logs').doc('historic-audit').set({ action: 'sensitive_admin_action', uid: 'operator-secretary' })

  const currentOperationId = await activateMaintenance()
  const backupId = `full-reset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  backupIds.push(backupId)
  const backup = await createRecursiveFirestoreBackup(db, { backupId, operatorUid: adminUid, maintenanceOperationId: currentOperationId })
  assert.equal(backup.verified, true)
  const preview = await resetFunctions.simulateSupportFullReset.run(request({}))
  assert.equal(preview.ready, true)
  assert.ok(preview.totalDocuments >= 17)
  assert.equal(preview.collectionCounts['union_dues/{documentId}/payments'], undefined)
  assert.equal(preview.collectionCounts['union_dues/due-1/payments'], 1)
  assert.ok(preview.preservedRoots.includes('counters'))

  const executeData = { planId: preview.planId, backupId, operationId: currentOperationId, reason: 'Se prepara el emulador para una nueva jornada oficial con respaldo verificado y dependencias completas.', confirmation: `RESTABLECER COMPLETO ${preview.planId} ${backupId}` }
  const completed = await resetFunctions.executeSupportFullReset.run(request(executeData))
  assert.equal(completed.state, 'verified')
  assert.equal(completed.total, preview.totalDocuments)
  assert.equal((await db.collection('shipments').get()).size, 0)
  assert.equal((await db.collection('financial_movements').get()).size, 0)
  assert.equal((await db.collection('cash_shifts').get()).size, 0)
  assert.equal((await db.collection('cash_shift_active_locks').get()).size, 0)
  assert.equal((await db.collection('union_dues').doc('due-1').collection('payments').get()).size, 0)
  assert.equal((await db.collection('branch_consumables').doc('paper').collection('movements').get()).size, 0)
  assert.equal((await shipmentPunata.collection('audit_logs').doc('history').get()).exists, true)
  assert.equal((await db.collection('users').doc('operator-secretary').get()).exists, true)
  assert.equal((await db.collection('branches').doc('punata').get()).data().address, 'Dirección oficial Punata')
  assert.equal((await db.collection('branches').doc('cochabamba').get()).data().address, 'Dirección oficial Cochabamba')
  assert.equal((await db.collection('printer_policies').doc('punata').get()).exists, true)
  assert.equal((await db.collection('ticket_templates').doc('shipment_guide').get()).exists, true)
  assert.equal((await db.collection('audit_logs').doc('historic-audit').get()).exists, true)
  assert.equal((await db.collection('counters').doc('shipments').get()).data().next, 151)
  assert.equal((await db.collection('passenger_ticket_counters').doc('cochabamba').get()).data().next, 88)
  await assert.rejects(() => writer.run({ auth, data: {} }), { code: 'failed-precondition' })

  const restored = await restoreRecursiveFirestoreBackup(db, { backupId, operatorUid: adminUid, maintenanceOperationId: currentOperationId })
  assert.equal(restored.state, 'verified')
  assert.equal((await shipmentPunata.get()).exists, true)
  await assert.rejects(() => resetFunctions.finishOperationalMaintenance.run(request({ operationId: currentOperationId, backupId: 'unrelated-backup', confirmation: `FINALIZAR MANTENIMIENTO ${currentOperationId}` })), { code: 'failed-precondition' })
  const reopened = await resetFunctions.finishOperationalMaintenance.run(request({ operationId: currentOperationId, backupId, confirmation: `FINALIZAR MANTENIMIENTO ${currentOperationId}` }))
  assert.equal(reopened.state, 'restored')
  await writer.run({ auth, data: {} })
  assert.equal((await db.collection('shipments').doc('new-after-reset').get()).exists, true)
})

test('restablecimiento bloquea colecciones raíz y subcolecciones no clasificadas antes de cambiar datos', async () => {
  await db.collection('shipments').doc('shipment-unknown-child').set({ trackingCode: 'shipment-unknown-child' })
  await db.collection('shipments').doc('shipment-unknown-child').collection('unclassified_notes').doc('note-1').set({ private: true })
  await db.collection('full_reset_unknown_root').doc('unclassified-doc').set({ value: 1 })
  const preview = await resetFunctions.simulateSupportFullReset.run(request({}))
  assert.equal(preview.ready, false)
  assert.ok(preview.unknownRoots.some(item => item.collection === 'full_reset_unknown_root'))
  assert.ok(preview.conflicts.some(item => item.path.includes('unclassified_notes')))
  assert.equal((await db.collection('shipments').doc('shipment-unknown-child').get()).exists, true)
})

test('restablecimiento bloquea evidencia en Firebase Storage porque el respaldo no incluye archivos binarios', async () => {
  const object = storageBucket.file(`operational-evidence/${Date.now()}-signature.txt`)
  await object.save('synthetic test evidence')
  const preview = await resetFunctions.simulateSupportFullReset.run(request({}))
  assert.equal(preview.ready, false)
  assert.equal(preview.storageObjectCount, 1)
  assert.ok(preview.conflicts.some(conflict => conflict.path.startsWith('firebase-storage://') && /archiv/.test(conflict.reason)))
  assert.equal((await object.exists())[0], true)
})

test('carga de evidencia usa lease operativo y se bloquea al iniciar mantenimiento', async () => {
  const shipmentId = 'lease-protected-shipment'
  await db.collection('shipments').doc(shipmentId).set({ originBranchId: 'punata', destinationBranchId: 'cochabamba', status: 'received' })
  await db.collection('system_config').doc('expreso_punata').set({ storagePhotosEnabled: true })
  const base64 = Buffer.from('synthetic image evidence').toString('base64')
  const uploaded = await uploadShipmentStoragePhoto.run(request({ shipmentId, contentType: 'image/png', base64, originalFileName: 'evidencia.png' }))
  assert.equal(uploaded.sizeBytes, Buffer.from(base64, 'base64').length)
  assert.match(uploaded.storagePath, new RegExp(`^shipments/${shipmentId}/storage/`))
  assert.equal((await storageBucket.file(uploaded.storagePath).exists())[0], true)

  const maintenanceId = await activateMaintenance()
  await assert.rejects(() => uploadShipmentStoragePhoto.run(request({ shipmentId, contentType: 'image/png', base64, originalFileName: 'otra.png' })), { code: 'failed-precondition' })
  assert.equal((await db.collection('operational_write_leases').get()).size, 0)
  assert.equal((await db.doc(OPERATIONAL_MAINTENANCE_PATH).get()).data().operationId, maintenanceId)
})

test('restablecimiento reanuda el mismo plan tras un lote parcial sin repetir borrados', async () => {
  const batch = db.batch()
  for (let index = 0; index < 151; index++) batch.set(db.collection('shipments').doc(`resume-${String(index).padStart(3, '0')}`), { trackingCode: `resume-${index}`, status: 'created' })
  await batch.commit()
  const currentOperationId = await activateMaintenance()
  const backupId = `resume-reset-${Date.now()}`
  backupIds.push(backupId)
  await createRecursiveFirestoreBackup(db, { backupId, operatorUid: adminUid, maintenanceOperationId: currentOperationId })
  const preview = await resetFunctions.simulateSupportFullReset.run(request({}))
  assert.equal(preview.ready, true)
  const executeData = { planId: preview.planId, backupId, operationId: currentOperationId, reason: 'Prueba de reanudación idempotente después de una interrupción sintética del emulador.', confirmation: `RESTABLECER COMPLETO ${preview.planId} ${backupId}` }
  const originalRunTransaction = db.runTransaction
  let transactionCount = 0
  db.runTransaction = async function (callback, options) {
    transactionCount += 1
    if (transactionCount === 3) throw new Error('interrupción sintética después del primer lote')
    return originalRunTransaction.call(this, callback, options)
  }
  try {
    await assert.rejects(() => resetFunctions.executeSupportFullReset.run(request(executeData)), /interrupción sintética/)
  } finally {
    db.runTransaction = originalRunTransaction
  }
  assert.equal((await db.collection('shipments').doc('resume-000').get()).exists, false)
  assert.equal((await db.collection('shipments').doc('resume-150').get()).exists, true)
  const resumed = await resetFunctions.executeSupportFullReset.run(request(executeData))
  assert.equal(resumed.state, 'verified')
  assert.equal((await db.collection('shipments').get()).size, 0)
  assert.equal((await db.doc(OPERATIONAL_MAINTENANCE_PATH).get()).data().state, 'restore_required')
  await restoreRecursiveFirestoreBackup(db, { backupId, operatorUid: adminUid, maintenanceOperationId: currentOperationId })
})

test('el rol secretaría no puede simular ni ejecutar restablecimientos integrales', async () => {
  await db.collection('users').doc('secretary-reset').set({ role: 'secretaria', isActive: true, primaryBranchId: 'punata' })
  await assert.rejects(() => resetFunctions.simulateSupportFullReset.run({ auth: { uid: 'secretary-reset', token: auth.token }, data: {} }), { code: 'permission-denied' })
})
