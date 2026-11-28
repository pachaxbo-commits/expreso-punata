import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { verifySupportSession } from './supportAccess.js'

const BRANCHES = new Set(['punata', 'cochabamba'])
const DEFAULTS = Object.freeze({ defaultPaperFormat: '80mm', allowCut: false, defaultGuideCopies: 2 })

function requireRecent(request) {
  const now = Date.now() / 1000
  const authTime = request.auth?.token?.auth_time
  if (!Number.isFinite(authTime) || now - authTime > 300 || authTime > now + 30) throw new HttpsError('failed-precondition', 'Vuelva a autenticarse para guardar la configuración de impresión.')
}

function validateSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !['58mm', '80mm'].includes(input.defaultPaperFormat)
    || typeof input.allowCut !== 'boolean' || ![1, 2].includes(input.defaultGuideCopies)) {
    throw new HttpsError('invalid-argument', 'Formato, corte y cantidad predeterminada de copias deben ser compatibles.')
  }
  return { defaultPaperFormat: input.defaultPaperFormat, allowCut: input.allowCut, defaultGuideCopies: input.defaultGuideCopies }
}

export function createPrinterPolicyFunctions(db, authAdmin, isOperationalAdmin) {
  const getOfficialPrinterPolicy = onCall({ cors: true }, async request => {
    if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión.')
    const branchId = request.data?.branchId
    if (!BRANCHES.has(branchId)) throw new HttpsError('invalid-argument', 'Agencia no válida.')
    const profile = (await db.collection('users').doc(request.auth.uid).get()).data()
    if (!profile || profile.isActive !== true) throw new HttpsError('permission-denied', 'Se requiere un perfil activo.')
    const [snap, history] = await Promise.all([
      db.collection('printer_policies').doc(branchId).get(),
      db.collection('printer_policies').doc(branchId).collection('history').orderBy('version', 'desc').limit(20).get(),
    ])
    return { branchId, settings: snap.exists ? snap.data().settings : DEFAULTS, version: snap.exists ? snap.data().version : 0,
      history: history.docs.map(doc => ({ version: doc.data().version, timestampIso: doc.data().timestampIso, uid: doc.data().uid, reason: doc.data().reason })),
      canEdit: isOperationalAdmin(profile) || profile.role === 'soporte_pachax' }
  })

  const saveOfficialPrinterPolicy = onCall({ cors: true }, async request => {
    if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión.')
    requireRecent(request)
    const { branchId, settings: rawSettings, expectedVersion, reason } = request.data || {}
    if (!BRANCHES.has(branchId) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || typeof reason !== 'string' || reason.trim().length < 8 || reason.trim().length > 240) {
      throw new HttpsError('invalid-argument', 'Agencia, versión esperada y motivo de al menos ocho caracteres son obligatorios.')
    }
    const settings = validateSettings(rawSettings)
    const uid = request.auth.uid
    const profile = (await db.collection('users').doc(uid).get()).data()
    if (!profile || profile.isActive !== true || (!isOperationalAdmin(profile) && profile.role !== 'soporte_pachax')) throw new HttpsError('permission-denied', 'Solo Administración institucional o Soporte PACHAX puede modificar la política oficial.')
    if (profile.role === 'soporte_pachax') await verifySupportSession(authAdmin, request, true)
    const ref = db.collection('printer_policies').doc(branchId)
    const auditRef = db.collection('audit_logs').doc()
    const timestampIso = new Date().toISOString()
    return db.runTransaction(async tx => {
      const current = await tx.get(ref)
      const currentVersion = current.exists ? current.data().version : 0
      if (currentVersion !== expectedVersion) throw new HttpsError('aborted', 'La política cambió desde que se abrió el formulario. Actualice antes de guardar.')
      const version = currentVersion + 1
      tx.set(ref, { branchId, settings, version, updatedAtIso: timestampIso, updatedByUid: uid })
      tx.create(ref.collection('history').doc(String(version)), { branchId, settings, version, timestampIso, uid, reason: reason.trim() })
      tx.create(auditRef, { action: 'OFFICIAL_PRINTER_POLICY_SAVED', entityType: 'printer_policy', entityId: branchId, branchId, version, uid, reason: reason.trim(), timestampIso })
      return { success: true, branchId, settings, version }
    })
  })
  return { getOfficialPrinterPolicy, saveOfficialPrinterPolicy }
}
