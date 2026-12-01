import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { initializeApp, getApps } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'
import { chromium } from 'playwright-core'

const project = process.env.E2E_FIREBASE_PROJECT_ID
assert.match(project || '', /^demo-/)
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:8080$/)
assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST || '', /^127\.0\.0\.1:9099$/)
if (!getApps().length) initializeApp({ projectId: project })

export const legacyDb = getFirestore()

export async function openLegacyLocalBrowser({ port, role = 'secretaria', branch = 'punata' }) {
  const uid = `legacy-${randomUUID()}`
  const email = `${uid}@example.test`
  const password = 'LocalOnly!2026'
  await getAuth().createUser({ uid, email, password })
  await legacyDb.collection('users').doc(uid).set({
    uid, email, role, fullName: `Perfil ficticio ${role}`,
    primaryBranchId: branch, allowedBranchIds: [branch], isActive: true,
  })
  const preview = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { stdio: 'ignore', env: process.env, windowsHide: true })
  const browser = await chromium.launch({ channel: 'chrome', headless: true, env: { ...process.env, USERPROFILE: process.env.E2E_BROWSER_USERPROFILE || process.env.USERPROFILE } })
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' })
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
    const page = await context.newPage()
    for (let attempt = 0; attempt < 25; attempt++) {
      try { await page.goto(`http://127.0.0.1:${port}`, { waitUntil: 'domcontentloaded' }); break }
      catch (error) { if (attempt === 24) throw error; await new Promise(resolve => setTimeout(resolve, 200)) }
    }
    await page.locator('input[type=email]').fill(email)
    await page.locator('input[type=password]').fill(password)
    await page.getByRole('button', { name: 'Iniciar Sesión' }).click()
    await page.getByRole('complementary', { name: 'Navegación principal' }).waitFor()
    return { page, browser, preview, uid, email, close: async () => { await browser.close(); preview.kill() } }
  } catch (error) {
    await browser.close()
    preview.kill()
    throw error
  }
}
