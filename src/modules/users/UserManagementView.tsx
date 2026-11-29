import React, { useState, useEffect } from 'react'
import {
  Users,
  UserPlus,
  Shield,
  Key,
  Clock,
  Search,
  Filter,
  CheckCircle,
  XCircle,
  AlertTriangle,
  MapPin,
  Phone,
  FileText,
  Lock,
  RefreshCw,
} from 'lucide-react'
import {
  subscribeUsers,
  provisionUserThroughBackend,
  requestPasswordResetLink,
  sendUserPasswordResetEmail,
  revokeUserSessions,
  retireUser,
  deleteRetiredUser,
  getUserSecurityStatus,
  type UserSecurityStatus,
  listUserAccessHistory,
  type UserAccessHistoryEntry,
  fetchUserAuditLogs,
  type ProvisionUserInput,
} from '../../services/userService'
import type { UserProfile, UserRole, UserAuditLog } from '../../types'
import { INITIAL_BRANCHES } from '../../domain/expresoPunataConfig'
import { getUnionMembersRosterThroughBackend, type UnionRosterMember } from '../../services/unionService.ts'
import { auth } from '../../firebase/config'

const ROLE_LABELS: Record<UserRole, { label: string; bg: string; text: string }> = {
  soporte_pachax: { label: 'Soporte PACHAX', bg: 'bg-slate-100', text: 'text-slate-800' },
   directiva_admin: { label: 'Administrador General (Directiva)', bg: 'bg-purple-100', text: 'text-purple-800' },
  encargado_agencia: { label: 'Encargado de Agencia', bg: 'bg-blue-100', text: 'text-blue-800' },
  secretaria: { label: 'Secretaria / Ventanilla', bg: 'bg-emerald-100', text: 'text-emerald-800' },
  afiliado_admin: { label: 'Administrador de Expreso Punata', bg: 'bg-cyan-100', text: 'text-cyan-800' },
  afiliado: { label: 'Afiliado', bg: 'bg-slate-100', text: 'text-slate-800' },
  tesoreria: { label: 'Tesorería', bg: 'bg-amber-100', text: 'text-amber-800' },
  conductor: { label: 'Chofer / Conductor', bg: 'bg-indigo-100', text: 'text-indigo-800' },
}

function confirmAdminChange(user: UserProfile, nextRole: UserRole, nextActive: boolean, nextBranches: string[]): { sensitiveReason?: string; confirmSensitive?: boolean } | null {
  if (!['directiva_admin', 'afiliado_admin'].includes(user.role)) return {}
  const institutional = user.role === 'directiva_admin' || ['punata', 'cochabamba'].every(id => user.allowedBranchIds?.includes(id))
  const keepsInstitutional = nextRole === 'directiva_admin' || (nextRole === 'afiliado_admin' && ['punata', 'cochabamba'].every(id => nextBranches.includes(id)))
  if (nextActive && ['directiva_admin', 'afiliado_admin'].includes(nextRole) && (!institutional || keepsInstitutional)) return {}
  const reason = window.prompt('Indique el motivo del cambio de acceso del administrador (mínimo 10 caracteres). Si su sesión tiene más de cinco minutos, vuelva a iniciar sesión antes de continuar.')
  if (reason === null) return null
  if (reason.trim().length < 10) { alert('Indique un motivo de al menos 10 caracteres.'); return null }
  if (!window.confirm(`¿Confirma modificar el acceso administrativo de ${user.fullName}?`)) return null
  return { sensitiveReason: reason.trim(), confirmSensitive: true }
}

export const UserManagementView: React.FC = () => {
  const [security, setSecurity] = useState<{ user: UserProfile; status: UserSecurityStatus } | null>(null)
  const [securityReason, setSecurityReason] = useState('')
  const [confirmPermanentDeletion, setConfirmPermanentDeletion] = useState(false)
  const [accessHistory, setAccessHistory] = useState<UserAccessHistoryEntry[]>([])
  const [historyError, setHistoryError] = useState('')
  const [users, setUsers] = useState<UserProfile[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Filtros
  const [searchTerm, setSearchTerm] = useState('')
  const [roleFilter, setRoleFilter] = useState<string>('all')
  const [branchFilter, setBranchFilter] = useState<string>('all')
  const [statusFilter, setStatusFilter] = useState<string>('all')

  // Modales
  const [isNewUserModalOpen, setIsNewUserModalOpen] = useState(false)
  const [editingUser, setEditingUser] = useState<UserProfile | null>(null)
  const [roleChangeUser, setRoleChangeUser] = useState<UserProfile | null>(null)
  const [newSelectedRole, setNewSelectedRole] = useState<UserRole>('secretaria')
  const [auditUser, setAuditUser] = useState<UserProfile | null>(null)
  const [auditSearch, setAuditSearch] = useState('')
  const [auditAction, setAuditAction] = useState('')
  const [auditResult, setAuditResult] = useState('')
  const [auditFrom, setAuditFrom] = useState('')
  const [auditTo, setAuditTo] = useState('')
  const [auditError, setAuditError] = useState('')
  const [auditLogs, setAuditLogs] = useState<UserAuditLog[]>([])
  const [loadingAudit, setLoadingAudit] = useState(false)

  // Estados de acción en progreso
  const [actionLoading, setActionLoading] = useState(false)

  // Suscripción reactiva a usuarios
  useEffect(() => {
    setLoading(true)
    const unsubscribe = subscribeUsers(
      (list) => {
        setUsers(list)
        setLoading(false)
        setError(null)
      },
      (err) => {
        console.error('Error al cargar usuarios:', err)
        setError('No se pudo conectar a la base de datos de usuarios. Verifique sus permisos de Directiva.')
        setLoading(false)
      }
    )
    return () => unsubscribe()
  }, [])

  const refreshAccessHistory = async () => {
    try { setHistoryError(''); setAccessHistory(await listUserAccessHistory()) }
    catch (error) { setHistoryError(error instanceof Error ? error.message : 'No se pudo consultar el historial de bajas y eliminaciones.') }
  }
  useEffect(() => { void refreshAccessHistory() }, [])

  // Carga de logs de auditoría cuando se abre el modal
  useEffect(() => {
    if (!auditUser) return
    let cancelled = false
    setLoadingAudit(true)
    setAuditError('')
    fetchUserAuditLogs(auditUser.uid)
      .then(logs => { if (!cancelled) setAuditLogs(logs) })
      .catch(error => { if (!cancelled) setAuditError(error instanceof Error ? error.message : 'No se pudo consultar la bitácora.') })
      .finally(() => { if (!cancelled) setLoadingAudit(false) })
    return () => { cancelled = true }
  }, [auditUser])

  // Filtrado de usuarios
  const filteredUsers = users.filter((u) => {
    if (roleFilter !== 'all' && u.role !== roleFilter) return false
    if (branchFilter !== 'all' && u.primaryBranchId !== branchFilter) return false
    if (statusFilter !== 'all') {
      const wantActive = statusFilter === 'active'
      if (u.isActive !== wantActive) return false
    }
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase().trim()
      const matchName = (u.fullName || '').toLowerCase().includes(q)
      const matchEmail = (u.email || '').toLowerCase().includes(q)
      const matchPhone = (u.phone || '').includes(q)
      const matchCi = (u.ci || '').toLowerCase().includes(q)
      if (!matchName && !matchEmail && !matchPhone && !matchCi) return false
    }
    return true
  })

  // Estadísticas rápidas
  const totalUsers = users.length
  const activeCount = users.filter((u) => u.isActive).length
  const suspendedCount = users.filter((u) => !u.isActive).length
  const punataCount = users.filter((u) => u.primaryBranchId === 'punata').length
  const cochaCount = users.filter((u) => u.primaryBranchId === 'cochabamba').length

  // Acción: Activar / Suspender usuario
  const handleToggleActive = async (user: UserProfile) => {
    const nextState = !user.isActive
    const actionLabel = nextState ? 'activar' : 'suspender'
    const confirmMessage = nextState
      ? `¿Desea reactivar el acceso de "${user.fullName}" al sistema de Expreso Punata?`
      : `¿Confirma suspender la cuenta de "${user.fullName}"?\n\nAl suspender, sus sesiones activas serán revocadas inmediatamente y no podrá acceder a emitir encomiendas ni manejar caja.`

    if (!window.confirm(confirmMessage)) return
    const confirmation = confirmAdminChange(user, user.role, nextState, user.allowedBranchIds || [])
    if (!confirmation) return

    try {
      setActionLoading(true)
      await provisionUserThroughBackend({
        targetUid: user.uid,
        fullName: user.fullName,
        ci: user.ci,
        phone: user.phone,
        role: user.role,
        primaryBranchId: user.primaryBranchId,
        allowedBranchIds: user.allowedBranchIds,
        assignedVehiclePlate: user.assignedVehiclePlate,
        assignedMobileNumber: user.assignedMobileNumber,
        isActive: nextState,
        ...confirmation,
      })
      alert(`Usuario ${actionLabel === 'activar' ? 'reactivado' : 'suspendido'} exitosamente.`)
    } catch (err: any) {
      alert(`Error al cambiar estado del usuario: ${err.message}`)
    } finally {
      setActionLoading(false)
    }
  }

  const handleRevokeSessions = async (user: UserProfile) => {
    const reason = window.prompt(`Motivo para cerrar las sesiones de ${user.fullName} (mínimo 10 caracteres):`)
    if (reason === null) return
    if (reason.trim().length < 10) { alert('Indique un motivo de al menos 10 caracteres.'); return }
    if (!window.confirm(`¿Revocar las sesiones de ${user.fullName}? La cuenta permanecerá activa.`)) return
    try {
      setActionLoading(true)
      await revokeUserSessions(user.uid, reason.trim())
      alert('Sesiones revocadas. La cuenta permanece activa.')
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'No se pudieron revocar las sesiones.')
    } finally { setActionLoading(false) }
  }

  const refreshSecurity = async (user: UserProfile) => {
    setSecurity({ user, status: await getUserSecurityStatus(user.uid) })
  }

  const openSecurity = async (user: UserProfile) => {
    setActionLoading(true)
    try { await refreshSecurity(user); setSecurityReason(''); setConfirmPermanentDeletion(false) }
    catch (error) { alert(error instanceof Error ? error.message : 'No se pudo consultar la operación.') }
    finally { setActionLoading(false) }
  }

  const runSecurityOperation = async (kind: 'retirement' | 'deletion') => {
    if (!security) return
    const { user, status } = security
    const existing = status[kind]
    const isDeletion = kind === 'deletion'
    const reason = existing?.reason ?? securityReason
    if (reason.trim().length < 10 || reason.trim().length > 500) {
      alert('Indique un motivo de 10 a 500 caracteres.')
      return
    }
    if (isDeletion && !confirmPermanentDeletion) return
    setActionLoading(true)
    try {
      const operationId = existing?.operationId ?? crypto.randomUUID()
      if (isDeletion) await deleteRetiredUser(user.uid, reason.trim(), operationId)
      else await retireUser(user.uid, reason.trim(), operationId)
      setSecurityReason(''); setConfirmPermanentDeletion(false)
      await refreshAccessHistory()
    } catch (error) {
      alert(error instanceof Error ? error.message : 'No se pudo completar la operación.')
    } finally {
      try { await refreshSecurity(user) }
      catch (error) { alert(error instanceof Error ? error.message : 'No se pudo actualizar el estado.') }
      setActionLoading(false)
    }
  }

  // Acción: Confirmar cambio de rol
  const handleConfirmRoleChange = async () => {
    if (!roleChangeUser) return
    const nextBranches = roleChangeUser.role === 'directiva_admin' && newSelectedRole === 'afiliado_admin' ? INITIAL_BRANCHES.map(branch => branch.id) : roleChangeUser.allowedBranchIds
    const confirmation = confirmAdminChange(roleChangeUser, newSelectedRole, roleChangeUser.isActive, nextBranches || [])
    if (!confirmation) return
    try {
      setActionLoading(true)
      await provisionUserThroughBackend({
        targetUid: roleChangeUser.uid,
        fullName: roleChangeUser.fullName,
        ci: roleChangeUser.ci,
        phone: roleChangeUser.phone,
        role: newSelectedRole,
        primaryBranchId: roleChangeUser.primaryBranchId,
        allowedBranchIds: roleChangeUser.role === 'directiva_admin' && newSelectedRole === 'afiliado_admin'
          ? INITIAL_BRANCHES.map(branch => branch.id)
          : roleChangeUser.allowedBranchIds,
        assignedVehiclePlate: roleChangeUser.assignedVehiclePlate,
        assignedMobileNumber: roleChangeUser.assignedMobileNumber,
        isActive: roleChangeUser.isActive,
        ...confirmation,
      })
      alert(`Rol actualizado a "${ROLE_LABELS[newSelectedRole]?.label || newSelectedRole}" exitosamente.`)
      setRoleChangeUser(null)
    } catch (err: any) {
      alert(`Error al actualizar rol: ${err.message}`)
    } finally {
      setActionLoading(false)
    }
  }

  // Acción: Enviar restablecimiento de contraseña oficial por correo
  const handleRequestPasswordReset = async (user: UserProfile) => {
    const targetEmail = user.email
    if (!targetEmail) {
      alert('El operador no tiene un correo electrónico registrado en Firebase Authentication.')
      return
    }

    const confirmMsg = `¿Confirma solicitar el restablecimiento de contraseña para "${user.fullName}" (${targetEmail})?\n\nEl enlace oficial se enviará exclusivamente a su bandeja de correo registrada.`
    if (!window.confirm(confirmMsg)) return

    try {
      setActionLoading(true)
      const { email } = await requestPasswordResetLink(targetEmail, user.uid)
      await sendUserPasswordResetEmail(email)
      alert(`Correo oficial de restablecimiento enviado exitosamente a: ${targetEmail}.\nEl operador debe abrir el enlace recibido para configurar su contraseña.`)
    } catch (err: any) {
      alert(`Error al procesar restablecimiento: ${err.message}`)
    } finally {
      setActionLoading(false)
    }
  }

  const filteredAuditLogs = auditLogs.filter(log => {
    const date = (log.timestampIso || '').slice(0, 10)
    return (!auditFrom || date >= auditFrom) && (!auditTo || (date && date <= auditTo))
      && (!auditAction || log.action === auditAction)
      && (!auditResult || log.details?.result === auditResult)
      && JSON.stringify({ action: log.action, operator: log.performedBy, details: log.details }).toLowerCase().includes(auditSearch.toLowerCase())
  })

  return (
    <div className="space-y-6">
      {/* Encabezado del Módulo */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="p-2 bg-emerald-100 text-[#064e3b] rounded-lg">
              <Users className="w-5 h-5" />
            </span>
            <h2 className="text-lg font-extrabold text-slate-800 tracking-tight">
              Configuración de Usuarios y Permisos
            </h2>
            <span className="text-[11px] bg-purple-100 text-purple-800 font-bold px-2 py-0.5 rounded-full border border-purple-200">
              Directiva Admin
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Administración centralizada de operadores de Expreso Punata: secretarias, choferes, encargados y directiva.
          </p>
        </div>

        <button
          type="button"
          data-tutorial-target="btn-new-user-modal"
          onClick={() => setIsNewUserModalOpen(true)}
          className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#064e3b] hover:bg-emerald-800 text-white font-bold text-xs rounded-xl shadow transition"
        >
          <UserPlus className="w-4 h-4" />
          <span>Registrar Nuevo Operador</span>
        </button>
      </div>

      {/* Tarjetas de Métricas de Operadores */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm">
          <span className="text-[11px] text-slate-500 block">Total Operadores</span>
          <span className="text-xl font-extrabold text-slate-800">{totalUsers}</span>
        </div>
        <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm">
          <span className="text-[11px] text-emerald-700 block font-medium">Activos</span>
          <span className="text-xl font-extrabold text-emerald-700">{activeCount}</span>
        </div>
        <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm">
          <span className="text-[11px] text-rose-700 block font-medium">Suspendidos</span>
          <span className="text-xl font-extrabold text-rose-700">{suspendedCount}</span>
        </div>
        <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm">
          <span className="text-[11px] text-slate-500 block">Sucursal Punata</span>
          <span className="text-xl font-extrabold text-slate-700">{punataCount}</span>
        </div>
        <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm col-span-2 sm:col-span-1">
          <span className="text-[11px] text-slate-500 block">Sucursal Cochabamba</span>
          <span className="text-xl font-extrabold text-slate-700">{cochaCount}</span>
        </div>
      </div>

      {/* Barra de Filtros y Búsqueda */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          {/* Input de búsqueda */}
          <div className="sm:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar por nombre, correo, teléfono o CI..."
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b]"
            />
          </div>

          {/* Filtro por Sucursal */}
          <div>
            <select
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b] bg-white text-slate-700"
            >
              <option value="all">Todas las sucursales</option>
              {INITIAL_BRANCHES.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>

          {/* Filtro por Rol */}
          <div>
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b] bg-white text-slate-700"
            >
              <option value="all">Todos los roles</option>
              <option value="directiva_admin">Administrador General</option>
              <option value="encargado_agencia">Encargado de Agencia</option>
              <option value="afiliado_admin">Administrador de Expreso Punata</option>
              <option value="afiliado">Afiliado (solo su cuenta)</option>
              <option value="secretaria">Secretaria / Ventanilla</option>
              <option value="conductor">Chofer / Conductor</option>
              <option value="tesoreria">Tesorería</option>
            </select>
          </div>
        </div>

        {/* Filtro de estado */}
        <div className="flex items-center gap-2 pt-2 border-t border-slate-100 text-xs">
          <span className="text-slate-500 font-medium flex items-center gap-1">
            <Filter className="w-3.5 h-3.5" /> Estado:
          </span>
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-bold ${
              statusFilter === 'all'
                ? 'bg-slate-800 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            Todos ({users.length})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('active')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-bold ${
              statusFilter === 'active'
                ? 'bg-emerald-600 text-white'
                : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
            }`}
          >
            Activos ({activeCount})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('suspended')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-bold ${
              statusFilter === 'suspended'
                ? 'bg-rose-600 text-white'
                : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
            }`}
          >
            Suspendidos ({suspendedCount})
          </button>
        </div>
      </div>

      {/* Alerta de Error */}
      {error && (
        <div className="p-4 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Listado de Usuarios */}
      <div data-tutorial-target="users-management-table" className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-slate-500 text-xs">
            <RefreshCw className="w-6 h-6 mx-auto animate-spin text-[#064e3b] mb-2" />
            Cargando operadores y sincronizaciones de Firebase Cloud...
          </div>
        ) : filteredUsers.length === 0 ? (
          <div className="p-12 text-center text-slate-500 text-xs">
            <Users className="w-8 h-8 mx-auto text-slate-300 mb-2" />
            No se encontraron operadores registrados con los filtros seleccionados.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase font-semibold text-[10px] tracking-wider">
                <tr>
                  <th className="py-3 px-4">Operador</th>
                  <th className="py-3 px-4">Teléfono & CI</th>
                  <th className="py-3 px-4">Rol Asignado</th>
                  <th className="py-3 px-4">Sucursales</th>
                  <th className="py-3 px-4">Estado</th>
                  <th className="py-3 px-4 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {filteredUsers.map((u) => {
                  const roleConfig = ROLE_LABELS[u.role] || {
                    label: u.role,
                    bg: 'bg-slate-100',
                    text: 'text-slate-800',
                  }
                  const branchInfo = INITIAL_BRANCHES.find((b) => b.id === u.primaryBranchId)

                  return (
                    <tr key={u.uid} className="hover:bg-slate-50/70 transition-colors">
                      {/* Nombre y correo */}
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-full bg-[#064e3b]/10 text-[#064e3b] font-extrabold flex items-center justify-center shrink-0 uppercase text-xs">
                            {(u.fullName || 'Operador').slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div className="font-bold text-slate-800 flex items-center gap-1.5">
                              <span>{u.fullName || 'Operador'}</span>
                              {u.syncStatus === 'synced' && (
                                <span title="Claims sincronizados con Firebase Auth" className="text-emerald-600">
                                  <CheckCircle className="w-3.5 h-3.5" />
                                </span>
                              )}
                            </div>
                            <span className="text-[11px] text-slate-500 block">{u.email || 'Sin correo asociado'}</span>
                          </div>
                        </div>
                      </td>

                      {/* Teléfono y CI */}
                      <td className="py-3.5 px-4">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1 font-mono text-[11px]">
                            <Phone className="w-3 h-3 text-slate-400" />
                            <span>{u.phone || 'No registrado'}</span>
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {u.ci ? (
                              <span className="font-mono text-slate-700">CI: {u.ci}</span>
                            ) : (
                              <span className="text-slate-400 italic">CI: No registrado</span>
                            )}
                          </div>
                          {u.role === 'conductor' && (u.assignedVehiclePlate || u.assignedMobileNumber) && (
                            <div className="text-[10px] bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded border border-blue-200 inline-block font-mono">
                              Móvil {u.assignedMobileNumber || '-'} ({u.assignedVehiclePlate || '-'})
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Rol */}
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-block px-2.5 py-1 rounded-full text-[11px] font-bold ${roleConfig.bg} ${roleConfig.text}`}
                        >
                          {roleConfig.label}
                        </span>
                      </td>

                      {/* Sucursal */}
                      <td className="py-3.5 px-4">
                        <div>
                          <span className="font-semibold text-slate-800 flex items-center gap-1">
                            <MapPin className="w-3 h-3 text-emerald-600" />
                            {branchInfo?.name || u.primaryBranchId}
                          </span>
                          {u.allowedBranchIds && u.allowedBranchIds.length > 1 && (
                            <span className="text-[10px] text-slate-500 block mt-0.5">
                              Permitidas: {u.allowedBranchIds.join(', ')}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Estado */}
                      <td className="py-3.5 px-4">
                        {u.isActive ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-600"></span>
                            Activo
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800">
                            <span className="w-1.5 h-1.5 rounded-full bg-rose-600"></span>
                            {String(u.syncStatus) === 'auth_deleted' ? 'Eliminado de Auth' : String(u.syncStatus) === 'retired' ? 'Dado de baja' : String(u.syncStatus) === 'retiring' ? 'Baja pendiente de recuperación' : 'Suspendido'}
                          </span>
                        )}
                      </td>

                      {/* Acciones */}
                      <td className="py-3.5 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {/* Editar */}
                          <button
                            type="button"
                            onClick={() => setEditingUser(u)}
                            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition"
                            title="Editar datos de usuario"
                          >
                            <FileText className="w-4 h-4" />
                          </button>

                          {/* Cambiar Rol */}
                          <button
                            type="button"
                            onClick={() => {
                              setRoleChangeUser(u)
                              setNewSelectedRole(u.role)
                            }}
                            className="p-1.5 text-purple-600 hover:text-purple-800 hover:bg-purple-50 rounded-lg transition"
                            title="Cambiar rol de usuario"
                          >
                            <Shield className="w-4 h-4" />
                          </button>

                          {/* Restablecer Contraseña */}
                          <button type="button" disabled={actionLoading} onClick={() => void openSecurity(u)} className="p-1.5 text-rose-700 hover:bg-rose-50 rounded-lg" title="Baja y eliminación de Auth" aria-label={`Baja y eliminación de Auth de ${u.fullName}`}><XCircle className="w-4 h-4" /></button>
                          <button type="button" disabled={actionLoading} onClick={() => void handleRevokeSessions(u)} className="p-1.5 text-slate-600 hover:bg-slate-100 rounded-lg" title="Revocar sesiones" aria-label={`Revocar sesiones de ${u.fullName}`}><Lock className="w-4 h-4" /></button>
                          <button
                            type="button"
                            onClick={() => handleRequestPasswordReset(u)}
                            className="p-1.5 text-amber-600 hover:text-amber-800 hover:bg-amber-50 rounded-lg transition"
                            title="Restablecer contraseña"
                          >
                            <Key className="w-4 h-4" />
                          </button>

                          {/* Activar / Suspender */}
                          <button
                            type="button"
                            onClick={() => handleToggleActive(u)}
                            disabled={actionLoading}
                            className={`p-1.5 rounded-lg transition ${
                              u.isActive
                                ? 'text-rose-600 hover:text-rose-800 hover:bg-rose-50'
                                : 'text-emerald-600 hover:text-emerald-800 hover:bg-emerald-50'
                            }`}
                            title={u.isActive ? 'Suspender cuenta' : 'Reactivar cuenta'}
                          >
                            {u.isActive ? <XCircle className="w-4 h-4" /> : <CheckCircle className="w-4 h-4" />}
                          </button>

                          {/* Historial de Auditoría */}
                          <button
                            type="button"
                            onClick={() => { setAuditAction(''); setAuditResult(''); setAuditUser(u) }}
                            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition"
                            title="Ver historial de auditoría"
                          >
                            <Clock className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <section aria-labelledby="user-access-history" className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b p-5"><div><h3 id="user-access-history" className="font-extrabold">HISTORIAL DE BAJAS Y ELIMINACIONES</h3><p className="mt-1 text-xs text-slate-600">Registro persistente de operaciones, incluido el acceso Auth eliminado. Hora local de Bolivia.</p></div><button type="button" onClick={() => void refreshAccessHistory()} className="rounded border px-3 py-2 text-xs font-semibold">Actualizar historial</button></div>
        {historyError && <p role="alert" className="p-4 text-sm text-rose-800">{historyError}</p>}
        <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left text-xs"><thead className="bg-slate-50 text-slate-600"><tr>{['Usuario afectado', 'Administrador responsable', 'Fecha y hora (Bolivia)', 'Motivo', 'Acción', 'Resultado', 'ID de auditoría'].map(label => <th key={label} className="px-4 py-3">{label}</th>)}</tr></thead><tbody className="divide-y">{accessHistory.map(entry => <tr key={`${entry.action}-${entry.operationId}`}><td className="px-4 py-3">{entry.userName}<span className="block font-mono text-[10px] text-slate-500">{entry.userUid}</span></td><td className="px-4 py-3">{entry.administratorName}</td><td className="px-4 py-3">{entry.timestampIso ? new Intl.DateTimeFormat('es-BO', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'America/La_Paz' }).format(new Date(entry.timestampIso)) : 'Pendiente'}</td><td className="max-w-xs whitespace-normal px-4 py-3">{entry.reason}</td><td className="px-4 py-3">{entry.action}</td><td className="px-4 py-3">{entry.result}</td><td className="px-4 py-3 font-mono">{entry.auditId}</td></tr>)}{!accessHistory.length && !historyError && <tr><td colSpan={7} className="px-4 py-5 text-center text-slate-500">No hay bajas ni eliminaciones registradas.</td></tr>}</tbody></table></div>
      </section>

      {/* MODAL 1: REGISTRAR NUEVO OPERADOR */}
      {isNewUserModalOpen && (
        <NewUserModal
          onClose={() => setIsNewUserModalOpen(false)}
          onSuccess={(result) => {
            setIsNewUserModalOpen(false)
            alert(`Operador ${result.profile.fullName} registrado exitosamente en Expreso Punata.\nSe ha habilitado su perfil en Cloud Firestore y Firebase Authentication.\nPara que configure su contraseña, puede utilizar la opción 'Restablecer Contraseña' para enviar el enlace oficial a ${result.profile.email}.`)
          }}
        />
      )}

      {/* MODAL 2: EDITAR OPERADOR */}
      {editingUser && (
        <EditUserModal
          user={editingUser}
          onClose={() => setEditingUser(null)}
          onSuccess={() => {
            setEditingUser(null)
            alert('Datos del operador actualizados exitosamente.')
          }}
        />
      )}

      {/* MODAL 3: CONFIRMAR CAMBIO DE ROL */}
      {roleChangeUser && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-4 border border-slate-200">
            <div className="flex items-center gap-2 text-purple-700">
              <Shield className="w-5 h-5" />
              <h3 className="font-extrabold text-sm sm:text-base text-slate-800">
                Confirmar Cambio de Rol y Privilegios
              </h3>
            </div>

            <p className="text-xs text-slate-600">
              Está a punto de modificar los privilegios en Cloud Firestore y Firebase Auth para el operador:
            </p>

            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs">
              <div className="font-bold text-slate-800">{roleChangeUser.fullName}</div>
              <div className="text-slate-500 font-mono text-[11px]">{roleChangeUser.email}</div>
              <div className="mt-1 text-slate-600">
                Rol actual: <strong>{ROLE_LABELS[roleChangeUser.role]?.label || roleChangeUser.role}</strong>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Seleccionar nuevo rol:</label>
              <select
                value={newSelectedRole}
                onChange={(e) => setNewSelectedRole(e.target.value as UserRole)}
                className="w-full p-2.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-600"
              >
                <option value="afiliado_admin">Administrador de Expreso Punata</option>
                <option value="afiliado">Afiliado (solo su cuenta)</option>
                <option value="secretaria">Secretaria / Ventanilla (Emisión de guías, cobros en caja)</option>

              </select>
            </div>

            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-800 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Esta operación sincroniza de forma inmediata los Custom Claims de Firebase Auth y actualiza la regla de seguridad del sistema.
              </span>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setRoleChangeUser(null)}
                className="px-3.5 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-lg transition"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={actionLoading}
                onClick={handleConfirmRoleChange}
                className="px-4 py-2 bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs rounded-lg shadow transition"
              >
                {actionLoading ? 'Actualizando...' : 'Confirmar Cambio de Rol'}
              </button>
            </div>
          </div>
        </div>
      )}



      {/* MODAL 5: HISTORIAL DE AUDITORÍA */}
      {security && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/60 p-4">
          <section role="dialog" aria-modal="true" aria-labelledby="user-security-title" className="w-full max-w-lg space-y-4 rounded-xl bg-white p-6 shadow-xl">
            <h3 id="user-security-title" className="font-bold">Baja y eliminación de acceso</h3>
            <div className="rounded-lg border bg-slate-50 p-3 text-sm"><p className="font-semibold">{security.user.fullName}</p><p>{ROLE_LABELS[security.user.role]?.label || security.user.role} · {INITIAL_BRANCHES.find(branch => branch.id === security.user.primaryBranchId)?.name || security.user.primaryBranchId}</p><p className="text-slate-500">{security.user.email || security.user.uid}</p></div>
            <label className="block text-sm font-medium">Motivo obligatorio<textarea required minLength={10} maxLength={500} value={securityReason} onChange={event => setSecurityReason(event.target.value)} className="mt-1 w-full rounded border p-2" placeholder="Explique el motivo de esta operación (10 a 500 caracteres)" /></label>
            <p className="text-sm text-slate-600">La baja deshabilita Auth y revoca sesiones; conserva identidad, perfil, auditoría e historial operativo. La eliminación definitiva borra únicamente la identidad de Firebase Authentication. El perfil histórico y sus referencias de guías, caja y modificaciones se conservan.</p>
            {(['retirement', 'deletion'] as const).map(kind => {
              const operation = security.status[kind]
              const label = kind === 'retirement' ? 'Baja lógica' : 'Eliminación de Auth'
              const blocked = security.user.uid === auth.currentUser?.uid ? 'No puede dar de baja ni eliminar su propia cuenta desde esta sesión.'
                : kind === 'deletion' ? security.status.deletionBlockedReason
                : security.user.role === 'soporte_pachax' ? 'La cuenta técnica está protegida.' : null
              return (
                <div key={kind} className="space-y-1 rounded border border-slate-200 p-3 text-sm">
                  <h4 className="font-semibold">{label}</h4>
                  {operation && (
                    <>
                      <p>{operation.status === 'completed' ? 'Completada' : operation.status === 'retry_required' ? 'Requiere reintento' : 'Pendiente'}</p>
                      <p>Motivo: {operation.reason}</p>
                      <p className="break-all">Operación: {operation.operationId}</p>
                    </>
                  )}
                  {operation?.status !== 'completed' && (blocked ? <p>{blocked}</p> : (
                    <button type="button" disabled={actionLoading || (!operation?.reason && securityReason.trim().length < 10) || (kind === 'deletion' && !confirmPermanentDeletion)} onClick={() => void runSecurityOperation(kind)} className="rounded bg-rose-700 px-3 py-2 text-white disabled:opacity-50">
                      {operation ? `Reintentar ${label.toLowerCase()}` : kind === 'retirement' ? 'Confirmar baja' : 'Confirmar eliminación definitiva'}
                    </button>
                  ))}
                </div>
              )
            })}
            {security.status.deletion?.status !== 'completed' && !security.status.deletionBlockedReason && security.status.retirement?.status === 'completed' && <label className="flex items-start gap-2 rounded border border-rose-300 bg-rose-50 p-3 text-sm text-rose-950"><input type="checkbox" checked={confirmPermanentDeletion} onChange={event => setConfirmPermanentDeletion(event.target.checked)} /><span>Confirmo eliminar de forma permanente la identidad Auth de {security.user.fullName}. Su acceso desaparecerá; el perfil histórico permanecerá.</span></label>}
            <button type="button" disabled={actionLoading} onClick={() => setSecurity(null)} className="rounded bg-slate-800 px-3 py-2 text-white">Cerrar operaciones</button>
          </section>
        </div>
      )}

      {auditUser && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-5 shadow-2xl space-y-4 border border-slate-200 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <Clock className="w-5 h-5 text-[#064e3b]" />
                <div>
                  <h3 className="font-extrabold text-sm sm:text-base text-slate-800">
                    Historial de Auditoría Inmutable
                  </h3>
                  <p className="text-xs text-slate-500">
                    Usuario afectado: <strong className="text-slate-700">{auditUser.fullName}</strong> ({auditUser.email})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAuditUser(null)}
                className="text-slate-400 hover:text-slate-700 text-lg font-bold"
              >
                ✕
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2 pr-1 text-xs">
              <div className="grid gap-2 sm:grid-cols-3"><label>Acción, operador o resultado<input value={auditSearch} onChange={e => setAuditSearch(e.target.value)} className="block w-full rounded border p-2" /></label><label>Desde<input type="date" value={auditFrom} onChange={e => setAuditFrom(e.target.value)} className="block w-full rounded border p-2" /></label><label>Hasta<input type="date" value={auditTo} onChange={e => setAuditTo(e.target.value)} className="block w-full rounded border p-2" /></label></div>
              <div className="grid gap-2 sm:grid-cols-2">
                <label>Acción<select aria-label="Acción" className="block w-full rounded border p-2" value={auditAction} onChange={event => setAuditAction(event.target.value)}>
                  <option value="">Todas</option>
                  {[...new Set(auditLogs.map(log => log.action).filter(Boolean))].sort().map(action => <option key={action}>{action}</option>)}
                </select></label>
                <label>Estado<select aria-label="Estado" className="block w-full rounded border p-2" value={auditResult} onChange={event => setAuditResult(event.target.value)}>
                  <option value="">Todos</option>
                  {[...new Set(auditLogs.map(log => String(log.details?.result || '')).filter(Boolean))].sort().map(result => <option key={result}>{result}</option>)}
                </select></label>
              </div>
              {loadingAudit ? (
                <div className="p-8 text-center text-slate-500">
                  <RefreshCw className="w-5 h-5 animate-spin mx-auto text-[#064e3b] mb-2" />
                  Consultando registros inmutables de audit_logs...
                </div>
              ) : auditError ? (
                <p role="alert">{auditError}</p>
              ) : auditLogs.length === 0 ? (
                <div className="p-8 text-center text-slate-500">
                  No hay eventos registrados en la bitácora de auditoría para este usuario.
                </div>
              ) : (
                filteredAuditLogs.length === 0 ? <p>No hay eventos que coincidan con los filtros.</p> : filteredAuditLogs.map((log, i) => (
                  <div key={log.id || i} className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-800 font-mono text-[11px] bg-slate-200/80 px-2 py-0.5 rounded">
                        {log.action}
                      </span>
                      <span className="text-[10px] text-slate-500">
                        {log.timestampIso ? new Date(log.timestampIso).toLocaleString('es-BO') : 'Fecha no registrada'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600">
                      Realizado por: <strong className="text-slate-700">{log.performedByEmail || log.performedBy || 'No registrado'}</strong>
                    </div>
                    {log.details && Object.keys(log.details).length > 0 && (
                      <pre className="text-[10px] bg-white p-2 rounded border border-slate-200 font-mono text-slate-600 overflow-x-auto">
                        {JSON.stringify(log.details, null, 2)}
                      </pre>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setAuditUser(null)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs rounded-lg transition"
              >
                Cerrar Bitácora
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// =============================================================================
// SUBCOMPONENTE: MODAL PARA ALTA DE NUEVO USUARIO
// =============================================================================
interface NewUserModalProps {
  onClose: () => void
  onSuccess: (result: { profile: UserProfile }) => void
}

const NewUserModal: React.FC<NewUserModalProps> = ({ onClose, onSuccess }) => {
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [ci, setCi] = useState('')
  const [role, setRole] = useState<UserRole>('secretaria')
  const [primaryBranchId, setPrimaryBranchId] = useState('punata')
  const [allowedBranches, setAllowedBranches] = useState<string[]>(['punata'])
  const [vehiclePlate, setVehiclePlate] = useState('')
  const [mobileNumber, setMobileNumber] = useState('')
  const [unionMemberId, setUnionMemberId] = useState('')
  const [availableMembers, setAvailableMembers] = useState<UnionRosterMember[]>([])
  const [loading, setLoading] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (role !== 'afiliado' && role !== 'afiliado_admin') {
      setAvailableMembers([])
      setUnionMemberId('')
      return
    }
    getUnionMembersRosterThroughBackend()
      .then((members) => setAvailableMembers(members.filter((member) => member.branchId === primaryBranchId && member.status === 'active')))
      .catch((err) => setFormError(err.message || 'No se pudieron cargar los afiliados disponibles.'))
  }, [role, primaryBranchId])

  const handleBranchCheckbox = (branchId: string) => {
    if (branchId === primaryBranchId) return // la primaria no se desmarca
    setAllowedBranches((prev) =>
      prev.includes(branchId) ? prev.filter((b) => b !== branchId) : [...prev, branchId]
    )
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)

    if (!fullName.trim()) {
      setFormError('El nombre completo es obligatorio.')
      return
    }
    if (!email.trim() || !email.includes('@')) {
      setFormError('Ingrese un correo electrónico válido para el nuevo usuario.')
      return
    }
    if (!phone.trim()) {
      setFormError('El número de teléfono es obligatorio.')
      return
    }

    if (role === 'afiliado' && !unionMemberId) {
      setFormError('Seleccione el afiliado que se vinculará a esta cuenta.')
      return
    }

    try {
      setLoading(true)
      const input: ProvisionUserInput = {
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        phone: phone.trim(),
        ci: ci.trim() ? ci.trim() : null, // Opcional, guarda null si no se ingresa
        role,
        primaryBranchId,
        allowedBranchIds: role === 'secretaria'
          ? [primaryBranchId]
          : role === 'directiva_admin'
            ? ['punata', 'cochabamba']
            : allowedBranches.includes(primaryBranchId)
              ? allowedBranches
              : [primaryBranchId, ...allowedBranches],
        assignedVehiclePlate: role === 'conductor' ? vehiclePlate.trim() : undefined,
        assignedMobileNumber: role === 'conductor' ? mobileNumber.trim() : undefined,
        unionMemberId: unionMemberId || undefined,
        isActive: true,
      }

      const res = await provisionUserThroughBackend(input)
      onSuccess({
        profile: res.profile,
      })
    } catch (err: any) {
      setFormError(err.message || 'Error al aprovisionar usuario.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-xl w-full p-6 shadow-2xl space-y-4 border border-slate-200 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <span className="p-2 bg-emerald-100 text-[#064e3b] rounded-lg">
              <UserPlus className="w-5 h-5" />
            </span>
            <div>
              <h3 className="font-extrabold text-sm sm:text-base text-slate-800">
                Registrar Nuevo Operador
              </h3>
              <p className="text-xs text-slate-500">Expreso Punata — Aprovisionamiento Oficial</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 text-lg font-bold"
          >
            ✕
          </button>
        </div>

        {formError && (
          <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{formError}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          {/* Nombre y Correo */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="font-bold text-slate-700 block mb-1">Nombre Completo *</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Ej. María Flores Rocha"
                className="w-full p-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b]"
              />
            </div>
            <div>
              <label className="font-bold text-slate-700 block mb-1">Correo Electrónico *</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="usuario@expresopunata.com"
                className="w-full p-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b]"
              />
            </div>
          </div>

          {/* Teléfono y CI */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="font-bold text-slate-700 block mb-1">Teléfono / WhatsApp *</label>
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Ej. 75999279"
                className="w-full p-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b]"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-bold text-slate-700">C.I. (Cédula de Identidad)</label>
                <span className="text-[10px] text-slate-400 italic">Opcional</span>
              </div>
              <input
                type="text"
                value={ci}
                onChange={(e) => setCi(e.target.value)}
                placeholder="Dejar en blanco si no fue proporcionado"
                className="w-full p-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b]"
              />
            </div>
          </div>

          {/* Rol y Sucursal Primaria */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="font-bold text-slate-700 block mb-1">Rol Operativo *</label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as UserRole)}
                className="w-full p-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b] bg-white font-medium"
              >
                <option value="afiliado_admin">Administrador de Expreso Punata</option>
                <option value="afiliado">Afiliado (solo su cuenta)</option>
                <option value="secretaria">Secretaria / Ventanilla</option>

              </select>
            </div>
            <div>
              <label className="font-bold text-slate-700 block mb-1">{role === 'secretaria' ? 'Agencia Asignada *' : 'Sucursal Principal *'}</label>
              <select
                value={primaryBranchId}
                onChange={(e) => {
                  const bId = e.target.value
                  setPrimaryBranchId(bId)
                  if (role === 'secretaria') {
                    setAllowedBranches([bId])
                  } else if (!allowedBranches.includes(bId)) {
                    setAllowedBranches((prev) => [...prev, bId])
                  }
                }}
                className="w-full p-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b] bg-white font-medium"
              >
                {INITIAL_BRANCHES.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Sucursales autorizadas (oculto para secretaria ya que tiene agencia fija única) */}
          {(role === 'afiliado' || role === 'afiliado_admin') && (
            <div>
              <label className="font-bold text-slate-700 block mb-1">Afiliado vinculado {role === 'afiliado' ? '*' : '(opcional)'}</label>
              <select value={unionMemberId} onChange={(e) => setUnionMemberId(e.target.value)} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white">
                <option value="">Seleccione un afiliado activo</option>
                {availableMembers.map((member) => <option key={member.id} value={member.id}>{member.memberNumber} · {member.fullName}</option>)}
              </select>
              <p className="mt-1 text-xs text-slate-500">La vinculación se valida nuevamente en Cloud Functions.</p>
            </div>
          )}

          {role !== 'secretaria' && role !== 'conductor' && (
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
              <span className="font-bold text-slate-700 block mb-2">Sucursales con acceso permitido:</span>
              <div className="flex items-center gap-4">
                {INITIAL_BRANCHES.map((b) => (
                  <label key={b.id} className="flex items-center gap-2 cursor-pointer font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={role === 'directiva_admin' ? true : allowedBranches.includes(b.id)}
                      disabled={role === 'directiva_admin' || b.id === primaryBranchId}
                      onChange={() => handleBranchCheckbox(b.id)}
                      className="rounded text-[#064e3b] focus:ring-[#064e3b]"
                    />
                    <span>{b.name}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* Campos adicionales para conductor */}
          {role === 'conductor' && (
            <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl space-y-3">
              <span className="font-bold text-blue-900 block">Datos del Vehículo / Móvil Asignado</span>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-blue-800 block mb-1">Número de Móvil</label>
                  <input
                    type="text"
                    value={mobileNumber}
                    onChange={(e) => setMobileNumber(e.target.value)}
                    placeholder="Ej. 14"
                    className="w-full p-2 border border-blue-300 rounded-lg bg-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-blue-800 block mb-1">Placa de Vehículo</label>
                  <input
                    type="text"
                    value={vehiclePlate}
                    onChange={(e) => setVehiclePlate(e.target.value.toUpperCase())}
                    placeholder="Ej. 1234-XYZ"
                    className="w-full p-2 border border-blue-300 rounded-lg bg-white font-mono"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Nota de Seguridad */}
          <div className="p-3 bg-slate-100 rounded-xl text-[11px] text-slate-600 flex items-start gap-2">
            <Lock className="w-4 h-4 shrink-0 mt-0.5 text-[#064e3b]" />
            <span>
              <strong>Seguridad estricta:</strong> La cuenta se creará en Firebase Authentication con sincronización atómica. No se solicitan contraseñas en texto plano: el sistema generará un enlace seguro oficial de Firebase Auth para que el usuario configure su clave.
            </span>
          </div>

          {/* Botones de acción */}
          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl transition"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-5 py-2.5 bg-[#064e3b] hover:bg-emerald-800 text-white font-bold text-xs rounded-xl shadow transition"
            >
              {loading ? 'Aprovisionando...' : 'Crear Operador'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

// =============================================================================
// SUBCOMPONENTE: MODAL PARA EDITAR OPERADOR EXISTENTE
// =============================================================================
interface EditUserModalProps {
  user: UserProfile
  onClose: () => void
  onSuccess: () => void
}

const EditUserModal: React.FC<EditUserModalProps> = ({ user, onClose, onSuccess }) => {
  const [fullName, setFullName] = useState(user.fullName)
  const [email, setEmail] = useState(user.email || '')
  const [phone, setPhone] = useState(user.phone)
  const [ci, setCi] = useState(user.ci || '')
  const [primaryBranchId, setPrimaryBranchId] = useState(user.primaryBranchId)
  const [allowedBranches, setAllowedBranches] = useState<string[]>(user.allowedBranchIds || [user.primaryBranchId])
  const [vehiclePlate, setVehiclePlate] = useState(user.assignedVehiclePlate || '')
  const [mobileNumber, setMobileNumber] = useState(user.assignedMobileNumber || '')
  const [unionMemberId, setUnionMemberId] = useState(user.unionMemberId || '')
  const [availableMembers, setAvailableMembers] = useState<UnionRosterMember[]>([])
  const [loading, setLoading] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!['afiliado', 'afiliado_admin'].includes(user.role)) return
    getUnionMembersRosterThroughBackend()
      .then(members => setAvailableMembers(members.filter(member => member.branchId === primaryBranchId && member.status === 'active')))
      .catch(err => setFormError(err.message || 'No se pudieron cargar los afiliados disponibles.'))
  }, [primaryBranchId, user.role])

  const handleBranchCheckbox = (branchId: string) => {
    if (branchId === primaryBranchId) return
    setAllowedBranches((prev) =>
      prev.includes(branchId) ? prev.filter((b) => b !== branchId) : [...prev, branchId]
    )
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)

    if (!fullName.trim()) {
      setFormError('El nombre completo es obligatorio.')
      return
    }

    try {
      setLoading(true)
      const input: ProvisionUserInput = {
        targetUid: user.uid,
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        phone: phone.trim(),
        ci: ci.trim() ? ci.trim() : null, // Opcional, guarda null si no se ingresa
        role: user.role, // El rol se cambia en el modal dedicado para confirmación
        primaryBranchId,
        allowedBranchIds: user.role === 'secretaria'
          ? [primaryBranchId]
          : user.role === 'directiva_admin'
            ? ['punata', 'cochabamba']
            : allowedBranches.includes(primaryBranchId)
              ? allowedBranches
              : [primaryBranchId, ...allowedBranches],
        assignedVehiclePlate: user.role === 'conductor' ? vehiclePlate.trim() : undefined,
        assignedMobileNumber: user.role === 'conductor' ? mobileNumber.trim() : undefined,
        unionMemberId: ['afiliado', 'afiliado_admin'].includes(user.role) ? (unionMemberId || undefined) : undefined,
        isActive: user.isActive,
      }

      const confirmation = confirmAdminChange(user, input.role, Boolean(input.isActive), input.allowedBranchIds)
      if (!confirmation) return
      Object.assign(input, confirmation)

      await provisionUserThroughBackend(input)
      onSuccess()
    } catch (err: any) {
      setFormError(err.message || 'Error al actualizar usuario.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-xl w-full p-6 shadow-2xl space-y-4 border border-slate-200 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <span className="p-2 bg-slate-100 text-[#064e3b] rounded-lg">
              <FileText className="w-5 h-5" />
            </span>
            <div>
              <h3 className="font-extrabold text-sm sm:text-base text-slate-800">
                Editar Datos del Operador
              </h3>
              <p className="text-xs text-slate-500 font-mono">{user.email || user.uid}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 text-lg font-bold"
          >
            ✕
          </button>
        </div>

        {formError && (
          <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{formError}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="font-bold text-slate-700 block mb-1">Nombre Completo *</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full p-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b]"
              />
            </div>
            <div>
              <label className="font-bold text-slate-700 block mb-1">Correo Electrónico (Firebase Auth) *</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full p-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="font-bold text-slate-700 block mb-1">Teléfono / WhatsApp</label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full p-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b]"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-bold text-slate-700">C.I. (Cédula de Identidad)</label>
                <span className="text-[10px] text-slate-400 italic">Opcional</span>
              </div>
              <input
                type="text"
                value={ci}
                onChange={(e) => setCi(e.target.value)}
                placeholder="Sin registrar"
                className="w-full p-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b]"
              />
            </div>
          </div>

          <div>
            <label className="font-bold text-slate-700 block mb-1">{user.role === 'secretaria' ? 'Agencia Asignada *' : 'Sucursal Principal *'}</label>
            <select
              value={primaryBranchId}
              onChange={(e) => {
                const bId = e.target.value
                setPrimaryBranchId(bId)
                if (user.role === 'secretaria') {
                  setAllowedBranches([bId])
                } else if (!allowedBranches.includes(bId)) {
                  setAllowedBranches((prev) => [...prev, bId])
                }
              }}
              className="w-full p-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#064e3b] bg-white font-medium"
            >
              {INITIAL_BRANCHES.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>

          {/* Sucursales autorizadas (oculto para secretaria y conductor) */}
          {user.role !== 'secretaria' && user.role !== 'conductor' && (
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
              <span className="font-bold text-slate-700 block mb-2">Sucursales con acceso permitido:</span>
              <div className="flex items-center gap-4">
                {INITIAL_BRANCHES.map((b) => (
                  <label key={b.id} className="flex items-center gap-2 cursor-pointer font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={user.role === 'directiva_admin' ? true : allowedBranches.includes(b.id)}
                      disabled={user.role === 'directiva_admin' || b.id === primaryBranchId}
                      onChange={() => handleBranchCheckbox(b.id)}
                      className="rounded text-[#064e3b] focus:ring-[#064e3b]"
                    />
                    <span>{b.name}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {user.role === 'conductor' && (
            <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl space-y-3">
              <span className="font-bold text-blue-900 block">Datos del Chofer / Móvil</span>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-blue-800 block mb-1">Número de Móvil</label>
                  <input
                    type="text"
                    value={mobileNumber}
                    onChange={(e) => setMobileNumber(e.target.value)}
                    className="w-full p-2 border border-blue-300 rounded-lg bg-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-blue-800 block mb-1">Placa de Vehículo</label>
                  <input
                    type="text"
                    value={vehiclePlate}
                    onChange={(e) => setVehiclePlate(e.target.value.toUpperCase())}
                    className="w-full p-2 border border-blue-300 rounded-lg bg-white font-mono"
                  />
                </div>
              </div>
            </div>
          )}

          {['afiliado', 'afiliado_admin'].includes(user.role) && (
            <div>
              <label className="font-bold text-slate-700 block mb-1">Afiliado vinculado</label>
              <select value={unionMemberId} onChange={(e) => setUnionMemberId(e.target.value)} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white">
                <option value="">Sin vinculación</option>
                {availableMembers.map(member => <option key={member.id} value={member.id}>{member.memberNumber} · {member.fullName}</option>)}
              </select>
              <p className="mt-1 text-xs text-slate-500">La vinculación se valida nuevamente en Cloud Functions.</p>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl transition"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-5 py-2.5 bg-[#064e3b] hover:bg-emerald-800 text-white font-bold text-xs rounded-xl shadow transition"
            >
              {loading ? 'Guardando...' : 'Guardar Cambios'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
