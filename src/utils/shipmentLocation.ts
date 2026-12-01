import type { Shipment } from '../types/index.ts'

const branchCities: Record<string, string> = {
  punata: 'Punata',
  cochabamba: 'Cochabamba',
}

/** Completa las ciudades de guías antiguas sin alterar los datos guardados. */
export function withShipmentCities(shipment: Shipment): Shipment {
  return {
    ...shipment,
    originCity: shipment.originCity || branchCities[shipment.originBranchId] || shipment.originBranchId,
    destinationCity: shipment.destinationCity || branchCities[shipment.destinationBranchId] || shipment.destinationBranchId,
  }
}
