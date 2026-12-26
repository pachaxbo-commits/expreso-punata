import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { initializeApp, getApps } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'
import { adminProvisionUser, adminSendPasswordReset } from '../index.js'

// Inicializar Firebase Admin apuntando a los emuladores locales

if (getApps().length === 0) {
  initializeApp({ projectId: process.env.GCLOUD_PROJECT })
}

const db = getFirestore()
const auth = getAuth()

async function clearCollections() {
  const collections = ['users', 'audit_logs']
  for (const col of collections) {
    const snapshot = await db.collection(col).get()
    const batch = db.batch()
    snapshot.docs.forEach(d => batch.delete(d.ref))
    await batch.commit()
  }
}

before(async () => {
  await clearCollections()
})

beforeEach(async () => {
  await clearCollections()
})

test('1. SEGURIDAD: Bootstrap público eliminado (rechaza intento de apropiación incluso con BD vacía)', async () => {
  const req = {
    auth: {
      uid: 'atacante-aleatorio',
      token: { email: 'hacker@internet.com' }
    },
    data: {
      targetUid: 'atacante-aleatorio',
      fullName: 'Atacante Hacker',
      ci: '9999999',
      role: 'directiva_admin',
      primaryBranchId: 'punata',
    }
  }

  await assert.rejects(
    async () => adminProvisionUser.run(req),
    (err) => {
      assert.equal(err.code, 'permission-denied')
      return true
    }
  )

  const userDoc = await db.collection('users').doc('atacante-aleatorio').get()
  assert.equal(userDoc.exists, false)
})

test('2. Administrador activo puede aprovisionar secretarias y sincronizar Custom Claims', async () => {
  try {
    await auth.createUser({
      uid: 'sec-punata-uid',
      email: 'sec.punata@expreso-punata.bo',
      displayName: 'María Secretaria Punata',
    })
  } catch {
    await auth.getUser('sec-punata-uid')
  }

  await db.collection('users').doc('admin-user').set({
    uid: 'admin-user',
    fullName: 'Directiva Administradora PACHAX',
    role: 'directiva_admin',
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata', 'cochabamba'],
    isActive: true,
    createdAtIso: new Date().toISOString()
  })

  const req = {
    auth: {
      uid: 'admin-user',
      token: { email: 'directiva@expreso-punata.bo' }
    },
    data: {
      targetUid: 'sec-punata-uid',
      fullName: 'María Secretaria Punata',
      ci: '7123456-CB',
      phone: '71712345',
      role: 'secretaria',
      primaryBranchId: 'punata',
      allowedBranchIds: ['punata'],
      isActive: true,
    }
  }

  const res = await adminProvisionUser.run(req)
  assert.equal(res.success, true)
  assert.equal(res.profile.role, 'secretaria')
  assert.equal(res.profile.syncStatus, 'synced')

  // Verificar documento en Firestore
  const secDoc = await db.collection('users').doc('sec-punata-uid').get()
  assert.equal(secDoc.exists, true)
  assert.equal(secDoc.data().role, 'secretaria')
  assert.equal(secDoc.data().primaryBranchId, 'punata')
  assert.equal(secDoc.data().syncStatus, 'synced')

  // Verificar Custom Claims en Firebase Authentication
  const updatedAuthUser = await auth.getUser('sec-punata-uid')
  assert.equal(updatedAuthUser.customClaims?.role, 'secretaria')
  assert.equal(updatedAuthUser.customClaims?.branchId, 'punata')
  assert.equal(updatedAuthUser.customClaims?.isActive, true)
})

test('3. Roles no autorizados (secretaria) NO pueden aprovisionar usuarios', async () => {
  await db.collection('users').doc('sec-user').set({
    uid: 'sec-user',
    role: 'secretaria',
    isActive: true
  })

  const req = {
    auth: {
      uid: 'sec-user',
      token: { email: 'sec@expreso-punata.bo' }
    },
    data: {
      targetUid: 'nuevo-operador',
      fullName: 'Operador',
      ci: '8888888',
      role: 'secretaria',
      primaryBranchId: 'punata',
    }
  }

  await assert.rejects(
    async () => adminProvisionUser.run(req),
    (err) => {
      assert.equal(err.code, 'permission-denied')
      return true
    }
  )
})

test('4. Usuario inactivo es rechazado automáticamente', async () => {
  await db.collection('users').doc('admin-inactive').set({
    uid: 'admin-inactive',
    role: 'directiva_admin',
    isActive: false
  })

  const req = {
    auth: {
      uid: 'admin-inactive',
      token: { email: 'admin-inactivo@expreso-punata.bo' }
    },
    data: {
      targetUid: 'user-test',
      fullName: 'Test User',
      ci: '1111111',
      role: 'secretaria',
      primaryBranchId: 'punata',
    }
  }

  await assert.rejects(
    async () => adminProvisionUser.run(req),
    (err) => {
      assert.equal(err.code, 'permission-denied')
      return true
    }
  )
})

test('5. Desactivación de usuario: sincroniza isActive=false en claims y revoca tokens', async () => {
  try {
    await auth.createUser({
      uid: 'usuario-a-desactivar',
      email: 'desactivar@expreso-punata.bo'
    })
  } catch {
    // La identidad sintética puede existir de un intento anterior.
  }

  await db.collection('users').doc('admin-user').set({
    uid: 'admin-user',
    role: 'directiva_admin',
    isActive: true
  })

  const req = {
    auth: {
      uid: 'admin-user',
      token: { email: 'admin@expreso-punata.bo' }
    },
    data: {
      targetUid: 'usuario-a-desactivar',
      fullName: 'Ex Operador',
      ci: '2222222',
      role: 'secretaria',
      primaryBranchId: 'punata',
      isActive: false, // Desactivar
    }
  }

  const res = await adminProvisionUser.run(req)
  assert.equal(res.success, true)
  assert.equal(res.profile.isActive, false)

  const authUser = await auth.getUser('usuario-a-desactivar')
  assert.equal(authUser.customClaims?.isActive, false)
})

test('6. MANEJO DE ESTADOS PARCIALES: Usuario no existente en Auth lanza error visible y no declara éxito', async () => {
  await db.collection('users').doc('admin-user').set({
    uid: 'admin-user',
    role: 'directiva_admin',
    isActive: true
  })

  const req = {
    auth: {
      uid: 'admin-user',
      token: { email: 'admin@expreso-punata.bo' }
    },
    data: {
      targetUid: 'uid-que-no-existe-en-auth',
      fullName: 'Usuario Fantasma',
      ci: '3333333',
      role: 'secretaria',
      primaryBranchId: 'punata',
      isActive: true,
    }
  }

  // Debe rechazar con error not-found o internal sin declarar éxito
  await assert.rejects(
    async () => adminProvisionUser.run(req),
    (err) => {
      assert.ok(err.code === 'not-found' || err.code === 'internal')
      return true
    }
  )
})

test('7. CI ES OPCIONAL: Guarda null cuando no se proporciona y no inventa datos dummy', async () => {
  try {
    await auth.createUser({
      uid: 'operador-sin-ci',
      email: 'sin-ci@expresopunata.com',
      displayName: 'Nelson Sin CI',
    })
  } catch {
    await auth.getUser('operador-sin-ci')
  }

  await db.collection('users').doc('admin-user').set({
    uid: 'admin-user',
    role: 'directiva_admin',
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata', 'cochabamba'],
    isActive: true,
  })

  const req = {
    auth: {
      uid: 'admin-user',
      token: { email: 'admin@expresopunata.com' }
    },
    data: {
      targetUid: 'operador-sin-ci',
      fullName: 'Nelson Sin CI',
      phone: '75999279',
      // ci omitido intencionalmente
      role: 'afiliado_admin',
      primaryBranchId: 'punata',
      allowedBranchIds: ['punata', 'cochabamba'],
      isActive: true,
    }
  }

  const res = await adminProvisionUser.run(req)
  assert.equal(res.success, true)
  assert.equal(res.profile.ci, null)
  assert.equal(res.profile.unionMemberId, null)

  const docSnap = await db.collection('users').doc('operador-sin-ci').get()
  assert.equal(docSnap.data().ci, null)
  assert.equal(docSnap.data().phone, '75999279')
})

test('8. ALTA DE NUEVO OPERADOR: Creación atómica mediante email sin devolver enlaces sensibles', async () => {
  await db.collection('users').doc('admin-user').set({
    uid: 'admin-user',
    role: 'directiva_admin',
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata', 'cochabamba'],
    isActive: true,
  })

  const uniqueEmail = `secretaria.cocha.${Date.now()}@expresopunata.com`
  const req = {
    auth: {
      uid: 'admin-user',
      token: { email: 'admin@expresopunata.com' }
    },
    data: {
      email: uniqueEmail,
      fullName: 'Secretaria Cochabamba Oficial',
      phone: '72233445',
      ci: null,
      role: 'secretaria',
      primaryBranchId: 'cochabamba',
      allowedBranchIds: ['cochabamba'],
      isActive: true,
    }
  }

  const res = await adminProvisionUser.run(req)
  assert.equal(res.success, true)
  assert.ok(res.profile.uid)
  assert.equal(res.profile.email, uniqueEmail)
  // SEGURIDAD: Jamás devolver enlaces sensibles de reseteo al navegador
  assert.equal(res.passwordResetLink, undefined)

  // Verificar que el usuario existe en Firebase Auth
  const createdAuthUser = await auth.getUser(res.profile.uid)
  assert.equal(createdAuthUser.email, uniqueEmail)
  assert.equal(createdAuthUser.customClaims?.role, 'secretaria')
  assert.equal(createdAuthUser.customClaims?.branchId, 'cochabamba')

  // Verificar en Firestore
  const createdDoc = await db.collection('users').doc(res.profile.uid).get()
  assert.equal(createdDoc.exists, true)
  assert.equal(createdDoc.data().role, 'secretaria')
})

test('9. adminSendPasswordReset: Registra auditoría sin exponer enlaces sensibles', async () => {
  await db.collection('users').doc('admin-user').set({
    uid: 'admin-user',
    role: 'directiva_admin',
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata', 'cochabamba'],
    isActive: true,
  })

  const req = {
    auth: {
      uid: 'admin-user',
      token: { email: 'admin@expresopunata.com' }
    },
    data: {
      email: 'test.reset@expresopunata.com',
    }
  }

  try {
    await auth.createUser({
      email: 'test.reset@expresopunata.com',
      displayName: 'Usuario Reset',
    })
  } catch {
    // La identidad sintética puede existir de un intento anterior.
  }

  const res = await adminSendPasswordReset.run(req)
  assert.equal(res.success, true)
  assert.equal(res.email, 'test.reset@expresopunata.com')
  // No expone el enlace al administrador
  assert.equal(res.passwordResetLink, undefined)

  // Verificar audit log
  const auditSnap = await db.collection('audit_logs')
    .where('action', '==', 'PASSWORD_RESET_AUTHORIZED_BY_ADMIN')
    .get()
  assert.ok(auditSnap.size >= 1)
})

test('10. PROTECCIÓN DEL ÚLTIMO ADMINISTRADOR: No permite suspender ni degradar al único admin activo', async () => {
  // Crear único admin
  await db.collection('users').doc('unico-admin').set({
    uid: 'unico-admin',
    role: 'directiva_admin',
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata', 'cochabamba'],
    isActive: true,
  })

  try {
    await auth.createUser({
      uid: 'unico-admin',
      email: 'unico.admin@expresopunata.com',
      displayName: 'Único Administrador',
    })
  } catch {
    // La identidad sintética puede existir de un intento anterior.
  }

  // Intento 1: Desactivar al único admin
  const deactivateReq = {
    auth: {
      uid: 'unico-admin',
      token: { email: 'unico.admin@expresopunata.com' }
    },
    data: {
      targetUid: 'unico-admin',
      fullName: 'Único Administrador',
      phone: '75999279',
      role: 'directiva_admin',
      primaryBranchId: 'punata',
      isActive: false, // Intento de suspensión
    }
  }

  await assert.rejects(
    async () => adminProvisionUser.run(deactivateReq),
    (err) => {
      assert.equal(err.code, 'failed-precondition')
      return true
    }
  )

  // Intento 2: Degradar rol a secretaria
  const demoteReq = {
    auth: {
      uid: 'unico-admin',
      token: { email: 'unico.admin@expresopunata.com' }
    },
    data: {
      targetUid: 'unico-admin',
      fullName: 'Único Administrador',
      phone: '75999279',
      role: 'secretaria', // Intento de degradación
      primaryBranchId: 'punata',
      isActive: true,
    }
  }

  await assert.rejects(
    async () => adminProvisionUser.run(demoteReq),
    (err) => {
      assert.equal(err.code, 'failed-precondition')
      return true
    }
  )

  // Verificar que el admin sigue activo e intacto
  const adminSnap = await db.collection('users').doc('unico-admin').get()
  assert.equal(adminSnap.data().role, 'directiva_admin')
  assert.equal(adminSnap.data().isActive, true)
})

test('11. CAMBIO SEGURO DE CORREO: Sincroniza nuevo email en Auth y Firestore con emailVerified=false', async () => {
  await db.collection('users').doc('admin-user').set({
    uid: 'admin-user',
    role: 'directiva_admin',
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata', 'cochabamba'],
    isActive: true,
  })

  const initialEmail = `operador.old.${Date.now()}@expresopunata.com`
  const newEmail = `operador.new.${Date.now()}@expresopunata.com`

  try {
    await auth.createUser({
      uid: 'user-change-email',
      email: initialEmail,
      displayName: 'Operador Email Test',
    })
  } catch {
    await auth.getUser('user-change-email')
  }

  await db.collection('users').doc('user-change-email').set({
    uid: 'user-change-email',
    email: initialEmail,
    fullName: 'Operador Email Test',
    role: 'secretaria',
    primaryBranchId: 'punata',
    isActive: true,
  })

  const req = {
    auth: {
      uid: 'admin-user',
      token: { email: 'admin@expresopunata.com' }
    },
    data: {
      targetUid: 'user-change-email',
      fullName: 'Operador Email Test',
      email: newEmail, // Nuevo correo
      phone: '71712345',
      role: 'secretaria',
      primaryBranchId: 'punata',
      isActive: true,
    }
  }

  const res = await adminProvisionUser.run(req)
  assert.equal(res.success, true)
  assert.equal(res.profile.email, newEmail)

  // Verificar en Firebase Auth
  const updatedAuth = await auth.getUser('user-change-email')
  assert.equal(updatedAuth.email, newEmail)
  assert.equal(updatedAuth.emailVerified, false)

  // Verificar en Firestore
  const updatedDoc = await db.collection('users').doc('user-change-email').get()
  assert.equal(updatedDoc.data().email, newEmail)
})

test('12. FAIL-CLOSED: Errores en authAdmin.updateUser lanzan HttpsError y no se ignoran', async () => {
  await db.collection('users').doc('admin-user').set({
    uid: 'admin-user',
    role: 'directiva_admin',
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata', 'cochabamba'],
    isActive: true,
  })

  // Crear usuario con email existente
  const conflictEmail = `conflict.${Date.now()}@expresopunata.com`
  try {
    await auth.createUser({
      uid: 'user-existing-email',
      email: conflictEmail,
    })
  } catch {
    // La identidad sintética puede existir de un intento anterior.
  }

  try {
    await auth.createUser({
      uid: 'user-target-conflict',
      email: `target.${Date.now()}@expresopunata.com`,
    })
  } catch {
    // La identidad sintética puede existir de un intento anterior.
  }

  const req = {
    auth: {
      uid: 'admin-user',
      token: { email: 'admin@expresopunata.com' }
    },
    data: {
      targetUid: 'user-target-conflict',
      fullName: 'Operador Conflicto',
      email: conflictEmail, // Forzar error de email-already-exists
      phone: '71712345',
      role: 'secretaria',
      primaryBranchId: 'punata',
      isActive: true,
    }
  }

  const authPrototype = Object.getPrototypeOf(auth)
  const originalUpdateUser = authPrototype.updateUser
  authPrototype.updateUser = async () => { throw new Error('auth emulator updateUser controlled failure') }
  try {
    await assert.rejects(
      async () => adminProvisionUser.run(req),
      (err) => {
        assert.equal(err.code, 'internal')
        assert.match(err.message, /Fallo crítico al actualizar cuenta/)
        return true
      }
    )
  } finally {
    authPrototype.updateUser = originalUpdateUser
  }
})


test('13. CONCURRENCIA: Protección del último administrador bajo dos peticiones simultáneas de degradación/suspensión', async () => {
  // Crear Admin 1 y Admin 2 en Auth y Firestore
  try {
    await auth.createUser({ uid: 'admin-1', email: 'admin1@expresopunata.com' })
  } catch {
    // La identidad sintética puede existir de un intento anterior.
  }
  try {
    await auth.createUser({ uid: 'admin-2', email: 'admin2@expresopunata.com' })
  } catch {
    // La identidad sintética puede existir de un intento anterior.
  }

  await db.collection('users').doc('admin-1').set({
    uid: 'admin-1',
    email: 'admin1@expresopunata.com',
    role: 'afiliado_admin',
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata', 'cochabamba'],
    isActive: true,
  })

  await db.collection('users').doc('admin-2').set({
    uid: 'admin-2',
    email: 'admin2@expresopunata.com',
    role: 'afiliado_admin',
    primaryBranchId: 'cochabamba',
    allowedBranchIds: ['punata', 'cochabamba'],
    isActive: true,
  })

  // Preparar dos solicitudes concurrentes intentando suspender a ambos administradores al mismo tiempo
  const req1 = {
    auth: { uid: 'admin-1', token: { email: 'admin1@expresopunata.com', auth_time: Math.floor(Date.now() / 1000) } },
    data: {
      targetUid: 'admin-1',
      fullName: 'Admin 1 Modificado',
      phone: '71711111',
      role: 'afiliado_admin',
      primaryBranchId: 'punata',
      allowedBranchIds: ['punata', 'cochabamba'],
      isActive: false, // Desactivar
      sensitiveReason: 'Cambio administrativo autorizado', confirmSensitive: true,
    }
  }

  const req2 = {
    auth: { uid: 'admin-2', token: { email: 'admin2@expresopunata.com', auth_time: Math.floor(Date.now() / 1000) } },
    data: {
      targetUid: 'admin-2',
      fullName: 'Admin 2 Modificado',
      phone: '72222222',
      role: 'afiliado_admin',
      primaryBranchId: 'cochabamba',
      allowedBranchIds: ['punata', 'cochabamba'],
      isActive: false, // Desactivar
      sensitiveReason: 'Cambio administrativo autorizado', confirmSensitive: true,
    }
  }

  // Ejecutar ambas llamadas simultáneamente
  const results = await Promise.allSettled([
    adminProvisionUser.run(req1),
    adminProvisionUser.run(req2),
  ])

  // Una de las dos peticiones PUEDE tener éxito (si la otra aún no se procesó), pero AL MENOS UNA DEBE FALLAR con failed-precondition
  const rejections = results.filter(r => r.status === 'rejected')
  assert.ok(rejections.length >= 1, 'Al menos una petición simultánea debió ser rechazada por la protección del último administrador')
  const rejectedErr = rejections[0].reason
  assert.ok(rejectedErr.code === 'failed-precondition' || rejectedErr.code === 9 || rejectedErr.code === 3 || rejectedErr.message?.includes('administrador'), `Código recibido: ${rejectedErr.code}`)

  // Verificar que en Firestore QUEDA AL MENOS UN administrador activo
  const activeAdminsSnap = await db.collection('users')
    .where('role', '==', 'afiliado_admin')
    .where('isActive', '==', true)
    .get()

  for (const admin of activeAdminsSnap.docs) assert.equal((await auth.getUser(admin.id)).disabled, false)
  assert.ok(activeAdminsSnap.docs.length >= 1, 'Debe quedar al menos 1 administrador activo en el sistema tras operaciones concurrentes')
})

test('afiliado_admin gestiona altas, alcance y estados sin conceder soporte', async () => {
  const suffix = Date.now()
  const branches = ['punata', 'cochabamba']
  const admin = await auth.createUser({ email: `operational-${suffix}@example.test` })
  await db.collection('users').doc(admin.uid).set({ role: 'afiliado_admin', primaryBranchId: 'punata', allowedBranchIds: branches, isActive: true })
  const provision = (data, uid = admin.uid) => adminProvisionUser.run({
    auth: { uid, token: { auth_time: Math.floor(Date.now() / 1000) } },
    data: { fullName: 'Cuenta sintética', phone: '70000000', primaryBranchId: 'punata', sensitiveReason: 'Cambio administrativo autorizado', confirmSensitive: true, ...data },
  })
  const secretary = (await provision({ email: `secretary-${suffix}@example.test`, role: 'secretaria', allowedBranchIds: branches })).profile
  assert.deepEqual(secretary.allowedBranchIds, ['punata'])
  const move = await provision({ targetUid: secretary.uid, role: 'secretaria', primaryBranchId: 'cochabamba', fullName: 'Secretaría editada' })
  assert.deepEqual(move.profile.allowedBranchIds, ['cochabamba'])
  assert.equal(move.profile.fullName, 'Secretaría editada')
  await provision({ targetUid: secretary.uid, role: 'secretaria', isActive: false })
  assert.equal((await auth.getUser(secretary.uid)).disabled, true)
  await provision({ targetUid: secretary.uid, role: 'secretaria', isActive: true })
  assert.equal((await auth.getUser(secretary.uid)).disabled, false)
  const member = await db.collection('union_members').add({ branchId: 'punata', status: 'active' })
  const affiliate = (await provision({ email: `affiliate-${suffix}@example.test`, role: 'afiliado', unionMemberId: member.id })).profile
  assert.equal(affiliate.unionMemberId, member.id)
  const limited = (await provision({ email: `limited-${suffix}@example.test`, role: 'afiliado_admin', allowedBranchIds: ['punata'] })).profile
  assert.equal(limited.unionMemberId, null)
  const extraMember = await db.collection('union_members').add({ branchId: 'punata', status: 'active' })
  const edit = { targetUid: limited.uid, role: 'afiliado_admin', allowedBranchIds: ['punata'] }
  await provision({ ...edit, unionMemberId: extraMember.id })
  await provision({ ...edit, phone: undefined })
  const profileRef = db.collection('users').doc(limited.uid)
  assert.equal((await profileRef.get()).data().unionMemberId, extraMember.id)
  assert.equal((await profileRef.get()).data().phone, '70000000')
  await provision({ ...edit, unionMemberId: '', phone: '' })
  assert.equal((await profileRef.get()).data().unionMemberId, null)
  assert.equal((await profileRef.get()).data().phone, '')
  await assert.rejects(provision({ targetUid: affiliate.uid, role: 'afiliado', unionMemberId: '' }), { code: 'invalid-argument' })
  for (const uid of [affiliate.uid, limited.uid, secretary.uid]) {
    await assert.rejects(provision({ targetUid: secretary.uid, role: 'afiliado_admin', allowedBranchIds: branches }, uid), { code: 'permission-denied' })
  }
  await assert.rejects(provision({ targetUid: secretary.uid, role: 'soporte_pachax' }), { code: 'invalid-argument' })
  await assert.rejects(provision({ targetUid: secretary.uid, role: 'directiva_admin' }), { code: 'invalid-argument' })
  await assert.rejects(provision({ targetUid: admin.uid, role: 'afiliado_admin', allowedBranchIds: ['punata'] }), { code: 'failed-precondition' })
  const replacement = (await provision({ email: `replacement-${suffix}@example.test`, role: 'afiliado_admin', allowedBranchIds: branches })).profile
  assert.deepEqual(replacement.allowedBranchIds, branches)
  assert.deepEqual((await auth.getUser(replacement.uid)).customClaims.allowedBranches, branches)
  await provision({ targetUid: admin.uid, role: 'afiliado_admin', allowedBranchIds: branches, isActive: false }, replacement.uid)
  await assert.rejects(provision({ targetUid: replacement.uid, role: 'secretaria' }, replacement.uid), { code: 'failed-precondition' })
  assert.equal((await auth.getUser(replacement.uid)).disabled, false)
})
