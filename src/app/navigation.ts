import type { UserRole } from '../types/index.ts'

/** Roles autorizados para administrar el padrón y sus obligaciones. */
export function canAccessUnionManagement(role: UserRole): boolean {
  return ['secretaria', 'tesoreria', 'directiva_admin', 'afiliado_admin'].includes(role)
}

/**
 * Pestañas operativas cotidianas (Acuerdos 20 de diciembre):
 * Se retiran `manifests` (Despachos y Ruta) y `commissions` (Comisiones de conductores).
 * Se conserva `branch-commissions` (Devengos de la agencia) cuando corresponde.
 */
export function getDailyNavigationTabIds(
  role: UserRole,
  options: { commissionAdministrationApproved?: boolean; isOperationalAdminUser?: boolean } = {},
): string[] {
  const isAdmin = role === 'directiva_admin' || Boolean(options.isOperationalAdminUser)
  const items: Array<{ id: string; visible: boolean }> = [
    { id: 'tickets', visible: isAdmin || ['secretaria', 'encargado_agencia', 'tesoreria', 'conductor'].includes(role) },
    { id: 'shipments', visible: isAdmin || ['secretaria', 'encargado_agencia'].includes(role) },
    { id: 'storage', visible: isAdmin || ['secretaria', 'encargado_agencia'].includes(role) },
    {
      id: 'branch-commissions',
      visible: role === 'afiliado_admin' && !isAdmin && options.commissionAdministrationApproved === true,
    },
    { id: 'cash', visible: isAdmin || ['secretaria', 'encargado_agencia', 'tesoreria'].includes(role) },
    { id: 'dues', visible: canAccessUnionManagement(role) },
    { id: 'sports-fines', visible: role === 'secretaria' },
    { id: 'affiliate-operations', visible: role === 'afiliado' },
    { id: 'my-account', visible: role === 'afiliado' },
    { id: 'workers', visible: isAdmin || ['tesoreria', 'encargado_agencia'].includes(role) },
    { id: 'assets', visible: isAdmin || ['encargado_agencia', 'tesoreria'].includes(role) },
    { id: 'reports', visible: isAdmin || ['secretaria', 'encargado_agencia', 'tesoreria', 'conductor'].includes(role) },
    { id: 'config', visible: isAdmin },
  ]
  return items
    .filter((item) => item.visible && (role !== 'secretaria' || ['shipments', 'tickets', 'storage', 'cash', 'dues', 'sports-fines', 'reports'].includes(item.id)))
    .map((item) => item.id)
}
