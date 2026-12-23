import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildShipmentTicketTemplateHtml } from '../../src/adapters/printing/shipmentTicketTemplateRenderer.ts'
import { DEFAULT_SHIPMENT_TICKET_TEMPLATE } from '../../src/services/printing/ticketTemplates.ts'
import { createSyntheticShipmentTicket } from '../../src/services/printing/syntheticShipmentTicket.ts'
import { THERMAL_TICKET_LOGO, ticketLogoCss, ticketLogoUrl } from '../../src/adapters/printing/ticketLogoPresentation.ts'

const thermalLogoPath = resolve('public/brand/expreso-punata-logo-thermal.png')

test('thermal presentation preserves custom logos and keeps office logos unchanged', () => {
  const official = '/brand/expreso-punata-logo.webp'
  const custom = 'https://example.invalid/logo.png'
  assert.equal(ticketLogoUrl(official, true), THERMAL_TICKET_LOGO)
  assert.equal(ticketLogoUrl(official, false), official)
  assert.equal(ticketLogoUrl(custom, true), custom)
  assert.equal(ticketLogoUrl(undefined, true), undefined)
  for (const paper of ['58mm', '80mm'] as const) {
    assert.match(ticketLogoCss(paper), /max-width:100%;height:auto;.*object-fit:contain;margin:0 auto/)
  }
})

test('thermal shipment guides use the clean thermal logo and larger proportional dimensions', async () => {
  assert.ok(existsSync(thermalLogoPath), 'thermal logo asset must exist')
  const png = readFileSync(thermalLogoPath)
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])

  const doc = createSyntheticShipmentTicket()
  doc.logoUrl = '/brand/expreso-punata-logo.webp'

  const html58 = await buildShipmentTicketTemplateHtml(doc, '58mm', DEFAULT_SHIPMENT_TICKET_TEMPLATE, { includeLogo: true })
  assert.match(html58, /src="\/brand\/expreso-punata-logo-thermal\.png"/)
  assert.match(html58, /width:46mm;max-width:100%;height:auto;max-height:26mm;object-fit:contain/)
  assert.match(html58, /html,body\{margin:0;padding:0;width:58mm/)
  assert.doesNotMatch(html58, /src="\/brand\/expreso-punata-logo\.webp"/)

  const html80 = await buildShipmentTicketTemplateHtml(doc, '80mm', DEFAULT_SHIPMENT_TICKET_TEMPLATE, { includeLogo: true })
  assert.match(html80, /src="\/brand\/expreso-punata-logo-thermal\.png"/)
  assert.match(html80, /width:64mm;max-width:100%;height:auto;max-height:36mm;object-fit:contain/)
  assert.match(html80, /html,body\{margin:0;padding:0;width:80mm/)
})
