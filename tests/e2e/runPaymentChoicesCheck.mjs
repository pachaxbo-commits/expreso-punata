import assert from 'node:assert/strict'
import { openLegacyLocalBrowser } from './legacyLocalHarness.mjs'
import { openCashShift } from '../../functions/index.js'

const harness = await openLegacyLocalBrowser({ port: 4183 })
const { page, uid } = harness
try {
  await openCashShift.run({ auth: { uid }, data: { branchId: 'punata', initialCashCents: 5000 } })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('complementary', { name: 'Navegación principal' }).waitFor()
  await page.locator('[data-tutorial-target="btn-new-shipment"]').click()
  const next = page.getByRole('button', { name: 'Siguiente', exact: true })
  await next.click()
  for (const [placeholder, value] of [['Ej. Juan Pérez', 'Remitente Demo'], ['Ej. 71712345', '70000001'], ['Ej. María López', 'Destinataria Demo'], ['Ej. 72234567', '70000002']]) {
    await page.getByPlaceholder(placeholder, { exact: true }).fill(value)
  }
  await next.click()
  await page.getByPlaceholder(/Ropa, repuestos/).first().fill('Paquete simulado')
  await page.getByLabel(/Precio del Envío/).fill('25')
  await next.click()
  const choices = page.locator('[data-tutorial-target="shipment-payment-mode"]')
  await choices.waitFor()
  assert.equal(await choices.getByRole('button').count(), 2)
  const origin = choices.getByRole('button', { name: /^Pagado en origen/ })
  const destination = choices.getByRole('button', { name: /^Por pagar/ })
  for (const [width, height] of [[1920, 1080], [1366, 768], [390, 844], [375, 667]]) {
    await page.setViewportSize({ width, height })
    await origin.click()
    for (const method of ['Efectivo', 'QR Simple', 'Transferencia']) assert(await page.getByRole('button', { name: new RegExp(method) }).isVisible())
    await destination.click()
    assert.equal(await destination.getAttribute('aria-pressed'), 'true')
    assert.equal(await page.getByRole('button', { name: /QR Simple/ }).count(), 0)
    for (const choice of [origin, destination]) {
      const box = await choice.boundingBox()
      assert(box && box.x >= 0 && box.x + box.width <= width + 1)
    }
    await page.getByRole('button', { name: /confirmar y emitir guía/i }).scrollIntoViewIfNeeded()
    console.log(`Paso de pago aprobado a ${width}×${height}`)
  }
} finally {
  await harness.close()
}
