import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { createRecursiveFirestoreBackup, firestoreValueHash, readBackupRecords, restoreRecursiveFirestoreBackup, verifyBackupRecords } from '../recursiveFirestoreBackup.js'
import { createRecursiveFirestoreBackupFunctions } from '../recursiveFirestoreBackup.js'

if (getApps().length === 0) initializeApp()
const db = getFirestore()
const root = 'recursive_backup_fixture'
const backupIds = []
const operationId = 'recursive-backup-maintenance'

async function deleteTree(collectionRef) {
  const docs = await collectionRef.get()
  for (const doc of docs.docs) {
    for (const child of await doc.ref.listCollections()) await deleteTree(child)
    await doc.ref.delete()
  }
}

async function cleanBackup(id) {
  await deleteTree(db.collection('support_cleanup_backups').doc(id).collection('records'))
  await deleteTree(db.collection('support_cleanup_backup_logs').doc(id).collection('events'))
  await db.collection('support_cleanup_backups').doc(id).delete().catch(() => {})
  await db.collection('support_cleanup_backup_logs').doc(id).delete().catch(() => {})
  await db.collection('support_cleanup_restores').doc(`full_${id}`).delete().catch(() => {})
}

after(async () => {
  await deleteTree(db.collection(root))
  for (const id of backupIds) await cleanBackup(id)
  await db.doc('system_locks/operational_maintenance').delete().catch(() => {})
})

test('respaldo recursivo incluye todos los niveles y metadatos tipados, y restaura sin sobrescribir', async () => {
  const backupId = `recursive-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  backupIds.push(backupId)
  await db.doc('system_locks/operational_maintenance').set({ state: 'active', operationId })
  const rootDoc = db.collection(root).doc('agency-punata')
  const rootData = { agencyId: 'punata', balanceCents: 8450, nested: { status: 'open' } }
  await rootDoc.set(rootData)
  await rootDoc.collection('movements').doc('movement-1').set({ amountCents: -150, reference: rootDoc, operationId })
  await rootDoc.collection('movements').doc('movement-1').collection('approvals').doc('approval-1').set({ approved: true, approvedAt: new Date('2025-02-01T10:00:00Z') })

  const manifest = await createRecursiveFirestoreBackup(db, { backupId, operatorUid: 'admin-test', maintenanceOperationId: operationId, rootCollections: [root] })
  assert.equal(manifest.state, 'verified')
  assert.equal(manifest.documentCount, 3)
  assert.deepEqual(manifest.collectionCounts, { [root]: 1, [`${root}/agency-punata/movements`]: 1, [`${root}/agency-punata/movements/movement-1/approvals`]: 1 })
  const backup = await readBackupRecords(db, backupId)
  assert.equal(verifyBackupRecords(backup).verified, true)
  assert.equal(backup.find(item => item.path.endsWith('movement-1')).data.reference.path, rootDoc.path)
  assert.equal(backup.find(item => item.path.endsWith('approval-1')).data.approvedAt.toDate().toISOString(), '2025-02-01T10:00:00.000Z')

  await deleteTree(db.collection(root))
  const result = await restoreRecursiveFirestoreBackup(db, { backupId, operatorUid: 'admin-test', maintenanceOperationId: operationId })
  assert.equal(result.state, 'verified')
  assert.equal(result.restoredDocuments, 3)
  assert.equal(firestoreValueHash((await rootDoc.get()).data()), firestoreValueHash(rootData))
  assert.equal((await rootDoc.collection('movements').doc('movement-1').get()).data().amountCents, -150)
  assert.equal((await rootDoc.collection('movements').doc('movement-1').collection('approvals').doc('approval-1').get()).data().approved, true)
})

test('restauración integral se bloquea si un documento tiene datos distintos al respaldo', async () => {
  const backupId = `collision-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  backupIds.push(backupId)
  await db.doc('system_locks/operational_maintenance').set({ state: 'active', operationId })
  const fixture = db.collection(root).doc('collision')
  await fixture.set({ amountCents: 200 })
  await createRecursiveFirestoreBackup(db, { backupId, operatorUid: 'admin-test', maintenanceOperationId: operationId, rootCollections: [root] })
  await fixture.update({ amountCents: 900 })
  await assert.rejects(() => restoreRecursiveFirestoreBackup(db, { backupId, operatorUid: 'admin-test', maintenanceOperationId: operationId }), { code: 'already-exists' })
  assert.equal((await fixture.get()).data().amountCents, 900)
})

test('respaldo o restauración exige mantenimiento activo y manifiesto íntegro', async () => {
  const backupId = `invalid-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  backupIds.push(backupId)
  await db.doc('system_locks/operational_maintenance').set({ state: 'inactive', operationId })
  await assert.rejects(() => createRecursiveFirestoreBackup(db, { backupId, operatorUid: 'admin-test', maintenanceOperationId: operationId, rootCollections: [root] }), { code: 'failed-precondition' })
  const corrupted = [{ path: `${root}/doc`, data: { amountCents: 1 }, contentHash: 'wrong', recordHash: 'wrong' }]
  assert.equal(verifyBackupRecords(corrupted).verified, false)
})

test('Production no crea respaldo interno si falta el bucket externo endurecido', async () => {
  const uid = `production-backup-admin-${Date.now()}`
  await db.collection('users').doc(uid).set({ role: 'directiva_admin', isActive: true })
  const production = createRecursiveFirestoreBackupFunctions(db, null, { FUNCTIONS_EMULATOR: 'false', GCLOUD_PROJECT: 'expreso-punata-production' })
  const auth = { uid, token: { auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_second_factor: 'phone' } } }
  await assert.rejects(() => production.createSupportFullBackup.run({ auth, data: { operationId, confirmation: `RESPALDAR ${operationId}` } }), { code: 'failed-precondition' })
  assert.equal((await db.collection('support_cleanup_backups').where('operatorUid', '==', uid).get()).size, 0)
  await db.collection('users').doc(uid).delete()
})
