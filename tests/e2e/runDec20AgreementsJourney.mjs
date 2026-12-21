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
    allowedBranchIds: account.role === 'directiva_admin' ? ['punata', 'cochabamba'] : [account.branch],
    isActive: true,
  })
  await authAdmin.createUser({ uid: account.uid, email: account.email, password: account.password, displayName: account.name })
  if (account.role === 'secretaria') {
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
  await page.getByRole('complementary', { name: 'Navegación principal' }).waitFor({ timeout: 15000 })
}

async function run() {
  await seedAccount(punSec)
  await seedAccount(cbbSec)
  await seedAccount(dirAdmin)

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

    // Crear conductor y móvil inline desde Paso 2 sin salir del formulario
    await pagePun.getByRole('button', { name: /Registrar nuevo móvil \/ conductor/i }).click()
    await pagePun.getByText('Nuevo conductor y móvil').waitFor()
    await pagePun.locator('input[placeholder="Ej. Juan Carlos Mamani"]').fill('Juan Mamani E2E')
    await pagePun.locator('input[placeholder="Ej. 14"]').fill('12')
    await pagePun.locator('input[placeholder="Ej. 4055-XYZ"]').fill('4055-EPN')
    await pagePun.getByRole('button', { name: /Registrar y usar/i }).click()

    // Verificar auto-selección en Paso 2
    await pagePun.getByText(/Móvil 12 · Placa 4055-EPN/i).waitFor({ timeout: 10000 })

    // Precio acordado
    await pagePun.locator('input[placeholder="Ej. 25"]').fill('30')

    // Confirmar y emitir guía
    await pagePun.locator('[data-tutorial-target="shipment-btn-submit"]').click()
    await pagePun.getByRole('heading', { name: 'Guía emitida correctamente', exact: true }).waitFor({ timeout: 15000 })
    const trackingCode = (await pagePun.locator('span.tracking-wider.font-mono').first().textContent())?.trim()
    assert.ok(trackingCode && trackingCode.startsWith('PUN'), `Código inválido: ${trackingCode}`)

    await pagePun.getByRole('button', { name: 'Cerrar', exact: true }).click()
    await pagePun.getByText(trackingCode).first().waitFor({ timeout: 10000 })

    // Pasajes simplificado con el conductor sin Auth creado (Móvil 12)
    await sidebarPun.getByRole('button', { name: 'Pasajes', exact: true }).click()
    await pagePun.getByRole('button', { name: 'Nuevo pasaje' }).click()
    await pagePun.locator('input[placeholder="Buscar por móvil, placa o conductor..."]').fill('Móvil 12')
    await pagePun.getByRole('button', { name: /Móvil 12 · 4055-EPN/i }).click()
    await pagePun.getByLabel('Cantidad de pasajes').fill('2')
    await pagePun.getByLabel('Importe por pasaje (Bs)').fill('15')
    await assertNoHorizontalOverflow(pagePun, 'Pasajes Nuevo Pasaje Punata')
    await pagePun.getByRole('button', { name: 'Registrar operación' }).click()
    await pagePun.getByRole('heading', { name: 'Confirmar pago QR recibido' }).waitFor({ timeout: 10000 })
    await pagePun.getByLabel('Importe que aparece recibido (Bs)').fill('30')
    await pagePun.getByLabel('Referencia bancaria (opcional)').fill('QR-E2E-81')
    await pagePun.getByRole('checkbox').check()
    await pagePun.getByRole('button', { name: 'Confirmar pago recibido' }).click()
    try {
      await pagePun.getByTitle('Vista previa de los dos comprobantes').waitFor({ timeout: 25000 })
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
    await ctxPun.close()

    // =========================================================================
    // 2. SECRETARÍA COCHABAMBA: Ver en Por recibir -> RECIBIDO -> ENTREGAR
    // =========================================================================
    const ctxCbb = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const pageCbb = await ctxCbb.newPage()
    await signIn(pageCbb, cbbSec)

    const sidebarCbb = pageCbb.getByRole('complementary', { name: 'Navegación principal' })
    assert.equal(await sidebarCbb.getByText(/Despachos y Ruta/i).count(), 0)
    assert.equal(await sidebarCbb.getByText(/Comisiones de conductores/i).count(), 0)

    await pageCbb.getByRole('tab', { name: /Por recibir/i }).click()
    await pageCbb.getByText(trackingCode).first().waitFor({ timeout: 10000 })

    // Pulsar RECIBIDO en la fila de la guía
    await pageCbb.locator('tr', { hasText: trackingCode }).getByRole('button', { name: 'RECIBIDO', exact: true }).click()
    await pageCbb.getByText('Confirmar llegada física').waitFor()
    await pageCbb.getByRole('button', { name: /Confirmar RECIBIDO/i }).click()
    await pageCbb.getByText('Confirmar llegada física').waitFor({ state: 'hidden', timeout: 10000 })

    // Ir a Recibidas / Por entregar y pulsar ENTREGAR en la fila de la guía
    await pageCbb.getByRole('tab', { name: /Recibidas \/ Por entregar/i }).click()
    await pageCbb.locator('tr', { hasText: trackingCode }).waitFor({ timeout: 10000 })
    await pageCbb.locator('tr', { hasText: trackingCode }).getByRole('button', { name: 'ENTREGAR', exact: true }).click()
    await pageCbb.locator('canvas').waitFor({ timeout: 10000 })

    // Dibujar firma manuscrita
    const canvasBox = await pageCbb.locator('canvas').boundingBox()
    assert.ok(canvasBox)
    await pageCbb.mouse.move(canvasBox.x + 20, canvasBox.y + 40)
    await pageCbb.mouse.down()
    await pageCbb.mouse.move(canvasBox.x + 120, canvasBox.y + 60)
    await pageCbb.mouse.up()

    await pageCbb.getByRole('button', { name: /Confirmar Entrega Conforme/i }).click()
    await pageCbb.getByRole('heading', { name: /ENCOMIENDA ENTREGADA CONFORME/i }).waitFor({ timeout: 15000 })
    await pageCbb.getByRole('button', { name: 'Finalizar y Cerrar' }).click().catch(() => pageCbb.keyboard.press('Escape').catch(() => {}))
    await pageCbb.goto('http://127.0.0.1:4178', { waitUntil: 'domcontentloaded' })
    await pageCbb.getByRole('complementary', { name: 'Navegación principal' }).waitFor({ timeout: 10000 })

    // Verificar Afiliados como Secretaría (vista protegida sin exponer datos personales)
    await sidebarCbb.getByRole('button', { name: /Afiliados/i }).click()
    await pageCbb.getByText('Juan Carlos Rojas E2E').waitFor({ timeout: 10000 })
    await pageCbb.getByRole('button', { name: /Imprimir ficha/i }).first().click()
    await pageCbb.getByRole('heading', { name: /Ficha Individual de Afiliado/i }).waitFor()
    await pageCbb.getByText(/No constituye extracto financiero/i).first().waitFor()
    assert.equal(await pageCbb.getByText('71799900 — Madre').count(), 0, 'Secretaría no debe ver teléfono alternativo completo sin permiso de padrón')
    await pageCbb.getByRole('button', { name: 'Cerrar', exact: true }).click()

    // Verificar Historial y Reporte (Hoy / Esta Semana / Personalizado)
    await sidebarCbb.getByRole('button', { name: /Historial y Reporte/i }).click()
    await pageCbb.getByText('Historial e Impresión de Encomiendas').first().waitFor({ timeout: 10000 })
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
    await signIn(pageAdmin, dirAdmin)
    const sidebarAdmin = pageAdmin.getByRole('complementary', { name: 'Navegación principal' })
    await sidebarAdmin.getByRole('button', { name: /Afiliados/i }).click()
    await pageAdmin.getByText('Juan Carlos Rojas E2E').waitFor({ timeout: 10000 })
    await pageAdmin.getByText('71799900 — Madre').waitFor()
    await pageAdmin.getByText(/Categoría B/i).first().waitFor()
    await pageAdmin.getByRole('button', { name: /Imprimir ficha/i }).first().click()
    await pageAdmin.getByRole('heading', { name: /Ficha Individual de Afiliado/i }).waitFor()
    await pageAdmin.getByRole('dialog').getByText('71799900 — Madre').waitFor()
    await pageAdmin.getByRole('dialog').getByText('Categoría B').waitFor()
    await assertNoHorizontalOverflow(pageAdmin, 'Ficha Afiliado Admin')
    await pageAdmin.getByRole('button', { name: 'Cerrar', exact: true }).click()
    await ctxAdmin.close()
    console.log(JSON.stringify({ ok: true, trackingCode, message: 'E2E Acuerdos 20 Dic completado en ambas agencias y 4 tamaños de pantalla.' }))
  } finally {
    await browser.close()
    server.close()
  }
}

run().catch((err) => {
  console.error('[dec20-e2e] ERROR:', err)
  process.exit(1)
})
