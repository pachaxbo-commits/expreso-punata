import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getFirestore } from 'firebase-admin/firestore'
import { listSecretaryUnionOfficeData } from '../index.js'

const db = getFirestore()

test('ventanilla: consulta mínima de afiliados y cuotas se limita a la sucursal propia', async () => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const punataUid = `office-pun-${suffix}`
  const cochabambaUid = `office-cbb-${suffix}`
  const adminUid = `office-admin-${suffix}`
  const ownId = `office-own-${suffix}`
  const foreignId = `office-foreign-${suffix}`
  await Promise.all([
    db.collection('users').doc(punataUid).set({ role: 'secretaria', isActive: true, primaryBranchId: 'punata', allowedBranchIds: ['punata'] }),
    db.collection('users').doc(cochabambaUid).set({ role: 'secretaria', isActive: true, primaryBranchId: 'cochabamba', allowedBranchIds: ['cochabamba'] }),
    db.collection('users').doc(adminUid).set({ role: 'directiva_admin', isActive: true, primaryBranchId: 'punata', allowedBranchIds: ['punata', 'cochabamba'] }),
    db.collection('union_members').doc(ownId).set({ branchId: 'punata', memberNumber: `P-${suffix}`, fullName: 'Propio', ci: 'CI-PRIVADO', phone: '70000000', status: 'active' }),
    db.collection('union_members').doc(foreignId).set({ branchId: 'cochabamba', memberNumber: `C-${suffix}`, fullName: 'Ajeno', ci: 'CI-AJENO', phone: '79999999', status: 'active' }),
    db.collection('union_dues').doc(`due-${ownId}`).set({ memberId: ownId, branchId: 'punata', memberNumber: `P-${suffix}`, memberName: 'Propio', period: '2026-11', amountCents: 5000, paidAmountCents: 1000, balanceCents: 4000, status: 'partial' }),
    db.collection('union_dues').doc(`due-${foreignId}`).set({ memberId: foreignId, branchId: 'cochabamba', memberNumber: `C-${suffix}`, memberName: 'Ajeno', period: '2026-11', amountCents: 3000, paidAmountCents: 0, balanceCents: 3000, status: 'pending' }),
  ])

  const members = await listSecretaryUnionOfficeData.run({ auth: { uid: punataUid }, data: { resource: 'members' } })
  const own = members.members.find((member) => member.id === ownId)
  assert.ok(own)
  assert.equal(members.members.some((member) => member.id === foreignId), false)
  assert.equal(own.ci, '')
  assert.equal(own.phone, '')
  assert.equal(Object.hasOwn(own, 'notes'), false)

  const dues = await listSecretaryUnionOfficeData.run({ auth: { uid: punataUid }, data: { resource: 'dues', period: '2026-11' } })
  assert.deepEqual(dues.dues.filter((due) => due.memberId === ownId).map((due) => due.balanceCents), [4000])
  assert.equal(dues.dues.some((due) => due.memberId === foreignId), false)
  const foreignOffice = await listSecretaryUnionOfficeData.run({ auth: { uid: cochabambaUid }, data: { resource: 'members' } })
  assert.equal(foreignOffice.members.some((member) => member.id === foreignId), true)
  assert.equal(foreignOffice.members.some((member) => member.id === ownId), false)

  await assert.rejects(() => listSecretaryUnionOfficeData.run({ auth: { uid: adminUid }, data: { resource: 'members' } }), (error) => error.code === 'permission-denied')
  await assert.rejects(() => listSecretaryUnionOfficeData.run({ data: { resource: 'members' } }), (error) => error.code === 'unauthenticated')
  await assert.rejects(() => listSecretaryUnionOfficeData.run({ auth: { uid: punataUid }, data: { resource: 'dues', period: '2026-13' } }), (error) => error.code === 'invalid-argument')
})
