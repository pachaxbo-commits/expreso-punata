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
  await page.getByPlaceholder('ej. SOC-001').fill(memberNumber)
  await page.getByPlaceholder('Apellidos y Nombres').fill(memberName)
  await page.getByRole('button', { name: 'Guardar Afiliado' }).click()
  await page.getByText(memberName, { exact: true }).waitFor()
  const memberDoc = (await db.collection('union_members').where('memberNumber', '==', memberNumber).get()).docs[0]
  assert(memberDoc, 'El afiliado debe persistir')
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

  await page.screenshot({ path: `${evidenceDir}/desktop.png`, fullPage: true })
  await page.reload()
  await navigation.getByRole('button', { name: 'Afiliados & Aportes', exact: true }).click()
  await page.getByRole('button', { name: 'Extracto' }).first().click()
  await page.getByText(childName, { exact: true }).waitFor()
  assert.equal(await page.getByLabel(`Chofer vinculado · ${childName}`).inputValue(), driver.uid)
  assert.equal((await firstChild.ref.get()).data().phone, '70009988')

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
