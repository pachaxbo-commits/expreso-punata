import { isOperationalAdmin, hasOperationalRole } from './operationalRoles'
import React, { useState, useEffect, useRef } from 'react'
import {
  onAuthStateChanged, signInWithEmailAndPassword, signOut as fbSignOut, sendPasswordResetEmail, User as FirebaseUser, } from 'firebase/auth'
import { observedHttpsCallable as httpsCallable } from '../../firebase/observedCallable.ts'
import { doc, setDoc } from 'firebase/firestore'
import { getDoc } from '../../firebase/observedFirestore.ts'
import { auth, db, functions, isEmulatedEnvironment } from '../../firebase/config'
import { reportObservedError } from '../../firebase/observedCallable.ts'
import type { UserProfile, UserRole } from '../../types'
import { parseUserProfile } from './profileValidation'
import { verifiedSignOut } from './verifiedSignOut'
import { AuthContext } from './authContextValue.ts'
import { isFirebaseMfaRequired, TotpChallenge, TotpChallengeRequired } from './totpMfa.ts'

export interface AuthContextType {
  currentUser: FirebaseUser | null
  userProfile: UserProfile | null
  authError: string | null
  currentBranchId: string
  setCurrentBranchId: (branchId: string) => void
  switchBranch: (branchId: string) => boolean
  isInitializing: boolean
  isLoggingIn: boolean
  isLoading: boolean // Aliased to isInitializing for backwards compatibility
  signIn: (email: string, pass: string) => Promise<UserProfile>
  completeTotpSignIn: (code: string) => Promise<UserProfile>
  cancelTotpSignIn: () => void
  signOut: () => Promise<void>
  resetPassword: (email: string) => Promise<void>
  devSwitchRole: (role: UserRole, branchId?: string) => Promise<void>
  hasRole: (roles: UserRole[]) => boolean
}


export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<FirebaseUser | null>(null)
  const [authError, setAuthError] = useState<string | null>(null)

  // En entorno Cloud o Producción, nunca se restauran perfiles simulados de localStorage
  const [userProfile, setUserProfile] = useState<UserProfile | null>(() => {
    if (!isEmulatedEnvironment) return null
    try {
      const saved = localStorage.getItem('expreso_punata_user_profile')
      return saved ? JSON.parse(saved) : null
    } catch {
      return null
    }
  })

  const [currentBranchId, _setCurrentBranchId] = useState<string>('punata')
  const [isInitializing, setIsInitializing] = useState(true)
  const [isLoggingIn, setIsLoggingIn] = useState(false)
  const pendingTotp = useRef<TotpChallenge | null>(null)

  const saveProfile = (p: UserProfile | null) => {
    setUserProfile(p)
    if (isEmulatedEnvironment) {
      if (p) {
        try {
          localStorage.setItem('expreso_punata_user_profile', JSON.stringify(p))
        } catch {
          // El almacenamiento local puede estar bloqueado; Firebase conserva la sesión.
        }
      } else {
        localStorage.removeItem('expreso_punata_user_profile')
      }
    } else {
      localStorage.removeItem('expreso_punata_user_profile')
    }
  }

  // Listener pasivo para bootstrap inicial y cambios de sesión externos (F5, token revoke, etc.)
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setCurrentUser(user)

      if (user) {
        try {
          const userDoc = await getDoc(doc(db, 'users', user.uid))
          if (userDoc.exists()) {
            const data = parseUserProfile(userDoc.data(), user)

            if (!data) {
              setAuthError('Su perfil no tiene los datos mínimos de sucursal, rol o permisos. Contacte a la administración.')
              await fbSignOut(auth).catch(() => {})
              setUserProfile(null)
              _setCurrentBranchId('punata')
              saveProfile(null)
              setIsInitializing(false)
              return
            }

            if (data.isActive === false) {
              setAuthError('Su cuenta de usuario se encuentra inactiva. Comuníquese con la administración de Expreso Punata.')
              await fbSignOut(auth).catch(() => {})
              setUserProfile(null)
              _setCurrentBranchId('punata')
              saveProfile(null)
            } else {
              setUserProfile(data)
              const assignedBranch = data.primaryBranchId || 'punata'
              _setCurrentBranchId(assignedBranch)
              setAuthError(null)

              if (isEmulatedEnvironment) {
                saveProfile(data)
              }
            }
          } else {
            if (isEmulatedEnvironment) {
              const ensureProfile = httpsCallable(functions, 'ensureLocalUserProfile')
              await ensureProfile()
              const createdDoc = await getDoc(doc(db, 'users', user.uid))
              if (!createdDoc.exists()) throw new Error('El perfil local no pudo persistirse en Firestore Emulator.')
              const createdProfile = parseUserProfile(createdDoc.data(), user)
              if (!createdProfile) throw new Error('El perfil local no contiene los datos mínimos de autorización.')
              setUserProfile(createdProfile)
              _setCurrentBranchId(createdProfile.primaryBranchId || 'punata')
              saveProfile(createdProfile)
            } else {
              console.warn('[Auth Seguridad] Usuario autenticado sin perfil en Firestore:', user.uid)
              setAuthError('Su cuenta no tiene un perfil operativo asignado en Expreso Punata. Contacte a la administración para habilitar su sucursal y rol.')
              await fbSignOut(auth).catch(() => {})
              setUserProfile(null)
              _setCurrentBranchId('punata')
              saveProfile(null)
            }
          }
        } catch (e) {
          console.error('[Auth Error] Error al verificar perfil en Firestore:', e)
          setAuthError('Error de verificación de perfil en Firestore. Verifique su conexión al sistema.')
          setUserProfile(null)
          _setCurrentBranchId('punata')
          saveProfile(null)
        }
      } else {
        // Usuario no autenticado
        setUserProfile(null)
        _setCurrentBranchId('punata')
        saveProfile(null)
      }

      // El bootstrap inicial de Firebase concluye aquí
      setIsInitializing(false)
    })

    return () => unsubscribe()
  }, [])

  /**
   * Inicio de sesión determinístico y seguro:
   * 1. Autentica contra Firebase Auth.
   * 2. Recupera inmediatamente el perfil en Firestore.
   * 3. Valida isActive y asignación de agencia ANTES de resolver.
   * 4. En caso de error, limpia la sesión en Auth y propaga la excepción exacta
   *    sin provocar el desmontaje del formulario de login.
   */
  const finishAuthenticatedSignIn = async (user: FirebaseUser): Promise<UserProfile> => {
      const userDoc = await getDoc(doc(db, 'users', user.uid))
      if (!userDoc.exists()) {
        await fbSignOut(auth).catch(() => {})
        const missingErr = 'Su cuenta no tiene un perfil operativo asignado en Expreso Punata. Contacte a la administración para habilitar su acceso.'
        setAuthError(missingErr)
        throw new Error(missingErr)
      }

      const profileData = parseUserProfile(userDoc.data(), user)

      if (!profileData) {
        await fbSignOut(auth).catch(() => {})
        const invalidProfileErr = 'Su perfil no tiene los datos mínimos de sucursal, rol o permisos. Contacte a la administración.'
        setAuthError(invalidProfileErr)
        throw new Error(invalidProfileErr)
      }

      if (profileData.isActive === false) {
        await fbSignOut(auth).catch(() => {})
        const inactiveErr = 'Su cuenta de usuario se encuentra inactiva. Comuníquese con la administración de Expreso Punata.'
        setAuthError(inactiveErr)
        throw new Error(inactiveErr)
      }

      setCurrentUser(user)
      setUserProfile(profileData)
      const assignedBranch = profileData.primaryBranchId || 'punata'
      _setCurrentBranchId(assignedBranch)

      if (isEmulatedEnvironment) {
        saveProfile(profileData)
      }

      return profileData
  }

  const signIn = async (email: string, pass: string): Promise<UserProfile> => {
    setIsLoggingIn(true)
    setAuthError(null)
    pendingTotp.current = null

    try {
      let user: FirebaseUser
      try {
        user = (await signInWithEmailAndPassword(auth, email.trim(), pass)).user
      } catch (error) {
        if (!isFirebaseMfaRequired(error)) throw error
        pendingTotp.current = TotpChallenge.fromFirebaseError(auth, error)
        throw new TotpChallengeRequired()
      }
      return await finishAuthenticatedSignIn(user)
    } catch (err: unknown) {
      if (auth.currentUser && !(err instanceof TotpChallengeRequired)) {
        const incidentId = await reportObservedError(err, { module: 'auth', operation: 'signInOrProfileRead' })
        if (incidentId && err instanceof Error) {
          try { Object.defineProperty(err, 'message', { configurable: true, value: `${err.message} (Incidencia: ${incidentId})` }) } catch {
            // Algunos errores de Firebase no permiten cambiar el mensaje.
          }
        }
      }
      setUserProfile(null)
      saveProfile(null)
      throw err
    } finally {
      setIsLoggingIn(false)
    }
  }

  const completeTotpSignIn = async (code: string): Promise<UserProfile> => {
    if (!pendingTotp.current) throw new Error('La verificación caducó. Vuelva a ingresar su correo y contraseña.')
    setIsLoggingIn(true)
    try {
      const credential = await pendingTotp.current.complete(code)
      pendingTotp.current = null
      return await finishAuthenticatedSignIn(credential.user)
    } finally {
      setIsLoggingIn(false)
    }
  }

  const cancelTotpSignIn = () => { pendingTotp.current = null }

  const signOut = async () => {
    pendingTotp.current = null
    await verifiedSignOut(
      () => fbSignOut(auth),
      () => {
        setAuthError(null)
        setUserProfile(null)
        _setCurrentBranchId('punata')
        saveProfile(null)
        localStorage.removeItem('expreso_punata_user_profile')
      },
      (message, error) => {
        console.error('[AuthContext] No se pudo cerrar sesión:', error)
        setAuthError(message)
        window.alert(message)
      },
    )
  }

  const resetPassword = async (emailToReset: string) => {
    if (!emailToReset || !emailToReset.includes('@')) {
      throw new Error('Debe ingresar un correo electrónico válido para solicitar el restablecimiento.')
    }
    await sendPasswordResetEmail(auth, emailToReset.trim())
  }

  // Cambio seguro y controlado de sucursal con validación estricta de RBAC
  const switchBranch = (branchId: string): boolean => {
    if (!userProfile || !userProfile.isActive) return false

    // Las secretarias tienen una sola agencia fija inmutable
    if (userProfile.role === 'secretaria') {
      console.warn('[RBAC Seguridad] Las secretarias no tienen autorización para alternar entre agencias.')
      return false
    }

    // Directiva / Admin General tiene acceso irrestricto a ambas sucursales
    if (isOperationalAdmin(userProfile)) {
      _setCurrentBranchId(branchId)
      return true
    }

    // Encargados y Tesorería: únicamente entre sus sucursales autorizadas
    const allowed = Array.isArray(userProfile.allowedBranchIds) && userProfile.allowedBranchIds.length > 0
      ? userProfile.allowedBranchIds
      : [userProfile.primaryBranchId]

    if (allowed.includes(branchId)) {
      _setCurrentBranchId(branchId)
      return true
    }

    console.warn(`[RBAC Seguridad] Acceso denegado a sucursal '${branchId}' para usuario '${userProfile.email}'.`)
    return false
  }

  // Wrapper seguro para compatibilidad
  const setCurrentBranchId = (branchId: string) => {
    switchBranch(branchId)
  }

  // Simulación de roles ÚNICAMENTE en emuladores locales en localhost
  const devSwitchRole = async (role: UserRole, branchId = 'punata') => {
    if (!isEmulatedEnvironment) {
      const securityErr = 'Simulación de roles rechazada: esta función está estrictamente deshabilitada en entornos Cloud y producción.'
      console.error(`[Seguridad] ${securityErr}`)
      setAuthError(securityErr)
      throw new Error(securityErr)
    }

    // Los accesos de simulación solo pueden cambiar el perfil de una sesión
    // autenticada en Firebase Emulator. Nunca crear un perfil local sintético
    // sin UID Auth: Firestore Rules deben recibir siempre request.auth.
    if (!currentUser) {
      const securityErr = 'Simulación rechazada: inicie sesión con un usuario autenticado del emulador.'
      setAuthError(securityErr)
      throw new Error(securityErr)
    }

    const devUid = currentUser.uid
    const updated: UserProfile = {
      uid: devUid,
      fullName:
        role === 'secretaria'
          ? branchId === 'punata'
            ? 'María Secretaria (Punata)'
            : 'Elena Secretaria (Cochabamba)'
          : `Usuario ${role.toUpperCase().replace('_', ' ')}`,
      ci: '7654321-CB',
      phone: '70011223',
      role,
      primaryBranchId: branchId,
      allowedBranchIds:
        role === 'directiva_admin' || role === 'tesoreria'
          ? ['punata', 'cochabamba']
          : role === 'secretaria'
            ? [branchId]
            : [branchId],
      assignedVehiclePlate: role === 'conductor' ? '2345-TGB' : undefined,
      assignedMobileNumber: role === 'conductor' ? 'M-14' : undefined,
      isActive: true,
      createdAt: new Date().toISOString(),
    }

    if (currentUser) {
      try {
        await setDoc(doc(db, 'users', currentUser.uid), updated)
      } catch (err) {
        console.warn('Advertencia al sincronizar usuario con Firestore local:', err)
      }
    }

    saveProfile(updated)
    _setCurrentBranchId(branchId)
  }

  const hasRole = (roles: UserRole[]) => {
    if (!userProfile || userProfile.isActive === false) return false
    return hasOperationalRole(userProfile, roles)
  }

  return (
    <AuthContext.Provider
      value={{
        currentUser,
        userProfile,
        authError,
        currentBranchId,
        setCurrentBranchId,
        switchBranch,
        isInitializing,
        isLoggingIn,
        isLoading: isInitializing, // Compatibilidad garantizada
        signIn,
        completeTotpSignIn,
        cancelTotpSignIn,
        signOut,
        resetPassword,
        devSwitchRole,
        hasRole,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}
