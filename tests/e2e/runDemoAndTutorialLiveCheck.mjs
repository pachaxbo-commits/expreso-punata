import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { openLegacyLocalBrowser } from './legacyLocalHarness.mjs'

const harness = await openLegacyLocalBrowser({ port: 4184 })
const { page, browser } = harness
const evidence = process.env.E2E_EVIDENCE_DIR || path.resolve('tmp/tutorial-legacy')
fs.mkdirSync(evidence, { recursive: true })
try {
  const publicContext = await browser.newContext({ serviceWorkers: 'block' })
  await publicContext.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  const publicPage = await publicContext.newPage()
  await publicPage.goto('http://127.0.0.1:4184/demo')
  await publicPage.getByRole('button', { name: 'Iniciar Sesión' }).waitFor()
  assert.equal(await publicPage.locator('a[href="/demo"]').count(), 0)
  assert.equal(await publicPage.getByText('Modo Demostración').count(), 0)
  await publicContext.close()

  await page.setViewportSize({ width: 1366, height: 768 })
  await page.locator('[data-tutorial-target="header-tutorial-btn"]').click()
  await page.getByRole('dialog', { name: 'Centro de Aprendizaje Expreso Punata' }).waitFor()
  await page.getByRole('button', { name: /^Configuración \/ Opcionales/ }).click()
  await page.locator('[data-tutorial-section-card="panel_navigation"]').getByRole('button', { name: 'Aprender' }).click()
  const card = page.locator('[data-tutorial-card="true"]')
  await card.waitFor()
  for (const [width, height] of [[1366, 768], [390, 844]]) {
    await page.setViewportSize({ width, height })
    await page.waitForFunction(() => {
      const element = globalThis.document.querySelector('[data-tutorial-card="true"]')
      if (!element) return false
      const box = element.getBoundingClientRect()
      return box.x >= 0 && box.y >= 0 && box.right <= globalThis.innerWidth + 1 && box.bottom <= globalThis.innerHeight + 1
    }, null, { timeout: 8000 })
    const box = await card.boundingBox()
    assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1)
    await card.getByRole('button', { name: 'Siguiente' }).waitFor()
    await card.getByRole('button', { name: 'Omitir paso' }).waitFor()
    await page.screenshot({ path: path.join(evidence, 'tutorial-' + width + '.png') })
    console.log('Tutorial sin desbordamiento:', width, height)
  }
} finally {
  await harness.close()
}
