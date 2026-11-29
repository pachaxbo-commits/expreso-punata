import test from 'node:test'
import assert from 'node:assert/strict'
import { shipmentStatusAfterIncident } from '../../src/domain/shipmentIncidentStatus.ts'

test('una incidencia posterior conserva la entrega terminal en la ficha', () => {
  assert.equal(shipmentStatusAfterIncident('delivered', 'damaged'), 'delivered')
  assert.equal(shipmentStatusAfterIncident('delivered', 'lost'), 'delivered')
  assert.equal(shipmentStatusAfterIncident('delivered', 'exceptional_delivery'), 'delivered')
})

test('la ficha refleja las transiciones de incidencias anteriores a la entrega', () => {
  assert.equal(shipmentStatusAfterIncident('received_at_dest', 'damaged'), 'damaged')
  assert.equal(shipmentStatusAfterIncident('stored', 'returned'), 'returned')
  assert.equal(shipmentStatusAfterIncident('ready_for_pickup', 'exceptional_delivery'), 'delivered')
})
