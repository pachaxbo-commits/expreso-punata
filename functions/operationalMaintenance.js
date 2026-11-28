import crypto from 'node:crypto'
import { HttpsError, onCall } from 'firebase-functions/v2/https'

export const OPERATIONAL_MAINTENANCE_PATH = 'system_locks/operational_maintenance'
export const OPERATIONAL_WRITE_LEASES = 'operational_write_leases'
export const OPERATIONAL_WRITE_CALLABLE_NAMES = Object.freeze([
  'createShipment', 'markShipmentNotificationRead', 'updateShipment', 'cancelShipment',
  'openCashShift', 'closeCashShift', 'createExpenseAuthorization', 'registerCashExpense', 'collectShipmentPayment',
  'createDispatchManifest', 'driverConfirmCustody', 'receiveDispatchManifest', 'confirmShipmentDeparture',
  'confirmShipmentReception', 'assignShipmentStorage', 'manageVehicle', 'listActiveDrivers', 'manageShelf',
  'deliverShipment', 'settleDriverCash', 'manageUnionMember', 'generateMonthlyDues', 'collectMemberDue',
  'manageWorker', 'registerWorkerPayment', 'registerGeneralExpense', 'manageFixedAsset',
  'managePhysicalInventoryDocument', 'accrueDriverCommission', 'settleDriverCommission', 'manageConsumable',
  'registerShipmentIncident', 'registerShipmentContact', 'createUnionLoan', 'disburseUnionLoan',
  'collectUnionLoanPayment', 'saveAnnualBoard', 'createUnionFine', 'createUnionSportsEvent',
  'setUnionSportsAttendance', 'requestUnionSportsJustification', 'decideUnionSportsJustification',
  'completeUnionSportsEvent', 'collectUnionFinePayment', 'createPassengerTicket',
  'verifyPassengerTicketPayment', 'cancelPassengerTicketOperation', 'validatePassengerTicket',
  'deliverPassengerTicketToDriver', 'uploadShipmentStoragePhoto',
])
const LEASE_TTL_MS = 90 * 1000
const LEASE_HEARTBEAT_MS = 30 * 1000
const LEASE_RECOVERY_GRACE_MS = 2 * 60 * 1000
const MAX_FUNCTION_TIMEOUT_SECONDS = 60 * 60
const MAX_TRACKED_WRITERS = 1000

function isIsolatedEmulator(env = process.env) {
  return env.FUNCTIONS_EMULATOR === 'true' && Boolean(env.FIRESTORE_EMULATOR_HOST) && (env.GCLOUD_PROJECT || '').startsWith('demo-')
}

function requireRecentAdmin(request, profile) {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión como administrador institucional.')
  const authTime = request.auth.token?.auth_time
  const now = Date.now() / 1000
  if (!Number.isFinite(authTime) || now - authTime > 300 || authTime > now + 30) throw new HttpsError('failed-precondition', 'Vuelva a autenticarse para administrar el mantenimiento.')
  const affiliateAdmin = profile?.role === 'afiliado_admin'
    && ['punata', 'cochabamba'].every(branch => profile.allowedBranchIds?.includes(branch))
    && ['punata', 'cochabamba'].includes(profile.primaryBranchId)
  if (profile?.isActive !== true || !['directiva_admin'].includes(profile.role) && !affiliateAdmin) {
    throw new HttpsError('permission-denied', 'Solo un administrador institucional activo puede cambiar el mantenimiento global.')
  }
}

async function authorizedAdmin(db, request) {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión.')
  const profile = (await db.collection('users').doc(request.auth.uid).get()).data()
  requireRecentAdmin(request, profile)
  return profile
}

async function activeLeases(db) {
  // Read the bounded lease set instead of filtering by expiresAtMs. Legacy
  // lease documents have no state field and remain blockers even after TTL.
  const snapshot = await db.collection(OPERATIONAL_WRITE_LEASES).limit(MAX_TRACKED_WRITERS + 1).get()
  if (snapshot.size > MAX_TRACKED_WRITERS) throw new HttpsError('resource-exhausted', 'Hay más de 1.000 escritores sin cierre; el mantenimiento no puede avanzar hasta revisarlos.')
  const now = Date.now()
  return snapshot.docs.filter(doc => !['completed', 'recovered'].includes(doc.data()?.state)).map(doc => {
    const data = doc.data()
    const legacyStartedAt = Date.parse(data.startedAtIso || '')
    const hardDeadlineMs = Number.isFinite(data.hardDeadlineMs) ? data.hardDeadlineMs
      : Number.isFinite(legacyStartedAt) ? legacyStartedAt + MAX_FUNCTION_TIMEOUT_SECONDS * 1000 : null
    return { ref: doc.ref, id: doc.id, functionName: data.functionName || 'desconocida',
      startedAtIso: data.startedAtIso || null, heartbeatAtMs: data.heartbeatAtMs || null,
      leaseUntilMs: data.leaseUntilMs || data.expiresAtMs || null, hardDeadlineMs,
      heartbeatStale: !Number.isFinite(data.heartbeatAtMs) || now - data.heartbeatAtMs > LEASE_TTL_MS,
      recoverable: Number.isFinite(hardDeadlineMs) && hardDeadlineMs + LEASE_RECOVERY_GRACE_MS <= now,
      legacy: !data.state }
  })
}

export async function assertOperationalWritersDrained(db) {
  const leases = await activeLeases(db)
  if (leases.length) throw new HttpsError('failed-precondition', `Hay ${leases.length} escritor(es) operativo(s) sin cierre confirmado; no se puede respaldar ni restablecer.`)
}

export function createOperationalMaintenanceFunctions(db, runtimeEnv = process.env) {
  const emulator = isIsolatedEmulator(runtimeEnv)
  const getOperationalMaintenanceStatus = onCall({ cors: true }, async request => {
    if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión.')
    const [status, leases] = await Promise.all([
      db.doc(OPERATIONAL_MAINTENANCE_PATH).get(), activeLeases(db),
    ])
    const data = status.data() || { state: 'inactive' }
    return { state: data.state || 'inactive', operationId: data.operationId || null, reason: data.reason || null,
      requestedAtIso: data.requestedAtIso || null, activatedAtIso: data.activatedAtIso || null,
      activeWriters: leases.length, resetStarted: data.resetStarted === true,
      activeWriterDetails: leases.map(({ id, functionName, startedAtIso, heartbeatStale, recoverable, legacy }) => ({ id, functionName, startedAtIso, heartbeatStale, recoverable, legacy })),
      environment: emulator ? 'emulador aislado' : 'Production', maintenanceActivationAvailable: emulator }
  })

  const beginOperationalMaintenance = onCall({ cors: true }, async request => {
    const profile = await authorizedAdmin(db, request)
    if (!emulator) throw new HttpsError('failed-precondition', 'La activación de mantenimiento destructivo en Production está deshabilitada hasta validar conciliación financiera, recuperación completa y la prueba aislada de cierre.')
    const { reason, confirmation } = request.data || {}
    if (typeof reason !== 'string' || reason.trim().length < 16 || reason.trim().length > 500
      || confirmation !== 'ACTIVAR MANTENIMIENTO') {
      throw new HttpsError('invalid-argument', 'Escriba un motivo de al menos 16 caracteres y confirme ACTIVAR MANTENIMIENTO.')
    }
    const operationId = crypto.randomUUID()
    const ref = db.doc(OPERATIONAL_MAINTENANCE_PATH)
    const now = new Date().toISOString()
    const auditRef = db.collection('audit_logs').doc()
    await db.runTransaction(async tx => {
      const current = await tx.get(ref)
      if (current.exists && !['inactive', 'aborted', 'restored'].includes(current.data()?.state)) {
        throw new HttpsError('failed-precondition', `Existe mantenimiento ${current.data()?.state || 'activo'} (${current.data()?.operationId || 'sin ID'}).`)
      }
      tx.set(ref, { state: 'draining', operationId, reason: reason.trim(), requestedByUid: request.auth.uid,
        requestedByName: profile.fullName || profile.email || request.auth.uid, requestedAtIso: now,
        activatedAtIso: null, resetStarted: false, updatedAtIso: now })
      tx.create(auditRef, { action: 'OPERATIONAL_MAINTENANCE_DRAINING', uid: request.auth.uid, operationId, reason: reason.trim(), createdAtIso: now })
    })
    const leases = await activeLeases(db)
    return { state: 'draining', operationId, activeWriters: leases.length,
      activeWriterDetails: leases.map(({ id, functionName, startedAtIso, heartbeatStale, recoverable, legacy }) => ({ id, functionName, startedAtIso, heartbeatStale, recoverable, legacy })), message: leases.length
      ? 'Las operaciones nuevas están bloqueadas. Espere a que terminen las operaciones que ya estaban en curso.'
      : 'Las operaciones nuevas están bloqueadas y no quedan escritores en curso; confirme la barrera.' }
  })

  const confirmOperationalMaintenance = onCall({ cors: true }, async request => {
    const profile = await authorizedAdmin(db, request)
    if (!emulator) throw new HttpsError('failed-precondition', 'Production no puede activar la barrera destructiva hasta validar el procedimiento completo; la consulta y la simulación siguen disponibles.')
    const { operationId, confirmation } = request.data || {}
    if (typeof operationId !== 'string' || confirmation !== `CONFIRMAR MANTENIMIENTO ${operationId}`) throw new HttpsError('invalid-argument', 'Confirme el ID completo de la operación.')
    const leases = await activeLeases(db)
    if (leases.length) return { state: 'draining', operationId, activeWriters: leases.length,
      activeWriterDetails: leases.map(({ id, functionName, startedAtIso, heartbeatStale, recoverable, legacy }) => ({ id, functionName, startedAtIso, heartbeatStale, recoverable, legacy })) }
    const ref = db.doc(OPERATIONAL_MAINTENANCE_PATH)
    const auditRef = db.collection('audit_logs').doc()
    const activatedAtIso = new Date().toISOString()
    await db.runTransaction(async tx => {
      const current = await tx.get(ref)
      if (!current.exists || current.data()?.state !== 'draining' || current.data()?.operationId !== operationId) throw new HttpsError('aborted', 'El estado de mantenimiento cambió; vuelva a consultar antes de confirmar.')
      tx.update(ref, { state: 'active', activatedAtIso, updatedAtIso: activatedAtIso, activatedByUid: request.auth.uid,
        activatedByName: profile.fullName || profile.email || request.auth.uid })
      tx.create(auditRef, { action: 'OPERATIONAL_MAINTENANCE_ACTIVATED', uid: request.auth.uid, operationId, createdAtIso: activatedAtIso })
    })
    return { state: 'active', operationId, activeWriters: 0, activatedAtIso }
  })

  const abortOperationalMaintenance = onCall({ cors: true }, async request => {
    const profile = await authorizedAdmin(db, request)
    const { operationId, confirmation } = request.data || {}
    if (typeof operationId !== 'string' || confirmation !== `ABORTAR MANTENIMIENTO ${operationId}`) throw new HttpsError('invalid-argument', 'Confirme el ID completo para cancelar el mantenimiento.')
    const leases = await activeLeases(db)
    if (leases.length) throw new HttpsError('failed-precondition', `No se puede cancelar mientras hay ${leases.length} operación(es) en curso.`)
    const ref = db.doc(OPERATIONAL_MAINTENANCE_PATH)
    const auditRef = db.collection('audit_logs').doc()
    const abortedAtIso = new Date().toISOString()
    await db.runTransaction(async tx => {
      const current = await tx.get(ref)
      if (!current.exists || !['draining', 'active'].includes(current.data()?.state) || current.data()?.operationId !== operationId || current.data()?.resetStarted === true) {
        throw new HttpsError('failed-precondition', 'La operación no puede cancelarse: cambió de ID, ya inició un restablecimiento o debe recuperarse antes.')
      }
      tx.update(ref, { state: 'aborted', abortedAtIso, abortedByUid: request.auth.uid,
        abortedByName: profile.fullName || profile.email || request.auth.uid, updatedAtIso: abortedAtIso })
      tx.create(auditRef, { action: 'OPERATIONAL_MAINTENANCE_ABORTED', uid: request.auth.uid, operationId, createdAtIso: abortedAtIso })
    })
    return { state: 'aborted', operationId }
  })

  const recoverExpiredOperationalWriteLease = onCall({ cors: true }, async request => {
    const profile = await authorizedAdmin(db, request)
    if (!emulator) throw new HttpsError('failed-precondition', 'La recuperación manual de leases solo está habilitada en el emulador aislado.')
    const { operationId, leaseId, reason, confirmation } = request.data || {}
    if (typeof operationId !== 'string' || typeof leaseId !== 'string' || typeof reason !== 'string'
      || reason.trim().length < 16 || reason.trim().length > 500 || confirmation !== `RECUPERAR LEASE ${leaseId}`) {
      throw new HttpsError('invalid-argument', 'Indique un motivo de al menos 16 caracteres y confirme exactamente el ID del lease.')
    }
    const lockRef = db.doc(OPERATIONAL_MAINTENANCE_PATH)
    const leaseRef = db.collection(OPERATIONAL_WRITE_LEASES).doc(leaseId)
    const auditRef = db.collection('audit_logs').doc()
    const recoveredAtIso = new Date().toISOString()
    let result = null
    await db.runTransaction(async tx => {
      const [lock, lease] = await Promise.all([tx.get(lockRef), tx.get(leaseRef)])
      if (lock.data()?.state !== 'draining' || lock.data()?.operationId !== operationId) throw new HttpsError('failed-precondition', 'Solo se recuperan leases mientras esta operación permanece en drenaje.')
      const data = lease.data()
      if (!lease.exists || data?.state !== 'running') throw new HttpsError('failed-precondition', 'El lease ya terminó o fue recuperado.')
      const legacyStartedAt = Date.parse(data.startedAtIso || '')
      const hardDeadlineMs = Number.isFinite(data.hardDeadlineMs) ? data.hardDeadlineMs
        : Number.isFinite(legacyStartedAt) ? legacyStartedAt + MAX_FUNCTION_TIMEOUT_SECONDS * 1000 : null
      if (!Number.isFinite(hardDeadlineMs) || hardDeadlineMs + LEASE_RECOVERY_GRACE_MS > Date.now()) throw new HttpsError('failed-precondition', 'El límite máximo de ejecución y el margen de seguridad todavía no vencen; este lease se considera escritor vivo aunque su heartbeat haya caducado.')
      tx.create(auditRef, { action: 'OPERATIONAL_WRITE_LEASE_RECOVERED', uid: request.auth.uid, operationId, leaseId,
        functionName: data.functionName || 'desconocida', legacy: !data.state, reason: reason.trim(), createdAtIso: recoveredAtIso })
      tx.delete(leaseRef)
      result = { leaseId, operationId, state: 'recovered', recoveredAtIso }
    })
    return result
  })

  return { getOperationalMaintenanceStatus, beginOperationalMaintenance, confirmOperationalMaintenance,
    abortOperationalMaintenance, recoverExpiredOperationalWriteLease }
}

export function createOperationalWriteCallable(db, name, options, handler) {
  const configuredTimeout = Number.isInteger(options?.timeoutSeconds) ? options.timeoutSeconds : 60
  if (configuredTimeout < 1 || configuredTimeout > MAX_FUNCTION_TIMEOUT_SECONDS) throw new Error(`timeoutSeconds inválido para lease operativo: ${name}`)
  return onCall(options, async request => {
    const leaseRef = db.collection(OPERATIONAL_WRITE_LEASES).doc(crypto.randomUUID())
    const lockRef = db.doc(OPERATIONAL_MAINTENANCE_PATH)
    const startedAtMs = Date.now()
    const startedAtIso = new Date(startedAtMs).toISOString()
    const hardDeadlineMs = startedAtMs + configuredTimeout * 1000
    const expiresAtMs = Math.min(startedAtMs + LEASE_TTL_MS, hardDeadlineMs)
    await db.runTransaction(async tx => {
      const lock = await tx.get(lockRef)
      const state = lock.data()?.state || 'inactive'
      if (['draining', 'active', 'restore_required'].includes(state)) {
        throw new HttpsError('failed-precondition', `El sistema está en mantenimiento (${state}). No se inició ${name}; vuelva a intentarlo cuando se restablezca el servicio.`)
      }
      tx.create(leaseRef, { functionName: name, uid: request.auth?.uid || null, state: 'running', startedAtIso,
        startedAtMs, heartbeatAtMs: startedAtMs, leaseUntilMs: expiresAtMs, hardDeadlineMs, timeoutSeconds: configuredTimeout })
    })
    let heartbeatInFlight = Promise.resolve()
    const heartbeatTimer = setInterval(() => {
      const heartbeatAtMs = Date.now()
      heartbeatInFlight = heartbeatInFlight.then(() => db.runTransaction(async tx => {
        const lease = await tx.get(leaseRef)
        if (!lease.exists || lease.data()?.state !== 'running') return
        tx.update(leaseRef, { heartbeatAtMs, leaseUntilMs: Math.min(heartbeatAtMs + LEASE_TTL_MS, hardDeadlineMs) })
      })).catch(error => console.error(`[${name}] No se pudo renovar el lease activo; seguirá bloqueando el mantenimiento:`, error?.message || error))
    }, LEASE_HEARTBEAT_MS)
    heartbeatTimer.unref?.()
    try {
      return await handler(request)
    } finally {
      clearInterval(heartbeatTimer)
      await heartbeatInFlight
      await leaseRef.delete().catch(async error => {
        await leaseRef.update({ state: 'completed', completedAtIso: new Date().toISOString(), leaseUntilMs: 0 }).catch(() => {})
        console.error(`[${name}] El lease no se pudo cerrar; si no se puede archivar, mantenimiento seguirá bloqueado hasta recuperación segura:`, error?.message || error)
      })
    }
  })
}
