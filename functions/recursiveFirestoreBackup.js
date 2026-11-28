import crypto from 'node:crypto'
import { once } from 'node:events'
import readline from 'node:readline'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { Timestamp, GeoPoint, DocumentReference } from 'firebase-admin/firestore'
import { OPERATIONAL_MAINTENANCE_PATH, OPERATIONAL_WRITE_LEASES } from './operationalMaintenance.js'

const BACKUPS = 'support_cleanup_backups'
const BACKUP_LOGS = 'support_cleanup_backup_logs'
const MAX_DOCUMENTS = 50_000
const BATCH_SIZE = 150
const SKIP_ROOTS = new Set([BACKUPS, BACKUP_LOGS, 'support_cleanup_restores', 'system_locks', 'operational_write_leases', 'support_cleanup_plans', 'support_cleanup_operations'])

function canonical(value) {
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Timestamp || typeof value.toDate === 'function') return { __timestamp: value.toDate().toISOString() }
  if (value instanceof GeoPoint) return { __geopoint: [value.latitude, value.longitude] }
  if (value instanceof DocumentReference || (typeof value.path === 'string' && typeof value.get === 'function' && typeof value.collection === 'function')) return { __reference: value.path }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { __bytes: Buffer.from(value).toString('base64') }
  if (value instanceof Date) return { __date: value.toISOString() }
  if (Array.isArray(value)) return value.map(canonical)
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
}

export function firestoreValueHash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}

function backupRecordId(path) { return crypto.createHash('sha256').update(path).digest('hex') }
function digestRecords(records) {
  return crypto.createHash('sha256').update(records.map(record => `${record.path}:${record.contentHash}`).sort().join('\n')).digest('hex')
}

function encodeExternal(value) {
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Timestamp || typeof value.toDate === 'function') return { __firestoreType: 'timestamp', value: value.toDate().toISOString() }
  if (value instanceof GeoPoint) return { __firestoreType: 'geopoint', latitude: value.latitude, longitude: value.longitude }
  if (value instanceof DocumentReference || (typeof value.path === 'string' && typeof value.get === 'function' && typeof value.collection === 'function')) return { __firestoreType: 'reference', path: value.path }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { __firestoreType: 'bytes', value: Buffer.from(value).toString('base64') }
  if (value instanceof Date) return { __firestoreType: 'date', value: value.toISOString() }
  if (Array.isArray(value)) return value.map(encodeExternal)
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, encodeExternal(child)]))
}

function decodeExternal(value, db) {
  if (value === null || typeof value !== 'object') return value
  if (value.__firestoreType === 'timestamp') return Timestamp.fromDate(new Date(value.value))
  if (value.__firestoreType === 'geopoint') return new GeoPoint(value.latitude, value.longitude)
  if (value.__firestoreType === 'reference') return db.doc(value.path)
  if (value.__firestoreType === 'bytes') return Buffer.from(value.value, 'base64')
  if (value.__firestoreType === 'date') return new Date(value.value)
  if (Array.isArray(value)) return value.map(child => decodeExternal(child, db))
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, decodeExternal(child, db)]))
}

async function streamWrite(stream, value) {
  if (!stream.write(value)) await once(stream, 'drain')
}

async function writeAndVerifyExternalArtifact(bucketName, backupId, records, db) {
  const { Storage } = await import('@google-cloud/storage')
  const bucket = new Storage().bucket(bucketName)
  const [bucketMetadata] = await bucket.getMetadata()
  const secureBucket = bucketMetadata.iamConfiguration?.uniformBucketLevelAccess?.enabled === true
    && bucketMetadata.iamConfiguration?.publicAccessPrevention === 'enforced'
    && bucketMetadata.retentionPolicy?.isLocked === true
    && Number(bucketMetadata.retentionPolicy?.retentionPeriod) >= 30 * 24 * 60 * 60
  if (!secureBucket) throw new HttpsError('failed-precondition', 'El bucket de respaldo debe tener acceso uniforme, prevención de acceso público y una política de retención bloqueada de al menos 30 días.')
  const object = `expreso-punata/support-cleanup/${backupId}.ndjson`
  const file = bucket.file(object, { resumable: true })
  const upload = file.createWriteStream({ metadata: { contentType: 'application/x-ndjson', metadata: { backupId, format: 'firestore-recursive-snapshot-v1' } } })
  const uploadError = once(upload, 'error')
  const uploadFinished = once(upload, 'finish')
  const artifactHash = crypto.createHash('sha256')
  for (const record of records) {
    const line = `${JSON.stringify(encodeExternal(record))}\n`
    artifactHash.update(line)
    await streamWrite(upload, line)
  }
  upload.end()
  await Promise.race([uploadFinished, uploadError])
  const [metadata] = await file.getMetadata()
  const stored = bucket.file(object, { generation: metadata.generation })
  const downloaded = stored.createReadStream()
  const lines = readline.createInterface({ input: downloaded, crlfDelay: Infinity })
  const downloadedHash = crypto.createHash('sha256')
  const verifiedRecords = []
  for await (const line of lines) {
    const serialized = `${line}\n`
    downloadedHash.update(serialized)
    verifiedRecords.push(JSON.parse(line))
  }
  const expectedSha = artifactHash.digest('hex')
  if (verifiedRecords.length !== records.length || downloadedHash.digest('hex') !== expectedSha) throw new HttpsError('data-loss', 'El objeto externo del respaldo no superó la verificación de lectura posterior.')
  for (let index = 0; index < records.length; index++) {
    const restored = { ...verifiedRecords[index], data: decodeExternal(verifiedRecords[index].data, db) }
    if (restored.path !== records[index].path || restored.contentHash !== firestoreValueHash(restored.data)) throw new HttpsError('data-loss', `El documento externo ${restored.path || index} no coincide con su huella.`)
  }
  return { bucket: bucketName, object, generation: String(metadata.generation), sizeBytes: Number(metadata.size), sha256: expectedSha, verifiedAtIso: new Date().toISOString(), documentCount: records.length }
}

async function readExternalArtifact(artifact, db) {
  const { Storage } = await import('@google-cloud/storage')
  const bucket = new Storage().bucket(artifact.bucket)
  const file = bucket.file(artifact.object, { generation: artifact.generation })
  const lines = readline.createInterface({ input: file.createReadStream(), crlfDelay: Infinity })
  const records = []
  const hash = crypto.createHash('sha256')
  for await (const line of lines) {
    hash.update(`${line}\n`)
    const encoded = JSON.parse(line)
    const record = { ...encoded, data: decodeExternal(encoded.data, db) }
    if (record.contentHash !== firestoreValueHash(record.data)) throw new HttpsError('data-loss', `El documento ${record.path || '(sin ruta)'} del respaldo externo no es íntegro.`)
    records.push(record)
    if (records.length > MAX_DOCUMENTS) throw new HttpsError('resource-exhausted', 'El respaldo externo excede el límite admitido.')
  }
  if (records.length !== artifact.documentCount || hash.digest('hex') !== artifact.sha256) throw new HttpsError('data-loss', 'El objeto externo no coincide con el manifiesto verificado.')
  return records
}

async function persistRecords(db, backupId, records) {
  const collection = db.collection(BACKUPS).doc(backupId).collection('records')
  for (let offset = 0; offset < records.length; offset += BATCH_SIZE) {
    const batch = db.batch()
    for (const record of records.slice(offset, offset + BATCH_SIZE)) {
      const ref = collection.doc(backupRecordId(record.path))
      batch.create(ref, { ...record, recordHash: firestoreValueHash(record) })
    }
    await batch.commit()
  }
}

async function listCollectionDocuments(collectionRef, visit) {
  let cursor = null
  while (true) {
    let query = collectionRef.orderBy('__name__').limit(500)
    if (cursor) query = query.startAfter(cursor)
    const page = await query.get()
    if (page.empty) return
    for (const doc of page.docs) await visit(doc)
    cursor = page.docs.at(-1)
    if (page.size < 500) return
  }
}

async function collectDocumentTree(doc, context) {
  if (context.records.length >= MAX_DOCUMENTS) throw new HttpsError('resource-exhausted', `El respaldo supera el límite de ${MAX_DOCUMENTS} documentos. No se emitió un respaldo parcial como completo.`)
  const data = doc.data()
  const record = { path: doc.ref.path, collection: doc.ref.parent.path, id: doc.id, data, contentHash: firestoreValueHash(data) }
  context.records.push(record)
  const collectionKey = doc.ref.parent.path
  context.collectionCounts[collectionKey] = (context.collectionCounts[collectionKey] || 0) + 1
  if (context.records.length % BATCH_SIZE === 0) {
    await persistRecords(context.db, context.backupId, context.records.splice(0))
  }
  const children = await doc.ref.listCollections()
  for (const childCollection of children) {
    await listCollectionDocuments(childCollection, child => collectDocumentTree(child, context))
  }
}

async function assertMaintenanceDrained(db, operationId, allowRecovery = false) {
  const [maintenance, leases] = await Promise.all([
    db.doc(OPERATIONAL_MAINTENANCE_PATH).get(),
    db.collection(OPERATIONAL_WRITE_LEASES).where('expiresAtMs', '>', Date.now()).limit(1).get(),
  ])
  const state = maintenance.data()
  const validState = state?.state === 'active' || allowRecovery && state?.state === 'restore_required' && state?.resetStarted === true
  if (!maintenance.exists || !validState || (operationId && state.operationId !== operationId)) {
    throw new HttpsError('failed-precondition', 'El respaldo integral requiere mantenimiento global activo y confirmado.')
  }
  if (!leases.empty) throw new HttpsError('failed-precondition', 'Hay operaciones comerciales en curso; espere a que el drenaje termine antes de respaldar.')
}

async function appendBackupEvent(db, backupId, event) {
  const ref = db.collection(BACKUP_LOGS).doc(backupId).collection('events').doc()
  await ref.create({ ...event, createdAtIso: new Date().toISOString() })
}

export async function createRecursiveFirestoreBackup(db, { backupId = crypto.randomUUID(), operatorUid, maintenanceOperationId, rootCollections, externalBucket } = {}) {
  if (!operatorUid) throw new HttpsError('invalid-argument', 'Falta identificar al responsable del respaldo.')
  await assertMaintenanceDrained(db, maintenanceOperationId)
  const backupRef = db.collection(BACKUPS).doc(backupId)
  const now = new Date().toISOString()
  const manifest = { backupId, provider: externalBucket ? 'firestore-recursive-snapshot-with-gcs-v1' : 'firestore-recursive-logical-snapshot-v1', state: 'building', operatorUid,
    maintenanceOperationId, startedAtIso: now, completedAtIso: null, documentCount: 0, collectionCounts: {}, digest: null,
    maxDocuments: MAX_DOCUMENTS, skippedRoots: [...SKIP_ROOTS], verified: false }
  await backupRef.create(manifest)
  await appendBackupEvent(db, backupId, { action: 'BACKUP_STARTED', operatorUid, maintenanceOperationId, skippedRoots: [...SKIP_ROOTS] })
  const context = { db, backupId, records: [], collectionCounts: {} }
  try {
    const roots = rootCollections || (await db.listCollections()).map(collection => collection.id).filter(id => !SKIP_ROOTS.has(id)).sort()
    for (const root of roots) {
      if (SKIP_ROOTS.has(root) || root.includes('/')) throw new HttpsError('invalid-argument', `Colección raíz no permitida en el inventario: ${root}`)
      await listCollectionDocuments(db.collection(root), doc => collectDocumentTree(doc, context))
    }
    if (context.records.length) await persistRecords(db, backupId, context.records.splice(0))
    const records = await readBackupRecords(db, backupId)
    const verification = verifyBackupRecords(records)
    const rootInventory = [...new Set(roots)].sort()
    if (!verification.verified) throw new HttpsError('data-loss', verification.reason)
    const externalArtifact = externalBucket ? await writeAndVerifyExternalArtifact(externalBucket, backupId, records, db) : null
    const completedAtIso = new Date().toISOString()
    await backupRef.update({ state: 'verified', verified: true, completedAtIso, documentCount: records.length,
      collectionCounts: context.collectionCounts, rootCollections: rootInventory, digest: verification.digest, externalArtifact })
    await appendBackupEvent(db, backupId, { action: 'BACKUP_VERIFIED', operatorUid, maintenanceOperationId,
      documentCount: records.length, collectionCounts: context.collectionCounts, rootCollections: rootInventory, digest: verification.digest })
    return { ...manifest, state: 'verified', verified: true, completedAtIso, documentCount: records.length,
      collectionCounts: context.collectionCounts, rootCollections: rootInventory, digest: verification.digest, externalArtifact }
  } catch (error) {
    const failedAtIso = new Date().toISOString()
    await backupRef.update({ state: 'incomplete', verified: false, failedAtIso, error: String(error?.message || error).slice(0, 500) }).catch(() => {})
    await appendBackupEvent(db, backupId, { action: 'BACKUP_INCOMPLETE', operatorUid, maintenanceOperationId, error: String(error?.message || error).slice(0, 500) }).catch(() => {})
    throw error
  }
}

export async function readBackupRecords(db, backupId) {
  const snapshot = await db.collection(BACKUPS).doc(backupId).collection('records').orderBy('path').get()
  return snapshot.docs.map(doc => doc.data())
}

export function verifyBackupRecords(records) {
  const paths = new Set()
  for (const record of records) {
    const { recordHash, ...payload } = record
    if (!record.path || paths.has(record.path) || record.contentHash !== firestoreValueHash(record.data)
      || recordHash !== firestoreValueHash(payload)) return { verified: false, reason: `El registro ${record.path || '(sin ruta)'} está duplicado o no supera la verificación.` }
    paths.add(record.path)
  }
  return { verified: true, digest: digestRecords(records) }
}

export async function restoreRecursiveFirestoreBackup(db, { backupId, operatorUid, maintenanceOperationId, onProgress = async () => {} } = {}) {
  await assertMaintenanceDrained(db, maintenanceOperationId, true)
  const backupRef = db.collection(BACKUPS).doc(backupId)
  const manifestSnapshot = await backupRef.get()
  const manifest = manifestSnapshot.data()
  if (!manifestSnapshot.exists || manifest?.state !== 'verified' || manifest.verified !== true) throw new HttpsError('failed-precondition', 'El respaldo no está completo y verificado; no se restauró ningún documento.')
  let records = await readBackupRecords(db, backupId)
  let verification = verifyBackupRecords(records)
  if ((!verification.verified || records.length !== manifest.documentCount || verification.digest !== manifest.digest) && manifest.externalArtifact) {
    records = await readExternalArtifact(manifest.externalArtifact, db)
    verification = verifyBackupRecords(records)
  }
  if (!verification.verified || records.length !== manifest.documentCount || verification.digest !== manifest.digest) throw new HttpsError('data-loss', verification.reason || 'El inventario del respaldo no coincide con su manifiesto.')
  const restoreRef = db.collection('support_cleanup_restores').doc(`full_${backupId}`)
  const prior = await restoreRef.get()
  let nextIndex = prior.exists ? Number(prior.data()?.nextIndex) || 0 : 0
  if (prior.exists && !['running', 'recoverable'].includes(prior.data()?.state)) throw new HttpsError('failed-precondition', 'La restauración está completa o requiere revisión manual; no se reintentó.')
  if (!prior.exists) await restoreRef.create({ backupId, operatorUid, maintenanceOperationId, state: 'running', expected: records.length, processed: 0, nextIndex: 0, digest: verification.digest, createdAtIso: new Date().toISOString() })
  else if (prior.data()?.operatorUid !== operatorUid || prior.data()?.digest !== verification.digest) throw new HttpsError('permission-denied', 'El registro de restauración pertenece a otra operación.')

  // Preflight all paths before writing. Existing values must already equal the snapshot;
  // different values are never overwritten, even if they appeared after backup creation.
  const collisions = []
  for (let offset = 0; offset < records.length; offset += BATCH_SIZE) {
    const page = records.slice(offset, offset + BATCH_SIZE)
    const docs = await Promise.all(page.map(record => db.doc(record.path).get()))
    docs.forEach((doc, index) => {
      const record = page[index]
      if (doc.exists && firestoreValueHash(doc.data()) !== record.contentHash) collisions.push(record.path)
    })
  }
  if (collisions.length) {
    await restoreRef.set({ state: 'blocked_collision', collisions: collisions.slice(0, 100), collisionCount: collisions.length, updatedAtIso: new Date().toISOString() }, { merge: true })
    await appendBackupEvent(db, backupId, { action: 'RESTORE_BLOCKED_COLLISION', operatorUid, maintenanceOperationId, collisionCount: collisions.length, paths: collisions.slice(0, 100) })
    throw new HttpsError('already-exists', `Restauración detenida: ${collisions.length} ruta(s) contienen datos nuevos o distintos; no se sobrescribieron.`)
  }
  const ordered = [...records].sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path))
  try {
    for (let offset = nextIndex; offset < ordered.length; offset += BATCH_SIZE) {
      const chunk = ordered.slice(offset, offset + BATCH_SIZE)
      await db.runTransaction(async tx => {
        const current = await Promise.all(chunk.map(record => tx.get(db.doc(record.path))))
        current.forEach((doc, index) => {
          if (doc.exists && firestoreValueHash(doc.data()) !== chunk[index].contentHash) throw new HttpsError('already-exists', `El documento ${chunk[index].path} cambió durante la restauración; no se sobrescribió.`)
        })
        for (let index = 0; index < chunk.length; index++) if (!current[index].exists) tx.create(db.doc(chunk[index].path), chunk[index].data)
        const newIndex = offset + chunk.length
        tx.set(restoreRef, { state: newIndex === ordered.length ? 'verifying' : 'running', processed: newIndex, nextIndex: newIndex, updatedAtIso: new Date().toISOString() }, { merge: true })
      })
      nextIndex = offset + chunk.length
      await onProgress({ processed: nextIndex, total: ordered.length })
    }
    const postflight = []
    for (let offset = 0; offset < ordered.length; offset += BATCH_SIZE) {
      const chunk = ordered.slice(offset, offset + BATCH_SIZE)
      const docs = await Promise.all(chunk.map(record => db.doc(record.path).get()))
      docs.forEach((doc, index) => { if (!doc.exists || firestoreValueHash(doc.data()) !== chunk[index].contentHash) postflight.push(chunk[index].path) })
    }
    if (postflight.length) throw new HttpsError('data-loss', `La comprobación posterior encontró ${postflight.length} documento(s) faltantes o distintos.`)
    const completedAtIso = new Date().toISOString()
    const result = { backupId, state: 'verified', restoredDocuments: ordered.length, digest: verification.digest, completedAtIso }
    await restoreRef.set({ state: 'verified', result, updatedAtIso: completedAtIso }, { merge: true })
    await appendBackupEvent(db, backupId, { action: 'RESTORE_VERIFIED', operatorUid, maintenanceOperationId, restoredDocuments: ordered.length, digest: verification.digest })
    return result
  } catch (error) {
    await restoreRef.set({ state: 'recoverable', error: String(error?.message || error).slice(0, 500), updatedAtIso: new Date().toISOString() }, { merge: true }).catch(() => {})
    await appendBackupEvent(db, backupId, { action: 'RESTORE_INCOMPLETE', operatorUid, maintenanceOperationId, processed: nextIndex, error: String(error?.message || error).slice(0, 500) }).catch(() => {})
    throw error
  }
}

export function createRecursiveFirestoreBackupFunctions(db, authAdmin, runtimeEnv = process.env) {
  const isEmulator = runtimeEnv.FUNCTIONS_EMULATOR === 'true' && runtimeEnv.FIRESTORE_EMULATOR_HOST && (runtimeEnv.GCLOUD_PROJECT || '').startsWith('demo-')
  const authenticate = async (request, recent = false) => {
    if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión para administrar respaldos.')
    const profile = (await db.collection('users').doc(request.auth.uid).get()).data()
    const isInstitutionalAdmin = profile?.role === 'directiva_admin' || profile?.role === 'afiliado_admin'
      && ['punata', 'cochabamba'].every(branch => profile.allowedBranchIds?.includes(branch))
      && ['punata', 'cochabamba'].includes(profile.primaryBranchId)
    const support = profile?.role === 'soporte_pachax'
    if (profile?.isActive !== true || (!isInstitutionalAdmin && !support)) throw new HttpsError('permission-denied', 'Se requiere una cuenta institucional o de soporte activa.')
    if (recent) {
      const authTime = request.auth.token?.auth_time
      const now = Date.now() / 1000
      if (!Number.isFinite(authTime) || now - authTime > 300 || authTime > now + 30) throw new HttpsError('failed-precondition', 'Vuelva a autenticarse para administrar el respaldo.')
      if (!isEmulator && !request.auth.token?.firebase?.sign_in_second_factor) throw new HttpsError('permission-denied', 'La operación requiere autenticación multifactor.')
    }
    return profile
  }
  const createSupportFullBackup = onCall({ cors: true, timeoutSeconds: 540, memory: '1GiB' }, async request => {
    await authenticate(request, true)
    if (!isEmulator && !runtimeEnv.SUPPORT_BACKUP_BUCKET) throw new HttpsError('failed-precondition', 'El respaldo de producción está bloqueado: falta configurar SUPPORT_BACKUP_BUCKET como almacenamiento externo recuperable.')
    const { operationId, confirmation } = request.data || {}
    if (typeof operationId !== 'string' || confirmation !== `RESPALDAR ${operationId}`) throw new HttpsError('invalid-argument', 'Confirme el ID de mantenimiento para iniciar el respaldo completo.')
    const result = await createRecursiveFirestoreBackup(db, { operatorUid: request.auth.uid, maintenanceOperationId: operationId,
      externalBucket: isEmulator ? undefined : runtimeEnv.SUPPORT_BACKUP_BUCKET })
    return result
  })
  const restoreSupportFullBackup = onCall({ cors: true, timeoutSeconds: 540, memory: '1GiB' }, async request => {
    const profile = await authenticate(request, true)
    if (!['directiva_admin', 'afiliado_admin'].includes(profile?.role)
      || profile?.role === 'afiliado_admin' && !['punata', 'cochabamba'].every(branch => profile.allowedBranchIds?.includes(branch))) {
      throw new HttpsError('permission-denied', 'Solo un administrador institucional autorizado puede restaurar el respaldo integral.')
    }
    const { backupId, operationId, confirmation } = request.data || {}
    if (typeof backupId !== 'string' || typeof operationId !== 'string' || confirmation !== `RESTAURAR COMPLETO ${backupId}`) throw new HttpsError('invalid-argument', 'Confirme el ID exacto del respaldo para restaurarlo.')
    return restoreRecursiveFirestoreBackup(db, { backupId, operatorUid: request.auth.uid, maintenanceOperationId: operationId })
  })
  const listSupportFullBackups = onCall({ cors: true }, async request => {
    await authenticate(request)
    const snapshot = await db.collection(BACKUPS).orderBy('startedAtIso', 'desc').limit(25).get()
    return { backups: snapshot.docs.map(doc => ({ ...doc.data(), backupId: doc.id })) }
  })
  return { createSupportFullBackup, restoreSupportFullBackup, listSupportFullBackups }
}
