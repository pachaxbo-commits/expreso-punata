import { recipientLabel } from '../../adapters/printing/thermalLayout.ts'
import jsPDF from 'jspdf'
import type {
  UnifiedDocumentPayload,
  PrinterProfile,
  PrintResult,
  PaperFormat,
} from '../../types/printing.ts'
import { getDefaultPrinter, loadPrinterProfiles } from './printerProfiles.ts'
import { formatCurrencyBob } from '../../domain/parcelEngine.ts'
import { printViaBrowserDialog, buildDocumentHtml } from '../../adapters/printing/browserDialogPrinterAdapter.ts'
import { printViaRawBt, isAndroidDevice } from '../../adapters/printing/rawbtPrinterAdapter.ts'
import { EXPRESO_PUNATA_LOGO_PATH, EXPRESO_PUNATA_LOGO_THERMAL_PATH, INITIAL_BRANCHES, OFFICIAL_AGENCY_CONTACTS, OFFICIAL_MOBILE_PHONES } from '../../domain/expresoPunataConfig.ts'
import type { Shipment, CashShift, CashShiftHandover, FinancialMovement, DispatchManifest, FixedAsset, DriverCommissionVoucher } from '../../types/index.ts'
import type { CollectMemberDueResult, UnionLoan, UnionLoanPayment, UnionFine, UnionFinePayment } from '../unionService.ts'
import type { WorkerPaymentResult } from '../workerService.ts'
import type { GeneralExpenseResult } from '../expenseService.ts'
import type { DriverSettlementReceipt } from '../../domain/driverSettlementReceipt.ts'
import { readableError } from '../../utils/readableError.ts'
import { reportObservedError } from '../../firebase/observedCallable.ts'
import { loadShipmentTicketTemplate } from './ticketTemplateService.ts'
import type { ShipmentTicketTemplate } from './ticketTemplates.ts'
import { loadDocumentPrintTemplate } from './documentTemplateService.ts'
import { createDefaultDocumentTemplate, shouldIncludeDocumentLogo, type DocumentPrintTemplate } from './documentTemplates.ts'

type MovementPrintInput = Pick<FinancialMovement, 'branchId' | 'type' | 'amountCents' | 'paymentMethod'> & Partial<FinancialMovement>
type ShiftPrintInput = Pick<CashShift, 'id' | 'branchId' | 'operatorName' | 'initialCashCents' | 'expectedCashCents'> & Partial<Omit<CashShift, 'breakdown'>> & { breakdown: Partial<CashShift['breakdown']> }
type SettlementPrintInput = Pick<DriverSettlementReceipt, 'settlementNumber' | 'branchId' | 'driverName' | 'amountCents' | 'shipmentIds'> & Partial<DriverSettlementReceipt> & { id?: string }
type MemberPrintInput = { fullName: string; memberNumber?: string; phone?: string; ci?: string; category?: string }
type LoanPrintResult = { payment: UnionLoanPayment; balanceCents: number }
type FinePrintResult = { payment: UnionFinePayment; balanceCents: number }
type WorkerPrintInput = Partial<WorkerPaymentResult> & { amountCents: number; amountBob?: number; paymentNumber?: string; workerName?: string; workerCode?: string; workerCi?: string; workerRole?: string; period?: string; registeredByName?: string; receiptNumber?: string }
type ExpensePrintInput = Partial<GeneralExpenseResult> & { amountCents: number; amountBob?: number; branchId?: string; invoiceOrReceiptNumber?: string; paidAtIso?: string; createdByName?: string; registeredByName?: string; receiptNumber?: string }
const printPaymentMethod = (value?: string): 'cash' | 'qr' | 'transfer' | 'check' =>
  value === 'qr' || value === 'transfer' || value === 'check' ? value : 'cash'

export function getUnionFinePaymentBalanceAfter(fine: Pick<UnionFine, 'amountCents' | 'payments'>, payment: UnionFinePayment): number | null {
  if (!Number.isSafeInteger(fine.amountCents) || fine.amountCents < 0) return null
  const paymentIndex = fine.payments.findIndex((item) => item.id === payment.id || (!payment.id && item.receiptNumber === payment.receiptNumber))
  if (paymentIndex < 0) return null
  let paidThroughPayment = 0
  for (const item of fine.payments.slice(0, paymentIndex + 1)) {
    if (!Number.isSafeInteger(item.amountCents) || item.amountCents <= 0) return null
    paidThroughPayment += item.amountCents
    if (!Number.isSafeInteger(paidThroughPayment)) return null
  }
  if (paidThroughPayment > fine.amountCents) return null
  return fine.amountCents - paidThroughPayment
}

function ensureUnionFineReceiptFields(template: DocumentPrintTemplate): DocumentPrintTemplate {
  const required = ['recipient', 'items', 'financials', 'payment', 'operator', 'footer'] as const
  return {
    ...template,
    copies: template.copies.map((copy) => {
      const visibleFields = [...new Set([...copy.visibleFields, ...required])]
      return { ...copy, visibleFields, order: [...copy.order, ...required.filter((field) => !copy.order.includes(field))] }
    }) as DocumentPrintTemplate['copies'],
  }
}

function applyPrinterPaperToUnionReceipt(template: DocumentPrintTemplate, paperFormat: PaperFormat): DocumentPrintTemplate {
  return paperFormat === '58mm' || paperFormat === '80mm' ? { ...template, paperFormat } : template
}

export class PrintEngineService {
  private static instance: PrintEngineService
  private browserGuidePrinting = false

  public static getInstance(): PrintEngineService {
    if (!PrintEngineService.instance) {
      PrintEngineService.instance = new PrintEngineService()
    }
    return PrintEngineService.instance
  }

  /**
   * Imprime un documento unificado usando la impresora predeterminada o especificada.
   */
  public async printDocument(
    doc: UnifiedDocumentPayload,
    printerOverride?: PrinterProfile,
    guideCopies?: 1 | 2,
  ): Promise<PrintResult> {
    const effectivePrinter = printerOverride || getDefaultPrinter(doc.branchId)

    const browserGuide = doc.documentType === 'shipment_guide' && effectivePrinter.connectionType === 'browser_dialog'
    if (browserGuide && this.browserGuidePrinting) {
      return { success: false, jobId: '', connectionType: 'browser_dialog', status: 'failed',
        message: 'Ya hay una guía en el flujo de impresión.', dispatchedAtIso: new Date().toISOString() }
    }
    if (browserGuide) this.browserGuidePrinting = true

    const paperFormat: PaperFormat = effectivePrinter.paperFormat || '80mm'
    const isUnionFinePaymentReceipt = doc.metadata?.unionFinePaymentReceipt === true
    const options: {
      fontSize: 'compact' | 'normal' | 'large'
      marginsMm: number
      includeQr: boolean
      includeLogo: boolean
      cutPaper: boolean
      kickDrawer: boolean
      ticketTemplate?: ShipmentTicketTemplate
      documentTemplate?: DocumentPrintTemplate
    } = {
      fontSize: effectivePrinter.capabilities.fontSize,
      marginsMm: effectivePrinter.capabilities.marginsMm,
      includeQr: effectivePrinter.capabilities.supportsQrCode,
      includeLogo: shouldIncludeDocumentLogo(
        effectivePrinter.capabilities.supportsLogo,
        doc.documentType,
        paperFormat,
        effectivePrinter.connectionType,
        isUnionFinePaymentReceipt,
      ),
      cutPaper: effectivePrinter.cutPaperOnFinish,
      kickDrawer: effectivePrinter.kickDrawerOnReceipt,
    }

    try {
      let guidePresentation: UnifiedDocumentPayload | undefined
      if (browserGuide) {
        const [saved, presentation] = await Promise.all([
          loadDocumentPrintTemplate(doc.documentType).catch(() => {
            throw new Error('No se pudo cargar el diseño de guía guardado. Intente de nuevo antes de imprimir.')
          }),
          this.withOfficialPresentation(doc),
        ])
        options.documentTemplate = saved.template ?? undefined
        guidePresentation = presentation
      } else if (effectivePrinter.connectionType === 'browser_dialog' || effectivePrinter.connectionType === 'rawbt_intent') {
        try {
          const saved = await loadDocumentPrintTemplate(doc.documentType)
          if (saved.template) {
            let template = isUnionFinePaymentReceipt ? ensureUnionFineReceiptFields(saved.template) : saved.template
            if (isUnionFinePaymentReceipt || doc.documentType === 'member_due_receipt') template = applyPrinterPaperToUnionReceipt(template, paperFormat)
            options.documentTemplate = template
          } else if (isUnionFinePaymentReceipt) options.documentTemplate = applyPrinterPaperToUnionReceipt(createDefaultDocumentTemplate('union_fine_receipt'), paperFormat)
          else if (doc.documentType === 'member_due_receipt') options.documentTemplate = applyPrinterPaperToUnionReceipt(createDefaultDocumentTemplate('member_due_receipt'), paperFormat)
          else if (doc.documentType === 'shipment_guide') {
            const legacy = await loadShipmentTicketTemplate()
            if (legacy.template) options.ticketTemplate = legacy.template
          }
        } catch {
          // If Fase 3 Functions is not deployed yet, preserve the previously versioned guide template when available.
          if (isUnionFinePaymentReceipt) {
            options.documentTemplate = applyPrinterPaperToUnionReceipt(createDefaultDocumentTemplate('union_fine_receipt'), paperFormat)
          } else if (doc.documentType === 'member_due_receipt') {
            options.documentTemplate = applyPrinterPaperToUnionReceipt(createDefaultDocumentTemplate('member_due_receipt'), paperFormat)
          } else if (doc.documentType === 'shipment_guide') {
            try {
              const legacy = await loadShipmentTicketTemplate()
              if (legacy.template) options.ticketTemplate = legacy.template
            } catch { /* The legacy print path remains the safe fallback. */ }
          }
        }
      }
      if (effectivePrinter.connectionType !== 'virtual_pdf' && !options.documentTemplate &&
          ['worker_payroll_receipt', 'general_expense_voucher', 'commission_voucher', 'payment_receipt', 'union_fine_receipt'].includes(doc.documentType) &&
          (paperFormat === '58mm' || paperFormat === '80mm')) {
        options.documentTemplate = { ...createDefaultDocumentTemplate(doc.documentType), paperFormat }
      }
      const homeGuide = doc.documentType === 'shipment_guide' && doc.metadata?.deliveryType === 'Entrega a domicilio'
      if (homeGuide && !options.documentTemplate && (paperFormat === '58mm' || paperFormat === '80mm')) {
        options.documentTemplate = { ...createDefaultDocumentTemplate('shipment_guide'), paperFormat }
      }
      const outputPaperFormat = options.documentTemplate?.paperFormat || options.ticketTemplate?.paperFormat || paperFormat
      options.includeLogo = shouldIncludeDocumentLogo(
        effectivePrinter.capabilities.supportsLogo,
        doc.documentType,
        outputPaperFormat,
        effectivePrinter.connectionType,
        isUnionFinePaymentReceipt,
      )
      let result: PrintResult
      if (effectivePrinter.connectionType === 'virtual_pdf') result = await this.downloadVirtualPdf(doc, paperFormat)
      else {
        const documentWithPresentation = guidePresentation ?? await this.withOfficialPresentation(doc)
        if (effectivePrinter.connectionType === 'rawbt_intent') result = await printViaRawBt(documentWithPresentation, options.documentTemplate?.paperFormat || paperFormat, options)
        else if (browserGuide && (paperFormat === '58mm' || paperFormat === '80mm' || options.documentTemplate)) {
          const template = options.documentTemplate || { ...createDefaultDocumentTemplate('shipment_guide'), paperFormat: paperFormat === '58mm' ? '58mm' : '80mm' as const }
          const printOptions = { ...options, documentTemplate: template }
          result = await printViaBrowserDialog(documentWithPresentation, template.paperFormat, { ...printOptions, copyIndex: 0 })
          if (result.success && (homeGuide || guideCopies === 2 || (guideCopies === undefined && template.secondCopyEnabled))) {
            result = await printViaBrowserDialog(documentWithPresentation, template.paperFormat, { ...printOptions, copyIndex: 1 })
            if (result.success) result.message = 'Chrome recibió los trabajos de cliente y agencia. Compruebe las dos copias en la impresora.'
            else result.message = 'El flujo de cliente terminó. Copia de agencia sin confirmar. ' + result.message
            if (result.success && homeGuide) {
              result = await printViaBrowserDialog(documentWithPresentation, template.paperFormat, { ...printOptions, copyIndex: 2 })
              result.message = result.success ? 'Chrome recibió las tres copias. Entregue la última al chofer para la firma.' : 'Falta confirmar la copia para firma. ' + result.message
            }
          }
        }
        else result = await printViaBrowserDialog(documentWithPresentation, options.documentTemplate?.paperFormat || options.ticketTemplate?.paperFormat || paperFormat, options)
      }
      if (!result.success) {
        const incidentId = await reportObservedError({ code: 'print_failed' }, { module: 'printing', operation: 'printDocument' })
        if (incidentId) result.errorMessage = `${result.errorMessage || result.message} (Incidencia: ${incidentId})`
      }
      return result
    } catch (error) {
      const incidentId = await reportObservedError(error, { module: 'printing', operation: 'printDocument' })
      if (incidentId && error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
        try { Object.defineProperty(error, 'message', { configurable: true, value: `${error.message} (Incidencia: ${incidentId})` }) } catch {
          // Mantener el fallo de impresión original si el mensaje no admite cambios.
        }
      }
      throw error
    } finally {
      if (browserGuide) this.browserGuidePrinting = false
    }
  }

  private async withOfficialPresentation(doc: UnifiedDocumentPayload): Promise<UnifiedDocumentPayload> {
    const branch = INITIAL_BRANCHES.find((b) => b.id === doc.branchId) || INITIAL_BRANCHES[0]
    const isShipmentGuide = doc.documentType === 'shipment_guide'
    const officialGuideBranch = OFFICIAL_AGENCY_CONTACTS.find(agency => agency.id === doc.branchId)

    const fallback = {
      ...doc,
      branchName: doc.branchName || branch.name,
      branchAddress: isShipmentGuide ? officialGuideBranch?.address || branch.address : doc.branchAddress || branch.address,
      branchPhone: isShipmentGuide ? officialGuideBranch?.phone || branch.phone : doc.branchPhone || branch.phone,
      ...(isShipmentGuide && {
        logoUrl: EXPRESO_PUNATA_LOGO_PATH,
        guideAgencyAddresses: OFFICIAL_AGENCY_CONTACTS.map(agency => ({
          name: agency.name,
          address: agency.address,
          phone: agency.phone,
        })),
        guideMobilePhones: [...OFFICIAL_MOBILE_PHONES],
      }),
    }

    const { fetchSystemConfig } = await import('../configService.ts')
    const response = await fetchSystemConfig()
    if (response.status === 'configured' && response.isOfficial && response.config) {
      const { company, branches, documentNotices } = response.config
      const moduleNotice = doc.documentType === 'member_due_receipt' ? documentNotices?.contributions
        : doc.documentType === 'worker_payroll_receipt' ? documentNotices?.personnel
        : doc.documentType === 'fixed_asset_label' ? documentNotices?.inventory : undefined
      const officialBranch = branches?.[doc.branchId]
      return {
        ...fallback,
        companyName: company?.tradeName || fallback.companyName,
        logoUrl: doc.documentType === 'shipment_guide' || doc.documentType === 'member_due_receipt' || doc.metadata?.unionFinePaymentReceipt === true
          ? EXPRESO_PUNATA_LOGO_PATH
          : company?.logoUrl || fallback.logoUrl,
        branchName: officialBranch?.name || fallback.branchName,
        branchAddress: doc.documentType === 'shipment_guide' ? officialGuideBranch?.address || fallback.branchAddress : officialBranch?.address ?? fallback.branchAddress,
        branchPhone: doc.documentType === 'shipment_guide' ? officialGuideBranch?.phone || fallback.branchPhone : officialBranch?.phone ?? fallback.branchPhone,
        footerNotes: [...new Set([...(doc.footerNotes || []), company?.legalNotice, moduleNotice].filter((note): note is string => Boolean(note)))],
      }
    }

    return fallback
  }

  /**
   * Genera y descarga un documento PDF virtual.
   */
  public async downloadVirtualPdf(
    doc: UnifiedDocumentPayload,
    paperFormat: PaperFormat = 'letter'
  ): Promise<PrintResult> {
    const jobId = `pdf-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`
    const nowIso = new Date().toISOString()

    try {
      doc = await this.withOfficialPresentation(doc)
      const isThermal = paperFormat === '58mm' || paperFormat === '80mm'
      const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: isThermal ? [paperFormat === '58mm' ? 58 : 80, 200] : paperFormat === 'half_letter' ? [140, 216] : 'letter',
      })

      const pageWidth = pdf.internal.pageSize.getWidth()
      let y = 12

      // Encabezado
      pdf.setFont('helvetica', 'bold')
      pdf.setFontSize(isThermal ? 13 : 16)
      pdf.text(doc.companyName || 'EXPRESO PUNATA', pageWidth / 2, y, { align: 'center', maxWidth: pageWidth - 12 })
      y += 5

      pdf.setFont('helvetica', 'normal')
      pdf.setFontSize(isThermal ? 9 : 10)
      pdf.text(`Agencia: ${doc.branchName || doc.branchId}`, pageWidth / 2, y, { align: 'center' })
      y += 4
      if (doc.branchAddress) {
        const lines = pdf.splitTextToSize(doc.branchAddress, pageWidth - 14) as string[]
        pdf.text(lines, pageWidth / 2, y, { align: 'center' })
        y += 4 * lines.length
      }
      if (doc.branchPhone) {
        pdf.text(`Tel: ${doc.branchPhone}`, pageWidth / 2, y, { align: 'center' })
        y += 4
      }

      pdf.line(8, y, pageWidth - 8, y)
      y += 5

      pdf.setFont('helvetica', 'bold')
      pdf.setFontSize(isThermal ? 11 : 12)
      pdf.text(doc.title.toUpperCase(), pageWidth / 2, y, { align: 'center' })
      y += 4
      pdf.setFontSize(isThermal ? 10 : 11)
      pdf.text(`DOC: ${doc.documentNumber}`, pageWidth / 2, y, { align: 'center' })
      y += 6

      pdf.setFont('helvetica', 'normal')
      pdf.setFontSize(isThermal ? 8.5 : 9.5)
      pdf.text(`Fecha: ${new Date(doc.timestampIso).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}`, 10, y)
      y += 4
      pdf.text(`Operador: ${doc.operatorName}`, 10, y)
      y += 5

      if (doc.sender) {
        pdf.text(`Remitente: ${doc.sender.name}`, 10, y)
        y += 4
      }
      if (doc.recipient) {
        pdf.text(`${recipientLabel(doc)}: ${doc.recipient.name}`, 10, y)
        y += 5
      }

      if (doc.items && doc.items.length > 0) {
        pdf.line(8, y, pageWidth - 8, y)
        y += 4
        pdf.setFont('helvetica', 'bold')
        pdf.text('Contenido:', 10, y)
        y += 4
        pdf.setFont('helvetica', 'normal')
        for (const it of doc.items) {
          pdf.text(`${it.quantity}x ${it.description} (${it.weightKg || 0} kg) - Bs ${(it.totalBob || 0).toFixed(2)}`, 10, y)
          y += 4
        }
      }

      if (doc.financials) {
        pdf.line(8, y, pageWidth - 8, y)
        y += 5
        pdf.setFont('helvetica', 'bold')
        pdf.setFontSize(isThermal ? 11 : 13)
        const total = doc.financials.totalBob || (doc.financials.amountCents / 100) || 0
        pdf.text(`TOTAL: Bs ${total.toFixed(2)}`, pageWidth - 10, y, { align: 'right' })
        y += 6
      }

      pdf.setFont('helvetica', 'italic')
      pdf.setFontSize(7.5)
      for (const text of ['DOCUMENTO OPERATIVO INTERNO — NO CONSTITUYE FACTURA FISCAL', ...(doc.footerNotes || [])]) {
        for (const line of pdf.splitTextToSize(text, pageWidth - 16) as string[]) {
          y += 4
          if (y > pdf.internal.pageSize.getHeight() - 10) { pdf.addPage(); y = 12 }
          pdf.text(line, pageWidth / 2, y, { align: 'center' })
        }
      }

      const fileName = `${doc.documentType}_${doc.documentNumber}.pdf`
      pdf.save(fileName)

      return {
        success: true,
        jobId,
        connectionType: 'virtual_pdf',
        status: 'pdf_downloaded',
        message: `Documento PDF generado y descargado: ${fileName}`,
        dispatchedAtIso: nowIso,
      }
    } catch (err: unknown) {
      return {
        success: false,
        jobId,
        connectionType: 'virtual_pdf',
        status: 'failed',
        message: 'Error al generar documento PDF.',
        errorMessage: readableError(err, 'Error de impresión'),
        dispatchedAtIso: nowIso,
      }
    }
  }

  /**
   * Genera el código HTML del documento para vista previa en pantalla o modal.
   */
  public async generatePreviewHtml(
    doc: UnifiedDocumentPayload,
    paperFormat: PaperFormat = '80mm',
    ticketTemplate?: ShipmentTicketTemplate,
    documentTemplate?: DocumentPrintTemplate,
    presentationOptions: { includeLogo?: boolean; includeQr?: boolean; copyIndex?: 0 | 1 } = {},
  ): Promise<string> {
    const includeLogo = shouldIncludeDocumentLogo(
      presentationOptions.includeLogo ?? true,
      doc.documentType,
      paperFormat,
      'browser_dialog',
      doc.metadata?.unionFinePaymentReceipt === true,
    )
    return await buildDocumentHtml(await this.withOfficialPresentation(doc), paperFormat, { includeLogo, includeQr: presentationOptions.includeQr, copyIndex: presentationOptions.copyIndex, ticketTemplate, documentTemplate })
  }

  /**
   * Construye un payload unificado a partir de una encomienda real.
   */
  public buildFromShipment(
    shipment: Shipment,
    operatorName: string,
    isDeliveryProof: boolean = false,
    signatureUrl?: string | null
  ): UnifiedDocumentPayload {
    const branch = INITIAL_BRANCHES.find((b) => b.id === shipment.originBranchId)
    const destBranch = INITIAL_BRANCHES.find((b) => b.id === shipment.destinationBranchId)
    const originalOperator = isDeliveryProof ? shipment.deliveryRecord?.deliveredByName : shipment.registeredByName
    if (!branch || !destBranch || branch.id === destBranch.id) throw new Error('La guía no identifica una ruta válida.')

    const amountBob = (shipment.finalAmountCents || 0) / 100
    const assignedTransport = shipment.assignedVehicle || shipment.transportAssignment

    return {
      documentType: isDeliveryProof ? 'delivery_proof' : 'shipment_guide',
      title: isDeliveryProof ? 'CONSTANCIA DE ENTREGA DE ENCOMIENDA' : 'GUÍA OFICIAL DE ENCOMIENDA',
      subtitle: `${branch.name} ➔ ${destBranch.name}`,
      branchId: isDeliveryProof ? shipment.destinationBranchId : shipment.originBranchId,
      branchName: isDeliveryProof ? destBranch.name : branch.name,
      branchAddress: isDeliveryProof ? destBranch.address : branch.address,
      branchPhone: isDeliveryProof ? destBranch.phone : branch.phone,
      documentNumber: shipment.trackingCode,
      trackingCode: shipment.trackingCode,
      qrContent: `EXPRESO-PUNATA:${shipment.trackingCode}`,
      timestampIso: isDeliveryProof && shipment.deliveryRecord?.deliveredAtIso ? shipment.deliveryRecord.deliveredAtIso : (shipment.createdAtIso || (typeof shipment.createdAt === 'string' ? shipment.createdAt : '')),
      operatorName: originalOperator || operatorName,
      sender: {
        name: shipment.sender.name,
        phone: shipment.sender.phone,
        docType: shipment.sender.docType,
        docNumber: shipment.sender.docNumber,
      },
      recipient: {
        name: shipment.recipient.name,
        phone: shipment.recipient.phone,
        docType: shipment.recipient.docType,
        docNumber: shipment.recipient.docNumber,
        relationship: shipment.deliveryRecord?.recipientRelationship,
      },
      items: shipment.items.map((it) => ({
        description: it.description,
        quantity: it.quantity,
        packaging: it.packaging,
        weightKg: shipment.totalWeightKg,
        totalBob: amountBob,
      })),
      metadata: {
        originCity: shipment.originCity,
        destinationCity: shipment.destinationCity,
        packageCount: shipment.packageCount,
        totalWeightKg: shipment.totalWeightKg,
        driverName: assignedTransport?.driverName || '',
        vehicle: assignedTransport ? `Móvil ${assignedTransport.mobileNumber} · ${assignedTransport.vehiclePlate}` : '',
        swornDeclarationText: 'El remitente declara bajo su responsabilidad que el contenido informado es verídico y no incluye artículos prohibidos.',
        deliveryType: shipment.deliveryType === 'home' ? 'Entrega a domicilio' : shipment.deliveryType === 'direct_driver' ? 'Entrega por conductor' : 'Recojo en agencia',
        deliveryAddress: shipment.deliveryAddress,
        shipmentStatus: shipment.status,
      },
      financials: {
        subtotalBob: amountBob,
        totalBob: amountBob,
        amountCents: shipment.finalAmountCents,
        paymentTiming: shipment.paymentTiming,
        paymentStatus: shipment.paymentStatus === 'paid' ? 'paid' : 'pending',
        paymentMethod: shipment.paymentMethod,
        collectedByDriverUid: shipment.deliveryRecord?.collectedByDriverUid || shipment.driverCustody?.driverUid || shipment.assignedVehicle?.driverUid || null,
      },
      dispatch: assignedTransport ? {
        originBranchName: branch.name,
        destinationBranchName: destBranch.name,
        vehiclePlate: assignedTransport.vehiclePlate,
        mobileNumber: assignedTransport.mobileNumber,
        driverName: assignedTransport.driverName,
        driverPhone: assignedTransport.driverPhone,
        totalPackages: shipment.packageCount,
        totalWeightKg: shipment.totalWeightKg,
        totalCodToCollectBob: shipment.paymentStatus === 'paid' ? 0 : amountBob,
      } : undefined,
      signatures: {
        operatorSignatureName: originalOperator || operatorName,
        clientSignatureName: isDeliveryProof ? (shipment.deliveryRecord?.receivedByName || shipment.recipient.name) : undefined,
        signatureDataUrl: signatureUrl || shipment.deliveryRecord?.signatureDataUrl,
      },
      footerNotes: [
        ...(isDeliveryProof && shipment.deliveryRecord?.paperReceiptConfirmed ? ['Entrega a domicilio. Firma en copia física en la agencia de destino.'] : []),
        'Conserve este comprobante para cualquier consulta sobre su envío.',
      ],
    }
  }

  /**
   * Construye un payload unificado para recibo de cobro en ventanilla.
   */
  public buildFromCashMovement(
    movement: MovementPrintInput,
    operatorName: string
  ): UnifiedDocumentPayload {
    const branch = INITIAL_BRANCHES.find((b) => b.id === movement.branchId) || INITIAL_BRANCHES[0]
    const amountBob = movement.amountCents / 100
    const mType = movement.type as string

    const paymentConditionLabel =
      mType === 'driver_remittance'
        ? (movement.settlementType === 'partial' ? 'RENDICIÓN PARCIAL EN CAJA' : 'RENDICIÓN COMPLETA EN CAJA')
        : mType === 'cod_income'
        ? 'POR PAGAR — COBRADO EN DESTINO'
        : mType === 'origin_paid' || mType === 'shipment_income'
        ? 'PAGADO EN ORIGEN (ENCOMIENDA)'
        : mType === 'contribution_income' || mType === 'monthly_fee_income' || mType === 'contribution'
        ? 'APORTE / CUOTA SOCIAL'
        : mType === 'worker_payroll'
        ? 'PAGO DE HABERES PERSONAL'
        : mType === 'expense' || mType === 'general_expense'
        ? 'EGRESO OPERATIVO AUTORIZADO'
        : mType === 'refund'
        ? 'DEVOLUCIÓN DE FONDOS'
        : 'MOVIMIENTO REGISTRADO EN CAJA'

    const title =
      mType === 'expense' || mType === 'general_expense'
        ? 'COMPROBANTE DE EGRESO OPERATIVO'
        : mType === 'worker_payroll'
        ? 'RECIBO DE PAGO DE PERSONAL'
        : mType === 'contribution_income' || mType === 'monthly_fee_income' || mType === 'contribution'
        ? 'RECIBO DE APORTE / CUOTA SOCIAL'
        : mType === 'driver_remittance'
        ? 'ACTA DE RENDICIÓN DE CONDUCTOR'
        : 'RECIBO DE COBRO EN VENTANILLA'

    return {
      documentType: 'payment_receipt',
      title,
      subtitle: movement.concept || movement.description,
      branchId: movement.branchId,
      branchName: branch.name,
      branchAddress: branch.address,
      branchPhone: branch.phone,
      documentNumber: movement.id || `REC-${Date.now().toString().slice(-6)}`,
      trackingCode: movement.trackingCode || undefined,
      timestampIso: movement.timestamp || new Date().toISOString(),
      operatorName,
      financials: {
        subtotalBob: amountBob,
        totalBob: amountBob,
        amountCents: movement.amountCents,
        paymentMethod: movement.paymentMethod === 'none' ? 'cash' : movement.paymentMethod,
        paymentStatus: 'paid',
        paymentConditionLabel,
      },
      footerNotes: ['Comprobante de movimiento oficial de caja.'],
    }
  }

  /**
   * Construye un payload unificado para cierre de turno y arqueo de caja.
   */
  public buildFromCashShift(
    shift: ShiftPrintInput,
    operatorName: string
  ): UnifiedDocumentPayload {
    const branch = INITIAL_BRANCHES.find((b) => b.id === shift.branchId) || INITIAL_BRANCHES[0]
    const b = shift.breakdown

    const driverRemittanceCents = (b.driverRemittanceCents !== undefined && b.driverRemittanceCents !== null)
      ? b.driverRemittanceCents
      : (b.otherIncomeCents || 0)

    const contributionsIncomeCents = (b.contributionsIncomeCents !== undefined && b.contributionsIncomeCents !== null)
      ? b.contributionsIncomeCents
      : (b.monthlyFeesIncomeCents || 0)

    return {
      documentType: 'cash_shift_close',
      title: 'ACTA DE CIERRE DE TURNO Y ARQUEO',
      subtitle: `Turno: ${shift.id}`,
      branchId: shift.branchId,
      branchName: branch.name,
      branchAddress: branch.address,
      branchPhone: branch.phone,
      documentNumber: shift.id,
      timestampIso: shift.closedAt || new Date().toISOString(),
      operatorName: shift.closedByName || operatorName,
      financials: {
        subtotalBob: (shift.expectedCashCents || 0) / 100,
        totalBob: (shift.actualCashCents ?? shift.expectedCashCents ?? 0) / 100,
        amountCents: shift.actualCashCents ?? shift.expectedCashCents ?? 0,
        initialCashBob: (shift.initialCashCents || 0) / 100,
        expectedCashBob: (shift.expectedCashCents || 0) / 100,
        countedCashBob: shift.actualCashCents !== undefined && shift.actualCashCents !== null ? shift.actualCashCents / 100 : undefined,
        differenceBob: shift.differenceCents !== undefined && shift.differenceCents !== null ? shift.differenceCents / 100 : undefined,
        paymentConditionLabel: 'ARQUEO Y CONCILIACIÓN DE CAJA',
      },
      logoUrl: EXPRESO_PUNATA_LOGO_THERMAL_PATH,
      items: shift.closingSummary ? [
        { description: `Apertura ${shift.closingSummary.openedByName} · ${new Date(shift.closingSummary.openedAtIso).toLocaleString('es-BO')}`, quantity: 1 },
        { description: `Cierre definitivo ${shift.closingSummary.closedByName} · ${new Date(shift.closingSummary.closedAtIso).toLocaleString('es-BO')}`, quantity: 1 },
        { description: `Jornada: ${shift.closingSummary.turnCount} turnos · ${shift.closingSummary.handoverCount} cambios`, quantity: 1 },
        { description: `Saldo apertura ${formatCurrencyBob(shift.closingSummary.openingCashCents, true)} · ingresos ${formatCurrencyBob(shift.closingSummary.totalIncomeCents, true)} · egresos ${formatCurrencyBob(shift.closingSummary.totalExpenseCents, true)}`, quantity: 1 },
        ...shift.closingSummary.turns.map((turn) => ({
          description: `${turn.shiftNumber} · ${turn.operatorName} · ${new Date(turn.startedAtIso).toLocaleString('es-BO')} a ${turn.endedAtIso ? new Date(turn.endedAtIso).toLocaleString('es-BO') : 'abierto'} · recibió ${formatCurrencyBob(turn.receivedCashCents, true)} · ingresos ${formatCurrencyBob(turn.incomeCents, true)} · egresos ${formatCurrencyBob(turn.expenseCents, true)} · esperado ${formatCurrencyBob(turn.expectedCashCents, true)} · contado ${turn.countedCashCents === null ? 'N/D' : formatCurrencyBob(turn.countedCashCents, true)} · diferencia ${turn.differenceCents === null ? 'N/D' : formatCurrencyBob(turn.differenceCents, true)}${turn.receivedByName ? ` · recibió Caja: ${turn.receivedByName}` : ''}${turn.notes ? ` · Obs: ${turn.notes}` : ''}`,
          quantity: 1,
        })),
        { description: `Diferencias de traspaso ${formatCurrencyBob(shift.closingSummary.handoverDifferencesCents, true)} · diferencia de cierre ${formatCurrencyBob(shift.closingSummary.finalCloseDifferenceCents, true)} · saldo final ${formatCurrencyBob(shift.closingSummary.finalCashCents, true)}`, quantity: 1 },
      ] : [
        { description: 'Fondo Inicial de Caja', quantity: 1, totalBob: (shift.initialCashCents || 0) / 100 },
        { description: 'Ingresos por Encomiendas (Origen)', quantity: 1, totalBob: (b.shipmentsIncomeCents || 0) / 100 },
        { description: 'Ingresos por encomiendas Por pagar', quantity: 1, totalBob: (b.codIncomeCents || 0) / 100 },
        { description: 'Remesas Rendidas por Choferes', quantity: 1, totalBob: driverRemittanceCents / 100 },
        { description: 'Aportes y Cuotas de Socios', quantity: 1, totalBob: contributionsIncomeCents / 100 },
        { description: 'Recaudación de Préstamos (no es ingreso)', quantity: 1, totalBob: (b.loanRepaymentsCents || 0) / 100 },
        { description: 'Egresos de Caja Autorizados', quantity: 1, totalBob: -((b.expensesCents || 0) / 100) },
      ],
      signatures: {
        operatorSignatureName: shift.operatorName,
      },
      footerNotes: [
        ...(shift.closingSummary ? ['CIERRE CONSOLIDADO DE JORNADA — el traspaso de efectivo entre turnos no se contabiliza como ingreso ni egreso.'] : []),
        shift.closingNotes ? `Observaciones: ${shift.closingNotes}` : 'Arqueo de turno completado.',
      ],
    }
  }

  public buildFromCashShiftHandover(handover: CashShiftHandover): UnifiedDocumentPayload {
    const branch = INITIAL_BRANCHES.find((item) => item.id === handover.branchId) || INITIAL_BRANCHES[0]
    return {
      documentType: 'cash_shift_close',
      title: 'COMPROBANTE DE CAMBIO DE TURNO',
      subtitle: `Caja · ${handover.handoverNumber}`,
      branchId: handover.branchId,
      branchName: branch.name,
      branchAddress: branch.address,
      branchPhone: branch.phone,
      logoUrl: EXPRESO_PUNATA_LOGO_THERMAL_PATH,
      documentNumber: handover.handoverNumber,
      timestampIso: handover.timestampIso,
      operatorName: handover.initiatedByName,
      financials: {
        subtotalBob: handover.expectedCashCents / 100,
        totalBob: (handover.receivedCashCents ?? handover.expectedCashCents) / 100,
        amountCents: handover.receivedCashCents ?? handover.expectedCashCents,
        initialCashBob: handover.expectedCashCents / 100,
        expectedCashBob: handover.expectedCashCents / 100,
        countedCashBob: handover.receivedCashCents == null ? undefined : handover.receivedCashCents / 100,
        differenceBob: handover.differenceCents == null ? undefined : handover.differenceCents / 100,
        paymentConditionLabel: 'TRASPASO DE RESPONSABILIDAD — NO ES INGRESO NI EGRESO',
      },
      items: [
        { description: `Turno saliente: ${handover.outgoingOperatorName} (${handover.outgoingShiftId})`, quantity: 1 },
        { description: `Turno entrante: ${handover.incomingOperatorName} (${handover.incomingShiftId})`, quantity: 1 },
        { description: `Responsable que registró: ${handover.initiatedByName}`, quantity: 1 },
        { description: `Fecha y hora: ${new Date(handover.timestampIso).toLocaleString('es-BO')}`, quantity: 1 },
        { description: handover.receivedCashCents == null || handover.differenceCents == null ? `Sin conteo · saldo trasladado ${formatCurrencyBob(handover.expectedCashCents, true)} · diferencia sin verificar` : `Efectivo esperado ${formatCurrencyBob(handover.expectedCashCents, true)} · efectivo recibido ${formatCurrencyBob(handover.receivedCashCents, true)} · diferencia ${formatCurrencyBob(handover.differenceCents, true)}`, quantity: 1 },
      ],
      signatures: { operatorSignatureName: handover.outgoingOperatorName, clientSignatureName: handover.incomingOperatorName },
      footerNotes: [handover.notes ? `Observaciones: ${handover.notes}` : 'Traspaso de Caja confirmado por el operador entrante.'],
    }
  }

  /**
   * Construye un payload unificado para acta de rendición de cuentas de conductor.
   */
  public buildFromDriverSettlement(
    settlement: SettlementPrintInput,
    operatorName: string
  ): UnifiedDocumentPayload {
    const branch = INITIAL_BRANCHES.find((b) => b.id === settlement.branchId) || INITIAL_BRANCHES[0]
    const amountBob = (settlement.amountCents || 0) / 100

    return {
      documentType: 'driver_settlement',
      title: 'ACTA DE RENDICIÓN DE FONDOS DE CONDUCTOR',
      subtitle: `Comprobante: ${settlement.settlementNumber || settlement.id}`,
      branchId: settlement.branchId || 'punata',
      branchName: branch.name,
      branchAddress: branch.address,
      branchPhone: branch.phone,
      documentNumber: settlement.settlementNumber || settlement.id || 'RENDICION-SIN-NUMERO',
      timestampIso: settlement.createdAtIso || new Date().toISOString(),
      operatorName,
      financials: {
        subtotalBob: amountBob,
        totalBob: amountBob,
        amountCents: settlement.amountCents || 0,
        driverBalanceBeforeBob: settlement.previousDriverBalanceCents !== undefined ? settlement.previousDriverBalanceCents / 100 : undefined,
        driverRemittanceBob: amountBob,
        driverBalanceRemainingBob: settlement.remainingDriverBalanceCents !== undefined ? settlement.remainingDriverBalanceCents / 100 : 0,
        remittanceType: settlement.remainingDriverBalanceCents === 0 ? 'full' : 'partial',
        paymentMethod: 'cash',
        paymentConditionLabel: settlement.remainingDriverBalanceCents === 0 ? 'RENDICIÓN COMPLETA EN CAJA' : 'RENDICIÓN PARCIAL EN CAJA',
      },
      // Guías vinculadas se listan como referencia sin duplicar el monto total de la rendición en cada fila
      items: (settlement.shipmentIds || []).map((sId: string) => ({
        description: `Guía conciliada: ${sId}`,
        quantity: 1,
      })),
      signatures: {
        operatorSignatureName: operatorName,
        driverSignatureName: settlement.driverName || 'Conductor Titular',
      },
      footerNotes: [
        'Transferencia interna de custodia bajo verificación física.',
      ],
    }
  }

  /**
   * Construye un payload unificado para manifiesto de despacho y hoja de ruta.
   */
  public buildFromDispatchManifest(
    manifest: DispatchManifest,
    operatorName: string
  ): UnifiedDocumentPayload {
    const originBranch = INITIAL_BRANCHES.find((b) => b.id === manifest.originBranchId) || INITIAL_BRANCHES[0]
    const destBranch = INITIAL_BRANCHES.find((b) => b.id === manifest.destinationBranchId) || INITIAL_BRANCHES[1]
    const codBob = (manifest.totalCodAmountCents || 0) / 100

    return {
      documentType: 'dispatch_manifest',
      title: 'MANIFIESTO DE DESPACHO Y HOJA DE RUTA',
      subtitle: `${originBranch.name} ➔ ${destBranch.name}`,
      branchId: manifest.originBranchId,
      branchName: originBranch.name,
      branchAddress: originBranch.address,
      branchPhone: originBranch.phone,
      documentNumber: manifest.manifestNumber || manifest.id,
      timestampIso: manifest.dispatchedAtIso || manifest.dispatchedAt || new Date().toISOString(),
      operatorName: manifest.dispatchedByName || operatorName,
      qrContent: `EXPRESO-PUNATA:MAN:${manifest.manifestNumber || manifest.id}:${manifest.vehiclePlate}:${manifest.driverName}`,
      dispatch: {
        originBranchName: originBranch.name,
        destinationBranchName: destBranch.name,
        vehiclePlate: manifest.vehiclePlate,
        mobileNumber: manifest.mobileNumber,
        driverName: manifest.driverName,
        driverPhone: manifest.driverPhone,
        totalPackages: manifest.totalPackages || manifest.shipmentSummaries?.reduce((acc, s) => acc + (s.packageCount || 1), 0) || 0,
        totalWeightKg: manifest.totalWeightKg || manifest.shipmentSummaries?.reduce((acc, s) => acc + (s.totalWeightKg || 0), 0) || 0,
        totalCodToCollectBob: codBob,
      },
      financials: {
        subtotalBob: codBob,
        totalBob: codBob,
        amountCents: manifest.totalCodAmountCents || 0,
        paymentConditionLabel: codBob > 0 ? `POR PAGAR EN DESTINO: Bs ${codBob.toFixed(2)}` : 'SIN COBROS PENDIENTES',
      },
      items: (manifest.shipmentSummaries || []).map((s) => ({
        description: `Guía: ${s.trackingCode} (${s.packageCount || 1} bulto(s) - ${s.senderName} ➔ ${s.recipientName})`,
        quantity: s.packageCount || 1,
        weightKg: s.totalWeightKg,
        totalBob: (s.finalAmountCents || 0) / 100,
      })),
      signatures: {
        driverSignatureName: manifest.driverName,
        operatorSignatureName: manifest.dispatchedByName || operatorName,
        clientSignatureName: manifest.receivedByName || undefined,
      },
      footerNotes: [
        `Vehículo: ${manifest.vehiclePlate} | Móvil: Nº ${manifest.mobileNumber}`,
        `Total Guías: ${manifest.totalShipments || manifest.shipmentIds?.length || 0} | Bultos: ${manifest.totalPackages}`,
        manifest.departureNotes ? `Observaciones: ${manifest.departureNotes}` : 'Manifiesto oficial de carga interprovincial.',
      ],
    }
  }

  /**
   * Construye un payload unificado para recibo de aporte de socio o cuota mensual.
   */
  public buildFromMemberPayment(
    paymentResult: CollectMemberDueResult,
    member: MemberPrintInput,
    branchId: string,
    operatorName: string
  ): UnifiedDocumentPayload {
    const branch = INITIAL_BRANCHES.find((b) => b.id === branchId) || INITIAL_BRANCHES[0]
    const amountBob = paymentResult.amountCents / 100
    const [year, month] = (paymentResult.period || '').split('-')
    const period = /^\d{4}-(0[1-9]|1[0-2])$/.test(paymentResult.period)
      ? new Intl.DateTimeFormat('es-BO', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(+year, +month - 1, 1))).toUpperCase() + ' ' + year
      : (paymentResult.periodLabel || paymentResult.period || 'Sin período registrado').toUpperCase()
    return {
      documentType: 'member_due_receipt',
      title: 'RECIBO CUOTA MENSUAL',
      subtitle: 'PERÍODO ' + period,
      branchId,
      branchName: branch.name,
      logoUrl: EXPRESO_PUNATA_LOGO_PATH,
      branchAddress: branch.address,
      branchPhone: branch.phone,
      documentNumber: paymentResult.receiptNumber,
      timestampIso: paymentResult.paidAtIso || '',
      operatorName: paymentResult.collectedByName || operatorName,
      qrContent: `EXPRESO-PUNATA:SOC-REC:${paymentResult.receiptNumber}:${paymentResult.memberNumber}:${amountBob.toFixed(2)}`,
      recipient: {
        name: `${paymentResult.memberNumber} - ${paymentResult.memberName || member?.fullName || 'Socio'}`,
        phone: member?.phone,
        docType: 'CI',
        docNumber: member?.ci,
      },
      financials: {
        subtotalBob: amountBob,
        totalBob: amountBob,
        amountCents: paymentResult.amountCents,
        paymentMethod: printPaymentMethod(paymentResult.paymentMethod),
        paymentConditionLabel: paymentResult.status === 'paid' ? 'CUOTA PAGADA' : 'PAGO PARCIAL',
      },
      signatures: {
        operatorSignatureName: paymentResult.collectedByName || operatorName,
        clientSignatureName: paymentResult.memberName || member?.fullName,
      },
      footerNotes: [
        ...(paymentResult.dueDate ? ['Vencimiento: ' + paymentResult.dueDate.split('-').reverse().join('/')] : []),
        ...(paymentResult.remainingBalanceCents > 0 ? ['Saldo pendiente: Bs ' + (paymentResult.remainingBalanceCents / 100).toFixed(2)] : []),
      ],
    }
  }

  public buildFromUnionLoanPayment(paymentResult: LoanPrintResult, loan: Pick<UnionLoan, 'loanNumber' | 'memberNumber' | 'memberName'>, member: MemberPrintInput | undefined, branchId: string, operatorName: string): UnifiedDocumentPayload {
    const branch = INITIAL_BRANCHES.find((item) => item.id === branchId) || INITIAL_BRANCHES[0]
    const amountBob = paymentResult.payment.amountCents / 100
    return {
      documentType: 'payment_receipt', title: 'COMPROBANTE DE PAGO DE PRÉSTAMO', subtitle: loan.loanNumber,
      branchId, branchName: branch.name, branchAddress: branch.address, branchPhone: branch.phone,
      documentNumber: paymentResult.payment.receiptNumber, timestampIso: paymentResult.payment.paidAtIso || new Date().toISOString(), operatorName: paymentResult.payment.collectedByName || operatorName,
      recipient: { name: `${member?.memberNumber || loan.memberNumber} - ${member?.fullName || loan.memberName || 'Afiliado'}`, phone: member?.phone },
      items: [{ description: `Pago de cuota del préstamo ${loan.loanNumber}`, quantity: 1, totalBob: amountBob }],
      financials: { subtotalBob: amountBob, totalBob: amountBob, amountCents: paymentResult.payment.amountCents, paymentMethod: paymentResult.payment.paymentMethod, paymentStatus: paymentResult.balanceCents > 0 ? 'pending' : 'paid', paymentConditionLabel: paymentResult.balanceCents > 0 ? 'PAGO PARCIAL DE PRÉSTAMO' : 'PRÉSTAMO CANCELADO' },
      footerNotes: [`Saldo restante: Bs ${(paymentResult.balanceCents / 100).toFixed(2)}`, `Responsable: ${paymentResult.payment.collectedByName || operatorName}`],
    }
  }

  public buildFromUnionFinePayment(paymentResult: FinePrintResult, fine: Pick<UnionFine, 'category' | 'reason' | 'memberNumber' | 'memberName'>, _viewBranchId: string, operatorName: string): UnifiedDocumentPayload {
    const branchId = paymentResult.payment.branchId
    const branch = INITIAL_BRANCHES.find((item) => item.id === branchId)
    if (!branch) throw new Error('El pago no identifica una agencia válida para el comprobante.')
    const amountBob = paymentResult.payment.amountCents / 100
    const categoryLabel = fine.category === 'deportes' ? 'Deportes' : fine.category === 'transporte' ? 'Transporte' : fine.category === 'conflictos' ? 'Conflictos' : 'Otros'
    return {
      documentType: 'union_fine_receipt', title: 'COMPROBANTE DE PAGO DE MULTA', subtitle: `${categoryLabel} · ${fine.reason}`,
      branchId, branchName: branch.name, branchAddress: branch.address, branchPhone: branch.phone,
      logoUrl: EXPRESO_PUNATA_LOGO_PATH,
      documentNumber: paymentResult.payment.receiptNumber, timestampIso: paymentResult.payment.paidAtIso || '', operatorName: paymentResult.payment.collectedByName || operatorName,
      recipient: { name: `${paymentResult.payment.memberNumber || fine.memberNumber} - ${paymentResult.payment.memberName || fine.memberName}` },
      items: [{ description: `${categoryLabel}: ${fine.reason}`, quantity: 1, totalBob: amountBob }],
      financials: { subtotalBob: amountBob, totalBob: amountBob, amountCents: paymentResult.payment.amountCents, paymentMethod: paymentResult.payment.paymentMethod, paymentStatus: paymentResult.balanceCents > 0 ? 'pending' : 'paid', paymentConditionLabel: paymentResult.balanceCents > 0 ? 'PAGO PARCIAL DE MULTA' : 'MULTA CANCELADA' },
      footerNotes: [`Saldo restante: Bs ${(paymentResult.balanceCents / 100).toFixed(2)}`],
      metadata: { unionFinePaymentReceipt: true },
    }
  }

  /**
   * Genera e imprime un ticket de prueba y diagnóstico de estación de trabajo.
   */
  /**
   * Construye el documento unificado para comprobante de pago de salario o anticipo a trabajador.
   */
  public buildFromWorkerPayment(
    payment: WorkerPrintInput,
    branchId: string,
    operatorName: string
  ): UnifiedDocumentPayload {
    const branch = INITIAL_BRANCHES.find((b) => b.id === branchId) || INITIAL_BRANCHES[0]
    const amountBob = payment.amountBob || (payment.amountCents ? payment.amountCents / 100 : 0)

    return {
      documentType: 'worker_payroll_receipt',
      title: 'RECIBO DE PAGO DE PERSONAL',
      subtitle: `Concepto: ${payment.concept || 'Nómina / Salario'}`,
      branchId,
      branchName: branch.name,
      branchAddress: branch.address,
      branchPhone: branch.phone,
      documentNumber: payment.paymentNumber || payment.receiptNumber || 'REC-TRA-00000',
      timestampIso: payment.paidAtIso || new Date().toISOString(),
      operatorName: payment.registeredByName || operatorName,
      qrContent: `EXPRESO-PUNATA:PAGO-TRA:${payment.paymentNumber || payment.receiptNumber}:${payment.workerCode || ''}:${amountBob.toFixed(2)}`,
      recipient: {
        name: `${payment.workerName || 'Trabajador'} (${payment.workerCode || ''})`,
        docType: 'CI',
        docNumber: payment.workerCi || '',
      },
      items: [
        {
          description: `${payment.concept || 'Sueldo / Adelanto'} (${payment.period || 'Período corriente'})`,
          quantity: 1,
          totalBob: amountBob,
        },
      ],
      financials: {
        subtotalBob: amountBob,
        totalBob: amountBob,
        amountCents: payment.amountCents || Math.round(amountBob * 100),
        paymentMethod: printPaymentMethod(payment.paymentMethod),
        paymentConditionLabel: 'PAGO DE PERSONAL EFECTUADO',
      },
      signatures: {
        operatorSignatureName: payment.registeredByName || operatorName,
        clientSignatureName: payment.workerName || 'Firma Trabajador',
      },
      footerNotes: [
        `Cargo: ${payment.workerRole || 'Personal'} | Período: ${payment.period || '-'}`,
        `Método: ${(payment.paymentMethod || 'cash').toUpperCase()}`,
        'Constancia de pago y conformidad de recepción de fondos.',
      ],
    }
  }

  /**
   * Construye el documento unificado para comprobante oficial de egreso operativo.
   */
  public buildFromGeneralExpense(
    expense: ExpensePrintInput,
    branchId: string,
    operatorName: string
  ): UnifiedDocumentPayload {
    const branch = INITIAL_BRANCHES.find((b) => b.id === branchId) || INITIAL_BRANCHES[0]
    const amountBob = expense.amountBob || (expense.amountCents ? expense.amountCents / 100 : 0)

    return {
      documentType: 'general_expense_voucher',
      title: 'COMPROBANTE DE EGRESO OPERATIVO',
      subtitle: `Categoría: ${(expense.category || 'Gasto').toUpperCase()}`,
      branchId,
      branchName: branch.name,
      branchAddress: branch.address,
      branchPhone: branch.phone,
      documentNumber: expense.voucherNumber || 'EGR-00000',
      timestampIso: expense.createdAtIso || expense.paidAtIso || new Date().toISOString(),
      operatorName: expense.createdByName || expense.registeredByName || operatorName,
      qrContent: `EXPRESO-PUNATA:EGRESO:${expense.voucherNumber}:${expense.category}:${amountBob.toFixed(2)}`,
      recipient: {
        name: expense.supplier ? `Proveedor / Beneficiario: ${expense.supplier}` : 'Beneficiario General',
        docType: expense.invoiceOrReceiptNumber ? 'DOC' : undefined,
        docNumber: expense.invoiceOrReceiptNumber,
      },
      items: [
        {
          description: expense.concept || 'Gasto operativo',
          quantity: 1,
          totalBob: amountBob,
        },
      ],
      financials: {
        subtotalBob: amountBob,
        totalBob: amountBob,
        amountCents: expense.amountCents || Math.round(amountBob * 100),
        paymentMethod: printPaymentMethod(expense.paymentMethod),
        paymentConditionLabel: 'EGRESO OPERATIVO CONTABILIZADO',
      },
      signatures: {
        operatorSignatureName: expense.createdByName || operatorName,
        clientSignatureName: expense.supplier || 'Recibí Conforme',
      },
      footerNotes: [
        `Categoría: ${(expense.category || '').toUpperCase()} | Sucursal: ${(expense.branchId || branchId).toUpperCase()}`,
        expense.invoiceOrReceiptNumber ? `Nro Factura / Recibo: ${expense.invoiceOrReceiptNumber}` : '',
        'Comprobante interno justificado y auditado para rendición de caja.',
      ].filter(Boolean),
    }
  }

  /**
   * Construye el documento para etiqueta térmica de inventario de activo fijo.
   */

  public buildFromCommissionVoucher(
    voucher: DriverCommissionVoucher & { driverPhone?: string },
    operatorName: string
  ): UnifiedDocumentPayload {
    const branch = INITIAL_BRANCHES.find((b) => b.id === voucher.branchId) || INITIAL_BRANCHES[0]
    const amountBob = voucher.settledAmountBob || (voucher.settledAmountCents ? voucher.settledAmountCents / 100 : 0)
    const remainingBob = (voucher.remainingPendingCents || 0) / 100

    return {
      documentType: 'commission_voucher',
      title: 'VALE DE LIQUIDACIÓN DE COMISIÓN',
      subtitle: 'TRANSPORTE Y ENCOMIENDAS',
      branchId: voucher.branchId || branch.id,
      branchName: branch.name,
      branchAddress: branch.address,
      branchPhone: branch.phone,
      documentNumber: voucher.voucherNumber || 'COM-00000',
      timestampIso: voucher.createdAtIso || new Date().toISOString(),
      operatorName: voucher.paidByName || operatorName,
      qrContent: `EXPRESO-PUNATA:COMISION:${voucher.voucherNumber}:${voucher.driverName}:${amountBob.toFixed(2)}`,
      recipient: {
        name: `Conductor: ${voucher.driverName || 'Conductor'}`,
        phone: voucher.driverPhone,
      },
      items: [
        {
          description: `Liquidación de comisiones acumuladas (${voucher.commissionRecordIds?.length || 0} guías)`,
          quantity: voucher.commissionRecordIds?.length || 1,
          totalBob: amountBob,
        },
      ],
      financials: {
        subtotalBob: amountBob,
        totalBob: amountBob,
        amountCents: voucher.settledAmountCents || Math.round(amountBob * 100),
        paymentMethod: 'cash',
        paymentConditionLabel: 'PAGO DE COMISIÓN EFECTUADO EN CAJA',
      },
      signatures: {
        operatorSignatureName: voucher.paidByName || operatorName,
        clientSignatureName: voucher.driverName || 'Firma Conductor (Recibí Conforme)',
      },
      footerNotes: [
        `Saldo pendiente tras liquidación: Bs. ${remainingBob.toFixed(2)}`,
        voucher.notes ? `Observaciones: ${voucher.notes}` : '',
        'Comprobante contable de egreso de caja por comisión de encomiendas.',
      ].filter(Boolean),
    }
  }

  public buildFromFixedAssetLabel(
    asset: Pick<FixedAsset, 'assetCode' | 'name' | 'category' | 'physicalLocation' | 'responsiblePersonName' | 'status'> & Partial<FixedAsset>,
    branchId: string
  ): UnifiedDocumentPayload {
    const branch = INITIAL_BRANCHES.find((b) => b.id === (asset.branchId || branchId)) || INITIAL_BRANCHES[0]

    return {
      documentType: 'fixed_asset_label',
      title: 'ACTIVO FIJO — EXPRESO PUNATA',
      subtitle: `Código: ${asset.assetCode}`,
      branchId: asset.branchId || branchId,
      branchName: branch.name,
      branchAddress: branch.address,
      branchPhone: branch.phone,
      documentNumber: asset.assetCode,
      timestampIso: new Date().toISOString(),
      operatorName: asset.responsiblePersonName || 'Encargado',
      qrContent: asset.qrPayload || (asset.id ? `EXPRESO-PUNATA:ACTIVO:${asset.id}` : `EXPRESO-PUNATA:ACTIVO:${asset.assetCode}:${asset.branchId}`),
      items: [
        {
          description: asset.name,
          quantity: 1,
        },
      ],
      footerNotes: [
        `Categoría: ${(asset.category || '').toUpperCase()}`,
        `Ubicación: ${asset.physicalLocation}`,
        `Responsable: ${asset.responsiblePersonName}`,
        `Estado: ${(asset.status || '').toUpperCase()}`,
      ],
    }
  }

  public async printTestTicket(
    branchId: string = 'punata',
    operatorName: string = 'Administrador',
    printerOverride?: PrinterProfile
  ): Promise<PrintResult> {
    const branch = INITIAL_BRANCHES.find((b) => b.id === branchId) || INITIAL_BRANCHES[0]
    const nowIso = new Date().toISOString()
    const printer = printerOverride || getDefaultPrinter(branchId)

    const testDoc: UnifiedDocumentPayload = {
      documentType: 'test_page',
      title: 'PÁGINA DE PRUEBA Y DIAGNÓSTICO',
      subtitle: '[TICKET DE PRUEBA SINTÉTICO]',
      branchId,
      branchName: branch.name,
      branchAddress: branch.address,
      branchPhone: branch.phone,
      documentNumber: `TEST-${Date.now().toString().slice(-6)}`,
      timestampIso: nowIso,
      operatorName,
      operatorRole: 'Operador / Administrador',
      qrContent: `EXPRESO-PUNATA:TEST-PRINT:${branchId}:${printer.id}:${nowIso}`,
      items: [
        { description: 'Verificación de fuentes y márgenes', quantity: 1, unitPriceBob: 0, totalBob: 0 },
        { description: 'Alineación de columnas térmicas', quantity: 1, unitPriceBob: 0, totalBob: 0 },
        { description: 'Contraste de líneas y separadores', quantity: 1, unitPriceBob: 0, totalBob: 0 },
      ],
      financials: {
        subtotalBob: 0,
        totalBob: 0,
        amountCents: 0,
        paymentConditionLabel: 'PRUEBA OPERATIVA — SIN VALOR COMERCIAL',
      },
      footerNotes: [
        `Impresora: ${printer.name}`,
        `Conexión: ${printer.connectionType.toUpperCase()}`,
        `Formato: ${printer.paperFormat} | Margen: ${printer.capabilities.marginsMm}mm`,
        `Plataforma: ${isAndroidDevice() ? 'Android (RawBT Ready)' : 'Windows / Web (Browser Dialog Ready)'}`,
        'Si lee este mensaje con claridad, su estación está lista para operar.',
      ],
    }

    return await this.printDocument(testDoc, printer)
  }

  /**
   * Ejecuta un autodiagnóstico de capacidades del dispositivo actual.
   */
  public runDiagnostics(branchId: string = 'punata') {
    const isAndroid = isAndroidDevice()
    const profiles = loadPrinterProfiles(branchId)
    const hasLocalStorage = typeof localStorage !== 'undefined'
    const defaultPrinter = profiles.find((p) => p.isDefault) || profiles[0]

    return {
      platform: isAndroid ? 'Android' : 'Windows / Escritorio',
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'Node.js',
      storageAvailable: hasLocalStorage,
      activeProfilesCount: profiles.length,
      defaultPrinterName: defaultPrinter?.name || 'Ninguna configurada',
      defaultFormat: defaultPrinter?.paperFormat || '80mm',
      defaultConnection: defaultPrinter?.connectionType || 'browser_dialog',
      rawBtSupported: isAndroid,
      browserDialogSupported: typeof window !== 'undefined',
      readyForProduction: profiles.length > 0 && hasLocalStorage,
    }
  }
}

export const printEngine = PrintEngineService.getInstance()
