import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright-core'

assert.match(process.env.E2E_FIREBASE_PROJECT_ID || '', /^demo-/)
const base = 'http://127.0.0.1:4185'
const evidence = process.env.E2E_EVIDENCE_DIR || path.resolve('tmp/preview-check')
fs.mkdirSync(evidence, { recursive: true })
const preview = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '4185', '--strictPort'], { stdio: 'ignore', env: process.env, windowsHide: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true, env: { ...process.env, USERPROFILE: process.env.E2E_BROWSER_USERPROFILE || process.env.USERPROFILE } })
try {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort())
  const page = await context.newPage({ viewport: { width: 1280, height: 800 } })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  for (let attempt = 0; attempt < 25; attempt++) {
    try { await page.goto(base, { waitUntil: 'domcontentloaded' }); break }
    catch (error) { if (attempt === 24) throw error; await new Promise(resolve => setTimeout(resolve, 200)) }
  }
  await page.getByRole('button', { name: 'Iniciar Sesión' }).waitFor()
  assert.match(await page.title(), /Expreso Punata/i)
  await page.screenshot({ path: path.join(evidence, 'preview-local-desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: path.join(evidence, 'preview-local-mobile.png'), fullPage: true })
  assert(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1))
  assert.deepEqual(pageErrors, [])
  console.log('Build candidato local: login y tamaños 1280/390 verificados; el deployment Vercel sigue pendiente.')
} finally {
  await browser.close()
  preview.kill()
}
