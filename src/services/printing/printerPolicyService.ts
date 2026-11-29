import { observedHttpsCallable as httpsCallable } from '../../firebase/observedCallable.ts'
import { functions } from '../../firebase/config.ts'

export interface OfficialPrinterSettings {
  defaultPaperFormat: '58mm' | '80mm'
  allowCut: boolean
  defaultGuideCopies: 1 | 2
}
export interface OfficialPrinterPolicy {
  branchId: 'punata' | 'cochabamba'
  settings: OfficialPrinterSettings
  version: number
  canEdit: boolean
  history: { version: number; timestampIso: string; uid: string; reason: string }[]
}

export async function loadOfficialPrinterPolicy(branchId: string): Promise<OfficialPrinterPolicy> {
  const call = httpsCallable<{ branchId: string }, OfficialPrinterPolicy>(functions, 'getOfficialPrinterPolicy')
  return (await call({ branchId })).data
}

export async function saveOfficialPrinterPolicy(input: { branchId: string; settings: OfficialPrinterSettings; expectedVersion: number; reason: string }): Promise<{ success: boolean; version: number }> {
  const call = httpsCallable<typeof input, { success: boolean; version: number }>(functions, 'saveOfficialPrinterPolicy')
  return (await call(input)).data
}
