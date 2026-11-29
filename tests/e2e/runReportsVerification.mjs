import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { openLegacyLocalBrowser } from './legacyLocalHarness.mjs'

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
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Tablero Consolidado', exact: true }).click()
  await page.getByText('Total Facturado Encomiendas').waitFor()
  await page.screenshot({ path: path.join(evidenceDir, '36-reportes-mobile.png'), fullPage: true })
  assert.deepEqual(pageErrors, [])
} finally {
  await harness.close()
}
