import type { ParcelShipmentStatus, ShipmentIncidentType } from '../types/index.ts'

export type ReportedIncidentType = Extract<ShipmentIncidentType, ParcelShipmentStatus> | 'exceptional_delivery'

/** Keep the terminal delivery state when an incident is filed afterwards. */
export function shipmentStatusAfterIncident(
  currentStatus: ParcelShipmentStatus,
  incidentType: ReportedIncidentType,
): ParcelShipmentStatus {
  if (currentStatus === 'delivered') return 'delivered'
  return incidentType === 'exceptional_delivery' ? 'delivered' : incidentType
}
