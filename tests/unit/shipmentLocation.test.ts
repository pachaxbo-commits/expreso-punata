import test from 'node:test'
import assert from 'node:assert/strict'
import { withShipmentCities } from '../../src/utils/shipmentLocation.ts'
import type { Shipment } from '../../src/types/index.ts'

test('completa la ruta de guías antiguas sin mutar el registro', () => {
  const stored = { originBranchId: 'punata', destinationBranchId: 'cochabamba' } as Shipment
  const display = withShipmentCities(stored)
  assert.equal(display.originCity, 'Punata')
  assert.equal(display.destinationCity, 'Cochabamba')
  assert.equal(stored.originCity, undefined)
})

test('conserva las ciudades ya registradas', () => {
  const stored = {
    originBranchId: 'punata', destinationBranchId: 'cochabamba',
    originCity: 'Punata', destinationCity: 'Cochabamba',
  } as Shipment
  assert.deepEqual(withShipmentCities(stored), stored)
})
