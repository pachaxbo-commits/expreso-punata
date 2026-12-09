import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildShipmentTicketTemplateHtml } from '../../src/adapters/printing/shipmentTicketTemplateRenderer.ts'
import { DEFAULT_SHIPMENT_TICKET_TEMPLATE } from '../../src/services/printing/ticketTemplates.ts'
import { createSyntheticShipmentTicket } from '../../src/services/printing/syntheticShipmentTicket.ts'

const thermalLogoPath = resolve('public/brand/expreso-punata-logo-thermal.png')

test('thermal shipment guides use the clean thermal logo and larger proportional dimensions', async () => {
  assert.ok(existsSync(thermalLogoPath), 'thermal logo asset must exist')
  const png = readFileSync(thermalLogoPath)
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])

  const doc = createSyntheticShipmentTicket()
  doc.logoUrl = '/brand/expreso-punata-logo.webp'

  const html58 = await buildShipmentTicketTemplateHtml(doc, '58mm', DEFAULT_SHIPMENT_TICKET_TEMPLATE, { includeLogo: true })
  assert.match(html58, /src="\/brand\/expreso-punata-logo-thermal\.png"/)
  assert.match(html58, /max-width:44mm;max-height:23mm;object-fit:contain/)
  assert.match(html58, /html,body\{margin:0;padding:0;width:58mm/)
  assert.doesNotMatch(html58, /src="\/brand\/expreso-punata-logo\.webp"/)

  const html80 = await buildShipmentTicketTemplateHtml(doc, '80mm', DEFAULT_SHIPMENT_TICKET_TEMPLATE, { includeLogo: true })
  assert.match(html80, /src="\/brand\/expreso-punata-logo-thermal\.png"/)
  assert.match(html80, /max-width:58mm;max-height:30mm;object-fit:contain/)
  assert.match(html80, /html,body\{margin:0;padding:0;width:80mm/)
})
