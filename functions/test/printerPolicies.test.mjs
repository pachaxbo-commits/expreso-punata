import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { createPrinterPolicyFunctions } from '../printerPolicies.js'

if (getApps().length === 0) initializeApp()
const db = getFirestore()
const auth = uid => ({ uid, token: { auth_time: Math.floor(Date.now() / 1000) } })
const recent = data => ({ auth: auth('printer-admin'), data })
const isAdmin = profile => profile?.role === 'afiliado_admin' && profile.isActive === true && ['punata', 'cochabamba'].every(branch => profile.allowedBranchIds?.includes(branch))
const functions = createPrinterPolicyFunctions(db, null, isAdmin)

beforeEach(async () => {
  for (const id of ['printer-admin', 'printer-secretary']) await db.collection('users').doc(id).delete().catch(() => {})
  for (const branch of ['punata', 'cochabamba']) await db.recursiveDelete(db.collection('printer_policies').doc(branch))
  const audits = await db.collection('audit_logs').where('action', '==', 'OFFICIAL_PRINTER_POLICY_SAVED').get()
  for (const audit of audits.docs) await audit.ref.delete()
  await db.collection('users').doc('printer-admin').set({ role: 'afiliado_admin', isActive: true, primaryBranchId: 'punata', allowedBranchIds: ['punata', 'cochabamba'] })
  await db.collection('users').doc('printer-secretary').set({ role: 'secretaria', isActive: true, primaryBranchId: 'punata', allowedBranchIds: ['punata'] })
})

test('la política oficial de impresoras se comparte por agencia, versiona y audita cambios con motivo', async () => {
  const initial = await functions.getOfficialPrinterPolicy.run(recent({ branchId: 'punata' }))
  assert.equal(initial.settings.defaultPaperFormat, '80mm')
  assert.equal(initial.version, 0)
  const saved = await functions.saveOfficialPrinterPolicy.run(recent({ branchId: 'punata', expectedVersion: 0, reason: 'Ajuste aprobado por agencia', settings: { defaultPaperFormat: '58mm', allowCut: true, defaultGuideCopies: 2 } }))
  assert.equal(saved.version, 1)
  const loaded = await functions.getOfficialPrinterPolicy.run(recent({ branchId: 'punata' }))
  assert.equal(loaded.settings.defaultPaperFormat, '58mm')
  assert.equal(loaded.history[0].reason, 'Ajuste aprobado por agencia')
  assert.equal((await db.collection('audit_logs').where('entityId', '==', 'punata').where('action', '==', 'OFFICIAL_PRINTER_POLICY_SAVED').get()).size, 1)
  assert.equal((await functions.getOfficialPrinterPolicy.run({ auth: auth('printer-admin'), data: { branchId: 'cochabamba' } })).settings.defaultPaperFormat, '80mm')
})

test('rechaza perfiles operativos no autorizados y escrituras concurrentes con versión obsoleta', async () => {
  const unauthorized = { auth: auth('printer-secretary'), data: { branchId: 'punata', expectedVersion: 0, reason: 'Cambio no permitido', settings: { defaultPaperFormat: '58mm', allowCut: false, defaultGuideCopies: 1 } } }
  await assert.rejects(() => functions.saveOfficialPrinterPolicy.run(unauthorized), { code: 'permission-denied' })
  const input = { branchId: 'punata', expectedVersion: 0, reason: 'Política inicial de prueba', settings: { defaultPaperFormat: '80mm', allowCut: false, defaultGuideCopies: 1 } }
  const results = await Promise.allSettled([functions.saveOfficialPrinterPolicy.run(recent(input)), functions.saveOfficialPrinterPolicy.run(recent(input))])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.filter(result => result.status === 'rejected' && result.reason.code === 'aborted').length, 1)
  assert.equal((await functions.getOfficialPrinterPolicy.run(recent({ branchId: 'punata' }))).version, 1)
})
