import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'

const projectId = process.env.GCLOUD_PROJECT
assert.match(projectId || '', /^demo-/)
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST || ''
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || ''
const functionsHost = process.env.FUNCTIONS_EMULATOR_HOST || ''
assert.match(firestoreHost, /^(localhost|127\.0\.0\.1):\d+$/)
assert.match(authHost, /^(localhost|127\.0\.0\.1):\d+$/)
assert.match(functionsHost, /^(localhost|127\.0\.0\.1):\d+$/)
const app = initializeApp({ projectId })
const db = getFirestore(app)
const auth = getAuth(app)
const suffix = Date.now().toString(36)
const password = 'FicticioSoloEmulator!234'
const evidenceDir = '.runtime/evidence/union-fine-receipts'
await mkdir(evidenceDir, { recursive: true })

const email = `directiva-${suffix}@example.test`
const { uid } = await auth.createUser({ email, password, emailVerified: true })
await db.collection('users').doc(uid).set({ uid, email, fullName: 'Directiva Ficticia', role: 'directiva_admin', isActive: true, primaryBranchId: 'punata', allowedBranchIds: ['punata', 'cochabamba'] })
await db.collection('system_config').doc('expreso_punata').set({ status: 'configured', isOfficial: true }, { merge: true })

async function callAs(functionName, data) {
  const signIn = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  })
  assert.equal(signIn.ok, true)
  const { idToken } = await signIn.json()
  const response = await fetch(`http://${functionsHost}/${projectId}/us-central1/${functionName}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ data }),
  })
  const body = await response.json()
  assert.equal(response.ok, true, `${functionName} rechazó el fixture: ${JSON.stringify(body.error || body)}`)
  return body.result
}

const memberNumber = `SOC-FICT-${suffix.toUpperCase()}`
const memberResult = await callAs('manageUnionMember', {
  memberNumber, fullName: 'Afiliada Ficticia Recibos', joinedAt: '2020-01-01', status: 'active', monthlyFeeBob: 50, branchId: 'punata',
})
assert.equal(memberResult.success, true)
const memberId = memberResult.member.id
const shiftResult = await callAs('openCashShift', { branchId: 'punata', initialCashCents: 10000, idempotencyKey: `receipt-shift-${suffix}` })
assert.equal(shiftResult.success, true)
const shiftId = shiftResult.shift.id

const cases = [
  { category: 'deportes', label: 'Deportes', reason: 'Asistencia deportiva ficticia', amountCents: 5000, paymentCents: 1500, paymentMethod: 'cash', immediateWidth: '58mm', reprintWidth: '80mm' },
  { category: 'transporte', label: 'Transporte', reason: 'Incumplimiento de ruta ficticio', amountCents: 3000, paymentCents: 3000, paymentMethod: 'qr', immediateWidth: '80mm', reprintWidth: '58mm' },
  { category: 'conflictos', label: 'Conflictos', reason: 'Reunión de conciliación ficticia', amountCents: 2000, paymentCents: 1000, paymentMethod: 'transfer', immediateWidth: '58mm', reprintWidth: '80mm' },
]
const created = []
for (const item of cases) {
  const response = await callAs('createUnionFine', {
    memberId, category: item.category, reason: item.reason, description: `Fixture ${item.label}`, date: '2026-12-01', amountCents: item.amountCents,
  })
  assert.equal(response.success, true)
  created.push({ ...item, fine: response.fine })
}

const preview = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '4196', '--strictPort'], { stdio: 'ignore', windowsHide: true })
const browser = await chromium.launch({ channel: 'msedge', env: { ...process.env, USERPROFILE: process.env.E2E_BROWSER_USERPROFILE || process.env.USERPROFILE } })
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  await context.addInitScript(() => {
    if (window === window.top) {
      window.__e2ePrintCaptures = []
      window.addEventListener('message', event => {
        if (event.data?.type === 'E2E_PRINT_CAPTURE' && typeof event.data.html === 'string') window.__e2ePrintCaptures.push(event.data.html)
      })
    }
    window.print = () => {
      if (window.parent !== window) window.parent.postMessage({ type: 'E2E_PRINT_CAPTURE', html: document.documentElement.outerHTML }, '*')
      window.dispatchEvent(new Event('afterprint'))
    }
    const stamp = new Date().toISOString()
    const common = { branchId: 'punata', connectionType: 'browser_dialog', autoPrintOnCreation: false, autoPrintOnPayment: true, autoPrintOnDelivery: false, kickDrawerOnReceipt: false, cutPaperOnFinish: false, capabilities: { supportsPaperCut: false, cutControlMode: 'driver_managed', cutVerified: false, supportsCashDrawerKick: false, supportsQrCode: true, supportsLogo: true, feedLinesEnd: 0, fontSize: 'normal', marginsMm: 2 }, createdAtIso: stamp, updatedAtIso: stamp }
    localStorage.setItem('pachax:printers:expreso-punata:punata', JSON.stringify([
      { ...common, id: 'e2e-58mm', name: 'E2E 58mm', paperFormat: '58mm', isDefault: true, capabilities: { ...common.capabilities, supportsLogo: false, fontSize: 'compact' } },
      { ...common, id: 'e2e-80mm', name: 'E2E 80mm', paperFormat: '80mm', isDefault: false },
    ]))
  })
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  for (let attempt = 0; attempt < 30; attempt++) {
    try { await page.goto('http://127.0.0.1:4196'); break }
    catch (error) { if (attempt === 29) throw error; await new Promise(resolve => setTimeout(resolve, 250)) }
  }
  await page.locator('input[type=email]').fill(email)
  await page.locator('input[type=password]').fill(password)
  await page.getByRole('button', { name: 'Iniciar Sesión', exact: true }).click()
  const navigation = page.getByRole('navigation', { name: 'Secciones del sistema' })
  await navigation.getByRole('button', { name: 'Afiliados & Aportes', exact: true }).click()
  await page.getByRole('heading', { name: /Padrón de Afiliados y Gestión de Cuotas/i }).waitFor()
  await page.locator('[data-tutorial-target="union-tab-fines"]').click()

  const setDefaultPaper = async paper => page.evaluate(target => {
    const key = 'pachax:printers:expreso-punata:punata'
    const profiles = JSON.parse(localStorage.getItem(key) || '[]')
    const updated = profiles.map(profile => ({ ...profile, isDefault: profile.paperFormat === target }))
    localStorage.setItem(key, JSON.stringify(updated))
    return updated.find(profile => profile.isDefault)?.paperFormat
  }, paper)
  const printedHtml = async previousCount => {
    await page.waitForFunction(count => window.__e2ePrintCaptures.length > count, previousCount)
    return await page.evaluate(count => window.__e2ePrintCaptures.slice(count).at(-1) || '', previousCount)
  }

  const paymentCountBefore = (await db.collection('financial_movements').where('shiftId', '==', shiftId).get()).size
  for (const item of created) {
    assert.equal(await setDefaultPaper(item.immediateWidth), item.immediateWidth)
    const card = page.locator('article').filter({ hasText: item.fine.fineNumber })
    await card.getByRole('button', { name: 'Registrar pago', exact: true }).click()
    await card.getByLabel('Importe del pago (Bs)').fill((item.paymentCents / 100).toFixed(2))
    await card.getByLabel('Medio').selectOption(item.paymentMethod)
    await card.getByRole('button', { name: 'Confirmar pago', exact: true }).click()
    const receiptConfirmation = page.getByText(/Comprobante generado: REC-MUL-/)
    await receiptConfirmation.waitFor({ timeout: 15000 })
    const generatedReceipt = await receiptConfirmation.textContent()
    const receiptNumber = generatedReceipt?.match(/REC-MUL-[0-9]+-[0-9]+/)?.[0]
    assert.ok(receiptNumber, `No se mostró número de recibo para ${item.label}`)
    const paymentRef = db.collection('union_fines').doc(item.fine.id).collection('payments')
    let payments = await paymentRef.get()
    assert.equal(payments.size, 1)
    const payment = payments.docs[0].data()
    assert.equal(payment.receiptNumber, receiptNumber)
    assert.equal(payment.amountCents, item.paymentCents)
    assert.equal(payment.paymentMethod, item.paymentMethod)
    const fineCard = page.locator('article').filter({ hasText: item.fine.fineNumber })
    const immediateCaptureCount = await page.evaluate(() => window.__e2ePrintCaptures.length)
    await page.getByRole('button', { name: 'Imprimir comprobante', exact: true }).click()
    const immediateHtml = await printedHtml(immediateCaptureCount)
    assert.match(immediateHtml, /expreso-punata-logo-thermal\.png/)
    assert.match(immediateHtml, new RegExp(`size:${item.immediateWidth} auto`))
    assert.match(immediateHtml, new RegExp(item.label))
    assert.match(immediateHtml, new RegExp(item.reason))
    assert.match(immediateHtml, new RegExp(memberNumber))
    assert.match(immediateHtml, new RegExp(item.paymentMethod === 'cash' ? 'Método: Efectivo' : item.paymentMethod === 'qr' ? 'Método: Pago QR' : 'Método: Transferencia'))
    assert.match(immediateHtml, /Directiva Ficticia/)
    const balanceBob = (item.amountCents - item.paymentCents) / 100
    assert.match(immediateHtml, new RegExp(`Saldo restante: Bs ${balanceBob.toFixed(2).replace('.', '\\.')}`))
    await page.screenshot({ path: `${evidenceDir}/${item.category}-${item.immediateWidth}.png`, fullPage: true })
    payments = await paymentRef.get()
    assert.equal(payments.size, 1, 'Imprimir el pago no debe registrar otro pago')
    assert.equal((await db.collection('financial_movements').where('fineId', '==', item.fine.id).get()).size, 1)

    await page.getByRole('button', { name: 'Cerrar', exact: true }).click()
    await fineCard.locator('details summary').click()
    await fineCard.getByRole('button', { name: 'Reimprimir', exact: true }).waitFor()
    assert.equal(await setDefaultPaper(item.reprintWidth), item.reprintWidth)
    const historicalCaptureCount = await page.evaluate(() => window.__e2ePrintCaptures.length)
    await fineCard.getByRole('button', { name: 'Reimprimir', exact: true }).click()
    const historicHtml = await printedHtml(historicalCaptureCount)
    assert.match(historicHtml, /expreso-punata-logo-thermal\.png/)
    assert.match(historicHtml, new RegExp(`size:${item.reprintWidth} auto`))
    assert.match(historicHtml, new RegExp(receiptNumber))
    assert.match(historicHtml, new RegExp(`Bs ${(item.paymentCents / 100).toFixed(2).replace('.', '\\.')}`))
    assert.match(historicHtml, new RegExp(`Saldo restante: Bs ${balanceBob.toFixed(2).replace('.', '\\.')}`))
    payments = await paymentRef.get()
    assert.equal(payments.size, 1, 'La reimpresión histórica no debe duplicar el pago')
    assert.equal(payments.docs[0].data().receiptNumber, receiptNumber, 'La reimpresión conserva el número original')
    assert.equal((await db.collection('financial_movements').where('fineId', '==', item.fine.id).get()).size, 1)
    await page.screenshot({ path: `${evidenceDir}/${item.category}-reimpresion-${item.reprintWidth}.png`, fullPage: true })
    await setDefaultPaper('58mm')
  }
  const paymentCountAfter = (await db.collection('financial_movements').where('shiftId', '==', shiftId).get()).size
  assert.equal(paymentCountAfter, paymentCountBefore + cases.length, 'Cada pago creó una sola operación; la impresión no añadió movimientos')
  assert.deepEqual(errors, [])
  console.log('E2E recibos de multas: Deportes, Transporte y Conflictos; cobro, comprobante, reimpresión histórica, método, saldo, logo térmico, 58/80mm y sin duplicar movimientos aprobados.')
} finally {
  await browser.close()
  preview.kill()
}
