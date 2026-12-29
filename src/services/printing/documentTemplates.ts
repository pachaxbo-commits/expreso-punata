import type { DocumentPrintType, PaperFormat, PrinterConnectionType, UnifiedDocumentPayload } from '../../types/printing.ts'

export function shouldIncludeDocumentLogo(
  supportsLogo: boolean,
  documentType: DocumentPrintType,
  paperFormat: PaperFormat,
  connectionType: PrinterConnectionType,
  isUnionFinePaymentReceipt = false,
): boolean {
  if (connectionType === 'browser_dialog' && (paperFormat === '58mm' || paperFormat === '80mm')) return true
  return supportsLogo || (
    documentType === 'shipment_guide' &&
    paperFormat === '58mm' &&
    (connectionType === 'browser_dialog' || connectionType === 'network_tcp')
  ) || (
    documentType === 'member_due_receipt' &&
    (paperFormat === '58mm' || paperFormat === '80mm') &&
    (connectionType === 'browser_dialog' || connectionType === 'network_tcp')
  ) || (
    isUnionFinePaymentReceipt &&
    (paperFormat === '58mm' || paperFormat === '80mm') &&
    (connectionType === 'browser_dialog' || connectionType === 'network_tcp')
  )
}

export const DEFAULT_SWORN_DECLARATION_TEXT =
  'El remitente declara bajo su responsabilidad que el contenido informado es verídico y no incluye artículos prohibidos.'

export type TemplateFieldId = 'title' | 'subtitle' | 'number' | 'tracking' | 'timestamp' | 'branch' | 'sender' | 'senderPhone' | 'recipient' | 'recipientPhone' | 'route' | 'items' | 'financials' | 'payment' | 'operator' | 'driver' | 'dispatch' | 'signatures' | 'footer' | 'qr' | 'passenger' | 'travelDate' | 'vehicle' | 'quantity' | 'fare' | 'settlement' | 'paymentVerification' | 'swornDeclaration'
export interface DocumentTemplateCopy {
  label: string
  visibleFields: TemplateFieldId[]
  order: TemplateFieldId[]
  showBranchContact: boolean
  showLogo: boolean
  fieldStyles: Partial<Record<TemplateFieldId, { bold: boolean; alignment: 'left' | 'center' | 'right' }>>
  compact: boolean
}
export interface DocumentPrintTemplate {
  documentType: DocumentPrintType
  version: number
  paperFormat: Extract<PaperFormat, '58mm' | '80mm'>
  marginsMm: number
  fontSize: 'compact' | 'normal' | 'large'
  separator: 'solid' | 'dashed' | 'none'
  secondCopyEnabled: boolean
  cutBetweenCopies: 'continuous' | 'page_break'
  cutAtEnd: 'driver' | 'none'
  cutPreference: 'partial' | 'full'
  swornDeclarationText?: string
  copies: [DocumentTemplateCopy, DocumentTemplateCopy]
}

export const TEMPLATE_FIELD_CATALOG: Array<{ id: TemplateFieldId; label: string }> = [
  { id: 'title', label: 'Título' }, { id: 'subtitle', label: 'Concepto / referencia' }, { id: 'number', label: 'Número del comprobante' }, { id: 'tracking', label: 'Número de guía' },
  { id: 'timestamp', label: 'Fecha y hora' }, { id: 'branch', label: 'Agencia' }, { id: 'sender', label: 'Remitente' },
  { id: 'recipient', label: 'Destinatario' }, { id: 'route', label: 'Origen y destino' }, { id: 'items', label: 'Detalle / bultos' },
  { id: 'senderPhone', label: 'Teléfono del remitente' }, { id: 'recipientPhone', label: 'Teléfono del destinatario' },
  { id: 'financials', label: 'Importes y totales' }, { id: 'payment', label: 'Condición de pago' }, { id: 'operator', label: 'Operador' },
  { id: 'driver', label: 'Conductor' }, { id: 'dispatch', label: 'Datos de despacho' }, { id: 'signatures', label: 'Firmas' },
  { id: 'footer', label: 'Avisos oficiales' }, { id: 'qr', label: 'QR' }, { id: 'passenger', label: 'Pasajero' },
  { id: 'travelDate', label: 'Fecha de viaje' }, { id: 'vehicle', label: 'Vehículo y móvil' }, { id: 'quantity', label: 'Cantidad de pasajes' },
  { id: 'fare', label: 'Tarifa y total' }, { id: 'settlement', label: 'Entrega al conductor' }, { id: 'paymentVerification', label: 'Verificación de pago' },
  { id: 'swornDeclaration', label: 'Declaración jurada de contenido' },
]

const COMMON: TemplateFieldId[] = ['title', 'subtitle', 'number', 'timestamp', 'branch', 'operator', 'footer']
const SCHEMAS: Record<DocumentPrintType, TemplateFieldId[]> = {
  shipment_guide: [...COMMON, 'tracking', 'sender', 'senderPhone', 'recipient', 'recipientPhone', 'route', 'items', 'financials', 'payment', 'driver', 'qr', 'swornDeclaration'],
  package_label: ['title', 'number', 'tracking', 'branch', 'items', 'qr'],
  dispatch_manifest: [...COMMON, 'route', 'items', 'financials', 'driver', 'dispatch'],
  delivery_proof: [...COMMON, 'tracking', 'sender', 'senderPhone', 'recipient', 'recipientPhone', 'route', 'items', 'signatures', 'qr'],
  payment_receipt: [...COMMON, 'recipient', 'items', 'financials', 'payment'],
  cash_shift_close: [...COMMON, 'financials', 'payment', 'items', 'signatures'],
  driver_settlement: [...COMMON, 'driver', 'items', 'financials', 'payment', 'signatures'],
  financial_report: [...COMMON, 'items', 'financials'],
  discrepancy_act: [...COMMON, 'tracking', 'sender', 'recipient', 'items', 'signatures'],
  union_fine_receipt: [...COMMON, 'recipient', 'items', 'financials', 'payment'],
  member_due_receipt: [...COMMON, 'recipient', 'items', 'financials', 'payment'],
  member_profile_sheet: [...COMMON, 'recipient', 'items'],
  worker_payroll_receipt: [...COMMON, 'recipient', 'items', 'financials', 'payment', 'signatures'],
  general_expense_voucher: [...COMMON, 'recipient', 'items', 'financials', 'payment', 'signatures'],
  commission_voucher: [...COMMON, 'recipient', 'items', 'financials', 'payment', 'signatures'],
  fixed_asset_label: ['title', 'subtitle', 'number', 'branch', 'items', 'qr', 'footer'],
  test_page: [...COMMON, 'items'],
  passenger_ticket: ['title', 'subtitle', 'number', 'timestamp', 'branch', 'passenger', 'travelDate', 'route', 'driver', 'vehicle', 'quantity', 'fare', 'paymentVerification', 'settlement', 'qr', 'footer'],
}
const REQUIRED: Partial<Record<DocumentPrintType, TemplateFieldId[]>> = {
  shipment_guide: ['title', 'tracking', 'timestamp', 'route', 'footer'],
  package_label: ['title', 'number'], dispatch_manifest: ['title', 'number', 'timestamp', 'footer'], delivery_proof: ['title', 'number', 'timestamp', 'footer'],
  union_fine_receipt: ['title', 'subtitle', 'number', 'timestamp', 'branch', 'recipient', 'financials', 'payment', 'operator', 'footer'],
  payment_receipt: ['title', 'number', 'timestamp', 'footer'], cash_shift_close: ['title', 'number', 'timestamp', 'footer'], driver_settlement: ['title', 'number', 'timestamp', 'footer'],
  financial_report: ['title', 'number', 'timestamp', 'footer'], discrepancy_act: ['title', 'number', 'timestamp', 'footer'], member_due_receipt: ['title', 'subtitle', 'number', 'timestamp', 'recipient', 'financials', 'payment', 'footer'],
  member_profile_sheet: ['title', 'number', 'recipient', 'footer'],
  worker_payroll_receipt: ['title', 'number', 'timestamp', 'footer'], general_expense_voucher: ['title', 'number', 'timestamp', 'footer'], commission_voucher: ['title', 'number', 'timestamp', 'footer'],
  fixed_asset_label: ['title', 'number', 'footer'], test_page: ['title', 'number', 'footer'],
  passenger_ticket: ['title', 'number', 'travelDate', 'route', 'quantity', 'fare', 'paymentVerification', 'footer'],
}

const DEFAULT_AGENCY: TemplateFieldId[] = ['title', 'tracking', 'timestamp', 'sender', 'route', 'items', 'financials', 'payment', 'swornDeclaration']
export const getTemplateFields = (type: DocumentPrintType) => TEMPLATE_FIELD_CATALOG.filter(field => SCHEMAS[type]?.includes(field.id))
export const getRequiredTemplateFields = (type: DocumentPrintType) => REQUIRED[type] || ['title', 'number']
export function createDefaultDocumentTemplate(type: DocumentPrintType): DocumentPrintTemplate {
  const fields = SCHEMAS[type] || COMMON
  const customerFields = fields.filter(id => (id !== 'qr' || type === 'package_label' || type === 'passenger_ticket') && !(type === 'shipment_guide' && id === 'number'))
  const agencyFields = type === 'shipment_guide' ? DEFAULT_AGENCY : type === 'passenger_ticket' ? fields.filter(id => ['title', 'number', 'travelDate', 'route', 'driver', 'vehicle', 'quantity', 'fare', 'paymentVerification', 'settlement', 'qr'].includes(id)) : fields.filter(id => ['title', 'number', 'timestamp', 'items'].includes(id))
  return {
    documentType: type, version: 0, paperFormat: '80mm', marginsMm: 2, fontSize: 'normal', separator: 'dashed',
    secondCopyEnabled: type === 'shipment_guide' || type === 'passenger_ticket', cutBetweenCopies: 'page_break', cutAtEnd: 'driver', cutPreference: 'partial',
    ...(type === 'shipment_guide' ? { swornDeclarationText: DEFAULT_SWORN_DECLARATION_TEXT } : {}),
    copies: [
      { label: type === 'passenger_ticket' ? 'COMPROBANTE DE OFICINA' : 'CLIENTE', visibleFields: [...customerFields], order: [...customerFields], showBranchContact: true, showLogo: true, fieldStyles: { title: { bold: true, alignment: 'center' }, number: { bold: true, alignment: 'center' }, tracking: { bold: true, alignment: 'center' }, qr: { bold: false, alignment: 'center' }, financials: { bold: true, alignment: 'right' }, fare: { bold: true, alignment: 'right' } }, compact: false },
      { label: type === 'shipment_guide' ? 'COPIA AGENCIA' : type === 'passenger_ticket' ? 'PASAJE DEL CHOFER' : 'COPIA 2', visibleFields: [...agencyFields], order: [...agencyFields], showBranchContact: false, showLogo: false, fieldStyles: { title: { bold: true, alignment: 'center' }, number: { bold: true, alignment: 'center' }, fare: { bold: true, alignment: 'right' } }, compact: true },
    ],
  }
}

export function normalizeDocumentTemplate(type: DocumentPrintType, input: unknown): DocumentPrintTemplate {
  const fallback = createDefaultDocumentTemplate(type)
  const source = input && typeof input === 'object' ? input as Partial<DocumentPrintTemplate> : {}
  const isLegacyShipmentTemplate = type === 'shipment_guide' && source.swornDeclarationText === undefined
  const cleanDeclaration = (raw: unknown): string => {
    if (typeof raw !== 'string') return DEFAULT_SWORN_DECLARATION_TEXT
    const cleaned = Array.from(raw.trim()).filter(ch => {
      const code = ch.charCodeAt(0)
      return code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)
    }).join('').slice(0, 260)
    return cleaned || DEFAULT_SWORN_DECLARATION_TEXT
  }
  const normalizeCopy = (copy: unknown, index: 0 | 1) => {
    const raw = copy && typeof copy === 'object' ? copy as Partial<DocumentTemplateCopy> : {}
    const allowed = new Set(SCHEMAS[type] || COMMON)
    const visible = Array.isArray(raw.visibleFields) ? raw.visibleFields.filter((id): id is TemplateFieldId => allowed.has(id)) : fallback.copies[index].visibleFields
    const withLegacyDeclaration = isLegacyShipmentTemplate && !visible.includes('swornDeclaration')
      ? [...visible, 'swornDeclaration' as TemplateFieldId]
      : visible
    const visibleFields = [...new Set([...withLegacyDeclaration, ...getRequiredTemplateFields(type)])]
    const rawOrder = Array.isArray(raw.order) ? raw.order.filter((id): id is TemplateFieldId => allowed.has(id) && visibleFields.includes(id)) : fallback.copies[index].order
    const order = [...new Set([...rawOrder, ...visibleFields])]
    const styleEntries = raw.fieldStyles && typeof raw.fieldStyles === 'object' ? Object.entries(raw.fieldStyles) : []
    const fieldStyles: DocumentTemplateCopy['fieldStyles'] = {}
    for (const [id, value] of styleEntries) if (allowed.has(id as TemplateFieldId) && value && typeof value === 'object') {
      const style = value as DocumentTemplateCopy['fieldStyles'][TemplateFieldId]
      fieldStyles[id as TemplateFieldId] = { bold: style?.bold === true, alignment: style?.alignment === 'center' || style?.alignment === 'right' ? style.alignment : 'left' }
    }
    return { label: index === 1 ? (type === 'shipment_guide' ? 'COPIA AGENCIA' : type === 'passenger_ticket' ? 'PASAJE DEL CHOFER' : 'COPIA 2') : type === 'passenger_ticket' ? 'COMPROBANTE DE OFICINA' : 'CLIENTE', visibleFields, order, showBranchContact: raw.showBranchContact === true, showLogo: raw.showLogo === true, fieldStyles, compact: index === 1 || raw.compact === true }
  }
  return {
    documentType: type, version: Number.isSafeInteger(source.version) && Number(source.version) >= 0 ? Number(source.version) : 0,
    paperFormat: source.paperFormat === '58mm' ? '58mm' : '80mm', marginsMm: Math.max(0, Math.min(6, Number.isFinite(source.marginsMm) ? Number(source.marginsMm) : 2)),
    fontSize: source.fontSize === 'compact' || source.fontSize === 'large' ? source.fontSize : 'normal',
    separator: source.separator === 'solid' || source.separator === 'none' ? source.separator : 'dashed',
    secondCopyEnabled: source.secondCopyEnabled === true, cutBetweenCopies: source.cutBetweenCopies === 'continuous' ? 'continuous' : 'page_break',
    cutAtEnd: source.cutAtEnd === 'none' ? 'none' : 'driver', cutPreference: source.cutPreference === 'full' ? 'full' : 'partial',
    ...(type === 'shipment_guide' ? { swornDeclarationText: cleanDeclaration(source.swornDeclarationText) } : {}),
    copies: [normalizeCopy(source.copies?.[0], 0), normalizeCopy(source.copies?.[1], 1)],
  }
}

export function resolveSwornDeclarationText(template?: Partial<DocumentPrintTemplate> | null, doc?: UnifiedDocumentPayload): string {
  const fromTemplate = typeof template?.swornDeclarationText === 'string' && template.swornDeclarationText.trim()
    ? template.swornDeclarationText.trim()
    : ''
  if (fromTemplate) return fromTemplate
  const fromDoc = typeof doc?.metadata?.swornDeclarationText === 'string' && String(doc.metadata.swornDeclarationText).trim()
    ? String(doc.metadata.swornDeclarationText).trim()
    : ''
  return fromDoc || DEFAULT_SWORN_DECLARATION_TEXT
}

const val = (value: unknown, fallback = 'No registrado') => value == null || value === '' ? fallback : String(value)
export function templateFieldValue(id: TemplateFieldId, doc: UnifiedDocumentPayload): string {
  const meta = doc.metadata || {}
  switch (id) {
    case 'title': return val(doc.title)
    case 'subtitle': return val(doc.subtitle)
    case 'number': return val(doc.documentNumber)
    case 'tracking': return val(doc.trackingCode)
    case 'timestamp': return doc.timestampIso && Number.isFinite(Date.parse(doc.timestampIso)) ? new Date(doc.timestampIso).toLocaleString('es-BO', { timeZone: 'America/La_Paz' }) : 'No registrado'
    case 'branch': return `${val(doc.branchName || doc.branchId)}${doc.branchAddress ? ` · ${doc.branchAddress}` : ''}${doc.branchPhone ? ` · ${doc.branchPhone}` : ''}`
    case 'sender': return val(doc.sender?.name)
    case 'senderPhone': return val(doc.sender?.phone)
    case 'recipient': return val(doc.recipient?.name)
    case 'recipientPhone': return val(doc.recipient?.phone)
    case 'route': return val(doc.subtitle || [meta.origin, meta.destination].filter(Boolean).join(' → '))
    case 'items': return doc.items?.length ? doc.items.map(item => item.quantity === 1 && !['shipment_guide','package_label','delivery_proof'].includes(doc.documentType) ? item.description : `${item.quantity} × ${item.description}`).join(' · ') : val(meta.description || (['shipment_guide','package_label','delivery_proof','discrepancy_act','dispatch_manifest'].includes(doc.documentType) && meta.packageCount ? `${meta.packageCount} bultos` : ''))
    case 'financials': return doc.financials ? `Bs ${Number(doc.financials.totalBob ?? Number(doc.financials.amountCents || 0) / 100).toFixed(2)}` : val(meta.totalLabel || meta.amountBob && `Bs ${Number(meta.amountBob).toFixed(2)}`)
    case 'payment': {
      const condition = resolvePaymentConditionLabel(doc.financials)
      const isUnionReceipt = ['union_fine_receipt','member_due_receipt','payment_receipt'].includes(doc.documentType) || doc.metadata?.unionFinePaymentReceipt === true
      const method = doc.financials?.paymentMethod
      const methodLabel = method === 'cash' ? 'Efectivo' : method === 'qr' ? 'Pago QR' : method === 'transfer' ? 'Transferencia' : method === 'check' ? 'Cheque' : ''
      return isUnionReceipt && methodLabel ? `${condition} · Método: ${methodLabel}` : condition
    }
    case 'operator': return val(doc.operatorName)
    case 'driver': return val(doc.dispatch?.driverName || meta.driverName || doc.signatures?.driverSignatureName || doc.recipient?.name)
    case 'dispatch': return doc.dispatch ? `${doc.dispatch.originBranchName} → ${doc.dispatch.destinationBranchName} · ${doc.dispatch.totalPackages} bultos · ${doc.dispatch.totalWeightKg} kg` : val(meta.dispatchSummary)
    case 'signatures': return val(doc.signatures?.clientSignatureName || doc.signatures?.operatorSignatureName || doc.signatures?.driverSignatureName)
    case 'footer': return [...new Set([...(doc.footerNotes || []), 'DOCUMENTO OPERATIVO INTERNO — NO CONSTITUYE FACTURA FISCAL'].filter(Boolean))].join(' · ')
    case 'qr': return ''
    case 'passenger': return val(meta.passengerName)
    case 'travelDate': return val(meta.travelDate)
    case 'vehicle': return val(meta.vehicle)
    case 'quantity': return val(meta.quantity)
    case 'fare': return val(meta.fare)
    case 'settlement': return val(meta.settlement)
    case 'paymentVerification': return val(meta.paymentVerification)
    case 'swornDeclaration': return val(meta.swornDeclarationText, DEFAULT_SWORN_DECLARATION_TEXT)
  }
}

import { resolvePaymentConditionLabel } from '../../types/printing.ts'

export function homeReceiptLines(doc: UnifiedDocumentPayload): string[] {
  if (doc.documentType !== 'shipment_guide' || doc.metadata?.deliveryType !== 'Entrega a domicilio') return []
  return [
    'EXPRESO PUNATA',
    'ENTREGA A DOMICILIO',
    'COPIA PARA DEVOLVER FIRMADA',
    'Guía ' + (doc.trackingCode || doc.documentNumber),
    'Destinatario: ' + (doc.recipient?.name || ''),
    'Dirección: ' + (doc.metadata.deliveryAddress || 'Consultar guía'),
    'Chofer: ' + (doc.metadata.driverName || 'Consultar guía'),
    ...((doc.items || []).map(item => item.quantity + ' x ' + item.description)),
    'Recibí conforme',
    'Nombre de quien recibe:',
    '______________________',
    'CI: __________________',
    'Fecha y hora: ________',
    '', '', '______________________', 'Firma de quien recibe',
    'Devolver a la oficina de destino.',
  ]
}
