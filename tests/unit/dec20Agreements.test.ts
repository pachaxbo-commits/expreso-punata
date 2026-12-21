import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getFriendlyShipmentStatusLabel,
  isAllowedNewDeliveryType,
  isShipmentPendingDestinationReception,
  isShipmentReadyForCounterDelivery,
  normalizeMobileKey,
  normalizePlateKey,
  validateContactPhones,
  validateOptionalPhone,
  validatePersonIdentity,
} from '../../src/domain/shipmentValidation.ts'
import { getDeliveryTypeLabel } from '../../src/domain/deliveryType.ts'
import { extractCustomerSuggestions } from '../../src/services/shipmentService.ts'
import {
  createDefaultDocumentTemplate,
  DEFAULT_SWORN_DECLARATION_TEXT,
  normalizeDocumentTemplate,
} from '../../src/services/printing/documentTemplates.ts'
import { buildDocumentTemplateHtml } from '../../src/adapters/printing/documentTemplateRenderer.ts'
import { buildEscPosTemplateDocument } from '../../src/adapters/printing/rawbtPrinterAdapter.ts'
import { buildMemberFichaPrintPayload, buildUnionMemberFichaPdf, buildUnionMemberFichaRows, MEMBER_FICHA_ADMIN_NOTICE } from '../../src/services/unionMemberFichaPdfService.ts'
import { buildShipmentsExportModel, type ShipmentsReportResult } from '../../src/services/reportService.ts'
import { getDailyNavigationTabIds } from '../../src/app/navigation.ts'
import { formatAlternateContact, formatDriverLicenseCategory } from '../../src/modules/union/memberMetadata.ts'
import { buildUnionRosterEntries } from '../../src/services/unionRosterPdfService.ts'
import { buildPassengerTicketPairHtml } from '../../src/services/passengerTicketPrintService.ts'
import type { PassengerTicketOperation, Shipment, UnionMember } from '../../src/types/index.ts'
import type { UnifiedDocumentPayload } from '../../src/types/printing.ts'

test('validación de teléfonos opcionales y CI obligatorio en encomiendas', () => {
  assert.equal(validateOptionalPhone('').valid, true)
  assert.equal(validateOptionalPhone('71712345').valid, true)
  assert.equal(validateOptionalPhone('+591 717-12345').valid, true)
  assert.equal(validateOptionalPhone('123').valid, false)
  assert.equal(validateOptionalPhone('717abc45').valid, false)

  // Solo remitente con teléfono -> válido sin confirmación
  assert.equal(validateContactPhones('71712345', '', false).valid, true)
  // Solo destinatario con teléfono -> válido sin confirmación
  assert.equal(validateContactPhones('', '76543210', false).valid, true)
  // Ninguno con teléfono -> requiere confirmación expresa
  const missingConfirm = validateContactPhones('', '', false)
  assert.equal(missingConfirm.valid, false)
  assert.equal(missingConfirm.requiresConfirmation, true)
  // Ninguno con teléfono + confirmación expresa -> válido
  assert.equal(validateContactPhones('', '', true).valid, true)

  // Nombre y CI obligatorios
  assert.equal(validatePersonIdentity({ name: 'Ana Pérez', docNumber: '4567890', phone: '' }, 'remitente').valid, true)
  assert.equal(validatePersonIdentity({ name: 'Ana Pérez', docNumber: '', phone: '71712345' }, 'remitente').valid, false)
  assert.equal(validatePersonIdentity({ name: 'A', docNumber: '4567890', phone: '' }, 'remitente').valid, false)
})

test('modalidad direct_driver bloqueada para nuevas guías pero legible en históricas', () => {
  assert.equal(isAllowedNewDeliveryType('agency'), true)
  assert.equal(isAllowedNewDeliveryType('home'), true)
  assert.equal(isAllowedNewDeliveryType('direct_driver'), false)
  assert.equal(getDeliveryTypeLabel('direct_driver'), 'Conductor en Ruta')
})

test('normalización de placas/móviles y estados comprensibles', () => {
  assert.equal(normalizePlateKey(' 4055-xyz '), '4055XYZ')
  assert.equal(normalizeMobileKey(' m-14 '), 'M14')
  assert.equal(isShipmentPendingDestinationReception('received'), true)
  assert.equal(isShipmentPendingDestinationReception('received_at_dest'), false)
  assert.equal(isShipmentReadyForCounterDelivery('received_at_dest'), true)
  assert.equal(isShipmentReadyForCounterDelivery('received'), false)
  assert.equal(getFriendlyShipmentStatusLabel('received', { isDestination: true }), 'Por recibir')
  assert.equal(getFriendlyShipmentStatusLabel('received', { isOrigin: true }), 'Registrada (por recibir en destino)')
})

test('autocompletado incluye clientes sin teléfono y conserva CI', () => {
  const sampleShipment = {
    id: 'PUN202600001',
    trackingCode: 'PUN202600001',
    sender: { name: 'María López', phone: '', docType: 'CI', docNumber: '5544332' },
    recipient: { name: 'Pedro Torrico', phone: '71234567', docType: 'CI', docNumber: '8877665' },
  } as unknown as Shipment

  const suggestions = extractCustomerSuggestions([sampleShipment])
  assert.equal(suggestions.length, 2)
  assert.equal(suggestions[0].docNumber, '5544332')
  assert.equal(suggestions[0].phone, '')
})

test('declaración jurada aparece en ambas copias 58/80 mm, ESC/POS y admite texto editable', async () => {
  const customText = 'Texto institucional personalizado para pruebas de declaración de contenido.'
  const template = normalizeDocumentTemplate('shipment_guide', {
    ...createDefaultDocumentTemplate('shipment_guide'),
    swornDeclarationText: customText,
  })
  const doc: UnifiedDocumentPayload = {
    documentType: 'shipment_guide',
    title: 'GUÍA OFICIAL DE ENCOMIENDA',
    subtitle: 'Punata → Cochabamba',
    branchId: 'punata',
    branchName: 'Agencia Punata',
    documentNumber: 'PUN202600010',
    trackingCode: 'PUN202600010',
    timestampIso: '2026-12-21T15:00:00.000Z',
    operatorName: 'Secretaria Punata',
    sender: { name: 'Ana', phone: '' },
    recipient: { name: 'Luis', phone: '70001122' },
    items: [{ description: 'Caja', quantity: 1, totalBob: 20 }],
    financials: { subtotalBob: 20, totalBob: 20, amountCents: 2000, paymentTiming: 'origin_paid', paymentStatus: 'paid' },
  }

  for (const width of ['58mm', '80mm'] as const) {
    const html = await buildDocumentTemplateHtml(doc, width, template, { includeQr: false })
    assert.match(html, new RegExp(customText))
    assert.equal(html.split(customText).length - 1, 2, `debe aparecer en ambas copias (${width})`)
    assert.match(html, /NO CONSTITUYE FACTURA FISCAL/)
  }

  // Migración de plantilla legada sin swornDeclarationText usa el texto oficial predeterminado
  const legacy = normalizeDocumentTemplate('shipment_guide', {
    documentType: 'shipment_guide',
    paperFormat: '80mm',
    marginsMm: 2,
    fontSize: 'normal',
    separator: 'dashed',
    secondCopyEnabled: true,
    cutBetweenCopies: 'page_break',
    cutAtEnd: 'driver',
    cutPreference: 'partial',
    copies: [
      { label: 'CLIENTE', visibleFields: ['title', 'tracking', 'timestamp', 'route', 'footer'], order: ['title', 'tracking', 'timestamp', 'route', 'footer'], showBranchContact: true, showLogo: false, fieldStyles: {}, compact: false },
      { label: 'COPIA AGENCIA', visibleFields: ['title', 'tracking', 'timestamp', 'route', 'footer'], order: ['title', 'tracking', 'timestamp', 'route', 'footer'], showBranchContact: false, showLogo: false, fieldStyles: {}, compact: true },
    ],
  })
  assert.equal(legacy.swornDeclarationText, DEFAULT_SWORN_DECLARATION_TEXT)
  assert.equal(legacy.copies[0].visibleFields.includes('swornDeclaration'), true)
  assert.equal(legacy.copies[1].visibleFields.includes('swornDeclaration'), true)

  const escpos = buildEscPosTemplateDocument(doc, '80mm', template, { includeQr: false }).toBase64()
  const rawText = Buffer.from(escpos, 'base64').toString('latin1')
  assert.match(rawText, /Texto institucional personalizado/)
})

test('ficha individual de afiliado genera PDF formal diferenciado del extracto', () => {
  const member: UnionMember = {
    id: 'mem-1',
    memberNumber: 'SOC-001',
    fullName: 'Juan Carlos Rojas',
    ci: '4567890',
    phone: '71700011',
    branchId: 'punata',
    category: 'propietario_transporte',
    status: 'active',
    monthlyFeeCents: 5000,
    monthlyFeeBob: 50,
    joinedAt: '2024-01-10',
    createdAtIso: '2024-01-10T10:00:00.000Z',
    updatedAtIso: '2024-01-10T10:00:00.000Z',
  }
  const pdf = buildUnionMemberFichaPdf(member, { operatorName: 'Secretaria Punata' })
  assert.equal(pdf.getNumberOfPages(), 1)
  const rawBuffer = Buffer.from(pdf.output('arraybuffer'))
  assert.equal(rawBuffer.subarray(0, 5).toString('latin1'), '%PDF-')
  assert.ok(rawBuffer.length > 1000)

  const rawPage = pdf.internal.pages[1]
  const pageText = Array.isArray(rawPage) ? rawPage.join('\n') : String(rawPage || '')
  assert.match(pageText, /FICHA INDIVIDUAL DE AFILIADO/)
  assert.match(pageText, /Juan Carlos Rojas/)
  assert.match(pageText, new RegExp(MEMBER_FICHA_ADMIN_NOTICE.slice(0, 30)))

  const rows = buildUnionMemberFichaRows(member)
  assert.ok(rows.some((r) => r.label === 'Nombre completo' && r.value === 'Juan Carlos Rojas'))
  const payload = buildMemberFichaPrintPayload(member, 'Secretaria Punata', 'punata')
  assert.equal(payload.documentType, 'member_profile_sheet')
  assert.match((payload.footerNotes || []).join(' '), /No constituye extracto financiero/)
})

test('modelo de exportación de encomiendas evita dobles conteos y separa cobros por agencia', () => {
  const report: ShipmentsReportResult = {
    success: true,
    reportType: 'shipments',
    dateRange: { startIso: '2026-12-21T00:00:00.000Z', endIso: '2026-12-21T23:59:59.000Z' },
    branchId: 'punata',
    summary: {
      totalShipments: 2,
      emittedCount: 1,
      destinedCount: 1,
      totalPackages: 3,
      totalWeightKg: 5,
      totalBilledCents: 5000,
      totalBilledBob: 50,
      totalCollectedCents: 5000,
      totalCollectedBob: 50,
      agencyCollectedCents: 2000,
      agencyCollectedBob: 20,
      originPaidCollectedCents: 2000,
      destinationCodCollectedCents: 0,
      otherAgencyCollectedCents: 3000,
      totalPendingCodCents: 0,
      totalPendingCodBob: 0,
      averageTurnaroundHours: 2,
      byStatus: {},
      byRoute: {},
      byPaymentCondition: {},
      byPaymentMethod: {},
    },
    pagination: { page: 1, pageSize: 100, totalRecords: 2, totalPages: 1 },
    records: [
      {
        id: 'PUN1',
        trackingCode: 'PUN1',
        senderName: 'A',
        recipientName: 'B',
        originBranchId: 'punata',
        destinationBranchId: 'cochabamba',
        mobileNumber: '12',
        vehiclePlate: '4055-EPN',
        driverName: 'Juan',
        status: 'received',
        paymentTiming: 'origin_paid',
        paymentStatus: 'paid',
        amountCents: 2000,
        amountBob: 20,
        collectedBranchId: 'punata',
        collectedBySelectedBranchCents: 2000,
        totalPackages: 1,
        totalWeightKg: 2,
        createdAt: '2026-12-21T10:00:00.000Z',
      },
      // Duplicado simulado: debe ignorarse
      {
        id: 'PUN1',
        trackingCode: 'PUN1',
        senderName: 'A',
        recipientName: 'B',
        originBranchId: 'punata',
        destinationBranchId: 'cochabamba',
        status: 'received',
        paymentTiming: 'origin_paid',
        paymentStatus: 'paid',
        amountCents: 2000,
        amountBob: 20,
        totalPackages: 1,
        totalWeightKg: 2,
        createdAt: '2026-12-21T10:00:00.000Z',
      },
      {
        id: 'CBB1',
        trackingCode: 'CBB1',
        senderName: 'C',
        recipientName: 'D',
        originBranchId: 'cochabamba',
        destinationBranchId: 'punata',
        status: 'delivered',
        paymentTiming: 'origin_paid',
        paymentStatus: 'paid',
        amountCents: 3000,
        amountBob: 30,
        collectedBranchId: 'cochabamba',
        collectedBySelectedBranchCents: 0,
        totalPackages: 2,
        totalWeightKg: 3,
        createdAt: '2026-12-21T11:00:00.000Z',
      },
    ],
  }

  const model = buildShipmentsExportModel(report, 'punata')
  assert.equal(model.uniqueRecords.length, 2)
  assert.equal(model.rows.length, 2)
  assert.equal(model.rows[0][10], '20.00') // Cobrado en Punata
  assert.equal(model.rows[1][10], '0.00') // Cobrado en Cochabamba
  assert.equal(getDailyNavigationTabIds('secretaria').includes('manifests'), false)
  assert.equal(getDailyNavigationTabIds('secretaria').includes('commissions'), false)
})

test('afiliados: parentesco de teléfono alternativo y categoría de licencia A/B/C en ficha y padrón', () => {
  assert.equal(formatAlternateContact('', 'madre', ''), 'No registrado')
  assert.equal(formatAlternateContact('71700011', null, null), '71700011 — No especificado')
  assert.equal(formatAlternateContact('71700011', 'madre', null), '71700011 — Madre')
  assert.equal(formatAlternateContact('71700011', 'otros', 'Tío'), '71700011 — Otros (Tío)')
  assert.equal(formatDriverLicenseCategory(null), 'No registrada')
  assert.equal(formatDriverLicenseCategory('A'), 'Categoría A')
  assert.equal(formatDriverLicenseCategory('B'), 'Categoría B')
  assert.equal(formatDriverLicenseCategory('C'), 'Categoría C')

  const member: UnionMember = {
    id: 'mem-meta-1',
    memberNumber: 'SOC-101',
    fullName: 'Pedro Quispe',
    ci: '4561230',
    phone: '71711111',
    alternatePhone: '71722222',
    alternatePhoneRelationship: 'madre',
    driverLicenseCategory: 'B',
    branchId: 'punata',
    category: 'conductor',
    status: 'active',
    monthlyFeeBob: 50,
    monthlyFeeCents: 5000,
    joinedAt: '2024-01-10',
  }

  const rows = buildUnionMemberFichaRows(member)
  assert.ok(rows.some((r) => r.label === 'Contacto alternativo' && r.value === '71722222 — Madre'))
  assert.ok(rows.some((r) => r.label === 'Categoría de licencia' && r.value === 'Categoría B'))

  const pdf = buildUnionMemberFichaPdf(member, { operatorName: 'Secretaría' })
  const rawPage = pdf.internal.pages[1]
  const pageText = Array.isArray(rawPage) ? rawPage.join('\n') : String(rawPage || '')
  assert.match(pageText, /71722222/)
  assert.match(pageText, /Madre/)
  assert.match(pageText, /Categoría B|Categoría B/)

  const payload = buildMemberFichaPrintPayload(member, 'Secretaría', 'punata')
  assert.ok(payload.items?.some((item) => item.description.includes('71722222 — Madre')))
  assert.ok(payload.items?.some((item) => item.description.includes('Categoría B')))

  const [rosterEntry] = buildUnionRosterEntries([{ ...member, children: [] }])
  assert.ok(rosterEntry.fields.some((f) => f.label === 'Contacto alternativo' && f.value === '71722222 — Madre'))
  assert.ok(rosterEntry.fields.some((f) => f.label === 'Categoría de licencia' && f.value === 'Categoría B'))

  // Compatibilidad con afiliado antiguo sin nuevos campos
  const legacyRows = buildUnionMemberFichaRows({
    ...member,
    alternatePhone: '',
    alternatePhoneRelationship: undefined,
    driverLicenseCategory: undefined,
  })
  assert.ok(legacyRows.some((r) => r.label === 'Contacto alternativo' && r.value === 'No registrado'))
  assert.ok(legacyRows.some((r) => r.label === 'Categoría de licencia' && r.value === 'No registrada'))
})

test('pasajes: comprobante 58/80 mm incluye conductor, móvil, agencia recaudadora y bloquea QR pendiente', async () => {
  const verifiedOp: PassengerTicketOperation = {
    id: 'PJE-0123456789ABCDEF0123',
    operationNumber: 'PAS-PUN-2026-000001',
    ticketCode: 'PJE-0123456789ABCDEF0123',
    branchId: 'punata',
    originBranchId: 'punata',
    destinationBranchId: 'cochabamba',
    travelDate: '2026-12-27',
    driverUid: 'drv_sin_auth_1',
    driverId: 'drv_sin_auth_1',
    driverHasAuthAccount: false,
    driverRecordType: 'administrative',
    driverName: 'Juan Mamani Sin Auth',
    vehicleId: 'veh_12',
    vehiclePlate: '4055-EPN',
    vehicleMobileNumber: '12',
    passengerName: 'Pasajero Prueba',
    quantity: 2,
    unitAmountCents: 1500,
    totalAmountCents: 3000,
    paymentMethod: 'qr',
    paymentStatus: 'paid_verified',
    paymentVerificationStatus: 'verified',
    paymentReference: 'QR-REF-001',
    paymentConfirmedAmountCents: 3000,
    paymentVerifiedAtIso: '2026-12-27T14:00:00.000Z',
    settlementStatus: 'pending_delivery',
    pendingSettlementCents: 3000,
    useStatus: 'pending_boarding',
    usedCount: 0,
    createdAtIso: '2026-12-27T13:55:00.000Z',
    createdByUid: 'sec-pun',
    createdByName: 'Secretaría Punata',
    updatedAtIso: '2026-12-27T14:00:00.000Z',
  }

  for (const paperWidth of [58, 80] as const) {
    const fallbackHtml = await buildPassengerTicketPairHtml(verifiedOp, {
      paperWidth,
      companyName: 'EXPRESO PUNATA',
      branchName: 'Agencia Punata',
    })
    assert.match(fallbackHtml, new RegExp(`size:${paperWidth}mm auto`))
    assert.match(fallbackHtml, /EXPRESO PUNATA/)
    assert.match(fallbackHtml, /PASAJE PAGADO/)
    assert.match(fallbackHtml, /Juan Mamani Sin Auth/)
    assert.match(fallbackHtml, /Móvil 12 · 4055-EPN/)
    assert.match(fallbackHtml, /Agencia Punata/)
    assert.match(fallbackHtml, /QR VERIFICADO/)
    assert.equal((fallbackHtml.match(/data-ticket-copy=/g) || []).length, 2)

    const tpl = createDefaultDocumentTemplate('passenger_ticket')
    const tplHtml = await buildPassengerTicketPairHtml(verifiedOp, {
      paperWidth,
      reprint: true,
      companyName: 'EXPRESO PUNATA',
      branchName: 'Agencia Punata',
      documentTemplate: tpl,
    })
    assert.match(tplHtml, /Juan Mamani Sin Auth/)
    assert.match(tplHtml, /Móvil 12 · 4055-EPN/)
    assert.match(tplHtml, /DUPLICADO · REIMPRESIÓN/)
    assert.match(tplHtml, /Agencia recaudadora: Agencia Punata/)
    assert.equal((tplHtml.match(/data-ticket-copy=/g) || []).length, 2)
  }

  await assert.rejects(() =>
    buildPassengerTicketPairHtml({ ...verifiedOp, paymentStatus: 'pending_verification', paymentVerificationStatus: 'pending' }),
  )
})
