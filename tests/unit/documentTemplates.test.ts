import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildDocumentTemplateHtml } from '../../src/adapters/printing/documentTemplateRenderer.ts'
import { buildDocumentHtml } from '../../src/adapters/printing/browserDialogPrinterAdapter.ts'
import { createDefaultDocumentTemplate, normalizeDocumentTemplate, shouldIncludeDocumentLogo } from '../../src/services/printing/documentTemplates.ts'
import { DOCUMENT_PRINT_CATALOG } from '../../src/services/printing/printCatalog.ts'
import { buildPassengerTicketPairHtml } from '../../src/services/passengerTicketPrintService.ts'
import { buildEscPosTemplateDocument } from '../../src/adapters/printing/rawbtPrinterAdapter.ts'
import type { DocumentPrintType, UnifiedDocumentPayload } from '../../src/types/printing.ts'
import { EXPRESO_PUNATA_LOGO_DATA_URL, INITIAL_BRANCHES, OFFICIAL_AGENCY_CONTACTS, OFFICIAL_MOBILE_PHONES } from '../../src/domain/expresoPunataConfig.ts'

const sample = (documentType: DocumentPrintType): UnifiedDocumentPayload => ({
  documentType, title: 'COMPROBANTE DE PRUEBA', subtitle: 'Punata → Cochabamba', branchId: 'punata', branchName: 'Agencia Punata',
  companyName: 'EXPRESO PUNATA', branchAddress: 'Dirección de prueba', branchPhone: '00000000', documentNumber: 'EP-TEST-001', trackingCode: 'EP-TEST-001',
  qrContent: 'EXPRESO-PUNATA:EP-TEST-001', timestampIso: '2026-11-24T12:00:00.000Z', operatorName: 'Operadora sintética',
  sender: { name: 'Remitente de prueba' }, recipient: { name: 'Destinatario de prueba' }, items: [{ description: 'Bulto sintético', quantity: 2 }],
  financials: { subtotalBob: 20, totalBob: 20, amountCents: 2000, paymentTiming: 'origin_paid', paymentStatus: 'paid' },
  footerNotes: ['EJEMPLO SINTÉTICO'], metadata: { packageCount: 2 },
})

test('institutional contact data is official and the embedded logo matches the supplied original asset', () => {
  assert.deepEqual(OFFICIAL_AGENCY_CONTACTS, [
    { id: 'punata', name: 'Oficina Punata', address: 'Calle Bolívar y Antofagasta.', phone: '4577050' },
    { id: 'cochabamba', name: 'Oficina Cochabamba', address: 'Av. República, esquina Guayaramerín.', phone: '4569662' },
  ])
  assert.deepEqual(OFFICIAL_MOBILE_PHONES, ['67401648', '68581654', '67402367'])
  assert.equal(INITIAL_BRANCHES.find(branch => branch.id === 'punata')?.address, 'Calle Bolívar y Antofagasta.')
  assert.equal(INITIAL_BRANCHES.find(branch => branch.id === 'punata')?.phone, '4577050')
  assert.equal(INITIAL_BRANCHES.find(branch => branch.id === 'cochabamba')?.address, 'Av. República, esquina Guayaramerín.')
  assert.equal(INITIAL_BRANCHES.find(branch => branch.id === 'cochabamba')?.phone, '4569662')
  const sourceBytes = Buffer.from(EXPRESO_PUNATA_LOGO_DATA_URL.split(',')[1], 'base64')
  const publicBytes = readFileSync(new URL('../../public/brand/expreso-punata-logo.webp', import.meta.url))
  assert.deepEqual(sourceBytes, publicBytes)
})

test('catalog contains only actual thermal print paths and does not advertise reports as thermal', () => {
  assert.ok(DOCUMENT_PRINT_CATALOG.some(item => item.type === 'passenger_ticket'))
  assert.ok(DOCUMENT_PRINT_CATALOG.some(item => item.type === 'shipment_guide'))
  assert.ok(!DOCUMENT_PRINT_CATALOG.some(item => item.type === 'financial_report'))
  assert.ok(!DOCUMENT_PRINT_CATALOG.some(item => item.type === 'discrepancy_act'))
})

test('default shipment presentation is centered and the agency copy is compact and institutionally minimal', async () => {
  const template = createDefaultDocumentTemplate('shipment_guide')
  const html = await buildDocumentTemplateHtml(sample('shipment_guide'), '80mm', template)
  assert.match(html, /text-align:center/)
  assert.match(html, /COPIA AGENCIA/)
  assert.equal((html.match(/class="copy /g) || []).length, 2)
  assert.match(html, /Remitente de prueba/)
  assert.match(html, /Destinatario de prueba/)
  assert.doesNotMatch(html, /Dirección de prueba/)
  const agencySection = html.split('class="copy agency"')[1]
  assert.ok(agencySection)
  assert.doesNotMatch(agencySection, /Dirección de prueba|Teléfono institucional/)
  assert.equal(await buildDocumentHtml(sample('shipment_guide'), '80mm', { documentTemplate: template }), html)
})

test('official logo is enabled for thermal browser tickets without requiring RawBT graphics', async () => {
  assert.equal(shouldIncludeDocumentLogo(false, 'shipment_guide', '58mm', 'browser_dialog'), true)
  assert.equal(shouldIncludeDocumentLogo(false, 'shipment_guide', '58mm', 'network_tcp'), true)
  assert.equal(shouldIncludeDocumentLogo(false, 'payment_receipt', '58mm', 'browser_dialog'), true)
  assert.equal(shouldIncludeDocumentLogo(false, 'member_due_receipt', '58mm', 'browser_dialog'), true)
  assert.equal(shouldIncludeDocumentLogo(false, 'member_due_receipt', '80mm', 'browser_dialog'), true)
  assert.equal(shouldIncludeDocumentLogo(false, 'member_due_receipt', '58mm', 'rawbt_intent'), false)
  assert.equal(shouldIncludeDocumentLogo(false, 'shipment_guide', '80mm', 'browser_dialog'), true)
  assert.equal(shouldIncludeDocumentLogo(false, 'shipment_guide', '58mm', 'rawbt_intent'), false)
  assert.equal(shouldIncludeDocumentLogo(true, 'shipment_guide', '80mm', 'browser_dialog'), true)
  assert.equal(shouldIncludeDocumentLogo(false, 'payment_receipt', '58mm', 'browser_dialog', true), true)
  assert.equal(shouldIncludeDocumentLogo(false, 'payment_receipt', '80mm', 'browser_dialog', true), true)
  assert.equal(shouldIncludeDocumentLogo(false, 'payment_receipt', '58mm', 'rawbt_intent', true), false)

  const doc = sample('shipment_guide')
  doc.logoUrl = '/brand/expreso-punata-logo.webp'
  const template = createDefaultDocumentTemplate('shipment_guide')
  const includeLogo = shouldIncludeDocumentLogo(false, doc.documentType, '58mm', 'browser_dialog')
  const html = await buildDocumentHtml(doc, '58mm', { documentTemplate: template, includeLogo, copyIndex: 0 })
  assert.match(html, /<img class="logo" src="\/brand\/expreso-punata-logo-thermal\.png" alt="Logo institucional">/)
  assert.match(html, /width:46mm;max-width:100%;height:auto;max-height:26mm;object-fit:contain;margin:0 auto 1.5mm/)
  const html80 = await buildDocumentHtml(doc, '80mm', { documentTemplate: template, includeLogo: true, copyIndex: 0 })
  assert.match(html80, /width:64mm;max-width:100%;height:auto;max-height:36mm;object-fit:contain;margin:0 auto 1.5mm/)

  const duesReceipt = sample('member_due_receipt')
  duesReceipt.logoUrl = '/brand/expreso-punata-logo.webp'
  duesReceipt.title = 'RECIBO CUOTA MENSUAL'
  duesReceipt.documentNumber = 'REC-SOC-TEST-001'
  duesReceipt.subtitle = 'Período: Noviembre 2026'
  duesReceipt.recipient = { name: 'SOC-TEST-001 - Afiliado Ficticio' }
  duesReceipt.items = [{ description: 'Cuota mensual ordinaria (Noviembre 2026)', quantity: 1, totalBob: 50 }]
  duesReceipt.financials = { subtotalBob: 50, totalBob: 50, amountCents: 5000, paymentMethod: 'cash', paymentStatus: 'paid', paymentConditionLabel: 'APORTE MENSUAL CANCELADO' }
  const duesTemplate = createDefaultDocumentTemplate('member_due_receipt')
  for (const width of ['58mm', '80mm'] as const) {
    const enabled = shouldIncludeDocumentLogo(false, 'member_due_receipt', width, 'browser_dialog')
    const forcedLogoTemplate = { ...duesTemplate, paperFormat: width, copies: duesTemplate.copies.map(copy => ({ ...copy, showLogo: false })) as typeof duesTemplate.copies }
    const receiptHtml = await buildDocumentHtml(duesReceipt, width, { documentTemplate: forcedLogoTemplate, includeLogo: enabled, includeQr: false, copyIndex: 0 })
    assert.match(receiptHtml, /<img class="logo" src="\/brand\/expreso-punata-logo-thermal\.png" alt="Logo institucional">/)
    assert.match(receiptHtml, /REC-SOC-TEST-001/)
    assert.match(receiptHtml, /Bs 50\.00/)
    assert.match(receiptHtml, /Método: Efectivo/)
  }
})

test('payment receipts for sports, transport and conflicts show the thermal logo and full payment details at 58mm and 80mm', async () => {
  const template = createDefaultDocumentTemplate('payment_receipt')
  const fineReceipt = sample('payment_receipt')
  fineReceipt.title = 'COMPROBANTE DE PAGO DE MULTA'
  fineReceipt.subtitle = 'Deportes · Inasistencia ficticia'
  fineReceipt.documentNumber = 'REC-MUL-2026-00001'
  fineReceipt.logoUrl = '/brand/expreso-punata-logo.webp'
  fineReceipt.recipient = { name: 'SOC-TEST-001 - Afiliado Ficticio' }
  fineReceipt.items = [{ description: 'Deportes: Inasistencia ficticia', quantity: 1, totalBob: 15 }]
  fineReceipt.financials = { subtotalBob: 15, totalBob: 15, amountCents: 1500, paymentMethod: 'qr', paymentStatus: 'pending', paymentConditionLabel: 'PAGO PARCIAL DE MULTA' }
  fineReceipt.footerNotes = ['Saldo restante: Bs 5.00']
  fineReceipt.metadata = { unionFinePaymentReceipt: true }

  for (const width of ['58mm', '80mm'] as const) {
    const fine = { ...fineReceipt, documentType: 'union_fine_receipt' as const, metadata: {} }
    const layout = createDefaultDocumentTemplate(fine.documentType)
    const raw = new TextDecoder('windows-1252').decode(buildEscPosTemplateDocument(fine, width, layout).toBytes())
    for (const output of [raw, await buildDocumentTemplateHtml(fine, width, layout)]) {
      assert.match(output, /Afiliado multado[\s\S]*Afiliado Ficticio/)
      assert.match(output, /Entregado por[\s\S]*Recibido por/)
      assert.doesNotMatch(output, /Destinatario|bultos|Consignatario/i)
    }
    const html = await buildDocumentTemplateHtml(fineReceipt, width, { ...template, paperFormat: width }, { includeLogo: true, includeQr: false })
    assert.match(html, new RegExp(`<img class="logo" src="/brand/expreso-punata-logo-thermal\\.png"`))
    assert.match(html, /REC-MUL-2026-00001/)
    assert.match(html, /Afiliado multado/)
    assert.doesNotMatch(html, /Destinatario|bultos|Consignatario/i)
    assert.equal(html.match(/Inasistencia ficticia/g)?.length, 1)
    assert.match(html, /Entregado por.*Recibido por/)
    assert.match(html, /4577050.*4569662.*67401648/)
    assert.equal(html.match(/NO CONSTITUYE FACTURA FISCAL/g)?.length, 1)
    assert.match(html, /SOC-TEST-001 - Afiliado Ficticio/)
    assert.match(html, /Deportes: Inasistencia ficticia/)
    assert.match(html, /Bs 15\.00/)
    assert.match(html, /Saldo restante: Bs 5\.00/)
    assert.match(html, /Método: Pago QR/)
    assert.match(html, new RegExp(`size:${width} auto`))
    assert.doesNotMatch(html, /expreso-punata-logo\.webp/)
  }
})

test('field allowlist, required fields, financial alignment, 58/80 mm and optional omissions are safe', async () => {
  const sparse = sample('payment_receipt')
  sparse.sender = undefined; sparse.items = undefined; sparse.financials = undefined
  const template = normalizeDocumentTemplate('payment_receipt', {
    ...createDefaultDocumentTemplate('payment_receipt'), paperFormat: '58mm', marginsMm: 30,
    copies: [{ label: '', visibleFields: ['number', 'unknown'], fieldStyles: {}, compact: false }, { visibleFields: [], fieldStyles: {}, compact: true }],
  })
  assert.equal(template.marginsMm, 6)
  assert.ok(template.copies[0].visibleFields.includes('timestamp'))
  const html = await buildDocumentTemplateHtml(sparse, '58mm', template, { includeQr: false })
  assert.match(html, /size:58mm auto/)
  assert.match(html, /EP-TEST-001/)
  assert.doesNotMatch(html, /NaN|undefined|null|class="qr"/)
  const wide = await buildDocumentTemplateHtml(sample('payment_receipt'), '80mm', template)
  assert.match(wide, /size:80mm auto/)
  const same = await buildDocumentHtml(sample('payment_receipt'), '58mm', { documentTemplate: template, includeQr: false })
  assert.equal(same, html)
})

test('passenger ticket fields are operation-specific and keep its two distinct presentation copies', () => {
  const template = createDefaultDocumentTemplate('passenger_ticket')
  assert.equal(template.secondCopyEnabled, true)
  assert.ok(template.copies[0].visibleFields.includes('passenger'))
  assert.ok(template.copies[1].visibleFields.includes('fare'))
  assert.deepEqual(template.copies[0].visibleFields.filter(field => ['sender', 'recipient', 'tracking'].includes(field)), [])
})

test('the passenger-ticket print path uses its saved template only after server-verified payment', async () => {
  const operation = {
    id: 'synthetic-id', operationNumber: 'PAS-TEST-001', ticketCode: 'PAS-QRA-001', branchId: 'punata', originBranchId: 'punata', destinationBranchId: 'cochabamba',
    travelDate: '2026-11-25', driverUid: 'synthetic-driver', driverName: 'Conductor de prueba', vehiclePlate: 'TEST-001', vehicleMobileNumber: '99', passengerName: 'Pasajera sintética',
    quantity: 2, unitAmountCents: 2500, totalAmountCents: 5000, paymentMethod: 'qr', paymentStatus: 'paid_verified', paymentVerificationStatus: 'verified', paymentVerifiedAtIso: '2026-11-24T12:00:00.000Z',
    settlementStatus: 'pending_delivery', pendingSettlementCents: 5000, useStatus: 'pending_boarding', usedCount: 0, createdAtIso: '2026-11-24T12:00:00.000Z', createdByUid: 'synthetic-user', createdByName: 'Operadora sintética', updatedAtIso: '2026-11-24T12:00:00.000Z',
  } as const
  const template = createDefaultDocumentTemplate('passenger_ticket')
  const html = await buildPassengerTicketPairHtml(operation, { paperWidth: 58, documentTemplate: template })
  assert.match(html, /size:58mm auto/)
  assert.match(html, /Pasajera sintética/)
  assert.match(html, /PASAJE DEL CHOFER/)
  assert.match(html, /QR VERIFICADO/)
  assert.equal((html.match(/class="copy /g) || []).length, 2)
  await assert.rejects(() => buildPassengerTicketPairHtml({ ...operation, paymentStatus: 'pending_verification' }, { documentTemplate: template }))
})

test('RawBT applies both configured copies in one ESC/POS job and encodes selected partial/full cuts', () => {
  const template = createDefaultDocumentTemplate('shipment_guide')
  template.cutBetweenCopies = 'page_break'
  template.cutAtEnd = 'driver'
  template.cutPreference = 'full'
  const bytes = buildEscPosTemplateDocument(sample('shipment_guide'), '80mm', template).toBytes()
  const cuts = Array.from(bytes).filter((value, index, all) => value === 0x1d && all[index + 1] === 0x56)
  assert.equal(cuts.length, 2)
  assert.ok(Array.from(bytes).some((value, index, all) => value === 0x1d && all[index + 1] === 0x56 && all[index + 2] === 0x00))
})

test('guide blocks follow saved field order and omit disabled or empty content at both widths', async () => {
  const doc = sample('shipment_guide')
  const template = createDefaultDocumentTemplate('shipment_guide')
  for (const width of ['58mm', '80mm'] as const) {
    const options = { copyIndex: 0 as const }
    const client = await buildDocumentTemplateHtml(doc, width, template, options)
    assert.match(client, /class="ticket-block block-reference"/)
    assert.match(client, /class="ticket-block block-payment"/)
    assert.doesNotMatch(client, /class="qr"|field-senderPhone/)
    assert.equal(client, await buildDocumentHtml(doc, width, { ...options, documentTemplate: template }))
    const agency = await buildDocumentTemplateHtml(doc, width, template, { copyIndex: 1 })
    assert.match(agency, /COPIA AGENCIA/)
    for (const html of [client, agency]) {
      assert.equal((html.match(/class="copy /g) || []).length, 1)
      assert.match(html, /EP-TEST-001/)
      assert.match(html, /Bs 20\.00/)
    }
    const edited = structuredClone(template)
    edited.copies[0].visibleFields = edited.copies[0].visibleFields.filter(id => !['sender', 'recipient', 'items', 'financials', 'payment'].includes(id))
    const compact = await buildDocumentTemplateHtml(doc, width, edited, options)
    assert.doesNotMatch(compact, /class="ticket-block block-payment"|field-sender\b|field-items\b/)
    edited.copies[0].visibleFields.push('qr')
    edited.copies[0].order.push('qr')
    assert.match(await buildDocumentTemplateHtml(doc, width, edited, options), /class="qr"/)
  }
})

test('guide prints both official addresses before a single notice in each copy', async () => {
  const doc = sample('shipment_guide')
  doc.logoUrl = '/brand/expreso-punata-logo.webp'
  doc.guideAgencyAddresses = [
    { name: 'Oficina Punata', address: 'Calle Bolívar y Antofagasta.', phone: '4577050' },
    { name: 'Oficina Cochabamba', address: 'Av. República, esquina Guayaramerín.', phone: '4569662' },
  ]
  doc.guideMobilePhones = ['67401648', '68581654', '67402367']
  doc.footerNotes = ['DOCUMENTO OPERATIVO INTERNO', 'DOCUMENTO OPERATIVO INTERNO']
  doc.items = [{ description: 'Cajas', quantity: 2 }]
  const template = createDefaultDocumentTemplate('shipment_guide')
  for (const width of ['58mm', '80mm'] as const) {
    for (const copyIndex of [0, 1] as const) {
      const html = await buildDocumentHtml(doc, width, { documentTemplate: template, copyIndex, includeLogo: true })
      assert.doesNotMatch(html, /<header>[^]*?Dirección[^]*?<\/header>|Detalle \/ bultos|Condición de pago|PAGADO EN ORIGEN/)
      assert.match(html, /<img class="logo" src="\/brand\/expreso-punata-logo-thermal\.png"/)
      assert.match(html, /Detalle<\/span>.*Cajas <b>\(2\)<\/b>/)
      assert.match(html, /Oficina Punata:<\/b> Calle Bolívar y Antofagasta\. · Tel\. 4577050/)
      assert.match(html, /Oficina Cochabamba:<\/b> Av\. República, esquina Guayaramerín\. · Tel\. 4569662/)
      assert.match(html, /Celulares:<\/b> 67401648 · 68581654 · 67402367/)
      assert.match(html, /DOCUMENTO OPERATIVO INTERNO — NO CONSTITUYE FACTURA FISCAL/)
      assert.match(html, /IMPORTANTE:<\/b> Recoja su encomienda a la brevedad posible\./)
      assert.doesNotMatch(html, /72 horas|HORARIOS DE ATENCIÓN/)
      assert.equal((html.match(/AVISOS OFICIALES/g) || []).length, 1)
      assert.match(html, />Pagado</)
    }
  }
  const genericHtml = await buildDocumentHtml(doc, 'letter', { includeLogo: true })
  assert.match(genericHtml, /<img class="logo" alt="Logo institucional" src="\/brand\/expreso-punata-logo\.webp"/)
  assert.match(genericHtml, /Calle Bolívar y Antofagasta\. · Tel\. 4577050/)
  assert.match(genericHtml, /Av\. República, esquina Guayaramerín\. · Tel\. 4569662/)
  assert.match(genericHtml, /Celulares:<\/b> 67401648 · 68581654 · 67402367/)
  assert.doesNotMatch(genericHtml, /Recoja su encomienda a la brevedad posible/)
  const receiptHtml = await buildDocumentHtml(sample('payment_receipt'), 'letter')
  assert.doesNotMatch(receiptHtml, /Recoja su encomienda a la brevedad posible/)
  const rawbtText = new TextDecoder('windows-1252').decode(buildEscPosTemplateDocument(doc, '80mm', template, { includeQr: false }).toBytes())
  assert.match(rawbtText, /Oficina Punata: Calle Bolívar y Antofagasta\./)
  assert.match(rawbtText, /Oficina Cochabamba: Av\. República, esquina Guayaramerín\./)
  assert.match(rawbtText, /Tel\. 4577050[\s\S]+Tel\. 4569662/)
  assert.match(rawbtText, /Celulares: 67401648/)
  assert.match(await buildDocumentTemplateHtml(doc, '58mm', template, { copyIndex: 0 }), />Pagado</)
  doc.financials = { ...doc.financials!, paymentTiming: 'destination_cod', paymentStatus: 'pending' }
  assert.match(await buildDocumentTemplateHtml(doc, '58mm', template, { copyIndex: 0 }), />Por pagar en destino</)
})

test('cada comprobante usa sus propios campos incluso con plantillas antiguas', async () => {
  const types: DocumentPrintType[] = ['member_due_receipt','member_profile_sheet','union_fine_receipt','worker_payroll_receipt',
    'commission_voucher','general_expense_voucher','passenger_ticket','payment_receipt','cash_shift_close','driver_settlement',
    'financial_report','fixed_asset_label','test_page']
  for (const type of types) for (const paper of ['58mm','80mm'] as const) {
    const doc = { ...sample(type), recipient: {name:'PERSONA DE PRUEBA'}, sender: {name:'NOMBRE DE PRUEBA'}, items: [{description:'Concepto',quantity:1}], metadata:{packageCount:3} }
    const template = createDefaultDocumentTemplate(type)
    template.copies[0].visibleFields.push('sender','recipientPhone')
    const outputs = [await buildDocumentHtml(doc,paper),await buildDocumentTemplateHtml(doc,paper,template),
      new TextDecoder('windows-1252').decode(buildEscPosTemplateDocument(doc,paper,template).toBytes())]
    for (const html of outputs) assert.doesNotMatch(html.replace(/<!--[^]*?-->/g,''), /destinatario|consignatario|bultos|remitente|cant\/desc/i, type + paper)
  }
})
