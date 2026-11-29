/** Only clear local access after Firebase confirms that the session ended. */
export const SIGN_OUT_FAILURE_MESSAGE = 'No se pudo cerrar la sesión. Inténtelo nuevamente.'

export async function verifiedSignOut(
  signOutFromFirebase: () => Promise<void>,
  clearLocalSession: () => void,
  reportFailure: (message: string, error: unknown) => void,
): Promise<boolean> {
  try {
    await signOutFromFirebase()
  } catch (error) {
    reportFailure(SIGN_OUT_FAILURE_MESSAGE, error)
    return false
  }

  clearLocalSession()
  return true
}
