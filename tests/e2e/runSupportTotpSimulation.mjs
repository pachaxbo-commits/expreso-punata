import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const evidenceDir = '.runtime/evidence/support-totp'
await mkdir(evidenceDir, { recursive: true })
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '4196', '--strictPort'], {
  env: { ...process.env, VITE_USE_FIREBASE_EMULATORS: 'true', VITE_FIREBASE_PROJECT_ID: 'demo-support-totp' }, stdio: 'ignore',
})
const browser = await chromium.launch({ channel: 'chrome', env: { ...process.env, USERPROFILE: process.env.E2E_BROWSER_USERPROFILE || process.env.USERPROFILE } })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  for (let attempt = 0; attempt < 30; attempt++) {
    try { await page.goto('http://127.0.0.1:4196/tests/e2e/fixtures/totp-login.html'); break }
    catch (error) { if (attempt === 29) throw error; await new Promise(resolve => setTimeout(resolve, 250)) }
  }
  const login = async email => {
    await page.locator('input[type=email]').fill(email)
    await page.locator('input[type=password]').fill('FicticiaSoloPrueba!234')
    await page.getByRole('button', { name: 'Iniciar Sesión', exact: true }).click()
  }
  await login('support@example.test')
  await page.getByRole('form', { name: 'Verificación en dos pasos' }).waitFor()
  assert.equal(await page.locator('#root > div').evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(15, 23, 42)')
  assert.equal(await page.locator('input[type=password]').count(), 0)
  const codeInput = page.getByLabel('Código de verificación')
  await codeInput.fill('111111')
  await page.getByRole('button', { name: 'Verificar e ingresar' }).click()
  await page.getByText(/El código no es correcto/).waitFor()
  await codeInput.fill('222222')
  await page.getByRole('button', { name: 'Verificar e ingresar' }).click()
  await page.getByText(/El código o la sesión caducó/).waitFor()
  await codeInput.fill('333333')
  await page.getByRole('button', { name: 'Verificar e ingresar' }).click()
  await page.getByText(/La contraseña no es correcta/).waitFor()
  await page.screenshot({ path: `${evidenceDir}/desktop-challenge.png`, fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  const box = await page.getByRole('form', { name: 'Verificación en dos pasos' }).boundingBox()
  assert(box && box.x >= 0 && box.x + box.width <= 390)
  await page.screenshot({ path: `${evidenceDir}/mobile-challenge.png`, fullPage: true })
  await codeInput.fill('123456')
  await page.getByRole('button', { name: 'Verificar e ingresar' }).click()
  await page.waitForFunction(() => document.body.dataset.authState === 'totp-complete')
  await login('support@example.test')
  await page.getByRole('button', { name: 'Volver al inicio de sesión' }).click()
  await page.waitForFunction(() => document.body.dataset.authState === 'totp-cancelled')
  await login('ordinary@example.test')
  await page.waitForFunction(() => document.body.dataset.authState === 'ordinary-sign-in')
  console.log('MFA simulado: reto, código incorrecto/caducado, credencial inválida, reintento, cancelación, rol ordinario y 1440/390 aprobados.')
} finally {
  await browser.close()
  server.kill()
}
