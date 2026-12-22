import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { canAccessUnionManagement, getDailyNavigationTabIds } from '../../src/app/navigation.ts'
import { hasOperationalRole, isOperationalAdmin } from '../../src/modules/auth/operationalRoles.ts'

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

describe('criterio unificado de administrador operacional (hotfix Nelson)', () => {
  const nelsonProfile = {
    role: 'afiliado_admin' as const,
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata', 'cochabamba'],
  }
  const singleBranchAffiliateAdmin = {
    role: 'afiliado_admin' as const,
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata'],
  }
  const directivaProfile = {
    role: 'directiva_admin' as const,
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata', 'cochabamba'],
  }
  const secretaryProfile = {
    role: 'secretaria' as const,
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata'],
  }

  it('reconoce a afiliado_admin multisucursal como administrador operacional y no a uno de una sola agencia', () => {
    assert.equal(isOperationalAdmin(nelsonProfile), true)
    assert.equal(hasOperationalRole(nelsonProfile, ['directiva_admin']), true)
    assert.equal(hasOperationalRole(nelsonProfile, ['directiva_admin', 'tesoreria']), true)

    assert.equal(isOperationalAdmin(singleBranchAffiliateAdmin), false)
    assert.equal(hasOperationalRole(singleBranchAffiliateAdmin, ['directiva_admin']), false)
    assert.equal(hasOperationalRole(singleBranchAffiliateAdmin, ['afiliado_admin']), true)

    assert.equal(isOperationalAdmin(directivaProfile), true)
    assert.equal(isOperationalAdmin(secretaryProfile), false)
    assert.equal(hasOperationalRole(secretaryProfile, ['directiva_admin']), false)
  })

  it('muestra todas las pestañas administrativas a afiliado_admin con isOperationalAdminUser=true', () => {
    const tabs = getDailyNavigationTabIds('afiliado_admin', {
      isOperationalAdminUser: isOperationalAdmin(nelsonProfile),
      commissionAdministrationApproved: true,
    })
    assert.deepEqual(tabs, [
      'tickets',
      'shipments',
      'storage',
      'cash',
      'dues',
      'workers',
      'assets',
      'reports',
      'config',
    ])
    assert.equal(tabs.includes('manifests'), false)
    assert.equal(tabs.includes('commissions'), false)
    assert.equal(tabs.includes('branch-commissions'), false)
  })

  it('restringe a afiliado_admin de una sola sucursal a Afiliados (y Devengos si está aprobado)', () => {
    const restricted = getDailyNavigationTabIds('afiliado_admin', {
      isOperationalAdminUser: isOperationalAdmin(singleBranchAffiliateAdmin),
    })
    assert.deepEqual(restricted, ['dues'])

    const withApprovedCommissions = getDailyNavigationTabIds('afiliado_admin', {
      isOperationalAdminUser: isOperationalAdmin(singleBranchAffiliateAdmin),
      commissionAdministrationApproved: true,
    })
    assert.deepEqual(withApprovedCommissions, ['branch-commissions', 'dues'])

    for (const forbidden of ['config', 'shipments', 'tickets', 'storage', 'cash', 'workers', 'assets', 'reports']) {
      assert.equal(restricted.includes(forbidden), false, `afiliado_admin de una agencia no debe ver ${forbidden}`)
      assert.equal(withApprovedCommissions.includes(forbidden), false, `afiliado_admin de una agencia no debe ver ${forbidden}`)
    }
  })

  it('mantiene intactos los límites de secretaria, encargado_agencia, tesoreria, conductor y afiliado', () => {
    assert.deepEqual(getDailyNavigationTabIds('secretaria'), ['tickets', 'shipments', 'storage', 'cash', 'dues', 'sports-fines', 'reports'])
    assert.deepEqual(getDailyNavigationTabIds('encargado_agencia'), ['tickets', 'shipments', 'storage', 'cash', 'workers', 'assets', 'reports'])
    assert.deepEqual(getDailyNavigationTabIds('tesoreria'), ['tickets', 'cash', 'dues', 'workers', 'assets', 'reports'])
    assert.deepEqual(getDailyNavigationTabIds('conductor'), ['tickets', 'reports'])
    assert.deepEqual(getDailyNavigationTabIds('afiliado'), ['affiliate-operations', 'my-account'])
  })
})
