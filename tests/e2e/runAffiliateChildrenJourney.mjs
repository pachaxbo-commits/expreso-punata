import fs from 'node:fs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'

const projectId = process.env.GCLOUD_PROJECT
assert.match(projectId || '', /^demo-/)
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):8080$/)
assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):9099$/)
const app = initializeApp({ projectId })
const db = getFirestore(app)
const auth = getAuth(app)
const suffix = Date.now().toString(36)
const password = 'FicticioSoloEmulator!234'
const evidenceDir = '.runtime/evidence/affiliate-children'
await mkdir(evidenceDir, { recursive: true })

async function createUser(role, branch = 'punata', allowedBranchIds = [branch]) {
  const email = `${role}-${branch}-${suffix}@example.test`
  const { uid } = await auth.createUser({ email, password, emailVerified: true })
  await db.collection('users').doc(uid).set({
    uid, email, fullName: `Usuario ficticio ${role}`, role, isActive: true,
    primaryBranchId: branch, allowedBranchIds,
  })
  return { uid, email }
}

const admin = await createUser('directiva_admin', 'punata', ['punata', 'cochabamba'])
const secretary = await createUser('secretaria')
const affiliate = await createUser('afiliado')
const driver = await createUser('conductor')
await db.collection('driver_directory').doc(driver.uid).set({ uid: driver.uid, fullName: 'Chofer Ficticio', isActive: true })
await db.collection('system_config').doc('expreso_punata').set({ status: 'configured', isOfficial: true }, { merge: true })

async function callAs(user, functionName, data) {
  const signIn = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password, returnSecureToken: true }),
  })
  assert.equal(signIn.ok, true)
  const { idToken } = await signIn.json()
  const response = await fetch(`http://127.0.0.1:5001/${projectId}/us-central1/${functionName}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ data }),
  })
  return { status: response.status, body: await response.json() }
}

const preview = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '4195', '--strictPort'], { stdio: 'ignore' })
const browser = await chromium.launch({ channel: 'msedge', env: { ...process.env, USERPROFILE: process.env.E2E_BROWSER_USERPROFILE || process.env.USERPROFILE } })
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  await context.addInitScript(() => {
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
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  for (let attempt = 0; attempt < 30; attempt++) {
    try { await page.goto('http://127.0.0.1:4195'); break }
    catch (error) { if (attempt === 29) throw error; await new Promise(resolve => setTimeout(resolve, 250)) }
  }
  await page.locator('input[type=email]').fill(admin.email)
  await page.locator('input[type=password]').fill(password)
  await page.getByRole('button', { name: 'Iniciar Sesión', exact: true }).click()
  const navigation = page.getByRole('navigation', { name: 'Secciones del sistema' })
  await navigation.getByRole('button', { name: 'Afiliados & Aportes', exact: true }).click()
  await page.getByRole('heading', { name: /Padrón de Afiliados y Gestión de Cuotas/i }).waitFor()
  await page.getByRole('button', { name: /Nuevo Afiliado/ }).click()
  const memberName = `Afiliado Visual ${suffix}`
  const memberNumber = `E2E-${suffix.toUpperCase()}`
  const saveMember = page.getByRole('button', { name: 'Guardar Afiliado' })
  const memberCategory = page.getByLabel('Categoría de afiliado', { exact: true })
  const memberForm = page.locator('form').filter({ has: saveMember })
  for (const [width, height] of [[1366, 650], [320, 568], [740, 360], [390, 844], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    await saveMember.scrollIntoViewIfNeeded()
    for (const control of [saveMember, page.getByLabel('Cerrar formulario de afiliado')]) {
      const box = await control.boundingBox()
      assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, `Control recortado en ${width}x${height}`)
    }
    assert(await memberForm.evaluate(form => form.scrollWidth <= form.clientWidth + 1))
  }
  await saveMember.click()
  await memberForm.getByRole('alert').filter({ hasText: 'Ingrese un número de afiliado' }).waitFor()
  await page.getByLabel('Nº de Afiliado').fill(memberNumber)
  await saveMember.click()
  await memberForm.getByRole('alert').filter({ hasText: 'Ingrese el nombre completo' }).waitFor()
  await page.getByLabel('Nombre Completo').fill(memberName)
  await page.getByLabel('Cuota (Bs)').fill('50.555')
  await saveMember.click()
  await memberForm.getByRole('alert').filter({ hasText: 'hasta dos decimales' }).waitFor()
  await page.getByLabel('Cuota (Bs)').fill('50.55')
  await memberForm.getByPlaceholder('ej. 4055-XYZ').fill('1234-ABC')
  await memberForm.getByPlaceholder('ej. 14').fill('14')
  await memberForm.locator('textarea').fill('Nota incorrecta')
  await memberForm.getByPlaceholder('ej. 3456789').fill('1111111')
  await memberForm.getByLabel('Estado de afiliación').selectOption('retired')
  await memberForm.getByLabel('Retiro').fill('2030-12-31')
  assert.deepEqual(await memberCategory.locator('option').allTextContents(), ['Propietario', 'Hijo de propietario', 'Chofer'])
  await page.getByRole('button', { name: 'Guardar Afiliado' }).click()
  await page.getByText(memberName, { exact: true }).waitFor({ timeout: 90000 })
  const memberDoc = (await db.collection('union_members').where('memberNumber', '==', memberNumber).get()).docs[0]
  assert(memberDoc, 'El afiliado debe persistir')
  assert.equal(memberDoc.data().monthlyFeeCents, 5055)
  assert.equal(memberDoc.data().status, 'retired')
  assert.equal(memberDoc.data().retiredAt, '2030-12-31')
  console.log('Alta de afiliado: validación visible y cuota guardada con centavos.')
  assert.equal(memberDoc.data().category, 'propietario_transporte')
  await page.locator('span').filter({ hasText: /^Propietario$/ }).waitFor()
  await page.getByRole('button', { name: 'Editar', exact: true }).first().click()
  await memberCategory.selectOption('hijo_propietario')
  await memberForm.getByPlaceholder('ej. 4055-XYZ').clear()
  await memberForm.getByPlaceholder('ej. 14').clear()
  await memberForm.locator('textarea').clear()
  await memberForm.getByPlaceholder('ej. 3456789').fill('2222222')
  await memberForm.getByLabel('Nombre Completo').fill(memberName + ' corregido')
  assert.equal(await memberForm.getByLabel('Estado de afiliación').inputValue(), 'retired')
  assert.equal(await memberForm.getByLabel('Retiro').inputValue(), '2030-12-31')
  await memberForm.getByLabel('Estado de afiliación').selectOption('active')
  assert.equal(await memberForm.getByLabel('Retiro').inputValue(), '')
  assert(await memberForm.getByLabel('Retiro').isDisabled())
  assert.equal(await memberCategory.inputValue(), 'hijo_propietario')
  await page.getByRole('button', { name: 'Guardar Afiliado' }).click()
  await page.locator('span').filter({ hasText: /^Hijo de propietario$/ }).waitFor()
  assert.equal((await memberDoc.ref.get()).data().category, 'hijo_propietario')
  const corrected = (await memberDoc.ref.get()).data()
  assert.equal(corrected.vehiclePlate, null)
  assert.equal(corrected.assignedMobileNumber, null)
  assert.equal(corrected.notes, null)
  assert.equal(corrected.ci, '2222222')
  assert.equal(corrected.fullName, memberName + ' corregido')
  assert.equal(corrected.status, 'active')
  assert.equal(corrected.retiredAt, null)
  await page.reload()
  await navigation.getByRole('button', { name: 'Afiliados & Aportes', exact: true }).click()
  await page.getByText(memberName + ' corregido', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Imprimir ficha' }).first().click()
  await page.getByRole('dialog').getByText(/^activo$/i).first().waitFor({ timeout: 5000 })
  await page.getByLabel('Cerrar ficha de afiliado').click()
  await page.getByRole('button', { name: 'Editar', exact: true }).first().click()
  assert.equal(await memberForm.getByPlaceholder('ej. 3456789').inputValue(), '2222222')
  assert.equal(await memberForm.getByLabel('Estado de afiliación').inputValue(), 'active')
  assert.equal(await memberForm.getByLabel('Retiro').inputValue(), '')
  console.log('Retirado → Activo confirmado tras guardar, recargar y reabrir la ficha.')
  assert.equal(await memberForm.getByPlaceholder('ej. 4055-XYZ').inputValue(), '')
  assert.equal(await memberForm.getByPlaceholder('ej. 14').inputValue(), '')
  assert.equal(await memberForm.locator('textarea').inputValue(), '')
  await memberForm.getByLabel('Nombre Completo').fill(memberName)
  await memberCategory.selectOption('conductor')
  assert.equal(await memberForm.locator('[name=monthlyFeeBob]').count(), 0)
  await page.getByRole('button', { name: 'Guardar Afiliado' }).click()
  await page.locator('span').filter({ hasText: /^Chofer$/ }).waitFor()
  assert.equal((await memberDoc.ref.get()).data().category, 'conductor')
  await page.getByRole('button', { name: 'Extracto' }).first().click()
  await page.getByRole('heading', { name: 'Hijos (0)' }).waitFor()
  const statementHeader = page.getByRole('heading', { name: 'ESTADO DE CUENTA Y EXTRACTO DE APORTES' })
  assert((await statementHeader.boundingBox())?.y >= 0, 'La cabecera del extracto debe estar visible en escritorio')
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.getByRole('button', { name: 'Agregar hijo' }).click()
  const childDialog = page.getByRole('dialog', { name: 'Agregar hijo' })
  const childName = `Hija Visual ${suffix}`
  await childDialog.getByLabel(/Nombre completo/).fill(childName)
  await childDialog.getByLabel(/CI \(opcional\)/).fill(`CI-${suffix}`)
  await childDialog.getByLabel(/Fecha de nacimiento/).fill('2011-04-20')
  await childDialog.getByRole('button', { name: 'Guardar hijo' }).click()
  await page.getByRole('heading', { name: 'Hijos (1)' }).waitFor()
  await page.getByText(childName, { exact: true }).waitFor()
  const childRef = memberDoc.ref.collection('children')
  const firstChild = (await childRef.get()).docs[0]
  assert.equal(firstChild.data().fullName, childName)
  await page.getByRole('button', { name: 'Editar', exact: true }).last().click()
  const editDialog = page.getByRole('dialog', { name: 'Editar hijo' })
  await editDialog.getByLabel(/Teléfono/).fill('70009988')
  await editDialog.getByRole('button', { name: 'Guardar cambios' }).click()
  await page.getByText(/Teléfono:\s*70009988/).waitFor()
  assert.equal((await firstChild.ref.get()).data().phone, '70009988')
  await page.getByLabel(`Chofer vinculado · ${childName}`).selectOption(driver.uid)
  await page.getByText('Vínculo del hijo actualizado.').waitFor()
  assert.equal((await firstChild.ref.get()).data().driverUid, driver.uid)

  await page.locator('div.fixed.inset-0.z-50').last().evaluate(element => element.scrollTo(0, 0))
  await page.screenshot({ path: `${evidenceDir}/after-edit-before-duplicate.png`, fullPage: true })
  await page.getByRole('button', { name: 'Agregar hijo' }).click()
  const duplicateDialog = page.getByRole('dialog', { name: 'Agregar hijo' })
  await duplicateDialog.getByLabel(/Nombre completo/).fill('Nombre distinto ficticio')
  await duplicateDialog.getByLabel(/CI \(opcional\)/).fill(`CI-${suffix}`)
  await duplicateDialog.getByRole('button', { name: 'Guardar hijo' }).click()
  await duplicateDialog.getByRole('alert').waitFor()
  assert.equal((await childRef.get()).size, 1)
  await duplicateDialog.getByRole('button', { name: 'Cancelar' }).click()
  await page.getByRole('button', { name: 'Cerrar extracto', exact: true }).click()

  const duesPeriod = new Date().toISOString().slice(0, 7)
  assert.equal((await memberDoc.ref.get()).data().monthlyFeeCents, 0)
  await memberDoc.ref.update({ monthlyFeeCents: 5000 })
  const exempt = await callAs(admin, 'generateMonthlyDues', { period: duesPeriod, dueDate: `${duesPeriod}-15` })
  assert.equal(exempt.body.result?.generatedCount, 0)
  const updateFee = await callAs(admin, 'manageUnionMember', {
    id: memberDoc.id, memberNumber, fullName: memberName, status: 'active', category: 'propietario_transporte', monthlyFeeCents: 5000, branchId: 'punata',
  })
  assert.equal(updateFee.body.result?.success, true)
  const generatedDues = await callAs(admin, 'generateMonthlyDues', { period: duesPeriod, dueDate: `${duesPeriod}-15` })
  assert.equal(generatedDues.body.result?.generatedCount, 1)
  const duesPeriodLabel = generatedDues.body.result.periodLabel
  await page.getByRole('button', { name: /Cuotas y Mensualidades/ }).click()
  await page.getByRole('button', { name: 'Configurar calendario' }).click()
  const panel = page.getByText('Calendario de cuotas', {exact:true}).locator('xpath=ancestor::section[1]')
  await panel.screenshot({path:'.runtime/calendario93.png'})
  await panel.getByRole('button', {name:'Cancelar',exact:true}).click()
  await page.getByText(memberName, { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Cobrar Cuota' }).click()
  await page.getByRole('button', { name: 'QR Simple' }).click()
  await page.getByRole('button', { name: 'Confirmar Cobro y Emitir Recibo' }).click()
  const receiptTitle = page.getByRole('heading', { name: '¡PAGO REGISTRADO EXITOSAMENTE!' })
  await receiptTitle.waitFor()
  const receiptNumber = await receiptTitle.locator('xpath=following-sibling::p[1]').textContent()
  assert.match(receiptNumber || '', /^REC-SOC-/)
  const dueId = `${memberDoc.id}_${duesPeriod}`
  let paymentSnapshot = await db.collection('union_dues').doc(dueId).collection('payments').get()
  assert.equal(paymentSnapshot.size, 1)
  const originalPayment = paymentSnapshot.docs[0].data()
  assert.equal(originalPayment.receiptNumber, receiptNumber?.trim())
  const printButton = page.getByRole('button', { name: /Imprimir Recibo de Aporte/ })
  assert.equal(await printButton.isVisible(), true, 'El recibo imprimible debe permanecer visible después del cobro')
  await printButton.click()
  await page.waitForFunction(() => window.syntheticReceipts.length > 0, null, { timeout: 90000 })
  const firstPrintHtml = await page.evaluate(() => window.syntheticReceipts.at(-1).html)
  assert.match(firstPrintHtml, /RECIBO CUOTA MENSUAL/)
  assert.ok(firstPrintHtml.includes('PERÍODO ' + duesPeriodLabel.toUpperCase()))
  assert.doesNotMatch(firstPrintHtml, /Destinatario|bultos|Consignatario/i)
  assert.match(firstPrintHtml, /expreso-punata-logo-thermal\.png/)
  const paymentMethodLabel = originalPayment.paymentMethod === 'cash' ? 'Efectivo' : originalPayment.paymentMethod === 'qr' ? 'Pago QR' : 'Transferencia'
  assert.match(firstPrintHtml, new RegExp(`Método: ${paymentMethodLabel}`))
  assert.match(firstPrintHtml, /size:80mm auto/)
  paymentSnapshot = await db.collection('union_dues').doc(dueId).collection('payments').get()
  assert.equal(paymentSnapshot.size, 1, 'Imprimir no debe registrar un segundo cobro')
  await printButton.click()
  paymentSnapshot = await db.collection('union_dues').doc(dueId).collection('payments').get()
  assert.equal(paymentSnapshot.size, 1, 'Reintentar impresión tampoco debe duplicar el pago')
  assert.equal((await db.collection('financial_movements').where('dueId', '==', dueId).get()).size, 1)
  await page.getByRole('button', { name: 'Cerrar Ventana' }).click()

  await page.getByText(/Historial e impresión · Mensualidades/).click()
  await page.getByRole('button',{name:'Consultar listado'}).click()
  await page.getByRole('button',{name:/Imprimir listado/}).waitFor()
  await page.locator('details').filter({hasText:'Historial e impresión · Mensualidades'}).first().screenshot({path:'.runtime/listado97.png'})
  const grant = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/La_Paz'}).format(new Date())
  const firstDue = new Date(Date.now()+32*86400000).toISOString().slice(0,10)
  const createdLoan = await callAs(admin,'createUnionLoan',{memberId:memberDoc.id,principalCents:13050,installmentCount:2,grantDate:grant,firstDueDate:firstDue})
  assert.equal(createdLoan.status,200,JSON.stringify(createdLoan.body))
  const loanId = createdLoan.body.result.loan.id
  const disbursed = await callAs(admin,'disburseUnionLoan',{loanId,paymentMethod:'transfer',branchId:'punata',idempotencyKey:'test-desembolso-'+loanId})
  assert.equal(disbursed.status,200,JSON.stringify(disbursed.body))
  await page.getByRole('button',{name:/Préstamos internos/i}).first().click()
  const printLoan = page.getByRole('button',{name:/Imprimir desembolso/}).first()
  await printLoan.waitFor()
  const beforePrint = await page.evaluate(()=>window.syntheticReceipts.length)
  for(let i=1;i<=2;i++) {
    await printLoan.click()
    await page.waitForFunction(n=>window.syntheticReceipts.length>=n,beforePrint+i)
    const printed = await page.evaluate(()=>window.syntheticReceipts.at(-1))
    assert.ok(printed.text.includes(disbursed.body.result.receiptNumber))
    assert.match(printed.text,/Recibí conforme/)
    assert.match(printed.text,/Recibido por/)
    assert.doesNotMatch(printed.text,/Destinatario|bultos/i)
    if(i===1) await fs.promises.writeFile('.runtime/prestamo97.html',printed.html)
  }
  assert.equal((await db.collection('financial_movements').where('loanId','==',loanId).get()).size,1)
  console.log('Desembolso impreso dos veces sin duplicar movimiento.')
  await page.screenshot({ path: `${evidenceDir}/desktop.png`, fullPage: true })
  await page.reload()
  await navigation.getByRole('button', { name: 'Afiliados & Aportes', exact: true }).click()
  await page.getByText(memberName, { exact: true }).waitFor()
  assert.equal((await memberDoc.ref.get()).data().category, 'propietario_transporte')
  await page.getByRole('button', { name: 'Editar', exact: true }).first().click()
  assert.equal(await memberCategory.inputValue(), 'propietario_transporte')
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click()
  await page.getByRole('button', { name: 'Extracto' }).first().click()
  await page.getByText(childName, { exact: true }).waitFor()
  assert.equal(await page.getByLabel(`Chofer vinculado · ${childName}`).inputValue(), driver.uid)
  assert.equal((await firstChild.ref.get()).data().phone, '70009988')
  await page.getByText(duesPeriodLabel, { exact: true }).waitFor()
  await page.evaluate(() => {
    const key = 'pachax:printers:expreso-punata:punata'
    const profiles = JSON.parse(localStorage.getItem(key) || '[]')
    localStorage.setItem(key, JSON.stringify(profiles.map(profile => ({ ...profile, isDefault: profile.paperFormat === '58mm' }))))
  })
  await page.getByRole('button', { name: 'Reimprimir', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Reimprimir', exact: true }).click()
  await page.waitForFunction(() => window.syntheticReceipts.length > 0, null, { timeout: 90000 })
  const { html: historicalPrintHtml, text: historicalPrintText } = await page.evaluate(() => window.syntheticReceipts.at(-1))
  assert.match(historicalPrintText, /RECIBO CUOTA MENSUAL/)
  assert.match(historicalPrintHtml, new RegExp(receiptNumber?.trim() || 'REC-SOC-'))
  assert.match(historicalPrintHtml, /expreso-punata-logo-thermal\.png/)
  assert.match(historicalPrintHtml, /size:58mm auto/)
  assert.match(historicalPrintText, new RegExp(`Bs\\s*${(originalPayment.amountCents / 100).toFixed(2).replace('.', '\\.')}`))
  paymentSnapshot = await db.collection('union_dues').doc(dueId).collection('payments').get()
  assert.equal(paymentSnapshot.size, 1, 'La reimpresión histórica no debe crear otro cobro')
  assert.equal(paymentSnapshot.docs[0].data().amountCents, originalPayment.amountCents)
  assert.equal(paymentSnapshot.docs[0].data().receiptNumber, originalPayment.receiptNumber)
  assert.equal((await db.collection('financial_movements').where('dueId', '==', dueId).get()).size, 1)
  const dueAfterReprint = (await db.collection('union_dues').doc(dueId).get()).data()
  assert.equal(dueAfterReprint.paidAmountCents, 5000)
  assert.equal(dueAfterReprint.balanceCents, 0)

  const foreign = await callAs(admin, 'manageUnionMember', { memberNumber: `E2E-OTHER-${suffix}`, fullName: 'Otro Afiliado Ficticio', monthlyFeeBob: 50, status: 'active' })
  assert.equal(foreign.body.result?.success, true)
  const invalidLink = await callAs(admin, 'manageUnionMember', { action: 'setDriverLink', memberId: foreign.body.result.member.id, childId: firstChild.id, driverUid: driver.uid })
  assert.equal(invalidLink.body.error?.status, 'NOT_FOUND')
  const deniedSecretary = await callAs(secretary, 'manageUnionMember', { action: 'addChild', memberId: memberDoc.id, child: { fullName: 'No Autorizado' } })
  assert.equal(deniedSecretary.body.error?.status, 'PERMISSION_DENIED')
  const deniedAffiliate = await callAs(affiliate, 'manageUnionMember', { action: 'addChild', memberId: memberDoc.id, child: { fullName: 'No Autorizado' } })
  assert.equal(deniedAffiliate.body.error?.status, 'PERMISSION_DENIED')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('div.fixed.inset-0.z-50').last().evaluate(element => element.scrollTo(0, 0))
  assert((await statementHeader.boundingBox())?.y >= 0, 'La cabecera del extracto debe estar visible en móvil')
  await page.getByRole('button', { name: 'Agregar hijo' }).click()
  const mobileDialog = page.getByRole('dialog', { name: 'Agregar hijo' })
  const box = await mobileDialog.boundingBox()
  assert(box && box.x >= -1 && box.x + box.width <= 391, 'El formulario de hijo debe caber en móvil')
  await page.screenshot({ path: `${evidenceDir}/mobile.png`, fullPage: true })
  await mobileDialog.getByRole('button', { name: 'Cancelar' }).click()
  assert.deepEqual(errors, [])
  console.log('E2E hijos: alta, edición, conductor, recarga, duplicados, afiliado ajeno, roles y pantallas 1440/390 aprobados.')
} finally {
  await browser.close()
  preview.kill()
}
