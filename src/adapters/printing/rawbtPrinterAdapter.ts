import {
  type UnifiedDocumentPayload,
  type PaperFormat,
  type PrintResult,
  resolvePaymentConditionLabel,
} from '../../types/printing.ts'
import { readableError } from '../../utils/readableError.ts'
import { hasCargo, officeLines, needsSignatures, recipientLabel } from './thermalLayout.ts'
import { THERMAL_TICKET_LOGO } from './ticketLogoPresentation.ts'
import { TEMPLATE_FIELD_CATALOG, homeReceiptLines, templateFieldValue, normalizeDocumentTemplate, resolveSwornDeclarationText, type DocumentPrintTemplate } from '../../services/printing/documentTemplates.ts'

async function logoCommand(paper: PaperFormat): Promise<number[]> {
  if (typeof Image === 'undefined') return []
  try {
    const image = new Image()
    image.src = THERMAL_TICKET_LOGO
    await image.decode()
    const canvas = document.createElement('canvas')
    const width = canvas.width = paper === '58mm' ? 240 : 320
    const height = canvas.height = Math.round(width * image.height / image.width)
    const ctx = canvas.getContext('2d')
    if (!ctx) return []
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(image, 0, 0, width, height)
    const pixels = ctx.getImageData(0, 0, width, height).data
    // ESC/POS GS v 0, un bit por punto, desde el bit más significativo.
    const bytes = [29, 118, 48, 0, width / 8, 0, height & 255, height >> 8]
    for (let i = 0; i < pixels.length; i += 32) {
      let byte = 0
      for (let j = 0; j < 8; j++) if (pixels[i + j * 4] < 150) byte |= 128 >> j
      bytes.push(byte)
    }
    return bytes
  } catch {
    return [] // Conservar el encabezado de texto si el recurso no está disponible.
  }
}

function printContacts(builder: EscPosBuilder, signatures = false) {
  builder.align('center').bold(false)
  if (signatures) builder.feed(3).line('____________   ____________').line('Entregado por   Recibido por')
  builder.feed(1)
  for (const line of officeLines) builder.line(line)
}

/**
 * Constructor de comandos ESC/POS para impresoras térmicas (58mm y 80mm).
 * Configurado con CodePage 1252 (WPC1252) para soporte nativo de español (tildes y eñes).
 */
export class EscPosBuilder {
  private buffer: number[] = []

  constructor() {
    this.init()
  }

  logo(command: number[] = []): this {
    this.buffer.push(...command)
    return this
  }

  init(): this {
    // ESC @: Inicializar impresora
    this.buffer.push(0x1b, 0x40)
    // ESC t 16: Seleccionar Code Page 1252 (WPC1252 / Latin-1)
    this.buffer.push(0x1b, 0x74, 16)
    return this
  }

  align(alignment: 'left' | 'center' | 'right'): this {
    // ESC a n: 0=izq, 1=centro, 2=der
    const n = alignment === 'center' ? 1 : alignment === 'right' ? 2 : 0
    this.buffer.push(0x1b, 0x61, n)
    return this
  }

  bold(enable: boolean): this {
    // ESC E n: 1=activar, 0=desactivar
    this.buffer.push(0x1b, 0x45, enable ? 1 : 0)
    return this
  }

  doubleSize(enable: boolean): this {
    // GS ! n: 0x11 para 2x ancho y 2x alto, 0x00 normal
    this.buffer.push(0x1d, 0x21, enable ? 0x11 : 0x00)
    return this
  }

  /**
   * Codifica texto en Code Page 1252 para impresión de caracteres en español.
   */
  text(str: string): this {
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i)
      if (code < 128) {
        this.buffer.push(code)
      } else {
        const char = str[i]
        // Tabla de mapeo a CP1252 (Western European)
        const map: Record<string, number> = {
          á: 0xe1, é: 0xe9, í: 0xed, ó: 0xf3, ú: 0xfa,
          Á: 0xc1, É: 0xc9, Í: 0xcd, Ó: 0xd3, Ú: 0xda,
          ñ: 0xf1, Ñ: 0xd1,
          ü: 0xfc, Ü: 0xdc,
          '¡': 0xa1, '¿': 0xbf, 'º': 0xba, 'ª': 0xaa,
        }
        this.buffer.push(map[char] ?? 0x20)
      }
    }
    return this
  }

  line(str: string = ''): this {
    if (str) this.text(str)
    this.buffer.push(0x0a) // LF
    return this
  }

  separator(char: string = '-', width: number = 42): this {
    this.line(char.repeat(width))
    return this
  }

  feed(lines: number = 2): this {
    for (let i = 0; i < lines; i++) {
      this.buffer.push(0x0a)
    }
    return this
  }

  cut(mode: 'partial' | 'full' = 'partial'): this {
    // GS V: corte parcial (66,0) o completo (0,0), según la preferencia configurada.
    this.buffer.push(0x1d, 0x56, ...(mode === 'full' ? [0x00, 0x00] : [0x42, 0x00]))
    return this
  }

  kickDrawer(): this {
    // ESC p 0 25 250: Pulso para abrir gaveta en pin 2
    this.buffer.push(0x1b, 0x70, 0x00, 0x19, 0xfa)
    return this
  }

  /**
   * Imprime un código QR nativo ESC/POS (Model 2).
   */
  qrCode(content: string): this {
    const dataBytes: number[] = []
    for (let i = 0; i < content.length; i++) {
      dataBytes.push(content.charCodeAt(i) & 0xff)
    }
    const len = dataBytes.length + 3
    const pL = len % 256
    const pH = Math.floor(len / 256)

    // 1. Establecer modelo QR (Modelo 2)
    this.buffer.push(0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00)
    // 2. Establecer tamaño del módulo (4 puntos)
    this.buffer.push(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x04)
    // 3. Establecer nivel de corrección de error (Nivel M = 49)
    this.buffer.push(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31)
    // 4. Almacenar datos en el buffer del símbolo
    this.buffer.push(0x1d, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30, ...dataBytes)
    // 5. Imprimir el símbolo QR
    this.buffer.push(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30)
    return this
  }

  toBytes(): Uint8Array {
    return new Uint8Array(this.buffer)
  }

  toBase64(): string {
    const bytes = this.toBytes()
    let binary = ''
    const len = bytes.byteLength
    for (let i = 0; i < len; i++) {
      binary += String.fromCharCode(bytes[i])
    }
    return btoa(binary)
  }
}

/**
 * Construye el payload ESC/POS para un documento unificado de Expreso Punata.
 * Respeta la identidad oficial EXPRESO PUNATA y datos reales de sucursal.
 */
export function buildEscPosDocument(
  doc: UnifiedDocumentPayload,
  paperFormat: PaperFormat = '80mm',
  options: {
    logo?: number[]
    cutPaper?: boolean
    kickDrawer?: boolean
  } = {}
): EscPosBuilder {
  const is58mm = paperFormat === '58mm'
  const colWidth = is58mm ? 32 : 44
  const builder = new EscPosBuilder()

  if (options.kickDrawer) {
    builder.kickDrawer()
  }

  // Encabezado Oficial
  builder.align('center').logo(options.logo)
  builder.doubleSize(true).bold(true).line(doc.companyName || 'EXPRESO PUNATA').doubleSize(false).bold(false)
  builder.line(`Agencia: ${doc.branchName || doc.branchId}`)
  builder.separator('=', colWidth)

  builder.bold(true).line(doc.title.toUpperCase())
  if (doc.subtitle) builder.line(doc.subtitle)
  builder.line(`DOC: ${doc.documentNumber}`)
  if (doc.trackingCode) builder.line(`GUIA: ${doc.trackingCode}`)
  builder.bold(false)
  builder.separator('-', colWidth)

  // Metadatos
  builder.align('center')
  const dateStr = doc.timestampIso ? new Date(doc.timestampIso).toLocaleString('es-BO', { timeZone: 'America/La_Paz' }) : 'No registrada'
  builder.line(`Fecha: ${dateStr}`)
  builder.line(`Operador: ${doc.operatorName}`)

  // Condición real de cobro
  const paymentCondition = resolvePaymentConditionLabel(doc.financials)
  builder.bold(true).line(`Condicion: ${paymentCondition}`).bold(false)

  if (hasCargo(doc) && doc.dispatch) {
    builder.separator('-', colWidth)
    builder.line(`Ruta: ${doc.dispatch.originBranchName} -> ${doc.dispatch.destinationBranchName}`)
    if (doc.dispatch.vehiclePlate) builder.line(`Movil: ${doc.dispatch.mobileNumber || ''} (${doc.dispatch.vehiclePlate})`)
    if (doc.dispatch.driverName) builder.line(`Conductor: ${doc.dispatch.driverName}`)
    builder.line(`N.º de móvil: ${doc.dispatch.mobileNumber || 'No registrado'}`)
    builder.line(`Bultos: ${doc.dispatch.totalPackages} (${doc.dispatch.totalWeightKg.toFixed(1)} kg)`)
  }

  if (hasCargo(doc) && doc.sender) {
    builder.separator('-', colWidth)
    builder.line(`Remitente: ${doc.sender.name}`)
    if (doc.sender.phone) builder.line(`Tel: ${doc.sender.phone}`)
  }

  if (doc.recipient) {
    builder.separator('-', colWidth)
    builder.line(`${recipientLabel(doc)}: ${doc.recipient.name}`)
    if (doc.recipient.phone) builder.line(`Tel: ${doc.recipient.phone}`)
    if (doc.recipient.relationship) builder.line(`Parentesco: ${doc.recipient.relationship}`)
  }

  // Ítems
  if (doc.items && doc.items.length > 0) {
    builder.separator('-', colWidth)
    builder.bold(true).line(doc.documentType === 'shipment_guide' ? 'DETALLE DE CARGA / PAQUETES:' : 'DETALLE:').bold(false)
    for (const item of doc.items) {
      builder.line(item.quantity === 1 && needsSignatures(doc) ? item.description : `${item.quantity}x ${item.description}`)
      if (hasCargo(doc) && item.weightKg) builder.line(`   Peso: ${item.weightKg.toFixed(1)} kg`)
      if (item.totalBob !== undefined) builder.line(`   Subtotal: Bs ${item.totalBob.toFixed(2)}`)
    }
  }

  // Finanzas
  if (doc.financials) {
    builder.separator('-', colWidth)
    if (doc.financials.paymentMethod) {
      builder.line(`Metodo: ${doc.financials.paymentMethod.toUpperCase()}`)
    }
    if (doc.financials.driverBalanceBeforeBob !== undefined) {
      builder.line(`Saldo Chofer Antes: Bs ${doc.financials.driverBalanceBeforeBob.toFixed(2)}`)
      builder.line(`Rendido a Caja:     Bs ${(doc.financials.driverRemittanceBob || 0).toFixed(2)}`)
      builder.line(`Saldo Remanente:    Bs ${(doc.financials.driverBalanceRemainingBob || 0).toFixed(2)}`)
    }
    builder.separator('=', colWidth)
    builder.align('center')
    const totalBob = doc.financials.totalBob || (doc.financials.amountCents / 100) || 0
    builder.bold(true).doubleSize(true).line(`TOTAL: Bs ${totalBob.toFixed(2)}`).doubleSize(false).bold(false)
  }

  // Código QR nativo
  const qrContent = doc.qrContent || (doc.trackingCode ? `EXPRESO-PUNATA:${doc.trackingCode}` : null)
  if (qrContent) {
    builder.feed(1).align('center')
    builder.qrCode(qrContent)
    builder.feed(1)
  }

  // Pie de página oficial
  builder.align('center')
  builder.feed(1)
  if (doc.documentType === 'shipment_guide') {
    builder.line(resolveSwornDeclarationText(undefined, doc))
    builder.feed(1)
  }
  printContacts(builder, needsSignatures(doc))
  builder.line(templateFieldValue('footer', doc))

  if (options.cutPaper !== false) {
    builder.feed(3)
    builder.cut()
  } else {
    builder.feed(2)
  }

  return builder
}

/**
 * Envía el documento a la aplicación Android RawBT mediante el esquema oficial ru.a402d.rawbtprinter.
 */
export async function printViaRawBt(
  doc: UnifiedDocumentPayload,
  paperFormat: PaperFormat = '80mm',
  options: {
    cutPaper?: boolean
    kickDrawer?: boolean
    includeQr?: boolean
    documentTemplate?: DocumentPrintTemplate
  } = {}
): Promise<PrintResult> {
  const jobId = `rawbt-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`
  const nowIso = new Date().toISOString()

  try {
    const settings = { ...options, logo: await logoCommand(paperFormat) }
    const builder = options.documentTemplate
      ? buildEscPosTemplateDocument(doc, paperFormat, options.documentTemplate, settings)
      : buildEscPosDocument(doc, paperFormat, settings)
    const base64Data = builder.toBase64()

    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return {
        success: true,
        jobId,
        connectionType: 'rawbt_intent',
        status: 'dispatched_to_driver',
        message: 'Contexto de prueba sin navegador detectado.',
        bytesSent: builder.toBytes().length,
        dispatchedAtIso: nowIso,
      }
    }

    // Esquema de Intent estándar para ru.a402d.rawbtprinter en Android
    const intentUrl = `intent:base64,${base64Data}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`

    // En navegadores Android modernos, asignar window.location.href o simular clic en enlace
    // funciona de manera más confiable que un iframe oculto para lanzar la app RawBT
    try {
      const link = document.createElement('a')
      link.href = intentUrl
      link.style.display = 'none'
      document.body.appendChild(link)
      link.click()
      setTimeout(() => {
        try {
          if (link.parentNode) document.body.removeChild(link)
        } catch {
          // La navegación a RawBT ya se solicitó; un fallo al retirar el enlace no cambia el trabajo.
        }
      }, 2000)
    } catch {
      window.location.href = intentUrl
    }

    return {
      success: true,
      jobId,
      connectionType: 'rawbt_intent',
      status: 'dispatched_to_driver',
      message: 'Documento enviado a la aplicación RawBT. Verifique la emisión física en su impresora.',
      bytesSent: builder.toBytes().length,
      dispatchedAtIso: nowIso,
    }
  } catch (err: unknown) {
    return {
      success: false,
      jobId,
      connectionType: 'rawbt_intent',
      status: 'failed',
      message: 'Fallo al comunicarse con la aplicación RawBT.',
      errorMessage: readableError(err, 'Error al comunicarse con la aplicación RawBT.'),
      errorClassification: 'safeToRetry',
      dispatchedAtIso: nowIso,
    }
  }
}

export function buildEscPosTemplateDocument(doc: UnifiedDocumentPayload, paperFormat: PaperFormat, input: DocumentPrintTemplate, options: { logo?: number[]; cutPaper?: boolean; kickDrawer?: boolean; includeQr?: boolean } = {}): EscPosBuilder {
  const template = normalizeDocumentTemplate(doc.documentType, input)
  const width = paperFormat === '58mm' ? 32 : 44
  const builder = new EscPosBuilder()
  if (options.kickDrawer) builder.kickDrawer()
  const proof = homeReceiptLines(doc)
  const copies = proof.length || template.secondCopyEnabled ? template.copies : [template.copies[0]]
  copies.forEach((copy, index) => {
    if (doc.documentType === 'shipment_guide') copy = template.copies[0]
    builder.align('center').logo(options.logo).bold(true).doubleSize(true).line(doc.companyName || 'EXPRESO PUNATA').doubleSize(false).bold(false)
    if (doc.branchName) builder.line(doc.branchName)
    if ((doc.documentType === 'passenger_ticket')) builder.bold(true).line(copy.label).bold(false)
    builder.separator(template.separator === 'solid' ? '=' : '-', width)
    for (const id of copy.order.filter(field => copy.visibleFields.includes(field))) {
      if (id === 'qr') {
        const content = doc.qrContent || (doc.trackingCode ? `EXPRESO-PUNATA:${doc.trackingCode}` : '')
        if (options.includeQr !== false && content) builder.align('center').qrCode(content)
        continue
      }
      const fine = doc.documentType === 'union_fine_receipt' || doc.metadata?.unionFinePaymentReceipt
      if (id === 'branch' || (fine && id === 'subtitle' && doc.items?.length)) continue
      builder.align('center').bold(copy.fieldStyles[id]?.bold === true || ['title', 'number', 'tracking', 'financials'].includes(id))
      if (id === 'swornDeclaration') {
        builder.bold(false).line(resolveSwornDeclarationText(template, doc))
      } else {
        const label = ['title', 'footer', 'subtitle'].includes(id) ? ''
          : id === 'recipient' ? recipientLabel(doc)
          : id === 'items' ? (fine ? 'Motivo' : 'Detalle')
          : id === 'financials' ? (fine ? 'Importe pagado' : 'Total')
          : id === 'driver' ? 'Conductor' : TEMPLATE_FIELD_CATALOG.find(f => f.id === id)?.label
        const value = templateFieldValue(id, doc)
        if (value) builder.line(label ? `${label}: ${value}` : value)
        if (id === 'driver' && doc.documentType === 'shipment_guide') builder.line(`N.º de móvil: ${doc.dispatch?.mobileNumber || 'No registrado'}`)
      }
    }
    printContacts(builder, needsSignatures(doc))
    if (index < copies.length - 1) {
      builder.feed(3)
      if (template.cutBetweenCopies === 'page_break') builder.cut(template.cutPreference)
    }
  })
  if (proof.length) {
    builder.feed(3)
    if (template.cutBetweenCopies === 'page_break') builder.cut(template.cutPreference)
    builder.align('center').logo(options.logo).bold(false)
    for (const line of proof) builder.line(line || ' ')
    printContacts(builder)
  }
  if (template.cutAtEnd === 'driver' && options.cutPaper !== false) builder.feed(3).cut(template.cutPreference)
  else builder.feed(2)
  return builder
}

/**
 * Detecta si el cliente actual está ejecutándose en un dispositivo Android.
 */
export function isAndroidDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  return /android/i.test(navigator.userAgent)
}
