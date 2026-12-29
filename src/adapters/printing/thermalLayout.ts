import { OFFICIAL_AGENCY_CONTACTS, OFFICIAL_MOBILE_PHONES } from '../../domain/expresoPunataConfig.ts'
import type { UnifiedDocumentPayload } from '../../types/printing.ts'
import { THERMAL_TICKET_LOGO, ticketLogoCss } from './ticketLogoPresentation.ts'

export const thermalLogo = `<img class="logo" src="${THERMAL_TICKET_LOGO}" alt="Logo institucional">`
export const officeLines = [
  ...OFFICIAL_AGENCY_CONTACTS.map(a => `${a.name}: ${a.address} Tel. ${a.phone}`),
  'Celulares: ' + OFFICIAL_MOBILE_PHONES.join(' · '),
]
export const officeFooter = `<div class="offices">${officeLines.map(line => `<div>${line}</div>`).join('')}</div>`
export const receiptSignatures = '<div class="sign-off"><b>Entregado por</b><b>Recibido por</b></div>'
export function needsSignatures(doc: UnifiedDocumentPayload) {
  return ['union_fine_receipt', 'member_due_receipt', 'payment_receipt', 'worker_payroll_receipt', 'commission_voucher', 'general_expense_voucher', 'driver_settlement', 'cash_shift_close'].includes(doc.documentType)
}
export function recipientLabel(doc: UnifiedDocumentPayload) {
  if (doc.documentType === 'union_fine_receipt' || doc.metadata?.unionFinePaymentReceipt) return 'Afiliado multado'
  switch (doc.documentType) {
    case 'member_due_receipt': case 'member_profile_sheet': return 'Afiliado'
    case 'worker_payroll_receipt': return 'Trabajador'
    case 'commission_voucher': return 'Conductor'
    case 'general_expense_voucher': return 'Beneficiario'
    case 'payment_receipt': return doc.title.includes('PRÉSTAMO') ? 'Afiliado' : 'Cliente'
    case 'shipment_guide': case 'delivery_proof': case 'discrepancy_act': case 'package_label': return 'Destinatario'
    case 'passenger_ticket': return 'Pasajero'
    case 'driver_settlement': case 'dispatch_manifest': return 'Conductor'
    default: return 'Responsable'
  }
}
export function thermalCss(paper: '58mm' | '80mm') {
  return `
    ${ticketLogoCss(paper)}
    body, .copy, .ticket-copy, .ticket, .ticket .row, .info-row, .items-table th, .items-table td {
      font-family:Arial,Helvetica,sans-serif!important;text-align:center!important;color:#000!important;
      font-size:${paper === '58mm' ? 13 : 14}px!important;line-height:1.35!important;overflow-wrap:anywhere;
    }
    .copy *, .ticket-copy *, .ticket *, .info-row *, .header-box *, .footer-notes, .footer-notes *, .items-table *, .signature-slot, .badge {
      text-align:center!important;color:#000!important;font-family:Arial,Helvetica,sans-serif!important;
      font-size:max(1em,12px)
    }
    .ticket .row,.info-row{display:block!important}
    .ticket .row span,.info-label{margin-right:1mm}
    .copy .ticket-title,.header-box .doc-title,.copy .receipt-total{font-size:1.14em!important;font-weight:800;margin:1.5mm 0}
    .receipt-total{padding:1.5mm;border:1px solid black}
    .sign-off{margin:11mm 0 2mm;display:flex;gap:3mm;justify-content:center;break-inside:avoid}
    .sign-off b{border-top:1px solid #000;padding-top:1mm;width:47%;font-size:12px;text-align:center}
    .offices,.copy .block-agencies,.ticket-copy .contacts{border-top:1px dashed #000;padding-top:1.5mm;margin-top:2mm;font:12px/1.3 Arial,sans-serif!important;text-align:center;color:black}
    .offices div{margin:.7mm 0}
    .copy .field{margin:.8mm 0}
    .copy .legal{font-size:12px;margin-top:2mm}
  `
}
export function hasCargo(doc: UnifiedDocumentPayload) {
  return ['shipment_guide','package_label','delivery_proof','discrepancy_act','dispatch_manifest'].includes(doc.documentType)
}
