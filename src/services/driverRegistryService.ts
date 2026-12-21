import { collection, onSnapshot, query, where } from 'firebase/firestore'
import { observedHttpsCallable as httpsCallable } from '../firebase/observedCallable.ts'
import { db, functions } from '../firebase/config.ts'
import type { DriverDirectoryEntry, Vehicle } from '../types/index.ts'

export type OperationalDriverBranchScope = 'punata' | 'cochabamba' | 'both'

export interface ManageOperationalDriverInput {
  action: 'create' | 'update' | 'set_status'
  driverId?: string
  isActive?: boolean
  syncVehicleStatus?: boolean
  driverData?: {
    fullName?: string
    mobileNumber?: string
    plate?: string
    phone?: string
    branchId?: OperationalDriverBranchScope
    notes?: string
    unionMemberId?: string | null
    existingVehicleId?: string | null
    brand?: string
    model?: string
  }
}

export interface ManageOperationalDriverResult {
  success: boolean
  action: 'create' | 'update' | 'set_status'
  driverId: string
  vehicleId?: string | null
  driver?: DriverDirectoryEntry
  vehicle?: Vehicle | null
}

export function subscribeOperationalDrivers(
  onUpdate: (drivers: DriverDirectoryEntry[]) => void,
  onError?: (err: Error) => void,
  options: { includeInactive?: boolean } = {},
) {
  const base = collection(db, 'driver_directory')
  const q = options.includeInactive ? base : query(base, where('isActive', '==', true))
  return onSnapshot(
    q,
    (snapshot) => {
      const list: DriverDirectoryEntry[] = []
      snapshot.forEach((docSnap) => {
        const data = docSnap.data() as Partial<DriverDirectoryEntry>
        const driverId = data.driverId || docSnap.id
        const mobileNumber = data.mobileNumber || data.assignedMobileNumber || null
        const plate = data.plate || data.assignedVehiclePlate || null
        list.push({
          id: docSnap.id,
          driverId,
          uid: data.uid || docSnap.id,
          authUid: data.authUid ?? (data.recordType === 'auth_user' ? docSnap.id : null),
          hasAuthAccount: Boolean(data.hasAuthAccount ?? (data.authUid || data.recordType === 'auth_user')),
          recordType: data.recordType || (data.authUid ? 'auth_user' : 'administrative'),
          fullName: data.fullName || 'Conductor',
          phone: data.phone || '',
          mobileNumber,
          assignedMobileNumber: mobileNumber,
          plate,
          assignedVehiclePlate: plate,
          vehicleId: data.vehicleId || null,
          branchId: data.branchId || 'both',
          unionMemberId: data.unionMemberId || null,
          isActive: data.isActive !== false && data.status !== 'inactive',
          status: data.status || (data.isActive === false ? 'inactive' : 'active'),
          notes: data.notes || '',
          createdAtIso: data.createdAtIso,
          updatedAtIso: data.updatedAtIso,
        })
      })
      list.sort((a, b) => {
        const mobileA = a.mobileNumber || ''
        const mobileB = b.mobileNumber || ''
        if (mobileA !== mobileB) return mobileA.localeCompare(mobileB, 'es', { numeric: true })
        return a.fullName.localeCompare(b.fullName, 'es')
      })
      onUpdate(list)
    },
    (err) => {
      console.warn('[subscribeOperationalDrivers] Error Firestore:', err)
      onError?.(err)
    },
  )
}

export async function manageOperationalDriverThroughBackend(
  input: ManageOperationalDriverInput,
): Promise<ManageOperationalDriverResult> {
  const callable = httpsCallable<ManageOperationalDriverInput, ManageOperationalDriverResult>(
    functions,
    'manageOperationalDriver',
  )
  const response = await callable(input)
  return response.data
}

export interface TransportPairOption {
  key: string
  driverId: string
  driverName: string
  driverPhone: string
  hasAuthAccount: boolean
  vehicleId: string
  mobileNumber: string
  plate: string
  branchId: string
  isActive: boolean
}

function normalizeSearchText(value: string | null | undefined): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

export function buildTransportPairOptions(
  drivers: DriverDirectoryEntry[],
  vehicles: Vehicle[],
  options: { onlyActive?: boolean } = { onlyActive: true },
): TransportPairOption[] {
  const onlyActive = options.onlyActive !== false
  const activeVehiclesById = new Map<string, Vehicle>()
  for (const v of vehicles) {
    if (!onlyActive || v.status === 'active') {
      activeVehiclesById.set(v.id, v)
    }
  }

  const pairs: TransportPairOption[] = []
  const seenDriverVehicle = new Set<string>()

  for (const d of drivers) {
    if (onlyActive && !d.isActive) continue
    const driverId = d.driverId || d.uid
    const linkedVehicle =
      (d.vehicleId && activeVehiclesById.get(d.vehicleId)) ||
      Array.from(activeVehiclesById.values()).find(
        (v) =>
          (v.assignedDriverId && v.assignedDriverId === driverId) ||
          (v.assignedDriverUid && (v.assignedDriverUid === driverId || (d.authUid && v.assignedDriverUid === d.authUid))) ||
          (d.plate && v.plate.toUpperCase() === d.plate.toUpperCase()),
      )

    if (linkedVehicle) {
      const key = `${driverId}::${linkedVehicle.id}`
      if (!seenDriverVehicle.has(key)) {
        seenDriverVehicle.add(key)
        pairs.push({
          key,
          driverId,
          driverName: d.fullName,
          driverPhone: d.phone || '',
          hasAuthAccount: Boolean(d.hasAuthAccount),
          vehicleId: linkedVehicle.id,
          mobileNumber: linkedVehicle.mobileNumber,
          plate: linkedVehicle.plate,
          branchId: d.branchId || linkedVehicle.branchId || 'both',
          isActive: d.isActive && linkedVehicle.status === 'active',
        })
      }
    }
  }

  pairs.sort((a, b) => {
    const mobileCmp = a.mobileNumber.localeCompare(b.mobileNumber, 'es', { numeric: true })
    if (mobileCmp !== 0) return mobileCmp
    return a.driverName.localeCompare(b.driverName, 'es')
  })
  return pairs
}

export function filterDriversAndVehicles<
  T extends {
    fullName?: string
    driverName?: string
    mobileNumber?: string | null
    assignedMobileNumber?: string | null
    plate?: string | null
    assignedVehiclePlate?: string | null
  },
>(items: T[], queryText: string): T[] {
  const needle = normalizeSearchText(queryText)
  if (!needle) return items
  return items.filter((item) => {
    const haystack = [
      item.fullName,
      item.driverName,
      item.mobileNumber,
      item.assignedMobileNumber,
      item.plate,
      item.assignedVehiclePlate,
    ]
      .map(normalizeSearchText)
      .join(' ')
    return haystack.includes(needle)
  })
}
