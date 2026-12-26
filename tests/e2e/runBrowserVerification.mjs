import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'

import { randomUUID } from 'node:crypto'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'

const projectId = process.env.E2E_FIREBASE_PROJECT_ID
if (projectId !== 'demo-expreso-punata-finalization') throw new Error('El recorrido de navegador solo admite demo-expreso-punata-finalization.')
if (process.env.FIREBASE_AUTH_EMULATOR_HOST !== '127.0.0.1:9099' ||
    process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8080') {
  throw new Error('Ejecuta esta prueba con Auth y Firestore Emulator en los puertos locales del repositorio.')
}
const adminApp = initializeApp({ projectId })

async function seedOperator(role, branchId = 'punata', extra = {}) {
  const uid = randomUUID()
  const email = `${uid}@example.test`
  const password = randomUUID()
  await getAuth(adminApp).createUser({ uid, email, password })
  await getFirestore(adminApp).collection('users').doc(uid).set({
    uid, email, role, fullName: 'Operador E2E', primaryBranchId: branchId,
    allowedBranchIds: role === 'afiliado_admin' ? ['punata', 'cochabamba'] : [branchId], isActive: true,
    ...extra,
  })
  return { uid, email, password }
}

async function login(page, { email, password }) {
  await page.getByPlaceholder('operador@expresopunata.com').fill(email)
  await page.locator('input[type="password"]').fill(password)
  await page.getByRole('button', { name: 'Iniciar Sesión', exact: true }).click()
}

const DIST_DIR = path.resolve('dist')
const PORT = Number(process.env.E2E_BROWSER_PORT || 4173)

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
}

function startStaticServer() {
  const server = http.createServer((req, res) => {
    let reqUrl = req.url.split('?')[0]
    if (reqUrl === '/') reqUrl = '/index.html'

    const filePath = path.join(DIST_DIR, reqUrl)
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const ext = path.extname(filePath).toLowerCase()
      const mime = MIME_TYPES[ext] || 'application/octet-stream'
      res.writeHead(200, { 'Content-Type': mime })
      fs.createReadStream(filePath).pipe(res)
    } else {
      // Fallback SPA para index.html
      const indexPath = path.join(DIST_DIR, 'index.html')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      fs.createReadStream(indexPath).pipe(res)
    }
  })

  return new Promise((resolve) => {
    server.listen(PORT, '127.0.0.1', () => {
      console.log(`[E2E] Servidor estático iniciado en http://127.0.0.1:${PORT}`)
      resolve(server)
    })
  })
}

async function runE2E() {
  const server = await startStaticServer()
  const evidenceDir = path.resolve(process.env.E2E_EVIDENCE_DIR || 'evidence/browser-verification')
  if (!fs.existsSync(evidenceDir)) {
    fs.mkdirSync(evidenceDir, { recursive: true })
  }

  const chromePath = process.env.E2E_BROWSER_EXECUTABLE || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  console.log(`[E2E] Conectando a navegador Chromium en: ${chromePath}`)
  const profileDir = path.join(evidenceDir, '..', 'profiles', randomUUID())
  fs.mkdirSync(profileDir, { recursive: true })
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath: chromePath,
    headless: true,
    viewport: { width: 1280, height: 800 },
    env: process.env.E2E_BROWSER_USERPROFILE
      ? { ...process.env, USERPROFILE: process.env.E2E_BROWSER_USERPROFILE }
      : process.env,
  })

  try {
    const blockedExternalRequests = []
    const localPorts = new Set([
      String(PORT), '5001', '8080', '9099', '9199',
    ])
    await context.route('**/*', async (route) => {
      const requestedUrl = new URL(route.request().url())
      const isAllowedLocalRequest = requestedUrl.protocol === 'http:' &&
        ['127.0.0.1', 'localhost'].includes(requestedUrl.hostname) &&
        localPorts.has(requestedUrl.port)
      if (isAllowedLocalRequest) return route.continue()
      blockedExternalRequests.push(requestedUrl.origin)
      return route.abort('blockedbyclient')
    })
    const page = context.pages()[0] || await context.newPage()
    const permissionErrors = []
    page.on('console', (msg) => console.log('[Browser Console]', msg.type(), msg.text()))
    page.on('console', (msg) => { if (/PERMISSION_DENIED/i.test(msg.text())) permissionErrors.push(msg.text()) })
    page.on('pageerror', (err) => console.log('[Browser Error]', err.message, '\nStack:', err.stack))

    // 1. Cargar aplicación
    console.log('[E2E] Navegando a la aplicación...')
    await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('text=EXPRESO PUNATA', { timeout: 10000 })

    // Validar Título
    const pageTitle = await page.title()
    console.log(`[E2E] Título de página: "${pageTitle}"`)
    if (pageTitle.includes('S.M.T.') || pageTitle.includes('Sindicato')) {
      throw new Error(`VIOLACIÓN DE MARCA: El título contiene S.M.T. o Sindicato: ${pageTitle}`)
    }

    // 2. Login con Secretaria Punata
    console.log('[E2E] Iniciando sesión como Secretaria Punata...')
    await page.screenshot({ path: path.join(evidenceDir, '01-login-screen.png') })

    const secretary = await seedOperator('secretaria')
    const branchMemberIds = { punata: randomUUID(), cochabamba: randomUUID() }
    const period = new Date().toISOString().slice(0, 7)
    const unionDb = getFirestore(adminApp)
    for (const [branchId, memberId] of Object.entries(branchMemberIds)) {
      await unionDb.collection('union_members').doc(memberId).set({
        id: memberId, branchId, memberNumber: branchId === 'punata' ? 'P-TEST-01' : 'C-TEST-01',
        fullName: branchId === 'punata' ? 'Afiliado Prueba Punata' : 'Afiliado Prueba Cochabamba',
        ci: 'PRIVADO', phone: '70000000', status: 'active', category: 'socio_general',
        joinedAt: '2026-01-01', monthlyFeeCents: 5000, monthlyFeeBob: 50,
      })
      await unionDb.collection('union_dues').doc(`due-${memberId}`).set({
        id: `due-${memberId}`, memberId, branchId,
        memberNumber: branchId === 'punata' ? 'P-TEST-01' : 'C-TEST-01',
        memberName: branchId === 'punata' ? 'Afiliado Prueba Punata' : 'Afiliado Prueba Cochabamba',
        period, periodLabel: period, dueDate: `${period}-20`, status: 'pending',
        amountCents: 5000, amountBob: 50, paidAmountCents: 0, paidAmountBob: 0,
        balanceCents: 5000, balanceBob: 50,
      })
    }
    await login(page, secretary)

    // Esperar que cargue el dashboard
    await page.waitForSelector('text=Agencia Central Punata (PUN)', { timeout: 8000 })
    console.log('[E2E] Dashboard cargado con éxito en sucursal Punata.')

    // Verificar que NO existe la palabra Sindicato ni S.M.T. en el DOM renderizado
    const bodyText = await page.innerText('body')
    if (bodyText.includes('S.M.T.') || bodyText.toLowerCase().includes('sindicato mixto')) {
      throw new Error('VIOLACIÓN DE MARCA: Se encontraron textos de S.M.T. o Sindicato en el DOM')
    }

    await page.screenshot({ path: path.join(evidenceDir, '02-desktop-dashboard.png') })
    for (const width of [390, 768, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 })
      await page.waitForTimeout(200)
      const pageWidth = await page.evaluate(() => globalThis.document.documentElement.scrollWidth)
      if (pageWidth > width + 1) throw new Error(`El inicio desborda horizontalmente a ${width}px: ${pageWidth}px`)
      await page.screenshot({ path: path.join(evidenceDir, `02-dashboard-${width}px.png`) })
    }
    await page.setViewportSize({ width: 1280, height: 800 })

    await page.getByRole('button', { name: 'Afiliados & Aportes', exact: true }).click()
    await page.getByText('Afiliado Prueba Punata', { exact: true }).first().waitFor()
    if (await page.getByText('Afiliado Prueba Cochabamba', { exact: true }).count()) throw new Error('Secretaría Punata recibió afiliados de otra sucursal.')
    const statementEndpoint = '**/demo-expreso-punata-finalization/us-central1/getMemberAccountStatement'
    await page.route(statementEndpoint, route => route.fulfill({
      status: 500,
      headers: { 'access-control-allow-origin': '*' },
      json: { error: { status: 'INTERNAL', message: 'Error sintético del extracto' } },
    }))
    await page.getByTitle('Ver extracto histórico y estado de cuenta').first().click()
    const retryStatement = page.getByRole('button', { name: 'Reintentar', exact: true })
    await retryStatement.waitFor()
    await page.getByText('No se pudo cargar el extracto de cuenta. Intente nuevamente.', { exact: false }).waitFor()
    if (await page.getByText('Calculando estado contable del afiliado...', { exact: true }).isVisible()) throw new Error('El extracto sigue cargando después de un error 500.')
    await page.unroute(statementEndpoint)
    await retryStatement.click()
    await page.getByText('Resumen de obligaciones', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Cerrar extracto', exact: true }).click()
    await page.getByRole('button', { name: /Cuotas y Mensualidades/ }).click()
    await page.getByText('Afiliado Prueba Punata', { exact: true }).first().waitFor()
    await page.getByRole('button', { name: 'Deudas', exact: true }).click()
    await page.getByText('Afiliado Prueba Punata', { exact: false }).first().waitFor()
    if (permissionErrors.length) throw new Error(`Secretaría recibió PERMISSION_DENIED en una operación legítima: ${permissionErrors[0]}`)
    await page.getByRole('button', { name: 'Encomiendas', exact: true }).click()

    // 3. Caja obligatoria antes de abrir una nueva encomienda para Secretaría
    const operatorShipments = () => getFirestore(adminApp).collection('shipments')
      .where('registeredByUid', '==', secretary.uid).get()
    const shipmentCountBeforeCashGate = (await operatorShipments()).size
    console.log('[E2E] Verificando que Secretaría no abra el formulario sin Caja...')
    await page.click('button:has-text("Nueva Encomienda")')
    const cashGate = page.locator('[data-cash-gate-dialog]')
    await cashGate.waitFor({ timeout: 5000 })
    await page.getByText('Para registrar una nueva encomienda, primero debes abrir Caja.', { exact: true }).waitFor()
    if (await page.getByText('Paso 1 de 2 — Trayecto y Clientes', { exact: true }).count()) throw new Error('El formulario se abrió antes de contar con Caja.')
    await page.screenshot({ path: path.join(evidenceDir, '03-cash-required-desktop.png') })
    if ((await operatorShipments()).size !== shipmentCountBeforeCashGate) throw new Error('El aviso de Caja creó una encomienda inesperadamente.')
    await cashGate.getByRole('button', { name: 'Cancelar', exact: true }).click()
    if ((await operatorShipments()).size !== shipmentCountBeforeCashGate) throw new Error('Cancelar el aviso creó una encomienda inesperadamente.')

    await page.setViewportSize({ width: 360, height: 800 })
    await page.click('button:has-text("Nueva Encomienda")')
    await cashGate.waitFor({ timeout: 5000 })
    await page.screenshot({ path: path.join(evidenceDir, '04-cash-required-mobile-360x800.png') })
    await cashGate.getByRole('button', { name: 'Abrir Caja', exact: true }).click()
    await page.getByText('Apertura de Turno de Caja', { exact: true }).waitFor({ timeout: 8000 })
    await page.screenshot({ path: path.join(evidenceDir, '05-cash-opening-mobile-360x800.png') })
    await page.locator('input[type="number"]').fill('100')
    await page.getByRole('button', { name: 'Confirmar y Abrir Turno', exact: true }).click()
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.getByText('Paso 1 de 2 — Trayecto y Clientes', { exact: true }).waitFor({ timeout: 30_000 })
    await page.screenshot({ path: path.join(evidenceDir, '06-wizard-resumed-desktop.png') })
    await page.getByRole('button', { name: 'Cerrar asistente de nueva encomienda' }).click()

    // Con Caja abierta, el botón debe abrir el asistente directamente.
    await page.click('button:has-text("Nueva Encomienda")')
    await page.waitForSelector('text=Paso 1 de 2 — Trayecto y Clientes', { timeout: 5000 })
    if (await cashGate.count()) throw new Error('Con Caja abierta se mostró el aviso para abrirla nuevamente.')

    // 4. Revisar el wizard en escritorio
    console.log('[E2E] Abriendo Asistente "Nueva Encomienda" con Caja abierta...')

    // Captura Paso 1 en Escritorio
    await page.screenshot({ path: path.join(evidenceDir, '03-wizard-step1-desktop.png') })

    await page.getByLabel('Modalidad de entrega').selectOption('home')
    const address = page.getByPlaceholder(/Av. Heroínas/)
    await address.fill('Av. San Martín esq. Aroma #450')
    const names = page.getByPlaceholder('Nombres y apellidos')
    await names.nth(0).fill('Carlos Mendoza Torrico')
    await names.nth(1).fill('Patricia Vargas Fuentes')
    await page.getByPlaceholder('Ej. 4567890').fill('4567890')
    await page.getByPlaceholder('Ej. 7891234').fill('7891234')
    await page.getByPlaceholder('Ej. 71712345').fill('71745678')
    await page.getByPlaceholder('Ej. 76543210').fill('72298765')
    const next = page.getByRole('button', { name: /Continuar a Carga/ })
    await next.click()
    const description = page.getByPlaceholder('Ej. Caja con repuestos')
    await description.fill('Repuestos mecánicos para tractor')
    await page.locator('input[type="number"]').nth(1).fill('7')
    await page.getByPlaceholder('Ej. 25', { exact: true }).fill('25')
    await page.getByRole('button', { name: 'Volver al Paso 1' }).click()
    if (await names.first().inputValue() !== 'Carlos Mendoza Torrico' ||
        await address.inputValue() !== 'Av. San Martín esq. Aroma #450') {
      throw new Error('Se perdió el remitente o el domicilio al retroceder')
    }
    await next.click()
    if (await description.inputValue() !== 'Repuestos mecánicos para tractor') {
      throw new Error('Se perdió la descripción al volver a la carga')
    }
    await page.screenshot({ path: path.join(evidenceDir, '04-wizard-step2-desktop.png') })

    // 4. Verificación en Viewports Móviles (360x800 y 390x844)
    console.log('[E2E] Comprobando viewport móvil 360 x 800 (Samsung Android)...')
    await page.setViewportSize({ width: 360, height: 800 })
    await page.screenshot({ path: path.join(evidenceDir, '07-mobile-360x800-wizard.png') })

    console.log('[E2E] Comprobando viewport móvil 390 x 844 (iPhone 13/14)...')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: path.join(evidenceDir, '08-mobile-390x844-wizard.png') })

    // 5. Cerrar modal y probar Búsqueda por Guía
    console.log('[E2E] Cerrando modal y comprobando buscador exacto por guía...')
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.getByRole('button', { name: 'Cerrar asistente de nueva encomienda' }).click()

    const searchInput = page.locator('[data-tutorial-target="shipment-search-input"]')
    await searchInput.fill('PUN-2026-00042')
    await page.screenshot({ path: path.join(evidenceDir, '09-search-exact-guide.png') })

    // 6. Prueba de Persistencia tras F5
    console.log('[E2E] Probando persistencia y recarga de página (F5)...')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('text=Agencia Central Punata (PUN)', { timeout: 8000 })
    await page.screenshot({ path: path.join(evidenceDir, '10-post-reload-f5.png') })

    // 7. Prueba de Mi Perfil
    console.log('[E2E] Probando apertura del modal "Mi Perfil"...')
    const profileBtn = page.locator('button[title*="Ver mi perfil"]')
    if (await profileBtn.count() > 0) {
      await profileBtn.click()
      await page.waitForSelector('text=Mi Perfil de Operador', { timeout: 5000 })
      await page.screenshot({ path: path.join(evidenceDir, '11-user-profile-modal.png') })
      // Cerrar modal con botón Listo
      await page.click('button:has-text("Listo")')
    }

    await page.getByRole('button', { name: 'Historial y Reporte', exact: true }).click()
    await page.getByRole('button', { name: 'Resumen del día', exact: true }).click()
    const dailyReport = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Reporte del día' }) })
    await dailyReport.getByText('Encomiendas registradas', { exact: true }).waitFor()
    await dailyReport.getByRole('button', { name: 'Imprimir reporte' }).waitFor()

    // 8. Prueba del Módulo de Configuración -> Usuarios y Permisos
    console.log('[E2E] Probando navegación a Módulo de Configuración...')
    // Cerrar sesión
    await page.click('button[title="Cerrar Sesión"]')
    await page.waitForSelector('text=Iniciar Sesión', { timeout: 5000 })

    await login(page, await seedOperator('afiliado_admin'))
    await page.waitForSelector('text=Agencia Central Punata (PUN)', { timeout: 8000 })
    await page.getByRole('button', { name: 'Configuración', exact: true }).click()
    await page.waitForSelector('text=Configuración de Usuarios y Permisos', { timeout: 5000 })
    await page.screenshot({ path: path.join(evidenceDir, '12-user-management-view.png') })
    await page.getByRole('button', { name: 'Registrar Nuevo Operador' }).click()
    await page.waitForSelector('text=Expreso Punata — Aprovisionamiento Oficial', { timeout: 5000 })
    await page.screenshot({ path: path.join(evidenceDir, '13-new-user-modal.png') })
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click()

    // 9. Prueba del Módulo de Caja (Entrega 1)
    console.log('[E2E] Navegando a la pestaña "Caja del Turno"...')
    await page.click('button:has-text("Caja del Turno")')
    await page.waitForSelector('text=Control de Caja y Turnos Operativos', { timeout: 5000 })
    await page.screenshot({ path: path.join(evidenceDir, '14-caja-cerrada.png') })

    // Abrir Modal de Apertura de Caja
    console.log('[E2E] Abriendo modal de Apertura de Caja...')
    const openShiftBtn = page.locator('button:has-text("Abrir Turno de Caja")').first()
    if (await openShiftBtn.count() > 0) {
      await openShiftBtn.click()
      await page.waitForSelector('text=Apertura de Turno de Caja', { timeout: 5000 })
      await page.fill('input[type="number"]', '100')
      await page.fill('textarea', 'Apertura de turno de prueba E2E')
      await page.screenshot({ path: path.join(evidenceDir, '15-modal-apertura-caja.png') })
      await page.click('button:has-text("Cancelar")')
    }

    // Vista previa de Historial de Turnos y Ticket 80mm
    console.log('[E2E] Comprobando subpestaña Historial de Turnos...')
    await page.click('button:has-text("Historial de Turnos")')
    await page.waitForSelector('text=Historial de Turnos de Caja', { timeout: 5000 })
    await page.screenshot({ path: path.join(evidenceDir, '16-historial-turnos.png') })

    // Comprobar vista en dispositivo móvil Android 360x800
    console.log('[E2E] Comprobando Caja en viewport móvil Android 360x800...')
    await page.setViewportSize({ width: 360, height: 800 })
    await page.screenshot({ path: path.join(evidenceDir, '17-caja-mobile-360x800.png') })
    await page.setViewportSize({ width: 1280, height: 800 })

    await page.getByTitle('Cerrar Sesión').click()
    for (const role of ['tesoreria', 'directiva_admin']) {
      await login(page, await seedOperator(role))
      await page.getByRole('button', { name: 'Afiliados & Aportes', exact: true }).click()
      await page.getByText('Afiliado Prueba Punata', { exact: true }).first().waitFor()
      await page.getByText('Afiliado Prueba Cochabamba', { exact: true }).first().waitFor()
      await page.getByTitle('Cerrar Sesión').click()
    }
    await login(page, await seedOperator('afiliado', 'punata', { unionMemberId: branchMemberIds.punata }))
    await page.getByTitle('Cerrar Sesión').waitFor()
    await page.goto(`http://127.0.0.1:${PORT}/dues`, { waitUntil: 'domcontentloaded' })
    await page.getByTitle('Cerrar Sesión').waitFor()
    if (await page.getByRole('button', { name: 'Afiliados & Aportes', exact: true }).count()) throw new Error('El afiliado vio administración por acceso directo.')
    await page.getByTitle('Cerrar Sesión').click()
    await login(page, await seedOperator('secretaria', 'cochabamba'))
    await page.getByRole('button', { name: 'Afiliados & Aportes', exact: true }).click()
    await page.getByText('Afiliado Prueba Cochabamba', { exact: true }).first().waitFor()
    if (await page.getByText('Afiliado Prueba Punata', { exact: true }).count()) throw new Error('Secretaría Cochabamba recibió afiliados de Punata.')
    if (permissionErrors.length) throw new Error(`Permiso inesperado en sucursal Cochabamba: ${permissionErrors[0]}`)
    await page.getByTitle('Cerrar Sesión').click()
    await login(page, await seedOperator('soporte_pachax'))
    await page.getByRole('heading', { name: 'Centro de Soporte PACHAX', exact: true }).waitFor()
    for (const name of ['Encomiendas', 'Caja del Turno', 'Configuración']) {
      if (await page.getByRole('button', { name, exact: true }).count()) {
        throw new Error('La sesión de soporte mostró un módulo operativo: ' + name)
      }
    }

    if (blockedExternalRequests.length > 0) {
      throw new Error(`La interfaz intentó realizar ${blockedExternalRequests.length} solicitudes fuera del Emulator/localhost: ${[...new Set(blockedExternalRequests)].join(', ')}`)
    }
    console.log('[E2E] ¡TODAS LAS PRUEBAS DE NAVEGADOR COMPLETADAS CON ÉXITO; solicitudes externas bloqueadas: 0!')
  } finally {
    await context.close()
    server.close()
  }
}

runE2E().catch((err) => {
  console.error('[E2E] Error crítico durante la prueba de navegador:', err)
  process.exit(1)
})
