import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import XLSX from 'xlsx'
import { legacyDb, openLegacyLocalBrowser } from './legacyLocalHarness.mjs'

const harness = await openLegacyLocalBrowser({ port: 4174, role: 'directiva_admin' })
const { page } = harness
const evidenceDir = process.env.E2E_EVIDENCE_DIR || path.resolve('tmp/reports-verification')
fs.mkdirSync(evidenceDir, { recursive: true })
try {
  await page.getByRole('button', { name: 'Reportes & Estadísticas' }).click()
  const sections = [
    ['Tablero Consolidado', '29-reportes-dashboard.png'],
    ['Encomiendas y Logística', '30-reportes-encomiendas.png'],
    ['Caja y Finanzas', '31-reportes-caja.png'],
    ['Conductores y Custodia', '32-reportes-conductores.png'],
    ['Socios y Mensualidades', '33-reportes-socios.png'],
    ['Personal y Gastos', '34-reportes-personal-gastos.png'],
    ['Bienes Fijos e Inventario', '35-reportes-bienes-fijos.png'],
  ]
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  for (const [name, screenshot] of sections) {
    const tab = page.getByRole('button', { name, exact: true })
    await tab.click()
    assert(await tab.isVisible(), name)
    assert.equal(await page.getByText('PERMISSION_DENIED').count(), 0, name)
    await page.screenshot({ path: path.join(evidenceDir, screenshot), fullPage: true })
    console.log('Reporte verificado:', name)
  }
  const movementId = 'report-export-cod-cochabamba'
  const date = new Date().toISOString()
  await legacyDb.collection('financial_movements').doc(movementId).set({
    type: 'cod_income', branchId: 'cochabamba', amountCents: 7017, paymentMethod: 'cash',
    operatorName: 'Operadora de conciliación', createdAtIso: date,
  })
  await page.getByRole('button', { name: 'Caja y Finanzas', exact: true }).click()
  const pickBranch = page.locator('select').filter({ has: page.locator('option[value="cochabamba"]') }).filter({ has: page.locator('option[value="all"]') })
  await pickBranch.selectOption('cochabamba')
  await page.getByText('Operadora de conciliación', { exact: true }).waitFor()

  async function download(label) {
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: label, exact: true }).click(),
    ])
    return file.path()
  }
  const csv = fs.readFileSync(await download('CSV'), 'utf8')
  assert.match(csv, new RegExp(movementId))
  assert.match(csv, /"cochabamba";"cod_income";"70.17";"7017"/)
  const workbook = XLSX.readFile(await download('Excel (.xlsx)'))
  const workbookRows = XLSX.utils.sheet_to_json(workbook.Sheets.Registros, { header: 1 })
  assert.deepEqual(workbookRows.find(row => row[0] === movementId)?.slice(1, 5), ['cochabamba', 'cod_income', '70.17', 7017])
  const pdf = fs.readFileSync(await download('PDF'), 'latin1')
  assert.match(pdf, /Cochabamba/)
  assert.match(pdf, /70[.,]17/)
  await pickBranch.selectOption('all')

  const referenceDate = date.slice(0, 10)
  const referencePeriod = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date(date)).slice(0, 7)
  const base = { branchId: 'cochabamba', createdAtIso: date }
  const fixtures = [
    ['shipments', 'Encomiendas y Logística', 'CBB-EXPORT', { trackingCode: 'CBB-EXPORT', originBranchId: 'cochabamba', destinationBranchId: 'punata', status: 'received', paymentTiming: 'destination_cod', paymentStatus: 'pending', finalAmountCents: 1719, sender: { name: 'Remitente Fixture' }, recipient: { name: 'Destino Fixture' }, createdAt: new Date(date) }],
    ['manifests', 'Conductores y Custodia', 'CHOFER-EXPORT', { driverUid: 'driver-export', driverName: 'CHOFER-EXPORT', originBranchId: 'cochabamba', destinationBranchId: 'punata', status: 'received', totalShipments: 1 }],
    ['union_dues', 'Socios y Mensualidades', 'CUOTA-EXPORT', { memberId: 'export-member', memberNumber: 'SOC-Q', memberName: 'CUOTA-EXPORT', period: referencePeriod, amountCents: 1722, paidAmountCents: 200, balanceCents: 1522, dueDate: referenceDate, status: 'partial' }],
    ['union_expenses', 'Personal y Gastos', 'GASTO-EXPORT', { expenseCode: 'GASTO-EXPORT', supplier: 'GASTO-EXPORT', amountCents: 1723, category: 'operativo' }],
    ['fixed_assets', 'Bienes Fijos e Inventario', 'BIEN-EXPORT', { assetCode: 'BIEN-EXPORT', name: 'BIEN-EXPORT', category: 'oficina', acquisitionDate: referenceDate, acquisitionCostCents: 1724, status: 'in_use' }],
    ['union_members', 'Afiliados y obligaciones', 'SOCIO-EXPORT', { memberNumber: 'SOC-Q', fullName: 'SOCIO-EXPORT', status: 'active' }],
    ['union_loans', 'Préstamos', 'PRE-EXPORT', { loanNumber: 'PRE-EXPORT', memberId: 'export-member', memberName: 'SOCIO-EXPORT', principalCents: 1725, balanceCents: 1725, status: 'active', grantDate: referenceDate }],
    ['union_fines', 'Multas y sanciones', 'MUL-EXPORT', { fineNumber: 'MUL-EXPORT', reason: 'MUL-EXPORT', memberId: 'export-member', memberName: 'SOCIO-EXPORT', amountCents: 1726, balanceCents: 1726, category: 'deportes', date: referenceDate, status: 'pending' }],
    ['driver_commission_records', 'Comisiones de conductores', 'COM-EXPORT', { driverUid: 'driver-export', driverName: 'COM-EXPORT', trackingCode: 'COM-EXPORT', commissionAmountCents: 1727, financialBranchId: 'cochabamba', originBranchId: 'punata', status: 'accrued' }],
    ['union_sports_events', 'Deportes y asistencia', 'DEP-EXPORT', { activityName: 'DEP-EXPORT', date: referenceDate, status: 'completed' }],
    ['branch_consumables', 'Almacén logístico', 'INS-EXPORT', { code: 'INS-EXPORT', name: 'INS-EXPORT', description: 'INS-EXPORT', unit: 'pieza', currentStock: 17 }],
    ['shipment_incidents', 'Incidencias de encomiendas', 'INC-EXPORT', { trackingCode: 'INC-EXPORT', description: 'INC-EXPORT', status: 'open', incidentType: 'damage' }],
  ]
  await Promise.all(fixtures.map(([collection, name, marker, fields]) =>
    legacyDb.collection(collection).doc(name === 'Afiliados y obligaciones' ? 'export-member' : marker).set({ ...base, ...fields })))
  const markers = new Map(fixtures.map(([, name, marker]) => [name, marker]))
  markers.set('Patrimonio y documentos', 'BIEN-EXPORT')

  for (const name of [...sections.map(([name]) => name), 'Afiliados y obligaciones', 'Préstamos', 'Multas y sanciones', 'Deportes y asistencia', 'Patrimonio y documentos', 'Comisiones de conductores', 'Almacén logístico', 'Incidencias de encomiendas']) {
    const reportResponse = page.waitForResponse(response =>
      response.url().endsWith('/getSystemReport') && response.request().method() === 'POST')
    await page.getByRole('button', { name, exact: true }).click()
    const response = await reportResponse
    const marker = markers.get(name)
    if (name === 'Personal y Gastos') {
      await page.getByText(/17[.,]23/).first().waitFor()
    } else if (marker) {
      const payload = await response.json()
      assert.ok(JSON.stringify(payload).includes(marker), `${name}: la respuesta omitió ${marker} (${response.status()}, filtros: ${JSON.stringify(response.request().postDataJSON()?.data)})`)
      await page.getByText(marker, { exact: true }).first().waitFor()
    }
    for (const label of ['PDF', 'CSV', 'Excel (.xlsx)']) {
      const file = await download(label)
      assert.ok(fs.statSync(file).size > 0, `${name}: ${label}`)
      if (marker) {
        const content = label === 'Excel (.xlsx)'
          ? JSON.stringify(XLSX.utils.sheet_to_json(XLSX.readFile(file).Sheets.Registros, { header: 1 }))
          : fs.readFileSync(file, label === 'PDF' ? 'latin1' : 'utf8')
        // jsPDF puede distribuir una celda larga en varios operadores de texto.
        const text = label === 'PDF'
          ? [...content.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map(match => match[1]).join('')
          : content
        assert.ok(text.includes(marker), `${name}: ${label} omitió ${marker}`)
      }
    }
    console.log('Formatos descargados:', name)
  }

  const batch = legacyDb.batch()
  for (let index = 0; index < 500; index++) {
    const timestamp = new Date(Date.parse(date) - index - 1)
    batch.set(legacyDb.collection('financial_movements').doc(`page-boundary-${index}`), {
      branchId: 'cochabamba', type: 'cod_income', paymentMethod: 'cash', amountCents: 101,
      operatorName: index === 499 ? 'Operadora segunda pagina' : 'Produccion sintetica',
      ...(index % 2 === 0 ? { timestamp } : { createdAtIso: timestamp.toISOString() }),
    })
  }
  await batch.commit()
  await page.getByRole('button', { name: 'Caja y Finanzas', exact: true }).click()
  await pickBranch.selectOption('cochabamba')
  await page.getByRole('button', { name: 'Página siguiente', exact: true }).click()
  await page.getByText('Operadora segunda pagina', { exact: true }).waitFor()
  const nextCsv = fs.readFileSync(await download('CSV'), 'utf8')
  assert.match(nextCsv, /page-boundary-499/)
  assert.doesNotMatch(nextCsv, /report-export-cod-cochabamba/)
  assert.match(nextCsv, /"2 de 2"/)
  const nextExcel = XLSX.readFile(await download('Excel (.xlsx)'))
  assert.equal(XLSX.utils.sheet_to_json(nextExcel.Sheets.Registros, { header: 1 })[1][0], 'page-boundary-499')
  const nextPdf = fs.readFileSync(await download('PDF'), 'latin1')
  assert.match(nextPdf, /Operadora segunda pagina/)
  await pickBranch.selectOption('all')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Tablero Consolidado', exact: true }).click()
  await page.getByText('Total Facturado Encomiendas').waitFor()
  await page.screenshot({ path: path.join(evidenceDir, '36-reportes-mobile.png'), fullPage: true })
  assert.deepEqual(pageErrors, [])
} finally {
  await harness.close()
}
