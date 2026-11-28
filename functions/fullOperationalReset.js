import crypto from 'node:crypto'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { getStorage } from 'firebase-admin/storage'
import { OPERATIONAL_MAINTENANCE_PATH, OPERATIONAL_WRITE_LEASES } from './operationalMaintenance.js'
import { CLEANUP_INVENTORY } from './cleanupInventory.js'
import { firestoreValueHash, readBackupRecords, verifyBackupRecords } from './recursiveFirestoreBackup.js'
import { getStorageBucketName } from './storageConfig.js'

const PLANS = 'support_cleanup_plans'
const OPERATIONS = 'support_cleanup_operations'
const BACKUPS = 'support_cleanup_backups'
const AUDIT = 'audit_logs'
const PAGE_SIZE = 400
const BATCH_SIZE = 150
const MAX_DOCUMENTS = 50_000
const PRESERVED_ROOTS = new Set(['counters', 'passenger_ticket_counters', 'driver_directory', 'vehicles', 'shelves'])
const EXCLUDED_CATEGORIES = new Set(['usuarios', 'auditoria', 'configuracion', 'control_backend'])
const DELETION_ROOTS = CLEANUP_INVENTORY.filter(item => !EXCLUDED_CATEGORIES.has(item.category) && !PRESERVED_ROOTS.has(item.collection)).map(item => item.collection)
const DESCRIPTOR_BY_ROOT = new Map(CLEANUP_INVENTORY.map(item => [item.collection, item]))
const NEVER_DELETE_PATHS = new Set(['audit_logs'])

function isEmulator(env = process.env) {
  return env.FUNCTIONS_EMULATOR === 'true' && Boolean(env.FIRESTORE_EMULATOR_HOST) && (env.GCLOUD_PROJECT || '').startsWith('demo-')
}

function requireRecentAdmin(request, profile, emulator) {
  const authTime = request.auth?.token?.auth_time
  const now = Date.now() / 1000
  if (!Number.isFinite(authTime) || now - authTime > 300 || authTime > now + 30) throw new HttpsError('failed-precondition', 'Vuelva a autenticarse para restablecer datos operativos.')
  if (!emulator && !request.auth?.token?.firebase?.sign_in_second_factor) throw new HttpsError('permission-denied', 'El restablecimiento requiere autenticación multifactor.')
  const globalAffiliateAdmin = profile?.role === 'afiliado_admin' && ['punata', 'cochabamba'].every(id => profile.allowedBranchIds?.includes(id)) && ['punata', 'cochabamba'].includes(profile.primaryBranchId)
  if (profile?.isActive !== true || !['directiva_admin'].includes(profile.role) && !globalAffiliateAdmin) throw new HttpsError('permission-denied', 'Solo un administrador institucional activo con alcance global puede restablecer el sistema.')
}

async function authorizedAdmin(db, request, emulator) {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión como administrador institucional.')
  const profile = (await db.collection('users').doc(request.auth.uid).get()).data()
  requireRecentAdmin(request, profile, emulator)
  return profile
}

async function readPages(collectionRef, visit) {
  let cursor = null
  let count = 0
  while (true) {
    let query = collectionRef.orderBy('__name__').limit(PAGE_SIZE)
    if (cursor) query = query.startAfter(cursor)
    const snapshot = await query.get()
    if (snapshot.empty) return count
    for (const doc of snapshot.docs) {
      count += 1
      if (count > MAX_DOCUMENTS) throw new HttpsError('resource-exhausted', `La colección ${collectionRef.path} supera ${MAX_DOCUMENTS} documentos; se bloqueó el inventario integral.`)
      await visit(doc)
    }
    if (snapshot.size < PAGE_SIZE) return count
    cursor = snapshot.docs.at(-1)
  }
}

async function scanOperationalStorage() {
  const bucketName = getStorageBucketName()
  const bucket = getStorage().bucket(bucketName)
  const files = []
  let query = { autoPaginate: false, maxResults: PAGE_SIZE }
  while (true) {
    const [page, nextQuery] = await bucket.getFiles(query)
    for (const file of page) {
      if (files.length >= MAX_DOCUMENTS) throw new HttpsError('resource-exhausted', `Firebase Storage supera ${MAX_DOCUMENTS} objetos; no se emitió un inventario parcial.`)
      const [metadata] = await file.getMetadata()
      files.push({ name: file.name, generation: metadata.generation || null, md5Hash: metadata.md5Hash || null })
    }
    if (!nextQuery) break
    query = nextQuery
  }
  files.sort((a, b) => a.name.localeCompare(b.name))
  return { bucket: bucketName, files }
}

async function scanOperations(db) {
  const records = []
  const counts = {}
  const conflicts = []
  const push = (doc, collectionKey) => {
    if (records.length >= MAX_DOCUMENTS) throw new HttpsError('resource-exhausted', `El inventario integral supera ${MAX_DOCUMENTS} documentos; no se generó un plan parcial.`)
    const data = doc.data()
    const collection = doc.ref.parent.path
    const record = { path: doc.ref.path, collection, rootCollection: collectionKey, id: doc.id, contentHash: firestoreValueHash(data), updateTime: doc.updateTime?.toMillis?.() || null }
    records.push(record)
    counts[collection] = (counts[collection] || 0) + 1
  }
  for (const root of DELETION_ROOTS) {
    const descriptor = DESCRIPTOR_BY_ROOT.get(root)
    const declared = new Set(descriptor?.subcollections || [])
    await readPages(db.collection(root), async doc => {
      push(doc, root)
      const subcollections = await doc.ref.listCollections()
      for (const subcollection of subcollections) {
        if (NEVER_DELETE_PATHS.has(subcollection.id)) { counts[`${root}/{documentId}/${subcollection.id} (preservada)`] = (counts[`${root}/{documentId}/${subcollection.id} (preservada)`] || 0) + (await subcollection.count().get()).data().count; continue }
        if (!declared.has(subcollection.id)) {
          const count = (await subcollection.count().get()).data().count
          if (count > 0) conflicts.push({ path: `${doc.ref.path}/${subcollection.id}`, reason: `Subcolección anidada no clasificada (${count} documentos); añádala al inventario y a su grafo antes de borrar.` })
          continue
        }
        await readPages(subcollection, async child => {
          push(child, root)
          const grandchildren = await child.ref.listCollections()
          for (const nested of grandchildren) {
            const count = (await nested.count().get()).data().count
            if (count > 0) conflicts.push({ path: `${child.ref.path}/${nested.id}`, reason: `Subcolección de segundo nivel no declarada (${count} documentos); no se eliminará parcialmente.` })
          }
        })
      }
    })
  }

  const knownRoots = new Set(CLEANUP_INVENTORY.map(item => item.collection))
  const unknownRoots = []
  for (const collection of await db.listCollections()) {
    if (knownRoots.has(collection.id)) continue
    const count = (await collection.count().get()).data().count
    if (count > 0) unknownRoots.push({ collection: collection.id, documentCount: count })
  }
  for (const item of unknownRoots) conflicts.push({ path: item.collection, reason: `Colección raíz sin clasificar con ${item.documentCount} documentos; requiere agregar su política de dependencias.` })

  // The recursive Firestore backup intentionally does not copy binary Storage
  // objects. Keep the reset fail-closed if evidence/signatures remain in the
  // bucket instead of leaving untracked media behind after deleting Firestore.
  let storageInventory
  try {
    storageInventory = await scanOperationalStorage()
    if (storageInventory.files.length) conflicts.push({ path: `firebase-storage://${storageInventory.bucket}`,
      reason: `Hay ${storageInventory.files.length} objeto(s) en Firebase Storage. El respaldo integral cubre Firestore, no archivos binarios; archive/respalde la evidencia vinculada antes de restablecer.` })
  } catch (error) {
    storageInventory = { bucket: getStorageBucketName(), files: [], error: String(error?.message || error).slice(0, 300) }
    conflicts.push({ path: `firebase-storage://${storageInventory.bucket}`, reason: `No se pudo inventariar Firebase Storage; el restablecimiento queda bloqueado para evitar dejar evidencia huérfana. ${storageInventory.error}` })
  }

  // User profiles stay intact. A member profile linked to an Auth user is retained
  // only by blocking the reset until the responsible person reconciles the link.
  const memberIds = new Set(records.filter(record => record.rootCollection === 'union_members').map(record => record.id))
  if (memberIds.size) {
    const users = await db.collection('users').get()
    for (const user of users.docs) {
      const memberId = user.data()?.unionMemberId || user.data()?.affiliateMemberId
      if (memberId && memberIds.has(memberId)) conflicts.push({ path: `users/${user.id}`, reason: `El perfil de usuario preservado referencia al afiliado ${memberId}; no se puede eliminarlo sin romper la relación de acceso.` })
    }
  }
  records.sort((a, b) => a.path.localeCompare(b.path))
  const recordsDigest = crypto.createHash('sha256').update(records.map(record => `${record.path}:${record.contentHash}:${record.updateTime}`).join('\n')).digest('hex')
  const digest = crypto.createHash('sha256').update([
    recordsDigest,
    `storage:${storageInventory.bucket}`,
    ...storageInventory.files.map(file => `${file.name}:${file.generation}:${file.md5Hash}`),
    storageInventory.error ? `storage_error:${storageInventory.error}` : '',
  ].join('\n')).digest('hex')
  return { records, counts, conflicts, unknownRoots, storageInventory, recordsDigest, digest, preservedRoots: [...PRESERVED_ROOTS].sort() }
}

async function savePlanRecords(db, planId, records) {
  const collection = db.collection(PLANS).doc(planId).collection('full_reset_records')
  for (let offset = 0; offset < records.length; offset += BATCH_SIZE) {
    const batch = db.batch()
    for (const record of records.slice(offset, offset + BATCH_SIZE)) batch.create(collection.doc(crypto.createHash('sha256').update(record.path).digest('hex')), record)
    await batch.commit()
  }
}

async function readPlanRecords(db, planId) {
  const snapshot = await db.collection(PLANS).doc(planId).collection('full_reset_records').orderBy('path').get()
  return snapshot.docs.map(doc => doc.data())
}

function publicPreview(plan, scan, emulator) {
  return {
    planId: plan.planId, mode: 'full_reset', state: plan.state, ready: plan.ready, digest: plan.digest,
    createdAtIso: plan.createdAtIso, expiresAtIso: plan.expiresAtIso, totalDocuments: plan.totalDocuments,
    collectionCounts: plan.collectionCounts, protectedCounts: plan.protectedCounts, preservedRoots: plan.preservedRoots,
    unknownRoots: plan.unknownRoots, conflicts: plan.conflicts, conflictCount: plan.conflictCount,
    storageObjectCount: plan.storageObjectCount, storageInventoryError: plan.storageInventoryError || null,
    executionAvailable: emulator && plan.ready, records: scan ? scan.records.slice(0, 450) : [],
    categories: plan.categories,
    preserved: ['Cuentas Firebase Authentication, usuarios/perfiles/roles, agencias, configuración institucional, impresoras, plantillas, auditoría, copias de seguridad y sus registros de recuperación.', 'Se conservan contadores para evitar reutilizar números de guías/pasajes; se conservan directorio de conductores, flota y estantes configurados.'],
    limitations: emulator ? [] : ['Ejecución Production bloqueada: los libros financieros y saldos derivados aún no tienen una conciliación independiente verificada para este tenant. El plan es solo vista previa y preserva todo dato desconocido.'],
  }
}

async function assertMaintenance(db, operationId, { allowRecovery = false } = {}) {
  const [lock, leases] = await Promise.all([
    db.doc(OPERATIONAL_MAINTENANCE_PATH).get(),
    db.collection(OPERATIONAL_WRITE_LEASES).where('expiresAtMs', '>', Date.now()).limit(1).get(),
  ])
  const state = lock.data()
  const validState = state?.state === 'active' || allowRecovery && state?.state === 'restore_required' && state?.resetOperationId === operationId
  if (!lock.exists || !validState || state?.operationId !== operationId) throw new HttpsError('failed-precondition', 'La barrera de mantenimiento no está activa para esta operación.')
  if (!leases.empty) throw new HttpsError('failed-precondition', 'Todavía hay operaciones comerciales en curso.')
  return state
}

export function createFullOperationalResetFunctions(db, runtimeEnv = process.env) {
  const emulator = isEmulator(runtimeEnv)

  const simulateSupportFullReset = onCall({ cors: true, timeoutSeconds: 540, memory: '1GiB' }, async request => {
    await authorizedAdmin(db, request, emulator)
    const scan = await scanOperations(db)
    const planId = `fr_${crypto.randomUUID()}`
    const createdAtIso = new Date().toISOString()
    const expiresAtIso = new Date(Date.now() + 30 * 60_000).toISOString()
    const ready = emulator && scan.conflicts.length === 0
    const plan = { planId, mode: 'full_reset', state: ready ? 'simulado' : 'bloqueado', ready,
      digest: scan.digest, recordsDigest: scan.recordsDigest, totalDocuments: scan.records.length, collectionCounts: scan.counts,
      protectedCounts: Object.fromEntries(await Promise.all([...PRESERVED_ROOTS].map(async root => [root, (await db.collection(root).count().get()).data().count]))),
      preservedRoots: scan.preservedRoots, unknownRoots: scan.unknownRoots, conflicts: scan.conflicts.slice(0, 200), conflictCount: scan.conflicts.length,
      storageObjectCount: scan.storageInventory.files.length, storageInventoryError: scan.storageInventory.error || null,
      operatorUid: request.auth.uid, createdAtIso, expiresAtIso, categories: [...new Set(DELETION_ROOTS.map(root => DESCRIPTOR_BY_ROOT.get(root)?.category).filter(Boolean))].sort(),
      executionAvailable: ready, environment: emulator ? 'emulador' : 'Production · solo vista previa' }
    const ref = db.collection(PLANS).doc(planId)
    await ref.create(plan)
    if (ready) await savePlanRecords(db, planId, scan.records)
    await db.collection('audit_logs').add({ action: 'SUPPORT_FULL_RESET_SIMULATED', uid: request.auth.uid, planId,
      digest: scan.digest, count: scan.records.length, state: plan.state, conflictCount: scan.conflicts.length, createdAtIso })
    return publicPreview(plan, scan, emulator)
  })

  const executeSupportFullReset = onCall({ cors: true, timeoutSeconds: 540, memory: '1GiB' }, async request => {
    const profile = await authorizedAdmin(db, request, emulator)
    if (!emulator) throw new HttpsError('failed-precondition', 'El borrado Production permanece bloqueado hasta implementar y verificar conciliación financiera independiente para este sistema; no se modificaron datos.')
    const { planId, backupId, operationId, reason, confirmation } = request.data || {}
    if (typeof planId !== 'string' || typeof backupId !== 'string' || typeof operationId !== 'string'
      || typeof reason !== 'string' || reason.trim().length < 30 || reason.trim().length > 500
      || confirmation !== `RESTABLECER COMPLETO ${planId} ${backupId}`) throw new HttpsError('invalid-argument', 'Indique motivo y confirme exactamente los IDs del plan y del respaldo integral.')
    const maintenance = await assertMaintenance(db, operationId, { allowRecovery: true })
    const [planSnapshot, backupSnapshot] = await Promise.all([db.collection(PLANS).doc(planId).get(), db.collection(BACKUPS).doc(backupId).get()])
    const plan = planSnapshot.data()
    const backup = backupSnapshot.data()
    const operationRef = db.collection(OPERATIONS).doc(`full_${operationId}`)
    const previousOperation = await operationRef.get()
    const resuming = previousOperation.exists && ['running', 'recoverable'].includes(previousOperation.data()?.state)
    if (!planSnapshot.exists || plan?.mode !== 'full_reset' || !plan.ready || plan.state !== 'simulado'
      || !resuming && new Date(plan.expiresAtIso).getTime() <= Date.now()) throw new HttpsError('failed-precondition', 'El plan integral no está listo o venció; simule nuevamente.')
    if (!backupSnapshot.exists || backup?.state !== 'verified' || backup.verified !== true || !backup.externalArtifact && !emulator) throw new HttpsError('failed-precondition', 'El respaldo previo no está verificado para el entorno actual.')
    const [backupRecords, planRecords] = await Promise.all([readBackupRecords(db, backupId), readPlanRecords(db, planId)])
    const backupVerification = verifyBackupRecords(backupRecords)
    const planDigest = crypto.createHash('sha256').update(planRecords.map(record => `${record.path}:${record.contentHash}:${record.updateTime}`).join('\n')).digest('hex')
    if (!backupVerification.verified || backupRecords.length !== backup.documentCount || backupVerification.digest !== backup.digest) throw new HttpsError('data-loss', 'El respaldo integral ya no coincide con su manifiesto verificado; no se inició el restablecimiento.')
    if (planRecords.length !== plan.totalDocuments || planRecords.length > MAX_DOCUMENTS || planDigest !== plan.recordsDigest) throw new HttpsError('data-loss', 'Los registros persistidos del plan no coinciden con su digest; no se inició el restablecimiento.')
    if (!resuming) {
      const current = await scanOperations(db)
      if (current.digest !== plan.digest || current.conflicts.length || current.unknownRoots.length) throw new HttpsError('aborted', 'Cambió el inventario o aparecieron conflictos después de simular; ningún documento se eliminó.')
    }
    let operation = null
    await db.runTransaction(async tx => {
      const [currentPlan, currentBackup, currentOperation, lock] = await Promise.all([tx.get(planSnapshot.ref), tx.get(backupSnapshot.ref), tx.get(operationRef), tx.get(db.doc(OPERATIONAL_MAINTENANCE_PATH))])
      if (!['active', 'restore_required'].includes(lock.data()?.state) || lock.data()?.operationId !== operationId
        || lock.data()?.resetStarted === true && lock.data()?.resetOperationId !== operationId) throw new HttpsError('aborted', 'La barrera o su identificador cambió antes del restablecimiento.')
      if (currentPlan.data()?.digest !== plan.digest || currentBackup.data()?.verified !== true) throw new HttpsError('aborted', 'El plan o respaldo cambió; vuelva a verificarlos.')
      if (currentOperation.exists) {
        const prior = currentOperation.data()
        if (prior.operatorUid !== request.auth.uid || prior.planId !== planId || prior.backupId !== backupId || prior.operationId !== operationId) throw new HttpsError('already-exists', 'El ID de operación ya pertenece a otro restablecimiento.')
        if (prior.state === 'verified') { operation = prior; return }
        if (!['running', 'recoverable'].includes(prior.state)) throw new HttpsError('failed-precondition', 'La operación está bloqueada y requiere revisión.')
        operation = prior
        tx.update(operationRef, { state: 'running', leaseUntilMs: Date.now() + 120_000, updatedAtIso: new Date().toISOString() })
      } else {
        operation = { operatorUid: request.auth.uid, operatorName: profile.fullName || profile.email || request.auth.uid,
          operationId, planId, backupId, digest: plan.digest, state: 'running', total: plan.totalDocuments,
          processed: 0, nextIndex: 0, backupVerified: true, reason: reason.trim(), createdAtIso: new Date().toISOString(), updatedAtIso: new Date().toISOString() }
        tx.create(operationRef, operation)
      }
      tx.update(db.doc(OPERATIONAL_MAINTENANCE_PATH), { resetStarted: true, resetOperationId: operationId, resetPlanId: planId, resetBackupId: backupId, updatedAtIso: new Date().toISOString() })
    })
    if (operation.state === 'verified') return { operationId, state: 'verified', processed: operation.total, total: operation.total, digest: operation.digest }

    try {
      const nextIndex = Number(operation.nextIndex) || 0
      for (let offset = nextIndex; offset < planRecords.length; offset += BATCH_SIZE) {
        const chunk = planRecords.slice(offset, offset + BATCH_SIZE)
        await db.runTransaction(async tx => {
          const [lock, currentOperation, currentPlan] = await Promise.all([tx.get(db.doc(OPERATIONAL_MAINTENANCE_PATH)), tx.get(operationRef), tx.get(planSnapshot.ref)])
          if (!['active', 'restore_required'].includes(lock.data()?.state) || lock.data()?.operationId !== operationId || lock.data()?.resetStarted !== true || lock.data()?.resetOperationId !== operationId
            || currentOperation.data()?.state !== 'running' || currentOperation.data()?.nextIndex !== offset
            || currentPlan.data()?.digest !== plan.digest) throw new HttpsError('aborted', 'La operación, barrera o plan cambió; se detuvo el lote.')
          const docs = await Promise.all(chunk.map(record => tx.get(db.doc(record.path))))
          for (let index = 0; index < chunk.length; index++) {
            const record = chunk[index]
            const doc = docs[index]
            if (doc.exists && (doc.updateTime?.toMillis?.() !== record.updateTime || firestoreValueHash(doc.data()) !== record.contentHash)) throw new HttpsError('aborted', `Cambió ${record.path} desde la simulación; se detuvo el lote.`)
          }
          for (let index = 0; index < chunk.length; index++) if (docs[index].exists) tx.delete(db.doc(chunk[index].path))
          const processed = offset + chunk.length
          tx.update(operationRef, { processed, nextIndex: processed, leaseUntilMs: Date.now() + 120_000, updatedAtIso: new Date().toISOString() })
        })
      }
      const after = await scanOperations(db)
      if (after.records.length || after.unknownRoots.length || after.conflicts.length) throw new HttpsError('data-loss', `Validación posterior detenida: quedaron ${after.records.length} registros operativos, ${after.unknownRoots.length} colecciones sin clasificar y ${after.conflicts.length} conflictos.`)
      const completedAtIso = new Date().toISOString()
      const result = { operationId, state: 'verified', processed: planRecords.length, total: planRecords.length, digest: plan.digest, backupId, completedAtIso }
      await db.runTransaction(async tx => {
        const [lock, currentOperation] = await Promise.all([tx.get(db.doc(OPERATIONAL_MAINTENANCE_PATH)), tx.get(operationRef)])
        if (!['active', 'restore_required'].includes(lock.data()?.state) || lock.data()?.operationId !== operationId || currentOperation.data()?.state !== 'running') throw new HttpsError('aborted', 'No se pudo certificar el restablecimiento; mantenimiento permanece activo.')
        tx.update(operationRef, { state: 'verified', integrityVerified: true, processed: planRecords.length, nextIndex: planRecords.length, result, leaseUntilMs: 0, updatedAtIso: completedAtIso })
        tx.update(db.doc(OPERATIONAL_MAINTENANCE_PATH), { resetIntegrityVerified: true, resetVerifiedAtIso: completedAtIso, updatedAtIso: completedAtIso })
        tx.create(db.collection('audit_logs').doc(), { action: 'SUPPORT_FULL_OPERATIONAL_RESET_COMPLETED', uid: request.auth.uid, operationId, planId, backupId, digest: plan.digest, count: planRecords.length, reason: reason.trim(), createdAtIso: completedAtIso })
      })
      return result
    } catch (error) {
      await operationRef.set({ state: 'recoverable', leaseUntilMs: 0, error: String(error?.message || error).slice(0, 500), updatedAtIso: new Date().toISOString() }, { merge: true }).catch(() => {})
      await db.doc(OPERATIONAL_MAINTENANCE_PATH).set({ state: 'restore_required', resetError: String(error?.message || error).slice(0, 500), updatedAtIso: new Date().toISOString() }, { merge: true }).catch(() => {})
      await db.collection('audit_logs').add({ action: 'SUPPORT_FULL_OPERATIONAL_RESET_INTERRUPTED', uid: request.auth.uid, operationId, planId, backupId, error: String(error?.message || error).slice(0, 500), createdAtIso: new Date().toISOString() }).catch(() => {})
      throw error
    }
  })

  const finishOperationalMaintenance = onCall({ cors: true }, async request => {
    await authorizedAdmin(db, request, emulator)
    const { operationId, backupId, confirmation } = request.data || {}
    if (typeof operationId !== 'string' || typeof backupId !== 'string' || confirmation !== `FINALIZAR MANTENIMIENTO ${operationId}`) throw new HttpsError('invalid-argument', 'Confirme exactamente el ID de mantenimiento y el respaldo usado para reabrir operaciones.')
    const lockRef = db.doc(OPERATIONAL_MAINTENANCE_PATH)
    const resetRef = db.collection(OPERATIONS).doc(`full_${operationId}`)
    const restoreRef = db.collection('support_cleanup_restores').doc(`full_${backupId}`)
    const backupRef = db.collection(BACKUPS).doc(backupId)
    const finishedAtIso = new Date().toISOString()
    let result = null
    await db.runTransaction(async tx => {
      const [lock, reset, restore, backup] = await Promise.all([tx.get(lockRef), tx.get(resetRef), tx.get(restoreRef), tx.get(backupRef)])
      if (!lock.exists || lock.data()?.operationId !== operationId || lock.data()?.state !== 'active' && lock.data()?.state !== 'restore_required') throw new HttpsError('failed-precondition', 'No existe mantenimiento activo para esta operación.')
      const resetMatches = reset.data()?.integrityVerified === true && reset.data()?.backupId === backupId
      const restoreMatches = restore.data()?.state === 'verified' && restore.data()?.maintenanceOperationId === operationId && restore.data()?.backupId === backupId
      if (!backup.exists || backup.data()?.state !== 'verified' || backup.data()?.verified !== true || !resetMatches && !restoreMatches) throw new HttpsError('failed-precondition', 'La limpieza o restauración verificada no coincide con este respaldo y mantenimiento; el sistema permanece bloqueado.')
      tx.update(lockRef, { state: 'restored', maintenanceFinishedAtIso: finishedAtIso, maintenanceFinishedByUid: request.auth.uid, resetStarted: true, updatedAtIso: finishedAtIso })
      tx.create(db.collection('audit_logs').doc(), { action: 'OPERATIONAL_MAINTENANCE_FINISHED', uid: request.auth.uid, operationId, backupId, resetVerified: resetMatches, restored: restoreMatches, createdAtIso: finishedAtIso })
      result = { state: 'restored', operationId, backupId, finishedAtIso }
    })
    return result
  })

  return { simulateSupportFullReset, executeSupportFullReset, finishOperationalMaintenance }
}
