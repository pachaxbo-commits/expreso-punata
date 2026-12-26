import { jsPDF } from 'jspdf'
import type { UnionMember } from '../types/index.ts'
import type { UnionMemberChild } from './unionService.ts'
import type { UnifiedDocumentPayload } from '../types/printing.ts'
import { getUnionMemberCategoryLabel } from '../modules/union/memberCategories.ts'
import { formatAlternateContact, formatDriverLicenseCategory } from '../modules/union/memberMetadata.ts'

export interface UnionMemberFichaOptions {
  children?: UnionMemberChild[]
  operatorName?: string
  generatedAt?: Date
  branchName?: string
}

const display = (value: unknown, fallback = 'No registrado'): string => {
  if (value === null || value === undefined || String(value).trim() === '') return fallback
  return String(value).trim()
}

const formatDate = (value: unknown): string => {
  if (typeof value !== 'string' || !value.trim()) return 'No registrado'
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/)
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value.trim()
}

const STATUS_LABELS: Record<string, string> = {
  active: 'ACTIVO',
  inactive: 'INACTIVO',
  suspended: 'SUSPENDIDO',
  honorary: 'HONORARIO',
  retired: 'RETIRADO',
}

export const MEMBER_FICHA_ADMIN_NOTICE =
  'Documento administrativo del padrón — No constituye extracto financiero ni recibo de mensualidades.'

export function buildUnionMemberFichaRows(member: UnionMember): Array<{ section: string; label: string; value: string }> {
  const ciFull = [display(member.ci, ''), member.ciComplement ? member.ciComplement.trim() : '']
    .filter(Boolean)
    .join(' ') || 'No registrado'
  const feeBob = member.monthlyFeeCents != null
    ? (member.monthlyFeeCents / 100).toFixed(2)
    : Number(member.monthlyFeeBob || 0).toFixed(2)

  return [
    { section: 'Identificación', label: 'Nº de Afiliado', value: display(member.memberNumber) },
    { section: 'Identificación', label: 'Nombre completo', value: display(member.fullName) },
    { section: 'Identificación', label: 'Cédula de Identidad (CI)', value: ciFull },
    { section: 'Identificación', label: 'Categoría de afiliado', value: getUnionMemberCategoryLabel(member.category) },
    { section: 'Identificación', label: 'Estado en el padrón', value: STATUS_LABELS[member.status] || display(member.status).toUpperCase() },
    { section: 'Contacto y ubicación', label: 'Teléfono / Celular', value: display(member.phone) },
    {
      section: 'Contacto y ubicación',
      label: 'Contacto alternativo',
      value: formatAlternateContact(
        member.alternatePhone,
        member.alternatePhoneRelationship,
        member.alternatePhoneRelationshipOther,
      ),
    },
    { section: 'Contacto y ubicación', label: 'Domicilio', value: display(member.address) },
    { section: 'Contacto y ubicación', label: 'Ciudad / Localidad', value: display(member.locality) },
    {
      section: 'Datos complementarios',
      label: 'Categoría de licencia',
      value: formatDriverLicenseCategory(member.driverLicenseCategory),
    },
    { section: 'Datos complementarios', label: 'Nº Móvil (referencial)', value: display(member.assignedMobileNumber) },
    { section: 'Datos complementarios', label: 'Placa vehículo (referencial)', value: display(member.vehiclePlate) },
    { section: 'Datos complementarios', label: 'Cuota ordinaria asignada', value: member.category === 'conductor' ? 'Exento' : `Bs ${feeBob}` },
    {
      section: 'Datos complementarios',
      label: 'Conductor vinculado',
      value: member.primaryDriverName || (member.primaryDriverUid ? `Conductor ${member.primaryDriverUid}` : 'Sin vinculación'),
    },
    { section: 'Fechas y observaciones', label: 'Fecha de nacimiento', value: formatDate(member.birthDate) },
    { section: 'Fechas y observaciones', label: 'Fecha de ingreso', value: formatDate(member.joinedAt) },
    { section: 'Fechas y observaciones', label: 'Fecha de retiro', value: formatDate(member.retiredAt) },
    { section: 'Fechas y observaciones', label: 'Observaciones', value: display(member.notes, 'Sin observaciones') },
  ]
}

export function buildUnionMemberFichaPdf(member: UnionMember, options: UnionMemberFichaOptions = {}): jsPDF {
  const generatedAt = options.generatedAt || new Date()
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true })
  const pageWidth = pdf.internal.pageSize.getWidth()
  const pageHeight = pdf.internal.pageSize.getHeight()
  const margin = 16
  const contentWidth = pageWidth - margin * 2

  // Encabezado institucional
  pdf.setFillColor(6, 78, 59)
  pdf.rect(0, 0, pageWidth, 30, 'F')
  pdf.setTextColor(250, 204, 21)
  pdf.setFont('helvetica', 'bold')
  pdf.setFontSize(17)
  pdf.text('EXPRESO PUNATA', margin, 12)
  pdf.setTextColor(255, 255, 255)
  pdf.setFont('helvetica', 'normal')
  pdf.setFontSize(8.5)
  pdf.text('Sindicato Mixto y Empresa de Transporte Interprovincial', margin, 19)
  pdf.text('Padrón Oficial de Afiliados', margin, 24.5)

  pdf.setFont('helvetica', 'bold')
  pdf.setFontSize(11)
  pdf.text('FICHA INDIVIDUAL DE AFILIADO', pageWidth - margin, 13, { align: 'right' })
  pdf.setFont('helvetica', 'normal')
  pdf.setFontSize(8)
  pdf.text(`Nº ${display(member.memberNumber)}`, pageWidth - margin, 19.5, { align: 'right' })
  pdf.text(`Emitida: ${generatedAt.toLocaleDateString('es-BO')}`, pageWidth - margin, 24.5, { align: 'right' })

  let y = 39

  // Aviso de diferenciación documental
  pdf.setFillColor(254, 249, 195)
  pdf.setDrawColor(234, 179, 8)
  pdf.roundedRect(margin, y - 4, contentWidth, 9.5, 1.5, 1.5, 'FD')
  pdf.setTextColor(113, 63, 18)
  pdf.setFont('helvetica', 'bold')
  pdf.setFontSize(8)
  pdf.text(MEMBER_FICHA_ADMIN_NOTICE, pageWidth / 2, y + 2, { align: 'center', maxWidth: contentWidth - 6 })
  y += 12

  // Encabezado nominal
  pdf.setFillColor(236, 253, 245)
  pdf.roundedRect(margin, y - 4, contentWidth, 16, 1.5, 1.5, 'F')
  pdf.setTextColor(6, 78, 59)
  pdf.setFont('helvetica', 'bold')
  pdf.setFontSize(13)
  pdf.text(display(member.fullName), margin + 4, y + 3, { maxWidth: contentWidth - 45 })
  pdf.setFontSize(8.5)
  pdf.text(STATUS_LABELS[member.status] || display(member.status).toUpperCase(), pageWidth - margin - 4, y + 3, { align: 'right' })
  pdf.setFont('helvetica', 'normal')
  pdf.setFontSize(8.5)
  pdf.setTextColor(51, 65, 85)
  pdf.text(`${getUnionMemberCategoryLabel(member.category)}  ·  Afiliado Nº ${display(member.memberNumber)}`, margin + 4, y + 9)
  y += 20

  // Secciones administrativas
  const rows = buildUnionMemberFichaRows(member)
  const sections = [...new Set(rows.map((r) => r.section))]

  for (const section of sections) {
    pdf.setFont('helvetica', 'bold')
    pdf.setFontSize(9.5)
    pdf.setTextColor(6, 78, 59)
    pdf.text(section.toUpperCase(), margin, y)
    pdf.setDrawColor(6, 78, 59)
    pdf.setLineWidth(0.35)
    pdf.line(margin, y + 1.5, pageWidth - margin, y + 1.5)
    y += 6.5

    for (const row of rows.filter((r) => r.section === section)) {
      pdf.setFont('helvetica', 'bold')
      pdf.setFontSize(8.5)
      pdf.setTextColor(71, 85, 105)
      pdf.text(`${row.label}:`, margin + 2, y)

      pdf.setFont('helvetica', 'normal')
      pdf.setTextColor(15, 23, 42)
      const wrapped = pdf.splitTextToSize(row.value, contentWidth - 62)
      pdf.text(wrapped, margin + 60, y)
      y += Math.max(5.8, wrapped.length * 4.5 + 1.5)
    }
    y += 4
  }

  // Hijos registrados (solo lectura, si están disponibles)
  const children = options.children || []
  if (children.length > 0) {
    pdf.setFont('helvetica', 'bold')
    pdf.setFontSize(9.5)
    pdf.setTextColor(6, 78, 59)
    pdf.text(`HIJOS REGISTRADOS (${children.length})`, margin, y)
    pdf.line(margin, y + 1.5, pageWidth - margin, y + 1.5)
    y += 6.5

    for (const [idx, child] of children.entries()) {
      if (y > pageHeight - 36) {
        pdf.addPage()
        y = 20
      }
      pdf.setFont('helvetica', 'bold')
      pdf.setFontSize(8.5)
      pdf.setTextColor(15, 23, 42)
      pdf.text(`${idx + 1}. ${display(child.fullName)}`, margin + 2, y)
      y += 4.5
      pdf.setFont('helvetica', 'normal')
      pdf.setTextColor(71, 85, 105)
      const info = `CI: ${display(child.ci)}  ·  Tel: ${display(child.phone)}  ·  Nac.: ${formatDate(child.birthDate)}`
      pdf.text(info, margin + 6, y, { maxWidth: contentWidth - 8 })
      y += 6
    }
  }

  // Firmas formales
  const signY = Math.max(y + 18, pageHeight - 42)
  if (signY < pageHeight - 18) {
    pdf.setDrawColor(148, 163, 184)
    pdf.setLineWidth(0.3)
    pdf.line(margin + 6, signY, margin + 70, signY)
    pdf.line(pageWidth - margin - 70, signY, pageWidth - margin - 6, signY)
    pdf.setFont('helvetica', 'normal')
    pdf.setFontSize(8)
    pdf.setTextColor(71, 85, 105)
    pdf.text('Firma / Sello de Secretaría', margin + 38, signY + 4.5, { align: 'center' })
    pdf.text('Firma del Afiliado', pageWidth - margin - 38, signY + 4.5, { align: 'center' })
  }

  // Pie de página
  pdf.setDrawColor(203, 213, 225)
  pdf.line(margin, pageHeight - 15, pageWidth - margin, pageHeight - 15)
  pdf.setFont('helvetica', 'normal')
  pdf.setFontSize(7.5)
  pdf.setTextColor(100, 116, 139)
  pdf.text(
    `Impreso por: ${options.operatorName || 'Operador'}  ·  ${generatedAt.toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}`,
    margin,
    pageHeight - 10,
  )
  pdf.text('EXPRESO PUNATA · Ficha Administrativa', pageWidth - margin, pageHeight - 10, { align: 'right' })

  return pdf
}

export function downloadUnionMemberFichaPdf(member: UnionMember, options: UnionMemberFichaOptions = {}): void {
  const pdf = buildUnionMemberFichaPdf(member, options)
  const safeCode = (member.memberNumber || member.id || 'afiliado').replace(/[^a-zA-Z0-9_-]/g, '_')
  const dateStr = (options.generatedAt || new Date()).toISOString().slice(0, 10)
  pdf.save(`ficha-afiliado-${safeCode}-${dateStr}.pdf`)
}

export function buildMemberFichaPrintPayload(
  member: UnionMember,
  operatorName: string,
  branchId = 'punata',
): UnifiedDocumentPayload {
  const ciFull = [member.ci, member.ciComplement].filter(Boolean).join(' ') || 'No registrado'
  const rows = buildUnionMemberFichaRows(member)
  return {
    documentType: 'member_profile_sheet',
    title: 'FICHA INDIVIDUAL DE AFILIADO',
    subtitle: `${getUnionMemberCategoryLabel(member.category)} · ${STATUS_LABELS[member.status] || member.status.toUpperCase()}`,
    branchId,
    branchName: branchId === 'cochabamba' ? 'Agencia Cochabamba' : 'Agencia Punata',
    companyName: 'EXPRESO PUNATA',
    documentNumber: member.memberNumber || member.id,
    timestampIso: new Date().toISOString(),
    operatorName,
    recipient: {
      name: `${member.memberNumber ? `${member.memberNumber} · ` : ''}${member.fullName}`,
      phone: member.phone || 'No registrado',
      docType: 'CI',
      docNumber: ciFull,
    },
    items: rows.map((r) => ({ description: `${r.label}: ${r.value}`, quantity: 1 })),
    footerNotes: [MEMBER_FICHA_ADMIN_NOTICE],
  }
}
