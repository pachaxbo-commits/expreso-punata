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

  for (const name of [...sections.map(([name]) => name), 'Afiliados y obligaciones', 'Préstamos', 'Multas y sanciones', 'Deportes y asistencia', 'Patrimonio y documentos', 'Comisiones de conductores', 'Almacén logístico', 'Incidencias de encomiendas']) {
    const reportResponse = page.waitForResponse(response =>
      response.url().endsWith('/getSystemReport') && response.request().method() === 'POST')
    await page.getByRole('button', { name, exact: true }).click()
    await reportResponse
    for (const label of ['PDF', 'CSV', 'Excel (.xlsx)']) {
      const file = await download(label)
      assert.ok(fs.statSync(file).size > 0, `${name}: ${label}`)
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
