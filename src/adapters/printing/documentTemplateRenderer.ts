import QRCode from 'qrcode'
import { thermalLogo, thermalCss, officeFooter, receiptSignatures, needsSignatures, recipientLabel } from './thermalLayout.ts'
import type { PaperFormat, UnifiedDocumentPayload } from '../../types/printing.ts'
import { homeReceiptLines, getRequiredTemplateFields, normalizeDocumentTemplate, resolveSwornDeclarationText, templateFieldValue, TEMPLATE_FIELD_CATALOG, type DocumentPrintTemplate, type TemplateFieldId } from '../../services/printing/documentTemplates.ts'

const e = (value: unknown) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
const labels = new Map(TEMPLATE_FIELD_CATALOG.map(field => [field.id, field.label]))

export async function buildDocumentTemplateHtml(doc: UnifiedDocumentPayload, paper: Extract<PaperFormat, '58mm' | '80mm'>, input: DocumentPrintTemplate, options: { includeQr?: boolean; includeLogo?: boolean; copyIndex?: 0 | 1 | 2 } = {}): Promise<string> {
  const template = normalizeDocumentTemplate(doc.documentType, input)
  const qrContent = doc.qrContent || (doc.trackingCode ? `EXPRESO-PUNATA:${doc.trackingCode}` : '')
  let qr = ''
  if (options.includeQr !== false && qrContent && template.copies.some(copy => copy.visibleFields.includes('qr'))) {
    try { qr = await QRCode.toDataURL(qrContent, { width: 180, margin: 1, errorCorrectionLevel: 'M' }) } catch (error) {
      throw new Error('No se pudo generar el QR del comprobante.', { cause: error })
    }
  }
  const width = paper === '58mm' ? 58 : 80
  const font = template.fontSize === 'compact' ? '10.5px' : template.fontSize === 'large' ? '13px' : '12px'
  const separator = template.separator === 'none' ? 'none' : template.separator === 'solid' ? '1px solid #555' : '1px dashed #777'
  const isGuide = doc.documentType === 'shipment_guide'
  const fine = doc.documentType === 'union_fine_receipt' || doc.metadata?.unionFinePaymentReceipt === true
  const logo = options.includeLogo === false ? '' : thermalLogo
  const legal = 'DOCUMENTO OPERATIVO INTERNO — NO CONSTITUYE FACTURA FISCAL'
  const renderReceipt = (fields: TemplateFieldId[]) => {
    const rows = fields.filter(id => !['branch','footer'].includes(id) && !(id === 'signatures' && needsSignatures(doc)) &&
      !(fine && id === 'subtitle' && doc.items?.length))
    const contents = rows.map(id => {
      if (id === 'qr') return qr ? `<div class="qr"><img src="${qr}" alt="QR"><small>Escanee para seguimiento</small></div>` : ''
      const value = templateFieldValue(id, doc).trim()
      if (!value || value === 'No registrado') return ''
      if (doc.documentType === 'member_due_receipt' && id === 'subtitle') return `<div class="field"><b>${e(value)}</b></div>`
      if (id === 'title') return `<div class="ticket-title">${e(value)}</div>`
      const label = id === 'timestamp' && doc.documentType === 'member_due_receipt' ? 'Fecha de pago' : id === 'recipient' ? recipientLabel(doc) : id === 'items' ? (fine ? 'Motivo' : 'Detalle')
        : id === 'financials' ? (fine || doc.documentType === 'member_due_receipt' ? 'Importe pagado' : 'Total')
        : id === 'number' ? 'N.º' : id === 'payment' ? 'Pago' : labels.get(id) || id
      return `<div class="${id === 'financials' ? 'receipt-total' : 'field'}"><b>${e(label)}:</b> ${e(value)}</div>`
    }).join('')
    const notes = fields.includes('footer') ? [...new Set(doc.footerNotes || [])].filter(n => n && !n.includes(legal) &&
      !(fine && n.startsWith('Motivo:') && doc.items?.some(item => item.description.includes(n.slice(7).trim())))) : []
    return contents + notes.map(n => `<div>${e(n)}</div>`).join('') +
      (needsSignatures(doc) ? receiptSignatures : '') + officeFooter + (fields.includes('footer') ? `<div class="legal">${legal}</div>` : '')
  }
  const requiredGuideFields = new Set(getRequiredTemplateFields('shipment_guide'))
  const renderGuideFields = (copy: DocumentPrintTemplate['copies'][number], fields: TemplateFieldId[]) => {
    const groups: { name: string; rows: string[] }[] = []
    for (const id of fields) {
      if (id === 'footer' || id === 'branch') continue
      const payment = doc.financials
      const value = id === 'qr' ? qr : id === 'swornDeclaration'
        ? resolveSwornDeclarationText(template, doc)
        : id === 'payment'
          ? payment?.paymentStatus === 'paid' ? 'Pagado'
            : payment?.paymentTiming === 'destination_cod' ? 'Por pagar en destino'
              : payment ? 'Pendiente de cobro' : ''
          : templateFieldValue(id, doc).trim()
      if (!value || (value === 'No registrado' && !requiredGuideFields.has(id))) continue
      const name = id === 'title' || id === 'subtitle' ? 'heading'
        : id === 'tracking' || id === 'number' || id === 'route' ? 'reference'
          : id === 'financials' || id === 'payment' ? 'payment'
            : id === 'swornDeclaration' ? 'declaration'
              : id === 'qr' ? 'code' : 'details'
      let group = groups.at(-1)
      if (group?.name !== name) {
        group = { name, rows: [] }
        groups.push(group)
      }
      const style = copy.fieldStyles[id]
      const alignment = style?.alignment ?? (name === 'heading' || name === 'reference' ? 'center' : id === 'financials' ? 'right' : 'left')
      const label = id === 'financials' ? 'Total' : id === 'items' ? 'Detalle' : labels.get(id) || id
      const content = id === 'items' && doc.items?.length
        ? doc.items.map(item => `<span class="guide-item">${e(item.description?.trim() || item.packaging || 'Envío')} <b>(${e(item.quantity)})</b></span>`).join('')
        : e(value)
      const driverMobileNumber = isGuide && id === 'driver' ? `<br><span class="driver-phone"><span class="field-label">N.º de móvil:</span> ${e(doc.dispatch?.mobileNumber || 'No registrado')}</span>` : ''
      group.rows.push(id === 'qr'
        ? `<div class="qr"><img src="${qr}" alt="QR"><small>Escanee para seguimiento</small></div>`
        : id === 'swornDeclaration'
          ? `<div class="field field-swornDeclaration" style="text-align:center;">${e(value)}</div>`
          : `<div class="field field-${id}" style="text-align:${alignment};${style?.bold ? 'font-weight:700;' : ''}">${name === 'heading' || id === 'payment' ? '' : `<span class="field-label">${e(label)}</span>`}<strong class="field-value">${content}${driverMobileNumber}</strong></div>`)
    }
    return groups.map(group => `<div class="ticket-block block-${group.name}">${group.rows.join('')}</div>`).join('')
  }
  const renderGuideFooter = () => {
    const agencies = doc.guideAgencyAddresses ?? []
    const synthetic = /^(?:EP-)?TEST-/i.test(doc.trackingCode || doc.documentNumber)
    return `${agencies.length ? `<div class="ticket-block block-agencies">${agencies.map(agency =>
      `<div><b>${e(agency.name)}:</b> ${e(agency.address)}${agency.phone ? ` · Tel. ${e(agency.phone)}` : ''}</div>`).join('')}${doc.guideMobilePhones?.length ? `<div><b>Celulares:</b> ${doc.guideMobilePhones.map(e).join(' · ')}</div>` : ''}</div>` : officeFooter}
      <div class="ticket-block block-notice"><b>AVISOS OFICIALES</b>
      ${synthetic ? '<div>EJEMPLO SINTÉTICO — NO VÁLIDO COMO COMPROBANTE</div>' : ''}
      <div>Conserve este comprobante</div><div>DOCUMENTO OPERATIVO INTERNO — NO CONSTITUYE FACTURA FISCAL</div>${doc.metadata?.deliveryType === 'Entrega a domicilio' ? '' : '<div><b>IMPORTANTE:</b> Recoja su encomienda a la brevedad posible.</div>'}</div>`
  }
  const renderCopy = (copy: DocumentPrintTemplate['copies'][number], index: number) => {
    if (isGuide) { copy = template.copies[0]; index = 0 }
    const fields: TemplateFieldId[] = copy.order.filter(id => copy.visibleFields.includes(id))
    return `<section${doc.documentType === 'passenger_ticket' ? ` data-ticket-copy="${index === 0 ? 'office' : 'driver'}"` : ''} class="copy ${index === 1 ? 'agency' : ''}" style="--copy-pad:${copy.compact ? '1mm' : '2mm'}">
      ${logo}
      <header><strong class="company">${e(doc.companyName || 'EXPRESO PUNATA')}</strong><div>${e(doc.branchName || doc.branchId)}</div>${(doc.documentType === 'passenger_ticket' || (doc.documentType === 'shipment_guide' && index === 1)) ? `<b class="copy-label">${e(copy.label)}</b>` : ''}</header>
      ${isGuide ? renderGuideFields(copy, fields) + renderGuideFooter() : renderReceipt(fields)}
    </section>`
  }
  const lines = homeReceiptLines(doc)
  const proof = lines.length ? `<section class="copy" data-home-receipt style="overflow-wrap:anywhere;line-height:1.6;padding:2mm 0">${logo}<strong>${e(lines[0])}</strong><br>${lines.slice(1).map(e).join('<br>')}${officeFooter}</section>` : ''
  const copySeparator = template.cutBetweenCopies === 'page_break' ? '<div class="page-break"></div>' : '<div class="continuous-gap"></div>'
  const copies = options.copyIndex === 2 ? proof : options.copyIndex !== undefined
    ? renderCopy(template.copies[options.copyIndex], options.copyIndex)
    : proof ? [...template.copies.map(renderCopy), proof].join(copySeparator)
    : template.secondCopyEnabled ? template.copies.map(renderCopy).join(copySeparator) : renderCopy(template.copies[0], 0)
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${e(doc.title)} · ${e(doc.documentNumber)}</title><style>
    @page{size:${width}mm auto;margin:${template.marginsMm}mm}*{box-sizing:border-box}body{width:${Math.min(width - 2 * template.marginsMm, width === 58 ? 48 : 72)}mm;margin:0 auto;font-family:ui-monospace,Consolas,"Courier New",monospace;font-size:${font};line-height:1.3;color:#111;padding-bottom:2mm}
    ${doc.documentType === 'shipment_guide' ? '.agency .field{margin:.55mm 0}.agency header{margin-bottom:1mm}.agency .separator{margin:1mm 0}' : ''}
    .copy{width:100%;padding:0 1mm var(--copy-pad);break-inside:avoid}header{text-align:center;margin-bottom:2mm}.company{display:block;font-size:1.2em;letter-spacing:.1px}.institution-detail{font-size:.85em}.copy-label{display:block;font-size:1.05em;margin-top:1mm}.separator{border-top:${separator};margin:2mm 0}.field{margin:1.2mm 0;overflow-wrap:anywhere}.field span{font-weight:500}.qr{text-align:center;margin:2mm}.qr img{width:28mm;height:28mm;display:block;margin:auto}.qr small{font-size:.8em}.page-break{break-after:page;height:0}.continuous-gap{height:2mm;border-top:1px dashed #aaa;margin:2mm 0}
    .thermal-guide{font-family:Arial,Helvetica,sans-serif;font-size:${template.fontSize === 'compact' ? '11px' : template.fontSize === 'large' ? '14px' : '12px'};line-height:1.25;color:#000}
    .thermal-guide header{border-bottom:1px solid #000;padding-bottom:1.3mm;margin-bottom:1.3mm}
    .thermal-guide .institution-detail,.thermal-guide .qr small{font-size:.94em}
    .thermal-guide .ticket-block + .ticket-block{margin-top:1.2mm}
    .thermal-guide .block-reference,.thermal-guide .block-payment{border:1px solid #000;padding:1mm 1.4mm}
    .thermal-guide .block-details,.thermal-guide .block-notice{border-top:${separator};padding-top:.7mm}
    .thermal-guide .field{margin:0;padding:.38mm 0;overflow-wrap:anywhere}
    .thermal-guide .field-label{font-weight:700;margin-inline-end:.9mm}
    .thermal-guide .field-value{font-weight:inherit}
    .thermal-guide .field-title,.thermal-guide .field-tracking .field-value,.thermal-guide .field-number .field-value,.thermal-guide .field-financials .field-value{font-size:1.18em;font-weight:700}
    .thermal-guide .field-payment .field-value{font-weight:700}
    .thermal-guide .block-agencies,.thermal-guide .block-notice{text-align:center;overflow-wrap:anywhere}
    .thermal-guide .block-agencies{border-top:${separator};padding-top:.8mm}
    .thermal-guide .block-declaration{border-top:${separator};padding:.8mm 0;font-size:.86em;line-height:1.28;font-style:italic;overflow-wrap:anywhere}
    .thermal-guide .guide-item{display:inline-block;max-width:100%;margin-inline-end:1mm}
    .thermal-guide .guide-item b{font-weight:800}
    .thermal-guide .agency .ticket-block + .ticket-block{margin-top:.75mm}
    .thermal-guide .agency .field{margin:0;padding:.18mm 0}
    .thermal-guide .agency .block-reference,.thermal-guide .agency .block-payment{padding:.65mm 1mm}
    @media screen{body{border:1px solid #ddd;padding:3mm}.page-break{border-top:2px dashed #aaa;height:5mm}}
    ${thermalCss(paper)}
  </style></head><body${isGuide ? ' class="thermal-guide"' : ''}>${copies}</body></html>`
}
