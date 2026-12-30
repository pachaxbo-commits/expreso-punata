process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099'
process.env.FIREBASE_STORAGE_EMULATOR_HOST = '127.0.0.1:9199'
process.env.STORAGE_EMULATOR_HOST = 'http://127.0.0.1:9199'
process.env.ENABLE_AUTOMATIC_PARCEL_PRICING = 'false'

const projectId = process.env.GCLOUD_PROJECT || 'demo-expreso-punata-finalization'
if (!projectId.startsWith('demo-')) throw new Error(`Solo proyecto demo de emulator; recibido: ${projectId}`)
process.env.GCLOUD_PROJECT = projectId

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { initializeApp, getApps } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'
import { chromium } from 'playwright-core'
import { openCashShift } from '../../functions/index.js'

if (getApps().length === 0) initializeApp({ projectId, storageBucket: `${projectId}.appspot.com` })
const db = getFirestore()
const authAdmin = getAuth()

const runId = Date.now().toString(36)
const punSec = { uid: `sec-pun-${runId}`, email: `sec.pun.${runId}@example.test`, password: 'LocalOnly!2026', role: 'secretaria', branch: 'punata', name: 'Secretaría Punata' }
const cbbSec = { uid: `sec-cbb-${runId}`, email: `sec.cbb.${runId}@example.test`, password: 'LocalOnly!2026', role: 'secretaria', branch: 'cochabamba', name: 'Secretaría Cochabamba' }
const dirAdmin = { uid: `dir-adm-${runId}`, email: `dir.adm.${runId}@example.test`, password: 'LocalOnly!2026', role: 'directiva_admin', branch: 'cochabamba', name: 'Directiva Admin E2E' }
const nelsonAdmin = { uid: `nelson-adm-${runId}`, email: `nelson.${runId}@example.test`, password: 'LocalOnly!2026', role: 'afiliado_admin', branch: 'punata', allowedBranchIds: ['punata', 'cochabamba'], name: 'Nelson Admin E2E' }
const singleAffAdmin = { uid: `aff-one-${runId}`, email: `aff.one.${runId}@example.test`, password: 'LocalOnly!2026', role: 'afiliado_admin', branch: 'punata', allowedBranchIds: ['punata'], name: 'Afiliado Admin Una Agencia' }

function startStaticServer(port = 4178) {
  const distDir = path.resolve('dist')
  const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0]
    const requested = path.join(distDir, cleanUrl === '/' ? 'index.html' : cleanUrl)
    const file = fs.existsSync(requested) && fs.statSync(requested).isFile() ? requested : path.join(distDir, 'index.html')
    const ext = path.extname(file).toLowerCase()
    const contentType = ext === '.js' ? 'application/javascript' : ext === '.css' ? 'text/css' : ext === '.svg' ? 'image/svg+xml' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'text/html; charset=utf-8'
    res.writeHead(200, { 'Content-Type': contentType })
    fs.createReadStream(file).pipe(res)
  })
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)))
}

async function seedAccount(account) {
  await db.collection('users').doc(account.uid).set({
    uid: account.uid,
    email: account.email,
    role: account.role,
    fullName: account.name,
    primaryBranchId: account.branch,
    allowedBranchIds: account.allowedBranchIds || (account.role === 'directiva_admin' ? ['punata', 'cochabamba'] : [account.branch]),
    isActive: true,
  })
  await authAdmin.createUser({ uid: account.uid, email: account.email, password: account.password, displayName: account.name })
  if (account.role === 'secretaria' && !account.skipOpen) {
    await openCashShift.run({ auth: { uid: account.uid }, data: { branchId: account.branch, initialCashCents: 10000 } })
  }
}

async function assertNoHorizontalOverflow(page, label) {
  const widths = [
    [1440, 900],
    [1280, 720],
    [768, 1024],
    [390, 844],
  ]
  for (const [w, h] of widths) {
    await page.setViewportSize({ width: w, height: h })
    await page.waitForTimeout(150)
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    assert.ok(
      metrics.scrollWidth <= metrics.innerWidth + 2,
      `Desbordamiento horizontal en ${label} (${w}x${h}): ${metrics.scrollWidth} > ${metrics.innerWidth}`,
    )
  }
  await page.setViewportSize({ width: 1440, height: 900 })
}

async function signIn(page, account) {
  await page.goto('http://127.0.0.1:4178', { waitUntil: 'domcontentloaded' })
  await page.fill('input[type="email"]', account.email)
  await page.fill('input[type="password"]', account.password)
  await page.click('button[type="submit"]')
  await page.getByRole('complementary', { name: 'Navegación principal' }).waitFor()
}

async function run() {
  const incoming = { ...punSec, uid: 'incoming-' + runId, name: 'Relevo Prueba', email: 'incoming.' + runId + '@example.test', skipOpen: true }
  await seedAccount(incoming)
  await seedAccount(punSec)
  await seedAccount(cbbSec)
  await seedAccount(dirAdmin)
  await seedAccount(nelsonAdmin)
  await seedAccount(singleAffAdmin)

  // Seed one affiliate to verify row actions & individual sheet printing
  await db.collection('union_members').doc(`mem-${runId}`).set({
    id: `mem-${runId}`,
    memberNumber: 'SOC-001',
    fullName: 'Juan Carlos Rojas E2E',
    ci: '4567890',
    phone: '71700011',
    alternatePhone: '71799900',
    alternatePhoneRelationship: 'madre',
    driverLicenseCategory: 'B',
    branchId: 'cochabamba',
    category: 'propietario_transporte',
    status: 'active',
    monthlyFeeCents: 5000,
    monthlyFeeBob: 50,
    joinedAt: '2025-01-10',
    createdAtIso: new Date().toISOString(),
    updatedAtIso: new Date().toISOString(),
  })

  const server = await startStaticServer(4178)
  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  const browser = await chromium.launch({
    executablePath: fs.existsSync(chromePath) ? chromePath : undefined,
    headless: true,
    env: { ...process.env, USERPROFILE: process.env.E2E_BROWSER_USERPROFILE || process.env.USERPROFILE },
  })

  try {
    // =========================================================================
    // 1. SECRETARÍA PUNATA: Sin Despachos/Comisiones, 2 pasos, crear chofer inline
    // =========================================================================
    const ctxPun = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const pagePun = await ctxPun.newPage()
    // Cada callable puede iniciar un proceso nuevo en el emulador local.
    pagePun.setDefaultTimeout(90000)
    pagePun.on('pageerror', (err) => console.error('[dec20-e2e pageerror pun]', err.message))
    pagePun.on('console', (msg) => {
      if (msg.type() === 'error') console.error('[dec20-e2e console pun]', msg.text())
    })
    await signIn(pagePun, punSec)

    const sidebarPun = pagePun.getByRole('complementary', { name: 'Navegación principal' })
    assert.equal(await sidebarPun.getByText(/Despachos y Ruta/i).count(), 0, 'No debe mostrar Despachos y Ruta')
    assert.equal(await sidebarPun.getByText(/Comisiones de conductores/i).count(), 0, 'No debe mostrar Comisiones de conductores')

    await assertNoHorizontalOverflow(pagePun, 'Encomiendas Punata')

    // Abrir Nueva Encomienda (2 pasos)
    await pagePun.locator('[data-tutorial-target="btn-new-shipment"]').click()
    await pagePun.getByText('Paso 1 de 2 — Trayecto y Clientes').waitFor()
    const closeWizard = pagePun.getByLabel('Cerrar asistente de nueva encomienda')
    const nextStep = pagePun.getByRole('button', { name: /Continuar a Carga, Móvil y Pago/i })
    for (const [width, height] of [[320, 568], [390, 844], [740, 360], [1366, 650], [1440, 900]]) {
      await pagePun.setViewportSize({ width, height })
      for (const button of [closeWizard, nextStep]) {
        const rect = await button.boundingBox()
        assert(rect && rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width && rect.y + rect.height <= height,
          `Asistente de encomiendas recortado en ${width}x${height}`)
      }
    }

    // Verificar dropdown de modalidad (solo Retiro en agencia y Entrega a domicilio)
    const deliveryOptions = await pagePun.getByLabel('Modalidad de entrega').locator('option').allTextContents()
    assert.deepEqual(deliveryOptions, ['Retiro en agencia', 'Entrega a domicilio'])

    // Llenar Paso 1 (solo teléfono del remitente, destinatario sin teléfono)
    const senderSection = pagePun.locator('div', { has: pagePun.getByRole('heading', { name: /Remitente/i }) }).first()
    const recipientSection = pagePun.locator('div', { has: pagePun.getByRole('heading', { name: /Destinatario/i }) }).first()

    const nameInputs = pagePun.locator('input[placeholder="Nombres y apellidos"]')
    await nameInputs.nth(0).fill('Ana Gómez E2E')
    await nameInputs.nth(1).fill('Luis Pérez E2E')
    await pagePun.locator('input[placeholder="Ej. 4567890"]').fill('4567890')
    await pagePun.locator('input[placeholder="Ej. 7891234"]').fill('7891234')
    await pagePun.locator('input[placeholder="Ej. 71712345"]').fill('71112233')

    assert.ok(senderSection && recipientSection)
    await pagePun.getByRole('button', { name: /Continuar a Carga, Móvil y Pago/i }).click()
    await pagePun.getByText('Paso 2 de 2 — Carga, Móvil y Pago').waitFor()

    await pagePun.getByRole('combobox', { name: 'Categoría', exact: true }).selectOption('jewelry')
    assert.equal(await pagePun.getByLabel('Descripción (opcional)', { exact: true }).inputValue(), '')

    // Crear conductor y móvil inline desde Paso 2 sin salir del formulario
    await pagePun.getByRole('button', { name: /Registrar nuevo móvil \/ conductor/i }).click()
    await pagePun.getByText('Nuevo conductor y móvil').waitFor()
    await pagePun.locator('input[placeholder="Ej. Juan Carlos Mamani"]').fill('Juan Mamani E2E')
    await pagePun.locator('input[placeholder="Ej. 14"]').fill('12')
    await pagePun.locator('input[placeholder="Ej. 4055-XYZ"]').fill('4055-EPN')
    await pagePun.getByRole('button', { name: /Registrar y usar/i }).click()

    // Verificar auto-selección en Paso 2
    await pagePun.getByText(/Móvil 12 · Placa 4055-EPN/i).waitFor()

    // Precio acordado
    await pagePun.locator('input[placeholder="Ej. 25"]').fill('30')

    // Confirmar y emitir guía
    await pagePun.locator('[data-tutorial-target="shipment-btn-submit"]').click()
    await pagePun.getByRole('heading', { name: 'Guía Emitida Correctamente', exact: true }).waitFor()
    const trackingCode = (await pagePun.locator('span.tracking-wider.font-mono').first().textContent())?.trim()
    assert.ok(trackingCode && trackingCode.startsWith('PUN'), `Código inválido: ${trackingCode}`)

    await pagePun.getByRole('button', { name: 'Cerrar', exact: true }).click()
    await pagePun.getByText(trackingCode).first().waitFor()

    const openShipment = async () => {
      await pagePun.locator('tr', { hasText: trackingCode }).getByText(trackingCode, { exact: true }).click()
      await pagePun.getByRole('button', { name: 'Anular guía', exact: true }).waitFor()
      await pagePun.getByText('Anular guía', { exact: true }).locator('../..').screenshot({path:'.runtime/acciones93.png'})
      await pagePun.getByRole('button', { name: /Editar \/ Corregir guía/ }).click()
    }
    const notes = pagePun.getByPlaceholder(/Frágil, entregar por la mañana/)
    const saveEdit = pagePun.getByRole('button', { name: 'Guardar cambios', exact: true })
    await openShipment()
    const reason = pagePun.getByPlaceholder('Ej. Se anotó mal el teléfono')
    assert.equal(await reason.evaluate(el => el.required), true)
    await pagePun.getByLabel('Descripción opcional', { exact: true }).fill('Pulsera')
    await pagePun.getByText('Bultos y transporte', {exact:true}).locator('..').screenshot({path:'.runtime/carga93.png'})
    await reason.fill('Agregar detalle y nota')
    await notes.fill('Instrucción sintética de ventanilla')
    await saveEdit.click()
    await pagePun.getByText('Nota: Instrucción sintética de ventanilla').waitFor()
    await pagePun.reload()
    await openShipment()
    assert.equal(await notes.inputValue(), 'Instrucción sintética de ventanilla')
    assert.equal(await pagePun.getByLabel('Descripción opcional', { exact: true }).inputValue(), 'Pulsera')
    await pagePun.getByLabel('Descripción opcional', { exact: true }).clear()
    await reason.fill('Quitar detalle y nota')
    await notes.clear()
    await saveEdit.click()
    await notes.waitFor({ state: 'hidden' })
    await pagePun.reload()
    await openShipment()
    assert.equal(await notes.inputValue(), '')
    await pagePun.getByTitle('Cerrar Ficha').click()
    console.log('Nota de encomienda corregida y eliminada tras recargar.')

    // Pasajes simplificado con el conductor sin Auth creado (Móvil 12)
    await sidebarPun.getByRole('button', { name: 'Pasajes', exact: true }).click()
    await pagePun.getByRole('button', { name: 'Nuevo pasaje' }).click()
    await pagePun.locator('input[placeholder="Buscar por móvil, placa o conductor..."]').fill('Móvil 12')
    await pagePun.getByRole('button', { name: /Móvil 12 · 4055-EPN/i }).click()
    await pagePun.getByLabel('Cantidad de pasajes').fill('2')
    await pagePun.getByLabel('Importe por pasaje (Bs)').fill('15')
    await assertNoHorizontalOverflow(pagePun, 'Pasajes Nuevo Pasaje Punata')
    await pagePun.getByRole('button', { name: 'Registrar operación' }).click()
    await pagePun.getByRole('heading', { name: 'Confirmar pago QR recibido' }).waitFor()
    await pagePun.getByLabel('Importe que aparece recibido (Bs)').fill('30')
    await pagePun.getByLabel('Referencia bancaria (opcional)').fill('QR-E2E-81')
    await pagePun.getByRole('checkbox').check()
    await pagePun.getByRole('button', { name: 'Confirmar pago recibido' }).click()
    try {
      await pagePun.getByTitle('Vista previa de los dos comprobantes').waitFor()
    } catch (waitErr) {
      const diag = await pagePun.evaluate(() => ({
        iframeCount: document.querySelectorAll('iframe').length,
        iframes: Array.from(document.querySelectorAll('iframe')).map((el) => ({
          title: el.title,
          rect: el.getBoundingClientRect().toJSON(),
          display: getComputedStyle(el).display,
          visibility: getComputedStyle(el).visibility,
          srcDocLen: el.srcdoc?.length || 0,
        })),
        h2s: Array.from(document.querySelectorAll('h2')).map((el) => el.textContent?.trim()),
        alerts: Array.from(document.querySelectorAll('[role="alert"], [role="status"]')).map((el) => el.textContent?.trim()),
      })).catch((e) => ({ evalError: e.message }))
      console.error('[dec20-e2e debug]', JSON.stringify(diag))
      throw waitErr
    }
    const ticketFrame = pagePun.frameLocator('iframe[title="Vista previa de los dos comprobantes"]')
    assert.equal(await ticketFrame.locator('[data-ticket-copy]').count(), 2)
    await ticketFrame.getByText(/Juan Mamani E2E/).first().waitFor()
    await ticketFrame.getByText(/Móvil 12/).first().waitFor()
    await pagePun.getByRole('button', { name: 'Cerrar comprobantes' }).click()
    const original = (await db.collection('shipments').doc(trackingCode).get()).data()
    assert.equal(original.items[0].description, 'Bisutería')
    const homeId = trackingCode + 'DOM'
    await db.collection('shipments').doc(homeId).set({
      ...original, id: homeId, trackingCode: homeId, deliveryType: 'home', deliveryAddress: 'Calle Prueba 10',
      paymentTiming: 'origin_paid', paymentStatus: 'paid',
    })
    const shiftErrors = []
    pagePun.on('console', message => {
      if (message.text().includes('Error al suscribir a turno activo')) shiftErrors.push(message.text())
    })
    await sidebarPun.getByRole('button', { name: /Caja del Turno/i }).click()
    await pagePun.getByRole('button', { name: 'Cambio de turno', exact: true }).click()
    const shiftDialog = pagePun.getByRole('dialog', { name: 'Cambio de turno' })
    await shiftDialog.locator('select').selectOption(incoming.uid)
    assert.equal(await shiftDialog.locator('option').filter({ hasText: cbbSec.name }).count(), 0)
    await shiftDialog.locator('input[type=password]').fill(incoming.password)
    await shiftDialog.getByRole('button', { name: /Confirmar cambio/ }).click()
    await pagePun.getByRole('heading', { name: 'Comprobante de cambio de turno' }).first().waitFor()
    await pagePun.getByRole('button', { name: 'Cerrar comprobante' }).click()
    await pagePun.getByRole('button', { name: 'Historial de Turnos', exact: true }).click()
    await pagePun.getByLabel('Buscar responsable del cambio').fill('Relevo Prueba')
    await pagePun.getByText(/Secretaría Punata → Relevo Prueba/).waitFor()
    assert.deepEqual(shiftErrors, [])
    await ctxPun.close()

    // =========================================================================
    // 2. SECRETARÍA COCHABAMBA: Ver en Por recibir -> RECIBIDO -> ENTREGAR
    // =========================================================================
    const ctxCbb = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const pageCbb = await ctxCbb.newPage()
    pageCbb.setDefaultTimeout(90000)
    await signIn(pageCbb, cbbSec)

    const sidebarCbb = pageCbb.getByRole('complementary', { name: 'Navegación principal' })
    assert.equal(await sidebarCbb.getByText(/Despachos y Ruta/i).count(), 0)
    assert.equal(await sidebarCbb.getByText(/Comisiones de conductores/i).count(), 0)

    await pageCbb.getByRole('tab', { name: /Por recibir/i }).click()
    await pageCbb.getByText(trackingCode).first().waitFor()

    await pageCbb.getByRole('button', { name: 'Confirmar domicilio' }).click()
    assert.equal(await pageCbb.locator('canvas').count(), 0)
    await pageCbb.getByLabel(/Tengo la copia firmada/).check()
    await pageCbb.getByRole('button', { name: /Confirmar Entrega Conforme/i }).click()
    await pageCbb.getByRole('heading', { name: /ENCOMIENDA ENTREGADA CONFORME/i }).waitFor()
    assert.equal((await db.collection('shipments').doc(homeId).get()).data().deliveryRecord.deliveryChannel, 'home_paper')
    await pageCbb.getByRole('button', { name: 'Cerrar Ventana' }).click()
    await pageCbb.getByRole('tab', { name: /Por recibir/i }).click()
    // Pulsar RECIBIDO en la fila de la guía
    await pageCbb.locator('tr', { hasText: trackingCode }).getByRole('button', { name: 'RECIBIDO', exact: true }).click()
    await pageCbb.getByText('Confirmar llegada física').waitFor()
    await pageCbb.getByRole('button', { name: /Confirmar RECIBIDO/i }).click()
    await pageCbb.getByText('Confirmar llegada física').waitFor({ state: 'hidden' })

    // Ir a Recibidas / Por entregar y pulsar ENTREGAR en la fila de la guía
    await pageCbb.getByRole('tab', { name: /Recibidas \/ Por entregar/i }).click()
    await pageCbb.locator('tr', { hasText: trackingCode }).waitFor()
    await pageCbb.locator('tr', { hasText: trackingCode }).getByRole('button', { name: 'ENTREGAR', exact: true }).click()
    await pageCbb.locator('canvas').waitFor()

    // Dibujar firma manuscrita
    const canvasBox = await pageCbb.locator('canvas').boundingBox()
    assert.ok(canvasBox)
    await pageCbb.mouse.move(canvasBox.x + 20, canvasBox.y + 40)
    await pageCbb.mouse.down()
    await pageCbb.mouse.move(canvasBox.x + 120, canvasBox.y + 60)
    await pageCbb.mouse.up()

    await pageCbb.getByRole('button', { name: /Confirmar Entrega Conforme/i }).click()
    await pageCbb.getByRole('heading', { name: /ENCOMIENDA ENTREGADA CONFORME/i }).waitFor()
    await pageCbb.getByRole('button', { name: 'Cerrar Ventana' }).click()
    await pageCbb.goto('http://127.0.0.1:4178', { waitUntil: 'domcontentloaded' })
    await pageCbb.getByRole('complementary', { name: 'Navegación principal' }).waitFor()

    // Verificar Afiliados como Secretaría (vista protegida sin exponer datos personales)
    await sidebarCbb.getByRole('button', { name: /Afiliados/i }).click()
    await pageCbb.getByText('Juan Carlos Rojas E2E').waitFor()
    await pageCbb.getByRole('button', { name: /Imprimir ficha/i }).first().click()
    await pageCbb.getByRole('heading', { name: /Ficha Individual de Afiliado/i }).waitFor()
    await pageCbb.getByText(/No constituye extracto financiero/i).first().waitFor()
    assert.equal(await pageCbb.getByText('71799900 — Madre').count(), 0, 'Secretaría no debe ver teléfono alternativo completo sin permiso de padrón')
    await pageCbb.getByRole('button', { name: 'Cerrar', exact: true }).click()

    // Verificar Historial y Reporte (Hoy / Esta Semana / Personalizado)
    await sidebarCbb.getByRole('button', { name: /Historial y Reporte/i }).click()
    await pageCbb.getByText('Historial e Impresión de Encomiendas').first().waitFor()
    await pageCbb.getByRole('button', { name: 'Hoy', exact: true }).waitFor()
    await pageCbb.getByRole('button', { name: 'Esta Semana', exact: true }).waitFor()
    await pageCbb.getByRole('button', { name: 'Personalizado', exact: true }).waitFor()
    await assertNoHorizontalOverflow(pageCbb, 'Historial y Reporte Cochabamba')

    await ctxCbb.close()

    // =========================================================================
    // 3. DIRECTIVA ADMIN: Ficha individual completa con parentesco y licencia B
    // =========================================================================
    const ctxAdmin = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const pageAdmin = await ctxAdmin.newPage()
    pageAdmin.setDefaultTimeout(90000)
    await signIn(pageAdmin, dirAdmin)
    const sidebarAdmin = pageAdmin.getByRole('complementary', { name: 'Navegación principal' })
    await sidebarAdmin.getByRole('button', { name: /Afiliados/i }).click()
    await pageAdmin.getByText('Juan Carlos Rojas E2E').waitFor()
    await pageAdmin.getByText('71799900 — Madre').waitFor()
    await pageAdmin.getByText(/Categoría B/i).first().waitFor()
    await pageAdmin.getByRole('button', { name: /Imprimir ficha/i }).first().click()
    await pageAdmin.getByRole('heading', { name: /Ficha Individual de Afiliado/i }).waitFor()
    await pageAdmin.getByRole('dialog').getByText('71799900 — Madre').waitFor()
    await pageAdmin.getByRole('dialog').getByText('Categoría B').waitFor()
    await assertNoHorizontalOverflow(pageAdmin, 'Ficha Afiliado Admin')
    await pageAdmin.getByRole('button', { name: 'Cerrar', exact: true }).click()
    await ctxAdmin.close()

    // =========================================================================
    // 4. NELSON (afiliado_admin multisucursal): Todas las pestañas admin,
    //    alta de secretarias Punata/Cochabamba, conductores, plantillas y reportes
    // =========================================================================
    const ctxNelson = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await ctxNelson.addInitScript(() => {
    // Capturar el contenido al imprimir, antes de que afterprint elimine el iframe.
    window.syntheticReceipts = []
    window.print = () => window.dispatchEvent(new Event('afterprint'))
    new MutationObserver(records => {
      for (const record of records) {
        for (const frame of record.addedNodes) {
          if (!(frame instanceof HTMLIFrameElement) || !frame.contentWindow) continue
          frame.contentWindow.print = () => {
            const doc = frame.contentDocument
            window.syntheticReceipts.push({ html: doc.documentElement.innerHTML, text: doc.body.innerText })
            frame.contentWindow.dispatchEvent(new Event('afterprint'))
          }
        }
      }
    }).observe(document, { childList: true, subtree: true })
  })
    const pageNelson = await ctxNelson.newPage()
    pageNelson.setDefaultTimeout(90000)
    pageNelson.on('dialog', async (dialog) => { await dialog.accept() })
    await signIn(pageNelson, nelsonAdmin)
    const sidebarNelson = pageNelson.getByRole('complementary', { name: 'Navegación principal' })

    for (const label of [
      'Pasajes',
      'Encomiendas',
      'Módulos de Almacén',
      'Caja del Turno',
      'Afiliados & Aportes',
      'Personal & Gastos',
      'Inventario / Bienes Fijos',
      'Reportes & Estadísticas',
      'Configuración',
    ]) {
      await sidebarNelson.getByRole('button', { name: label, exact: true }).waitFor()
    }
    assert.equal(await sidebarNelson.getByText(/Despachos y Ruta/i).count(), 0, 'Nelson no debe ver Despachos y Ruta')
    assert.equal(await sidebarNelson.getByText(/Comisiones de conductores/i).count(), 0, 'Nelson no debe ver Comisiones de conductores')

    // Comprobar tres salidas del turno cerrado, incluida una por préstamo.
    const historyShift = (await db.collection('cash_shifts').where('operatorUid','==',punSec.uid).get()).docs[0]
    for (const [i,type] of ['expense','expense','loan_disbursement'].entries()) {
      await db.collection('financial_movements').add({
        type, branchId:'punata', shiftId:historyShift.id, paymentMethod:'cash',
        amountCents:-5000, concept:'Egreso de prueba '+i, receiptNumber:'EGR-DEMO-'+i,
        operatorName:punSec.name, ...(i===1 ? {createdAt:new Date()} : {createdAtIso:new Date().toISOString()}),
      })
    }
    await sidebarNelson.getByRole('button',{name:/Caja del Turno/i}).click()
    await pageNelson.getByRole('button',{name:'Historial de Turnos',exact:true}).click()
    await pageNelson.getByRole('row').filter({hasText:punSec.name}).first().getByRole('button',{name:'Egresos'}).click({timeout:15000})
    const expenseDialog=pageNelson.getByRole('dialog',{name:'Egresos del turno'})
    const vouchers=expenseDialog.getByRole('button',{name:'Imprimir egreso'})
    await vouchers.nth(2).waitFor({timeout:15000})
    for(let i=1;i<=2;i++){
      await vouchers.first().click()
      await pageNelson.waitForFunction(n=>window.syntheticReceipts.length>=n,i,{timeout:15000})
    }
    const printedExpenses=await pageNelson.evaluate(()=>window.syntheticReceipts.map(r=>r.text))
    assert.match(printedExpenses[0],/EGR-DEMO-/)
    assert.equal(printedExpenses[0],printedExpenses[1])
    await expenseDialog.getByRole('button',{name:/Cerrar/}).click()
    console.log('Tres egresos históricos visibles y reimpresión verificada.')

    // Configuración -> Usuarios y Permisos: crear secretaria Punata y secretaria Cochabamba
    await sidebarNelson.getByRole('button', { name: 'Configuración', exact: true }).click()
    await pageNelson.getByRole('button', { name: /Usuarios y Permisos/i }).click()
    await pageNelson.locator('[data-tutorial-target="btn-new-user-modal"]').waitFor()

    // Crear secretaria Punata
    await pageNelson.locator('[data-tutorial-target="btn-new-user-modal"]').click()
    await pageNelson.locator('input[placeholder="Ej. María Flores Rocha"]').fill('Secretaria Punata Creada')
    await pageNelson.locator('input[placeholder="usuario@expresopunata.com"]').fill(`sec.pun.ui.${runId}@example.test`)
    await pageNelson.locator('input[placeholder="Ej. 75999279"]').fill('71720001')
    await pageNelson.getByRole('button', { name: 'Crear Operador', exact: true }).click()
    await pageNelson.getByText('Secretaria Punata Creada').waitFor()

    // Crear secretaria Cochabamba
    await pageNelson.locator('[data-tutorial-target="btn-new-user-modal"]').click()
    const newUserForm = pageNelson.locator('form').filter({ hasText: 'Rol Operativo' })
    await newUserForm.locator('input[placeholder="Ej. María Flores Rocha"]').fill('Secretaria Cbb Creada')
    await newUserForm.locator('input[placeholder="usuario@expresopunata.com"]').fill(`sec.cbb.ui.${runId}@example.test`)
    await newUserForm.locator('input[placeholder="Ej. 75999279"]').fill('71720002')
    await newUserForm.locator('select').nth(1).selectOption('cochabamba')
    await newUserForm.getByRole('button', { name: 'Crear Operador', exact: true }).click()
    await pageNelson.getByText('Secretaria Cbb Creada').waitFor()

    // Configuración -> Conductores y Móviles: registrar conductor/móvil sin Auth
    await pageNelson.getByRole('button', { name: /Conductores y Móviles/i }).click()
    await pageNelson.getByRole('button', { name: /Nuevo conductor y móvil/i }).click()
    await pageNelson.locator('input[placeholder="Ej. Juan Carlos Mamani"]').fill('Chofer Nelson E2E')
    await pageNelson.locator('input[placeholder="Ej. 14"]').fill('33')
    await pageNelson.locator('input[placeholder="Ej. 4055-XYZ"]').fill('3333-EPN')
    await pageNelson.getByRole('button', { name: /Registrar y usar|Guardar conductor/i }).click()
    await pageNelson.getByText('Chofer Nelson E2E', { exact: true }).waitFor()

    // Configuración -> Impresoras y Tickets -> Centro de plantillas (edición habilitada)
    await pageNelson.getByRole('button', { name: /Impresoras y Tickets/i }).click()
    await pageNelson.getByRole('button', { name: /Centro de plantillas/i }).click()
    await pageNelson.getByRole('button', { name: /Guía de encomienda/i }).click()
    await pageNelson.getByText(/Mostrando el diseño predeterminado|Plantilla sincronizada/i).waitFor()
    assert.equal(await pageNelson.getByText(/Vista de solo lectura/i).count(), 0, 'Nelson debe poder editar plantillas de impresión')

    // Reportes & Estadísticas: consultar ambas agencias sin error de permisos
    await sidebarNelson.getByRole('button', { name: 'Reportes & Estadísticas', exact: true }).click()
    await pageNelson.waitForTimeout(1000)
    assert.equal(await pageNelson.getByText(/No tiene acceso|No tiene autorización|permission-denied/i).count(), 0, 'Nelson no debe recibir errores de permisos en Reportes')
    await assertNoHorizontalOverflow(pageNelson, 'Nelson Configuracion y Reportes')
    await ctxNelson.close()

    // =========================================================================
    // 5. AFILIADO_ADMIN DE UNA SOLA AGENCIA: Mantiene acceso restringido
    // =========================================================================
    const ctxSingle = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const pageSingle = await ctxSingle.newPage()
    pageSingle.setDefaultTimeout(90000)
    await signIn(pageSingle, singleAffAdmin)
    const sidebarSingle = pageSingle.getByRole('complementary', { name: 'Navegación principal' })
    await sidebarSingle.getByRole('button', { name: 'Afiliados & Aportes', exact: true }).waitFor()
    for (const forbidden of ['Configuración', 'Encomiendas', 'Pasajes', 'Caja del Turno', 'Reportes & Estadísticas']) {
      assert.equal(await sidebarSingle.getByRole('button', { name: forbidden, exact: true }).count(), 0, `afiliado_admin de una agencia no debe ver ${forbidden}`)
    }
    await ctxSingle.close()

    console.log(JSON.stringify({ ok: true, trackingCode, message: 'E2E Acuerdos 20 Dic + Hotfix Nelson completado en ambas agencias y 4 tamaños de pantalla.' }))
  } finally {
    await browser.close()
    server.close()
  }
}

run().catch((err) => {
  console.error('[dec20-e2e] ERROR:', err)
  process.exit(1)
})
