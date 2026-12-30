import { collection, doc, query, where, orderBy, startAfter, onSnapshot, limit, type QueryDocumentSnapshot } from 'firebase/firestore'
import { getDocs } from '../firebase/observedFirestore.ts'
import { observedHttpsCallable as httpsCallable } from '../firebase/observedCallable.ts'
import { db, functions, auth, app, isEmulatedEnvironment } from '../firebase/config.ts'
import { initializeApp, deleteApp } from 'firebase/app'
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth'
import { viteEnv } from '../config/viteEnv.ts'
import type { CashShift, CashShiftHandover, FinancialMovement, PaymentMethod, UserRole } from '../types/index.ts'

export interface OpenCashShiftInput {
  branchId: string
  initialCashCents: number
  initialCashBreakdown?: Record<string, number>
  notes?: string
}

export interface CloseCashShiftInput {
  shiftId: string
  actualCashCents: number
  actualCashBreakdown?: Record<string, number>
  notes?: string
}

export interface CashHandoverOperator {
  uid: string
  fullName: string
  email: string
  role: UserRole
}

export interface HandoverCashShiftInput {
  branchId: string
  shiftId: string
  incomingOperatorUid: string
  incomingEmail: string
  incomingPassword: string
  receivedCashCents: number | null
  receivedCashBreakdown?: Record<string, number>
  notes?: string
  idempotencyKey: string
}

export interface CreateExpenseAuthorizationInput {
  branchId: string
  maxAmountCents: number
  concept: string
  category?: string
  authorizedOperatorUid: string
}

export interface RegisterExpenseInput {
  branchId: string
  amountCents: number
  concept: string
  category?: string
  voucherNumber?: string
  idempotencyKey: string // Obligatorio y vinculado al contenido
  authorizationCode?: string // Requerido si monto > Bs 150 para secretarias
}

export interface CollectShipmentPaymentInput {
  trackingCode: string
  paymentMethod: PaymentMethod
  branchId: string
}

/**
 * Abre un turno de caja de forma transaccional mediante Cloud Function segura.
 */
export async function openCashShiftThroughBackend(input: OpenCashShiftInput): Promise<{ success: boolean; shift: CashShift }> {
  if (!auth.currentUser) {
    throw new Error('Debe iniciar sesión para abrir un turno de caja.')
  }

  const callable = httpsCallable<OpenCashShiftInput, { success: boolean; shift: CashShift }>(
    functions,
    'openCashShift'
  )

  try {
    const res = await callable(input)
    return res.data
  } catch (err: unknown) {
    console.error('[cashService] Error al abrir turno de caja:', err)
    const errorObj = err as { code?: string; message?: string }
    const msg = errorObj.message || 'Error al comunicarse con el servidor de turnos de caja.'
    throw new Error(msg, { cause: err })
  }
}

/**
 * Cierra un turno de caja con arqueo y cálculo de diferencias en servidor mediante Cloud Function segura.
 */
export async function closeCashShiftThroughBackend(input: CloseCashShiftInput): Promise<{ success: boolean; shift: CashShift }> {
  if (!auth.currentUser) {
    throw new Error('Debe iniciar sesión para cerrar un turno de caja.')
  }

  const callable = httpsCallable<CloseCashShiftInput, { success: boolean; shift: CashShift }>(
    functions,
    'closeCashShift'
  )

  try {
    const res = await callable(input)
    return res.data
  } catch (err: unknown) {
    console.error('[cashService] Error al cerrar turno de caja:', err)
    const errorObj = err as { code?: string; message?: string }
    const msg = errorObj.message || 'Error al cerrar el turno de caja.'
    throw new Error(msg, { cause: err })
  }
}

export async function listCashHandoverOperators(branchId: string): Promise<CashHandoverOperator[]> {
  if (!auth.currentUser) throw new Error('Debe iniciar sesión para consultar responsables de Caja.')
  const callable = httpsCallable<{ branchId: string }, { operators: CashHandoverOperator[] }>(functions, 'listCashHandoverOperators')
  const result = await callable({ branchId })
  return result.data.operators
}

// El panel se vuelve a montar al cambiar de usuario. Solo se conserva el ID
// para mostrar el comprobante después de leerlo con los permisos del entrante.
export function pendingHandoverId(uid: string, branch: string) {
  try { return sessionStorage.getItem(`cash-receipt:${uid}:${branch}`) } catch { return null }
}

export function clearPendingHandover(uid: string, branch: string) {
  try { sessionStorage.removeItem(`cash-receipt:${uid}:${branch}`) } catch { /* Almacenamiento desactivado */ }
}

export async function handoverCashShiftThroughBackend(input: HandoverCashShiftInput): Promise<{
  success: boolean
  replayed: boolean
  handover: CashShiftHandover
  incomingShift?: CashShift
}> {
  if (!auth.currentUser) throw new Error('Debe iniciar sesión para transferir la Caja.')
  if (!input.incomingEmail || !input.incomingPassword) throw new Error('El operador entrante debe confirmar con su correo y contraseña.')

  const secondaryAppName = `cash-handover-auth-${input.incomingOperatorUid}-${crypto.randomUUID()}`
  const secondaryApp = initializeApp(app.options, secondaryAppName)
  const secondaryAuth = getAuth(secondaryApp)
  if (isEmulatedEnvironment) {
    connectAuthEmulator(secondaryAuth, `http://127.0.0.1:${Number(viteEnv.VITE_FIREBASE_AUTH_EMULATOR_PORT || 9099)}`, { disableWarnings: true })
  }

  let incomingIdToken: string
  try {
    const credential = await signInWithEmailAndPassword(secondaryAuth, input.incomingEmail, input.incomingPassword)
    if (credential.user.uid !== input.incomingOperatorUid) throw new Error('La cuenta autenticada no coincide con el responsable seleccionado.')
    incomingIdToken = await credential.user.getIdToken(true)
  } finally {
    if (secondaryAuth.currentUser) await signOut(secondaryAuth).catch(() => undefined)
    await deleteApp(secondaryApp).catch(() => undefined)
  }

  const callable = httpsCallable<{
    branchId: string
    shiftId: string
    incomingOperatorUid: string
    incomingIdToken: string
    receivedCashCents: number | null
    receivedCashBreakdown?: Record<string, number>
    notes?: string
    idempotencyKey: string
  }, { success: boolean; replayed: boolean; handover: CashShiftHandover; incomingShift?: CashShift }>(functions, 'handoverCashShift')
  const result = await callable({
    branchId: input.branchId,
    shiftId: input.shiftId,
    incomingOperatorUid: input.incomingOperatorUid,
    incomingIdToken,
    receivedCashCents: input.receivedCashCents,
    ...(input.receivedCashBreakdown ? { receivedCashBreakdown: input.receivedCashBreakdown } : {}),
    notes: input.notes,
    idempotencyKey: input.idempotencyKey,
  })
  try {
    sessionStorage.setItem(`cash-receipt:${input.incomingOperatorUid}:${input.branchId}`, result.data.handover.id)
  } catch { /* La reimpresión sigue disponible en el historial. */ }
  try {
    await signInWithEmailAndPassword(auth, input.incomingEmail, input.incomingPassword)
  } catch (error) {
    throw new Error('El cambio quedó registrado. Inicia sesión con la cuenta del operador entrante para continuar usando Caja.', { cause: error })
  }
  return result.data
}

export function subscribeBranchCashHandovers(
  branchId: string,
  onUpdate: (handovers: CashShiftHandover[]) => void,
  onError?: (error: Error) => void,
): () => void {
  const handoversRef = collection(db, 'cash_shift_handovers')
  const handoverQuery = branchId === 'all' ? handoversRef : query(handoversRef, where('branchId', '==', branchId))
  return onSnapshot(handoverQuery, (snapshot) => {
    const handovers = snapshot.docs.map((handoverDoc) => ({ ...handoverDoc.data(), id: handoverDoc.id } as CashShiftHandover))
    handovers.sort((a, b) => b.timestampIso.localeCompare(a.timestampIso))
    onUpdate(handovers)
  }, (error) => {
    console.warn('[cashService] Error al suscribir a cambios de turno:', error)
    onError?.(error)
  })
}

/**
 * Emite una autorización formal de egreso extraordinario (Encargado o Directiva Admin).
 */
export async function createExpenseAuthorizationThroughBackend(input: CreateExpenseAuthorizationInput): Promise<{
  success: boolean
  authCode: string
  authorization: Record<string, unknown>
}> {
  if (!auth.currentUser) {
    throw new Error('Debe iniciar sesión para emitir una autorización de egreso.')
  }

  const callable = httpsCallable<CreateExpenseAuthorizationInput, { success: boolean; authCode: string; authorization: Record<string, unknown> }>(functions, 'createExpenseAuthorization')

  try {
    const res = await callable(input)
    return res.data
  } catch (err: unknown) {
    console.error('[cashService] Error al emitir autorización de egreso:', err)
    const errorObj = err as { code?: string; message?: string }
    const msg = errorObj.message || 'Error al emitir autorización de egreso.'
    throw new Error(msg, { cause: err })
  }
}

/**
 * Registra un egreso autorizado descontándolo del efectivo en caja en tiempo real.
 */
export async function registerCashExpenseThroughBackend(input: RegisterExpenseInput): Promise<{ success: boolean; movementId: string; newExpectedCashCents: number }> {
  if (!auth.currentUser) {
    throw new Error('Debe iniciar sesión para registrar un egreso de caja.')
  }

  const callable = httpsCallable<RegisterExpenseInput, { success: boolean; movementId: string; newExpectedCashCents: number }>(
    functions,
    'registerCashExpense'
  )

  try {
    const res = await callable(input)
    return res.data
  } catch (err: unknown) {
    console.error('[cashService] Error al registrar egreso:', err)
    const errorObj = err as { code?: string; message?: string }
    const msg = errorObj.message || 'Error al registrar el egreso de caja.'
    throw new Error(msg, { cause: err })
  }
}

/**
 * Registra el cobro en ventanilla de una encomienda pendiente o COD.
 */
export async function collectShipmentPaymentThroughBackend(input: CollectShipmentPaymentInput): Promise<{ success: boolean; trackingCode: string; amountCents: number }> {
  if (!auth.currentUser) {
    throw new Error('Debe iniciar sesión para cobrar una encomienda.')
  }

  const callable = httpsCallable<CollectShipmentPaymentInput, { success: boolean; trackingCode: string; amountCents: number }>(
    functions,
    'collectShipmentPayment'
  )

  try {
    const res = await callable(input)
    return res.data
  } catch (err: unknown) {
    console.error('[cashService] Error al cobrar encomienda:', err)
    const errorObj = err as { code?: string; message?: string }
    const msg = errorObj.message || 'Error al procesar el cobro de la encomienda.'
    throw new Error(msg, { cause: err })
  }
}

/**
 * Suscribe reactivamente al turno de caja activo del usuario en la sucursal seleccionada.
 */
export function subscribeActiveCashShift(
  userUid: string,
  branchId: string,
  onUpdate: (shift: CashShift | null) => void,
  onError?: (err: Error) => void
): () => void {
  if (!userUid || !branchId || auth.currentUser?.uid !== userUid) {
    onUpdate(null)
    return () => {}
  }

  const lockDocRef = doc(db, 'cash_shift_active_locks', `${userUid}_${branchId}`)
  let unsubscribeShift: (() => void) | null = null

  const unsubscribeLock = onSnapshot(
    lockDocRef,
    (lockSnap) => {
      if (!lockSnap.exists()) {
        if (unsubscribeShift) {
          unsubscribeShift()
          unsubscribeShift = null
        }
        onUpdate(null)
        return
      }

      const lockData = lockSnap.data()
      if (
        lockData.status !== 'open' ||
        !lockData.shiftId ||
        lockData.operatorUid !== userUid ||
        lockData.branchId !== branchId
      ) {
        if (unsubscribeShift) {
          unsubscribeShift()
          unsubscribeShift = null
        }
        onUpdate(null)
        return
      }

      const activeShiftId = lockData.shiftId
      const shiftDocRef = doc(db, 'cash_shifts', activeShiftId)

      if (unsubscribeShift) {
        unsubscribeShift()
      }

      unsubscribeShift = onSnapshot(
        shiftDocRef,
        (shiftSnap) => {
          if (!shiftSnap.exists()) {
            onUpdate(null)
            return
          }
          const data = shiftSnap.data() as CashShift
          if (data.status !== 'open' || data.operatorUid !== userUid || data.branchId !== branchId) {
            onUpdate(null)
            return
          }
          onUpdate({
            ...data,
            id: shiftSnap.id,
            shiftNumber: data.shiftNumber || shiftSnap.id,
          })
        },
        (shiftErr) => {
          console.warn('[cashService] Error al suscribir al documento del turno:', shiftErr)
          if (onError) onError(shiftErr)
        }
      )
    },
    (lockErr) => {
      console.warn('[cashService] Error al suscribir al candado de caja:', lockErr)
      if (onError) onError(lockErr)
    }
  )

  // Soltar el candado de la secretaria saliente antes de cambiar de identidad.
  const stop = () => {
    unsubscribeLock()
    unsubscribeShift?.()
    unsubscribeShift = null
  }
  const detach = auth.beforeAuthStateChanged(next => {
    if (next?.uid !== userUid) {
      stop()
      onUpdate(null)
    }
  })
  return () => {
    detach()
    stop()
  }
}

/**
 * Suscribe reactivamente a los movimientos financieros de un turno de caja específico.
 */
export function subscribeShiftMovements(
  shiftId: string,
  branchId: string,
  onUpdate: (movements: FinancialMovement[]) => void,
  onError?: (err: Error) => void
): () => void {
  if (!shiftId) {
    onUpdate([])
    return () => {}
  }

  const movementsRef = collection(db, 'financial_movements')
  const q = query(
    movementsRef,
    where('branchId', '==', branchId),
    where('shiftId', '==', shiftId)
  )

  return onSnapshot(
    q,
    (snapshot) => {
      const list: FinancialMovement[] = []
      snapshot.forEach((d) => {
        const data = d.data() as FinancialMovement
        if (data.shiftId !== shiftId || data.branchId !== branchId) return
        const raw = d.data()
        const time = [raw.timestamp, raw.createdAtIso, raw.createdAt, raw.paidAtIso, raw.timestampIso]
          .map(value => value?.toDate?.() ?? (typeof value === 'string' || typeof value === 'number' ? new Date(value) : null))
          .find(date => date && Number.isFinite(date.getTime()))
        list.push({ ...data, id:d.id, timestamp: time?.toISOString() || '',
          concept:data.concept || data.description || raw.receiptNumber || 'Sin concepto',
          amountCents:data.amountCents ?? Math.round(Number(raw.amountBob || 0) * 100) })
      })

      // Ordenar cronológico inverso por timestamp
      list.sort((a, b) => {
        const timeA = a.timestamp ? new Date(a.timestamp).getTime() : 0
        const timeB = b.timestamp ? new Date(b.timestamp).getTime() : 0
        return timeB - timeA
      })

      onUpdate(list)
    },
    (err) => {
      console.warn('[cashService] Error al suscribir a movimientos del turno:', err)
      if (onError) onError(err)
    }
  )
}

/**
 * Suscribe reactivamente al historial de turnos de una sucursal o global (para administración y tesorería).
 */
export function subscribeBranchShiftHistory(
  branchId: string,
  onUpdate: (shifts: CashShift[]) => void,
  onError?: (err: Error) => void
): () => void {
  const shiftsRef = collection(db, 'cash_shifts')
  let q

  if (branchId === 'all') {
    q = query(shiftsRef, limit(60))
  } else {
    q = query(
      shiftsRef,
      where('branchId', '==', branchId),
      limit(60)
    )
  }

  return onSnapshot(
    q,
    (snapshot) => {
      const list: CashShift[] = []
      snapshot.forEach((d) => {
        const data = d.data() as CashShift
        list.push({
          ...data,
          id: d.id,
          shiftNumber: data.shiftNumber || d.id,
        })
      })

      // Ordenar por openedAt descendente
      list.sort((a, b) => {
        const timeA = a.openedAt ? new Date(a.openedAt).getTime() : 0
        const timeB = b.openedAt ? new Date(b.openedAt).getTime() : 0
        return timeB - timeA
      })

      onUpdate(list)
    },
    (err) => {
      console.warn('[cashService] Error al suscribir a historial de turnos:', err)
      if (onError) onError(err)
    }
  )
}

/**
 * Consulta paginada real de turnos de caja basada en cursores (startAfter) y orderBy('openedAt', 'desc').
 * Permite paginación infinita / hacia adelante de manera determinística en Firestore.
 */
export async function fetchBranchShiftsPage(
  branchId: string,
  pageSize = 15,
  cursorDoc?: QueryDocumentSnapshot | null,
  operatorUid?: string
): Promise<{
  shifts: CashShift[]
  lastDoc: QueryDocumentSnapshot | null
  hasMore: boolean
}> {
  const shiftsRef = collection(db, 'cash_shifts')
  let q

  if (branchId === 'all') {
    if (operatorUid && cursorDoc) {
      q = query(shiftsRef, where('operatorUid', '==', operatorUid), orderBy('openedAt', 'desc'), startAfter(cursorDoc), limit(pageSize))
    } else if (operatorUid) {
      q = query(shiftsRef, where('operatorUid', '==', operatorUid), orderBy('openedAt', 'desc'), limit(pageSize))
    } else if (cursorDoc) {
      q = query(shiftsRef, orderBy('openedAt', 'desc'), startAfter(cursorDoc), limit(pageSize))
    } else {
      q = query(shiftsRef, orderBy('openedAt', 'desc'), limit(pageSize))
    }
  } else {
    const filters = [where('branchId', '==', branchId)]
    if (operatorUid) filters.push(where('operatorUid', '==', operatorUid))
    if (cursorDoc) {
      q = query(
        shiftsRef,
        ...filters,
        orderBy('openedAt', 'desc'),
        startAfter(cursorDoc),
        limit(pageSize)
      )
    } else {
      q = query(
        shiftsRef,
        ...filters,
        orderBy('openedAt', 'desc'),
        limit(pageSize)
      )
    }
  }

  const snap = await getDocs(q)
  const shifts: CashShift[] = []
  snap.forEach((d) => {
    const data = d.data() as CashShift
    shifts.push({
      ...data,
      id: d.id,
      shiftNumber: data.shiftNumber || d.id,
    })
  })

  const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null
  const hasMore = snap.docs.length === pageSize

  return { shifts, lastDoc, hasMore }
}
