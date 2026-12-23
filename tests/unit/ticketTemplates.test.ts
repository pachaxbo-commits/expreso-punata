import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildShipmentTicketTemplateHtml } from '../../src/adapters/printing/shipmentTicketTemplateRenderer.ts'
import { createSyntheticShipmentTicket } from '../../src/services/printing/syntheticShipmentTicket.ts'
import { DEFAULT_SHIPMENT_TICKET_TEMPLATE, normalizeShipmentTicketTemplate } from '../../src/services/printing/ticketTemplates.ts'
import { printEngine } from '../../src/services/printing/printEngineService.ts'
import type { Shipment } from '../../src/types/index.ts'

test('template normalization preserves required fields and allowlists field IDs', () => {
  const template = normalizeShipmentTicketTemplate({
    ...DEFAULT_SHIPMENT_TICKET_TEMPLATE,
    marginsMm: 99,
    paperFormat: 'letter',
    customer: { ...DEFAULT_SHIPMENT_TICKET_TEMPLATE.customer, visibleFields: ['sender', 'unknown'] },
  })
  assert.equal(template.marginsMm, 6)
  assert.equal(template.paperFormat, '80mm')
  assert.deepEqual(template.customer.visibleFields, ['sender', 'createdAt', 'destination'])
})

test('preview renderer escapes custom text and synthetic content, keeps legal and institution copy', async () => {
  const doc = createSyntheticShipmentTicket('punata', '2026-11-24T12:00:00.000Z')
  doc.sender = { name: '<script>alert(1)</script>', phone: '70000001' }
  doc.title = '<img src=x onerror=alert(1)>'
  const template = normalizeShipmentTicketTemplate({
    ...DEFAULT_SHIPMENT_TICKET_TEMPLATE,
    secondCopyEnabled: true,
    customer: { ...DEFAULT_SHIPMENT_TICKET_TEMPLATE.customer, headerText: '<b>custom</b>' },
  })
  const html = await buildShipmentTicketTemplateHtml(doc, '58mm', template)
  assert.match(html, /@page\{size:58mm auto/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.match(html, /&lt;b&gt;custom&lt;\/b&gt;/)
  assert.match(html, /DOCUMENTO OPERATIVO INTERNO — NO CONSTITUYE FACTURA FISCAL/)
  assert.match(html, /Agencia Punata/)
  assert.equal((html.match(/class="ticket-copy/g) || []).length, 2)
  assert.equal((html.match(/GUÍA TEST-SINTETICO-0001/g) || []).length, 2)
  assert.equal((html.match(/Teléfono del remitente:/g) || []).length, 1)
  assert.match(html, /page-break-before:always/)
  assert.match(html, /data:image\/png;base64,/)
})

test('ticket guide preview uses the thermal logo and official contacts in both copies', async () => {
  const doc = createSyntheticShipmentTicket()
  doc.logoUrl = '/brand/expreso-punata-logo.webp'
  doc.guideAgencyAddresses = [
    { name: 'Oficina Punata', address: 'Calle Bolívar y Antofagasta.', phone: '4577050' },
    { name: 'Oficina Cochabamba', address: 'Av. República, esquina Guayaramerín.', phone: '4569662' },
  ]
  doc.guideMobilePhones = ['67401648', '68581654', '67402367']
  const template = normalizeShipmentTicketTemplate({ ...DEFAULT_SHIPMENT_TICKET_TEMPLATE, secondCopyEnabled: true })
  for (const width of ['58mm', '80mm'] as const) {
    const html = await buildShipmentTicketTemplateHtml(doc, width, template, { includeLogo: true })
    assert.match(html, new RegExp(`@page\\{size:${width} auto`))
    assert.equal((html.match(/src="\/brand\/expreso-punata-logo-thermal\.png"/g) || []).length, 2)
    assert.equal((html.match(/Calle Bolívar y Antofagasta\./g) || []).length, 2)
    assert.equal((html.match(/Av\. República, esquina Guayaramerín\./g) || []).length, 2)
    assert.equal((html.match(/67401648 · 68581654 · 67402367/g) || []).length, 2)
    assert.equal((html.match(/Recoja su encomienda a la brevedad posible\./g) || []).length, 2)
    assert.match(html, /DOCUMENTO OPERATIVO INTERNO — NO CONSTITUYE FACTURA FISCAL/)
    assert.doesNotMatch(html, /72 horas|HORARIOS DE ATENCIÓN/)
  }
})

test('thermal shipment logo is enlarged proportionally for 58 mm and 80 mm paper', async () => {
  const doc = createSyntheticShipmentTicket()
  doc.logoUrl = '/brand/expreso-punata-logo.webp'
  const template = normalizeShipmentTicketTemplate({ ...DEFAULT_SHIPMENT_TICKET_TEMPLATE, secondCopyEnabled: false })

  const html58 = await buildShipmentTicketTemplateHtml(doc, '58mm', template, { includeLogo: true })
  assert.match(html58, /width:46mm;max-width:100%;height:auto;max-height:26mm;object-fit:contain/)
  assert.match(html58, /src="\/brand\/expreso-punata-logo-thermal\.png"/)
  assert.doesNotMatch(html58, /src="\/brand\/expreso-punata-logo\.webp"/)

  const html80 = await buildShipmentTicketTemplateHtml(doc, '80mm', template, { includeLogo: true })
  assert.match(html80, /width:64mm;max-width:100%;height:auto;max-height:36mm;object-fit:contain/)
  assert.match(html80, /src="\/brand\/expreso-punata-logo-thermal\.png"/)
})

test('preview honors field visibility, order, no-QR setting, and 80 mm paper', async () => {
  const template = normalizeShipmentTicketTemplate({
    ...DEFAULT_SHIPMENT_TICKET_TEMPLATE,
    customer: { ...DEFAULT_SHIPMENT_TICKET_TEMPLATE.customer, visibleFields: ['createdAt', 'destination', 'sender'], order: ['createdAt', 'destination', 'sender'] },
  })
  const html = await buildShipmentTicketTemplateHtml(createSyntheticShipmentTicket(), '80mm', template, { includeQr: false })
  assert.match(html, /@page\{size:80mm auto/)
  assert.doesNotMatch(html, /class="qr-field"/)
  assert.ok(html.indexOf('Remitente de prueba') > html.indexOf('Destino:'))
  assert.doesNotMatch(html, /Teléfono del remitente/)
})

test('shipment guide fields come from the operation and tolerate absent optional data', async () => {
  const operation = {
    registeredByName: 'Secretaria de origen', trackingCode: 'PUN-REAL-00421', createdAtIso: '2026-11-24T12:00:00.000Z',
    sender: { name: 'Remitente operación', phone: '70123456' },
    recipient: { name: 'Destinatario operación', phone: '70987654' },
    items: [{ description: 'Bulto operativo', quantity: 3, packaging: 'Saco' }],
    packageCount: 3, totalWeightKg: 7.25, finalAmountCents: 2450,
    paymentTiming: 'origin_paid', paymentStatus: 'paid', originBranchId: 'punata',
    originCity: 'Punata real', destinationBranchId: 'cochabamba', destinationCity: 'Cochabamba real',
    deliveryType: 'home', status: 'in_transit', assignedVehicle: { driverName: 'Chofer operación' },
  } as unknown as Shipment
  const payload = printEngine.buildFromShipment(operation, 'Operadora real')
  assert.equal(payload.operatorName, 'Secretaria de origen')
  assert.throws(() => printEngine.buildFromShipment({ ...operation, originBranchId: '' }, 'Reimpresor'), /ruta válida/)
  const html = await buildShipmentTicketTemplateHtml(payload, '80mm', DEFAULT_SHIPMENT_TICKET_TEMPLATE)
  for (const value of ['PUN-REAL-00421', 'Remitente operación', 'Destinatario operación', 'Punata real', 'Cochabamba real', '3', '7.25 kg', 'Bs 24.50', 'Chofer operación', 'Entrega a domicilio', 'in_transit']) {
    assert.ok(html.includes(value), `expected operation value ${value}`)
  }

  const sparse = await buildShipmentTicketTemplateHtml({
    documentType: 'shipment_guide', title: 'Guía sintética', branchId: 'punata', branchName: 'Agencia Punata',
    documentNumber: 'SPARSE-1', timestampIso: '', operatorName: 'Operadora',
  }, '58mm', DEFAULT_SHIPMENT_TICKET_TEMPLATE)
  assert.match(sparse, /@page\{size:58mm auto/)
  assert.match(sparse, /No registrado/)
  assert.doesNotMatch(sparse, /NaN|undefined|null/)
})
