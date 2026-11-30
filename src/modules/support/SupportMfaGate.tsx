import React, { useEffect, useRef, useState } from 'react'
import {
  EmailAuthProvider,
  getIdTokenResult,
  multiFactor,
  reauthenticateWithCredential,
  reload,
  sendEmailVerification,
  TotpMultiFactorGenerator,
  type TotpSecret,
  type User,
} from 'firebase/auth'
import QRCode from 'qrcode'
import { auth, isEmulatedEnvironment } from '../../firebase/config'
import { useAuth } from '../auth/authContextValue.ts'
import { isFirebaseMfaRequired, normalizeTotpCode, supportMfaError, TotpChallenge } from '../auth/totpMfa.ts'

type GateState = 'checking' | 'enroll' | 'login-again' | 'ready' | 'error'

async function hasVerifiedTotpSession(user: User, recent = false): Promise<boolean> {
  const token = await getIdTokenResult(user, true)
  const firebaseClaim = token.claims.firebase as { sign_in_second_factor?: string } | undefined
  const authTime = Number(token.claims.auth_time)
  return firebaseClaim?.sign_in_second_factor === TotpMultiFactorGenerator.FACTOR_ID &&
    (!recent || (Number.isFinite(authTime) && Date.now() / 1000 - authTime < 300))
}

const ProductionSupportMfaGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUser, signOut } = useAuth()
  const [state, setState] = useState<GateState>('checking')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [qrDataUrl, setQrDataUrl] = useState('')
  const [secretKey, setSecretKey] = useState('')
  const [showReauth, setShowReauth] = useState(false)
  const secretRef = useRef<TotpSecret | null>(null)

  const inspectSession = async (user: User) => {
    await reload(user)
    if (await hasVerifiedTotpSession(user)) setState('ready')
    else if (multiFactor(user).enrolledFactors.some(factor => factor.factorId === TotpMultiFactorGenerator.FACTOR_ID)) setState('login-again')
    else setState('enroll')
  }

  useEffect(() => {
    let active = true
    if (!currentUser) return
    const inspect = async () => {
      try {
        await reload(currentUser)
        const verified = await hasVerifiedTotpSession(currentUser)
        if (!active) return
        setState(verified ? 'ready' : multiFactor(currentUser).enrolledFactors.some(factor => factor.factorId === TotpMultiFactorGenerator.FACTOR_ID) ? 'login-again' : 'enroll')
      } catch (error) {
        if (!active) return
        setMessage(supportMfaError(error))
        setState('error')
      }
    }
    void inspect()
    return () => { active = false; secretRef.current = null }
  }, [currentUser])

  if (!currentUser) return null

  const beginEnrollment = async () => {
    if (!currentUser.email) { setMessage('La cuenta de Soporte necesita un correo electrónico.'); return }
    setBusy(true); setMessage('')
    try {
      await reload(currentUser)
      if (!currentUser.emailVerified) throw new Error('Verifique primero el correo electrónico de esta cuenta.')
      await reauthenticateWithCredential(currentUser, EmailAuthProvider.credential(currentUser.email, password))
      const session = await multiFactor(currentUser).getSession()
      const secret = await TotpMultiFactorGenerator.generateSecret(session)
      const uri = secret.generateQrCodeUrl(currentUser.email, 'Expreso Punata - Soporte PACHAX')
      secretRef.current = secret
      setQrDataUrl(await QRCode.toDataURL(uri, { width: 220, margin: 2 }))
      setSecretKey(secret.secretKey)
      setPassword('')
    } catch (error) {
      setMessage(supportMfaError(error))
      setPassword('')
    } finally { setBusy(false) }
  }

  const confirmEnrollment = async () => {
    if (!secretRef.current) { setMessage('Inicie de nuevo la configuración del autenticador.'); return }
    setBusy(true); setMessage('')
    try {
      const assertion = TotpMultiFactorGenerator.assertionForEnrollment(secretRef.current, normalizeTotpCode(code))
      await multiFactor(currentUser).enroll(assertion, 'Soporte PACHAX')
      secretRef.current = null
      setQrDataUrl(''); setSecretKey(''); setCode('')
      await signOut()
    } catch (error) {
      setMessage(supportMfaError(error))
      setCode('')
    } finally { setBusy(false) }
  }

  const reauthenticate = async () => {
    if (!currentUser.email) { setMessage('La cuenta no tiene correo para reautenticarse.'); return }
    setBusy(true); setMessage('')
    try {
      let challenged = false
      try {
        await reauthenticateWithCredential(currentUser, EmailAuthProvider.credential(currentUser.email, password))
      } catch (error) {
        if (!isFirebaseMfaRequired(error)) throw error
        challenged = true
        const challenge = TotpChallenge.fromFirebaseError(auth, error)
        const credential = await challenge.complete(code)
        if (!(await hasVerifiedTotpSession(credential.user, true))) throw new Error('Firebase no confirmó una sesión reciente con segundo factor. Inicie sesión nuevamente.', { cause: error })
      }
      if (!challenged) throw new Error('Firebase no solicitó el segundo factor. No se confirmó una sesión reciente segura.')
      setShowReauth(false)
      setMessage('Identidad verificada. Puede continuar con la operación sensible.')
    } catch (error) {
      setMessage(supportMfaError(error))
    } finally {
      setPassword(''); setCode(''); setBusy(false)
    }
  }

  if (state === 'ready') return <>
    <div className="border-b border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
        <span>Soporte protegido con segundo factor TOTP.</span>
        <button type="button" onClick={() => { setShowReauth(value => !value); setMessage('') }} className="rounded border border-emerald-700 px-3 py-2 font-semibold">Reautenticar para cambios sensibles</button>
      </div>
      {showReauth && <form className="mx-auto mt-3 grid max-w-6xl gap-2 sm:grid-cols-3" onSubmit={event => { event.preventDefault(); void reauthenticate() }}>
        <input type="password" autoComplete="current-password" required placeholder="Contraseña" aria-label="Contraseña para reautenticar" value={password} onChange={event => setPassword(event.target.value)} className="rounded border p-2" />
        <input type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required placeholder="Código de seis dígitos" aria-label="Código para reautenticar" value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} className="rounded border p-2" />
        <button type="submit" disabled={busy} className="rounded bg-emerald-800 px-3 py-2 font-semibold text-white disabled:opacity-50">Verificar de nuevo</button>
      </form>}
      {message && <p role="status" className="mx-auto mt-2 max-w-6xl">{message}</p>}
    </div>
    {children}
  </>

  return <main className="flex min-h-screen items-center justify-center bg-slate-900 p-4 text-slate-900">
    <section className="w-full max-w-md space-y-4 rounded-xl bg-white p-5 shadow-xl sm:p-6" aria-label="Seguridad de Soporte PACHAX">
      <h1 className="text-xl font-bold">Verificación de Soporte PACHAX</h1>
      {state === 'checking' && <p>Comprobando segundo factor...</p>}
      {state === 'error' && <button type="button" onClick={() => { setState('checking'); void inspectSession(currentUser).catch(error => { setMessage(supportMfaError(error)); setState('error') }) }} className="rounded bg-emerald-800 px-4 py-2 text-white">Reintentar comprobación</button>}
      {state === 'login-again' && <p>El autenticador está registrado. Cierre sesión y vuelva a ingresar con su contraseña y el código de la aplicación para habilitar Soporte.</p>}
      {state === 'enroll' && <>
        <p className="text-sm">Esta cuenta debe registrar un autenticador antes de usar el módulo. El código y la clave permanecen sólo en esta pantalla durante la configuración.</p>
        {!currentUser.emailVerified ? <>
          <p className="rounded bg-amber-50 p-3 text-sm">Primero verifique el correo de la cuenta.</p>
          <button type="button" disabled={busy} onClick={() => { setBusy(true); void sendEmailVerification(currentUser).then(() => setMessage('Se envió el enlace de verificación al correo de la cuenta.')).catch(error => setMessage(supportMfaError(error))).finally(() => setBusy(false)) }} className="rounded border px-4 py-2 text-sm">Enviar correo de verificación</button>
          <button type="button" disabled={busy} onClick={() => { setBusy(true); void inspectSession(currentUser).catch(error => setMessage(supportMfaError(error))).finally(() => setBusy(false)) }} className="ml-2 rounded border px-4 py-2 text-sm">Ya verifiqué mi correo</button>
        </> : !secretRef.current ? <form onSubmit={event => { event.preventDefault(); void beginEnrollment() }} className="space-y-3">
          <label className="block text-sm">Confirme su contraseña<input type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} className="mt-1 w-full rounded border p-2" /></label>
          <button type="submit" disabled={busy} className="w-full rounded bg-emerald-800 p-2 font-semibold text-white disabled:opacity-50">Preparar aplicación autenticadora</button>
        </form> : <div className="space-y-3">
          <p className="text-sm">Escanee este QR en su aplicación autenticadora. Si no puede escanearlo, introduzca la clave manualmente.</p>
          <img src={qrDataUrl} alt="QR para configurar el autenticador" className="mx-auto max-w-full" />
          <p className="break-all rounded bg-slate-100 p-2 text-center font-mono text-sm" aria-label="Clave manual del autenticador">{secretKey}</p>
          <form onSubmit={event => { event.preventDefault(); void confirmEnrollment() }} className="space-y-2">
            <label className="block text-sm">Código de la aplicación<input type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} className="mt-1 w-full rounded border p-2 text-center tracking-widest" /></label>
            <button type="submit" disabled={busy || code.length !== 6} className="w-full rounded bg-emerald-800 p-2 font-semibold text-white disabled:opacity-50">Confirmar segundo factor</button>
          </form>
          <button type="button" disabled={busy} onClick={() => { secretRef.current = null; setQrDataUrl(''); setSecretKey(''); setCode('') }} className="w-full rounded border p-2 text-sm">Cancelar configuración</button>
        </div>}
      </>}
      {message && <p role="status" className="rounded bg-amber-50 p-3 text-sm">{message}</p>}
      <button type="button" onClick={() => void signOut()} className="w-full rounded border p-2 text-sm font-semibold">Cerrar sesión</button>
    </section>
  </main>
}

export const SupportMfaGate: React.FC<{ children: React.ReactNode }> = ({ children }) =>
  isEmulatedEnvironment ? <>{children}</> : <ProductionSupportMfaGate>{children}</ProductionSupportMfaGate>
