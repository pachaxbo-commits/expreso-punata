export interface B4Option {
  id: string
  label: string
  active: boolean
}

export type B4CatalogKey = 'fixedAssetCategories' | 'consumableCategories' | 'workerRoles' | 'consumableUnits'

export interface B4Value {
  concept?: string
  amountCents?: number
  periodicity?: 'monthly'
  effectiveFrom?: string
  branchIds?: string[]
  category?: string
  enabled?: boolean
  fixedAssetCategories?: B4Option[]
  consumableCategories?: B4Option[]
  workerRoles?: B4Option[]
  consumableUnits?: B4Option[]
  optionalColumns?: Record<string, string[]>
  order?: 'source' | 'alphabetical'
  shipmentRegisteredVisible?: boolean
  unreadShipmentAlertsVisible?: boolean
  [key: string]: unknown
}
