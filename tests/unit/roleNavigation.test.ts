import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { canAccessUnionManagement, getDailyNavigationTabIds } from '../../src/app/navigation.ts'

describe('navegación de administración de afiliados', () => {
  it('expone el padrón a afiliado_admin además de los roles operativos autorizados', () => {
    assert.equal(canAccessUnionManagement('afiliado_admin'), true)
    assert.equal(canAccessUnionManagement('directiva_admin'), true)
    assert.equal(canAccessUnionManagement('tesoreria'), true)
    assert.equal(canAccessUnionManagement('secretaria'), true)
  })

  it('no expone administración de afiliados a conductor ni afiliado', () => {
    assert.equal(canAccessUnionManagement('conductor'), false)
    assert.equal(canAccessUnionManagement('afiliado'), false)
  })
})

describe('navegación operativa cotidiana (Acuerdos 20 de diciembre)', () => {
  it('retira manifests y commissions para secretaria, encargado y directiva', () => {
    for (const role of ['secretaria', 'encargado_agencia', 'directiva_admin', 'tesoreria', 'conductor'] as const) {
      const tabs = getDailyNavigationTabIds(role)
      assert.equal(tabs.includes('manifests'), false, `role ${role} no debe ver manifests`)
      assert.equal(tabs.includes('commissions'), false, `role ${role} no debe ver commissions`)
    }
  })

  it('conserva branch-commissions (Devengos de la agencia) cuando está aprobado', () => {
    const approved = getDailyNavigationTabIds('afiliado_admin', { commissionAdministrationApproved: true })
    assert.equal(approved.includes('branch-commissions'), true)
    assert.equal(approved.includes('commissions'), false)

    const notApproved = getDailyNavigationTabIds('afiliado_admin', { commissionAdministrationApproved: false })
    assert.equal(notApproved.includes('branch-commissions'), false)
  })
})
