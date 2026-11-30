import { createRoot } from 'react-dom/client'
import '../../../src/index.css'
import { AuthContext } from '../../../src/modules/auth/authContextValue.ts'
import type { AuthContextType } from '../../../src/modules/auth/AuthContext.tsx'
import { LoginView } from '../../../src/modules/auth/LoginView.tsx'
import { TotpChallengeRequired } from '../../../src/modules/auth/totpMfa.ts'

const context = {
  currentUser: null,
  userProfile: null,
  authError: null,
  currentBranchId: 'punata',
  isInitializing: false,
  isLoggingIn: false,
  isLoading: false,
  signIn: async (email: string) => {
    if (email.startsWith('ordinary')) {
      document.body.dataset.authState = 'ordinary-sign-in'
      return {} as Awaited<ReturnType<AuthContextType['signIn']>>
    }
    document.body.dataset.authState = 'totp-required'
    throw new TotpChallengeRequired()
  },
  completeTotpSignIn: async (code: string) => {
    if (code === '111111') throw Object.assign(new Error('Código incorrecto'), { code: 'auth/invalid-verification-code' })
    if (code === '222222') throw Object.assign(new Error('Código caducado'), { code: 'auth/code-expired' })
    if (code === '333333') throw Object.assign(new Error('Credencial inválida'), { code: 'auth/invalid-credential' })
    document.body.dataset.authState = 'totp-complete'
    return {} as Awaited<ReturnType<AuthContextType['signIn']>>
  },
  cancelTotpSignIn: () => { document.body.dataset.authState = 'totp-cancelled' },
  signOut: async () => {},
  resetPassword: async () => {},
  devSwitchRole: async () => {},
  hasRole: () => false,
  switchBranch: () => false,
  setCurrentBranchId: () => {},
} satisfies AuthContextType

createRoot(document.getElementById('root')!).render(<AuthContext.Provider value={context}><LoginView /></AuthContext.Provider>)
