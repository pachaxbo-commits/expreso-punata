import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { initializeApp, getApps } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import {
  adminProvisionUser,
  manageOperationalDriver,
  listActiveDrivers,
  createShipment,
  receiveShipmentAtDestination,
  deliverShipment,
  openCashShift,
  assignShipmentStorage,
  manageShelf,
  getSystemReport,
  getDailyOperationsReport,
  saveDocumentPrintTemplate,
  getDocumentPrintTemplate,
  manageUnionMember,
  getUnionMembersRoster,
  createPassengerTicket,
  verifyPassengerTicketPayment,
  validatePassengerTicket,
  deliverPassengerTicketToDriver,
} from '../index.js'

if (getApps().length === 0) {
  initializeApp({ projectId: process.env.GCLOUD_PROJECT })
}

const db = getFirestore()
const VALID_SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

async function clearCollections() {
  const recursive = ['shipments', 'manifests', 'branches', 'ticket_templates']
  for (const col of recursive) {
    const snap = await db.collection(col).get()
    for (const d of snap.docs) await db.recursiveDelete(d.ref)
  }
  const flat = [
    'users',
    'vehicles',
    'driver_directory',
    'system_locks',
    'counters',
    'idempotency_keys',
    'cash_shifts',
    'cash_shift_active_locks',
    'cashbox_active_locks',
    'cashbox_sessions',
    'cash_shift_handovers',
    'financial_movements',
    'shipment_notifications',
    'union_members',
    'passenger_ticket_operations',
    'passenger_ticket_counters',
    'passenger_ticket_validations',
    'audit_logs',
  ]
  for (const col of flat) {
    const snap = await db.collection(col).get()
    const batch = db.batch()
    snap.docs.forEach((d) => batch.delete(d.ref))
    await batch.commit()
  }
}

async function seedUser(uid, role, primaryBranchId, allowedBranchIds = [primaryBranchId], isActive = true) {
  await db.collection('users').doc(uid).set({
    uid,
    fullName: `Usuario ${uid}`,
    email: `${uid}@expreso.local`,
    phone: '70000000',
    role,
    primaryBranchId,
    allowedBranchIds,
    isActive,
  })
}

const req = (uid, data, extraAuth = {}) => ({
  auth: { uid, token: { auth_time: Math.floor(Date.now() / 1000), ...extraAuth } },
  data,
})

before(async () => {
  await clearCollections()
})

beforeEach(async () => {
  await clearCollections()
})

test('consultar conductores conserva las correcciones y la baja operativa de una cuenta activa', async () => {
  await seedUser('admin-dir', 'directiva_admin', 'punata', ['punata', 'cochabamba'])
  await seedUser('driver-dir', 'conductor', 'punata')
  const list = async () => (await listActiveDrivers.run(req('admin-dir', {}))).drivers
  const change = data => manageOperationalDriver.run(req('admin-dir', { driverId: 'driver-dir', ...data }))
  await list()
  await change({ action: 'update', driverData: { fullName: 'Chofer Corregido', phone: '', notes: 'Turno tarde' } })
  const [driver] = await list()
  assert.equal(driver.phone, '')
  assert.equal(driver.fullName, 'Chofer Corregido')
  assert.equal(driver.notes, 'Turno tarde')
  await change({ action: 'set_status', isActive: false })
  assert.deepEqual(await list(), [])
  assert.deepEqual(await list(), [])
  assert.equal((await db.collection('users').doc('driver-dir').get()).data().isActive, true)
  await change({ action: 'set_status', isActive: true })
  assert.equal((await list())[0].fullName, 'Chofer Corregido')
})

test('acuerdos 20 dic: conductores sin Auth, sin duplicados concurrentes, afiliado chofer separado y ciclo completo Punata <-> Cochabamba', async () => {
  await seedUser('sec-pun-1', 'secretaria', 'punata')
  await seedUser('sec-pun-2', 'secretaria', 'punata')
  await seedUser('sec-cbb-1', 'secretaria', 'cochabamba')
  await seedUser('admin-1', 'directiva_admin', 'punata', ['punata', 'cochabamba'])

  // Afiliado con categoría 'conductor' NO debe convertirse automáticamente en conductor operativo
  await db.collection('union_members').doc('member-chofer-1').set({
    id: 'member-chofer-1',
    memberNumber: 'SOC-900',
    fullName: 'Afiliado Chofer Solo Padrón',
    category: 'conductor',
    status: 'active',
    branchId: 'punata',
  })

  const initialDrivers = await listActiveDrivers.run(req('sec-pun-1', {}))
  assert.equal(initialDrivers.drivers.length, 0, 'Un afiliado chofer no debe aparecer automáticamente como conductor operativo')

  // Registrar 2 conductores y móviles sin Auth
  const drv1 = await manageOperationalDriver.run(req('sec-pun-1', {
    action: 'create',
    driverData: { fullName: 'Juan Mamani', mobileNumber: '12', plate: '4055-EPN', phone: '71700001', branchId: 'both' },
  }))
  const shared = await manageOperationalDriver.run(req('admin-1', {
    action: 'create', driverData: {fullName:'Relevo de prueba', mobileNumber:'12', plate:'4055-EPN', phone:'',branchId:'both',existingVehicleId:drv1.vehicleId}
  }))
  assert.equal(shared.vehicleId,drv1.vehicleId)
  assert.notEqual(shared.driverId,drv1.driverId)
  const car = (await db.collection('vehicles').doc(drv1.vehicleId).get()).data()
  assert.equal(car.assignedDriverId,drv1.driverId)
  assert.ok(car.sharedDriverIds.includes(shared.driverId))
  const drv2 = await manageOperationalDriver.run(req('sec-cbb-1', {
    action: 'create',
    driverData: { fullName: 'Carlos Quispe', mobileNumber: '18', plate: '5120-EPN', phone: '', branchId: 'both' },
  }))
  assert.equal(drv1.success, true)
  assert.equal(drv2.success, true)
  assert.equal(drv1.driver.hasAuthAccount, false)
  assert.equal(drv1.driver.recordType, 'administrative')

  const linked = await manageUnionMember.run(req('admin-1', {
    action: 'setDriverLink', memberId: 'member-chofer-1', driverUid: drv1.driverId,
  }))
  assert.equal(linked.relation.primaryDriverUid, drv1.driverId)

  // Rechazar duplicados concurrentes de placa y móvil
  const dupResults = await Promise.allSettled([
    manageOperationalDriver.run(req('sec-pun-1', {
      action: 'create',
      driverData: { fullName: 'Dup Uno', mobileNumber: '99', plate: '4055-EPN', branchId: 'both' },
    })),
    manageOperationalDriver.run(req('sec-pun-2', {
      action: 'create',
      driverData: { fullName: 'Dup Dos', mobileNumber: '12', plate: '9999-XYZ', branchId: 'both' },
    })),
  ])
  assert.equal(dupResults[0].status, 'rejected')
  assert.equal(dupResults[1].status, 'rejected')

  // Desactivar y verificar que se preserva el documento (sin borrar historial)
  const drvTemp = await manageOperationalDriver.run(req('admin-1', {
    action: 'create',
    driverData: { fullName: 'Temporal Baja', mobileNumber: '77', plate: '7777-TMP', branchId: 'both' },
  }))
  await manageOperationalDriver.run(req('admin-1', {
    action: 'set_status',
    driverId: drvTemp.driverId,
    isActive: false,
    syncVehicleStatus: true,
  }))
  const archivedSnap = await db.collection('driver_directory').doc(drvTemp.driverId).get()
  assert.equal(archivedSnap.exists, true)
  assert.equal(archivedSnap.data().isActive, false)

  // Intentar emitir guía con caja cerrada -> debe fallar
  await assert.rejects(
    () => createShipment.run(req('sec-pun-1', {
      originBranchId: 'punata',
      destinationBranchId: 'cochabamba',
      deliveryType: 'agency',
      sender: { name: 'Ana Gómez', docType: 'CI', docNumber: '4567890', phone: '71112233' },
      recipient: { name: 'Luis Pérez', docType: 'CI', docNumber: '7894561', phone: '' },
      items: [{ description: 'Caja', quantity: 2, weightKg: 3 }],
      agreedAmountCents: 3000,
      paymentTiming: 'origin_paid',
      paymentMethod: 'cash',
      vehicleId: drv1.vehicleId,
      driverId: drv1.driverId,
      prohibitedGoodsNoticeAccepted: true,
      idempotencyKey: 'idem_closed_shift_1',
    })),
    /turno de caja abierto/i,
  )

  // Abrir cajas separadas para Punata y Cochabamba
  await openCashShift.run(req('sec-pun-1', { branchId: 'punata', initialCashCents: 10000 }))
  await openCashShift.run(req('sec-cbb-1', { branchId: 'cochabamba', initialCashCents: 5000 }))

  // Rechazar modalidad direct_driver en nuevas encomiendas
  await assert.rejects(
    () => createShipment.run(req('sec-pun-1', {
      originBranchId: 'punata',
      destinationBranchId: 'cochabamba',
      deliveryType: 'direct_driver',
      sender: { name: 'Ana Gómez', docType: 'CI', docNumber: '4567890', phone: '71112233' },
      recipient: { name: 'Luis Pérez', docType: 'CI', docNumber: '7894561', phone: '' },
      items: [{ description: 'Caja', quantity: 1, weightKg: 1 }],
      agreedAmountCents: 2000,
      paymentTiming: 'origin_paid',
      paymentMethod: 'cash',
      vehicleId: drv1.vehicleId,
      driverId: drv1.driverId,
      prohibitedGoodsNoticeAccepted: true,
      idempotencyKey: 'idem_direct_driver_1',
    })),
    /Entrega por conductor/i,
  )

  // Rechazar CI faltante
  await assert.rejects(
    () => createShipment.run(req('sec-pun-1', {
      originBranchId: 'punata',
      destinationBranchId: 'cochabamba',
      deliveryType: 'agency',
      sender: { name: 'Ana Gómez', docType: 'CI', docNumber: '', phone: '71112233' },
      recipient: { name: 'Luis Pérez', docType: 'CI', docNumber: '7894561', phone: '' },
      items: [{ description: 'Caja', quantity: 1, weightKg: 1 }],
      agreedAmountCents: 2000,
      paymentTiming: 'origin_paid',
      paymentMethod: 'cash',
      vehicleId: drv1.vehicleId,
      driverId: drv1.driverId,
      prohibitedGoodsNoticeAccepted: true,
      idempotencyKey: 'idem_missing_ci_1',
    })),
    /documento de identidad/i,
  )

  // Rechazar ambos teléfonos vacíos SIN confirmación expresa
  await assert.rejects(
    () => createShipment.run(req('sec-pun-1', {
      originBranchId: 'punata',
      destinationBranchId: 'cochabamba',
      deliveryType: 'agency',
      sender: { name: 'Ana Gómez', docType: 'CI', docNumber: '4567890', phone: '' },
      recipient: { name: 'Luis Pérez', docType: 'CI', docNumber: '7894561', phone: '' },
      noPhoneContactConfirmed: false,
      items: [{ description: 'Sobre', quantity: 1, weightKg: 0.5 }],
      agreedAmountCents: 1500,
      paymentTiming: 'origin_paid',
      paymentMethod: 'cash',
      vehicleId: drv1.vehicleId,
      driverId: drv1.driverId,
      prohibitedGoodsNoticeAccepted: true,
      idempotencyKey: 'idem_no_phone_reject',
    })),
    /sin contacto telefónico/i,
  )

  // Guía 1: Punata -> Cochabamba, origin_paid, solo teléfono de remitente
  const shipmentInput = {
    originBranchId: 'punata',
    destinationBranchId: 'cochabamba',
    deliveryType: 'agency',
    sender: { name: 'Ana Gómez', docType: 'CI', docNumber: '4567890', phone: '71112233' },
    recipient: { name: 'Luis Pérez', docType: 'CI', docNumber: '7894561', phone: '' },
    items: [{ description: 'Repuestos', quantity: 2, weightKg: 3 }],
    agreedAmountCents: 3000,
    paymentTiming: 'origin_paid',
    paymentMethod: 'cash',
    vehicleId: drv1.vehicleId,
    driverId: drv1.driverId,
    prohibitedGoodsNoticeAccepted: true,
    idempotencyKey: 'idem_g1_pun_cbb',
  }
  const directory = db.collection('driver_directory').doc(drv1.driverId)
  await directory.update({ branchId: 'cochabamba' })
  await assert.rejects(createShipment.run(req('sec-pun-1', shipmentInput)), /agencia de origen/i)
  await directory.update({ branchId: 'both' })
  const g1 = await createShipment.run(req('sec-pun-1', shipmentInput))
  assert.equal(g1.shipment.status, 'received')
  assert.equal(g1.shipment.assignedVehicle.driverId, drv1.driverId)
  assert.equal(g1.shipment.assignedVehicle.driverUid, null)

  // Guía 2: Cochabamba -> Punata, destination_cod, home delivery, SIN teléfonos + confirmación expresa
  const g2 = await createShipment.run(req('sec-cbb-1', {
    originBranchId: 'cochabamba',
    destinationBranchId: 'punata',
    deliveryType: 'home',
    deliveryAddress: 'Calle Bolívar #123, Punata',
    sender: { name: 'Marta Rojas', docType: 'CI', docNumber: '3344556', phone: '' },
    recipient: { name: 'Pedro Vega', docType: 'CI', docNumber: '9988776', phone: '' },
    noPhoneContactConfirmed: true,
    items: [{ description: 'Documentos', quantity: 1, weightKg: 0.5 }],
    agreedAmountCents: 2500,
    paymentTiming: 'destination_cod',
    vehicleId: drv2.vehicleId,
    driverId: drv2.driverId,
    prohibitedGoodsNoticeAccepted: true,
    idempotencyKey: 'idem_g2_cbb_pun',
  }))
  assert.equal(g2.shipment.noPhoneContactConfirmed, true)
  assert.equal(g2.shipment.sender.phone, '')
  assert.equal(g2.shipment.recipient.phone, '')

  const paperDelivery = { receivedByName: 'Cliente Prueba', receivedByDocNumber: '7654321', paperReceiptConfirmed: true }
  const confirmPaper = (uid, shipmentId, extra = {}) => deliverShipment.run(req(uid, { ...paperDelivery, shipmentId, ...extra }))
  await assert.rejects(confirmPaper('sec-cbb-1', g1.trackingCode), /domicilio/)
  await assert.rejects(confirmPaper('sec-cbb-1', g2.trackingCode), /destino/)
  await assert.rejects(confirmPaper('sec-pun-1', g2.trackingCode), /dinero/)
  const homeRef = db.collection('shipments').doc('home-paid')
  await homeRef.set({ ...g2.shipment, id: homeRef.id, trackingCode: homeRef.id, paymentStatus: 'paid', paymentTiming: 'origin_paid' })
  const home = await confirmPaper('sec-pun-1', homeRef.id)
  assert.equal(home.paymentCollected, false)
  assert.equal(home.deliveryRecord.deliveryChannel, 'home_paper')
  assert.equal(home.deliveryRecord.signatureUrl, null)
  await assert.rejects(confirmPaper('sec-pun-1', homeRef.id), /ya fue entregada/)
  await homeRef.delete()

  // Origen NO puede marcar RECIBIDO
  await assert.rejects(
    () => receiveShipmentAtDestination.run(req('sec-pun-1', { shipmentId: g1.trackingCode, receivedPackages: 2 })),
    /No tiene permiso/i,
  )

  // No se puede ENTREGAR antes de RECIBIDO
  await assert.rejects(
    () => deliverShipment.run(req('sec-cbb-1', {
      shipmentId: g1.trackingCode,
      receivedByName: 'Luis Pérez',
      receivedByDocNumber: '7894561',
      signatureDataUrl: VALID_SIG,
    })),
    /recibida formalmente/i,
  )

  // Destino Cochabamba marca RECIBIDO una sola vez
  const rec1 = await receiveShipmentAtDestination.run(req('sec-cbb-1', {
    shipmentId: g1.trackingCode,
    receivedPackages: 2,
    condition: 'good',
  }))
  assert.equal(rec1.status, 'received_at_dest')
  assert.equal(rec1.hasDiscrepancy, false)

  // Doble RECIBIDO rechazado
  await assert.rejects(
    () => receiveShipmentAtDestination.run(req('sec-cbb-1', { shipmentId: g1.trackingCode, receivedPackages: 2 })),
    /ya fue recibida/i,
  )

  // Almacén sigue funcionando después de RECIBIDO
  const shelves = await manageShelf.run(req('admin-1', { action: 'get_or_seed', branchId: 'cochabamba' }))
  const firstShelf = shelves.shelves[0]
  const storageRes = await assignShipmentStorage.run(req('sec-cbb-1', {
    shipmentId: g1.trackingCode,
    warehouseId: 'wh-cbb',
    warehouseName: 'Almacén Cochabamba',
    shelfId: firstShelf.id,
    shelfName: firstShelf.name,
    moduleId: 'MOD-1',
    moduleNumber: 1,
    rowNumber: 1,
    floorNumber: 1,
    spaceNumber: 1,
  }))
  assert.equal(storageRes.success, true)

  // Destino entrega g1 (ya pagada en origen) una sola vez
  const del1 = await deliverShipment.run(req('sec-cbb-1', {
    shipmentId: g1.trackingCode,
    receivedByName: 'Luis Pérez',
    receivedByDocNumber: '7894561',
    signatureDataUrl: VALID_SIG,
  }))
  assert.equal(del1.status, 'delivered')
  assert.equal(del1.paymentCollected, false)

  // Doble entrega rechazada
  await assert.rejects(
    () => deliverShipment.run(req('sec-cbb-1', {
      shipmentId: g1.trackingCode,
      receivedByName: 'Luis Pérez',
      receivedByDocNumber: '7894561',
      signatureDataUrl: VALID_SIG,
    })),
    /ya fue entregada/i,
  )

  // Recepción y entrega de g2 (COD cobrado en Punata)
  await receiveShipmentAtDestination.run(req('sec-pun-1', { shipmentId: g2.trackingCode, receivedPackages: 1 }))
  const del2 = await deliverShipment.run(req('sec-pun-1', {
    shipmentId: g2.trackingCode,
    receivedByName: 'Pedro Vega',
    receivedByDocNumber: '9988776',
    paymentMethod: 'cash',
    signatureDataUrl: VALID_SIG,
  }))
  assert.equal(del2.status, 'delivered')
  assert.equal(del2.paymentCollected, true)

  // Reportes: Secretaria Punata puede consultar shipments de su agencia (y NO otra agencia ni otros módulos)
  const punReport = await getSystemReport.run(req('sec-pun-1', { reportType: 'shipments', branchId: 'punata' }))
  assert.equal(punReport.summary.totalShipments, 2)
  assert.equal(punReport.summary.emittedCount, 1) // g1
  assert.equal(punReport.summary.destinedCount, 1) // g2
  // Dinero cobrado REALMENTE en Punata: g1 (3000 en origen) + g2 (2500 COD en destino) = 5500
  assert.equal(punReport.summary.agencyCollectedCents, 5500)

  await assert.rejects(
    () => getSystemReport.run(req('sec-pun-1', { reportType: 'shipments', branchId: 'cochabamba' })),
    /No tiene autorización/i,
  )
  await assert.rejects(
    () => getSystemReport.run(req('sec-pun-1', { reportType: 'cash_financial', branchId: 'punata' })),
    /Secretaría solo puede consultar/i,
  )

  // Reporte global Admin: cero dobles conteos
  const globalReport = await getSystemReport.run(req('admin-1', { reportType: 'shipments', branchId: 'all' }))
  assert.equal(globalReport.summary.totalShipments, 2)
  assert.equal(globalReport.summary.agencyCollectedCents, 5500)

  // Plantilla de declaración jurada editable y persistida
  await saveDocumentPrintTemplate.run(req('admin-1', {
    documentType: 'shipment_guide',
    expectedVersion: 0,
    template: {
      documentType: 'shipment_guide',
      version: 0,
      paperFormat: '80mm',
      marginsMm: 2,
      fontSize: 'normal',
      separator: 'dashed',
      secondCopyEnabled: true,
      cutBetweenCopies: 'page_break',
      cutAtEnd: 'driver',
      cutPreference: 'partial',
      swornDeclarationText: 'Declaración jurada personalizada para Expreso Punata.',
      copies: [
        { label: 'CLIENTE', visibleFields: ['title', 'tracking', 'timestamp', 'route', 'footer', 'swornDeclaration'], order: ['title', 'tracking', 'timestamp', 'route', 'swornDeclaration', 'footer'], showBranchContact: true, showLogo: true, fieldStyles: {}, compact: false },
        { label: 'COPIA AGENCIA', visibleFields: ['title', 'tracking', 'timestamp', 'route', 'footer', 'swornDeclaration'], order: ['title', 'tracking', 'timestamp', 'route', 'swornDeclaration', 'footer'], showBranchContact: false, showLogo: false, fieldStyles: {}, compact: true },
      ],
    },
  }))
  const loadedTpl = await getDocumentPrintTemplate.run(req('sec-pun-1', { documentType: 'shipment_guide' }))
  assert.equal(loadedTpl.template.swornDeclarationText, 'Declaración jurada personalizada para Expreso Punata.')
})

test('acuerdos 20 dic: conciliación de manifiesto histórico sin fingir custodia ni borrar datos', async () => {
  await seedUser('sec-cbb', 'secretaria', 'cochabamba')
  await seedUser('legacy-driver', 'conductor', 'punata')

  await db.collection('manifests').doc('man-hist-1').set({
    id: 'man-hist-1',
    manifestNumber: 'MAN-PUN-2026-0099',
    originBranchId: 'punata',
    destinationBranchId: 'cochabamba',
    driverUid: 'legacy-driver',
    driverName: 'Conductor Histórico Auth',
    shipmentIds: ['HIST-1'],
    status: 'in_transit',
    driverCustodyStatus: 'pending',
  })
  await db.collection('shipments').doc('HIST-1').set({
    id: 'HIST-1',
    trackingCode: 'HIST-1',
    originBranchId: 'punata',
    destinationBranchId: 'cochabamba',
    packageCount: 3,
    status: 'in_transit',
    manifestId: 'man-hist-1',
    assignedVehicle: {
      mobileNumber: '05',
      vehiclePlate: '1111-OLD',
      driverUid: 'legacy-driver',
      driverName: 'Conductor Histórico Auth',
      manifestId: 'man-hist-1',
    },
  })

  // Recepción con faltante parcial exige observación
  await assert.rejects(
    () => receiveShipmentAtDestination.run(req('sec-cbb', {
      shipmentId: 'HIST-1',
      receivedPackages: 2,
      condition: 'good',
      notes: '',
    })),
    /observación/i,
  )

  const rec = await receiveShipmentAtDestination.run(req('sec-cbb', {
    shipmentId: 'HIST-1',
    receivedPackages: 2,
    condition: 'good',
    notes: 'Faltó 1 bulto al momento de descarga',
  }))
  assert.equal(rec.status, 'partially_received')

  const manSnap = await db.collection('manifests').doc('man-hist-1').get()
  assert.equal(manSnap.data().status, 'received')
  assert.equal(manSnap.data().reconciledViaDirectReception, true)
  // NUNCA fingir que el conductor aceptó custodia
  assert.equal(manSnap.data().driverCustodyStatus, 'pending')
  assert.equal(manSnap.data().discrepancies.length, 1)
})

test('PR #81: afiliados persiste parentesco de teléfono alternativo, categoría de licencia A/B/C y preserva campos en ediciones parciales', async () => {
  await seedUser('admin-pun', 'afiliado_admin', 'punata', ['punata'])
  await seedUser('admin-cbb', 'afiliado_admin', 'cochabamba', ['cochabamba'])

  // 1. Alta sin parentesco ni licencia
  const baseMember = await manageUnionMember.run(req('admin-pun', {
    memberNumber: 'SOC-PR81-01',
    fullName: 'Afiliado Base Sin Extras',
    ci: '4000001',
    phone: '71000001',
    monthlyFeeBob: 50,
  }))
  assert.equal(baseMember.member.alternatePhoneRelationship, null)
  assert.equal(baseMember.member.driverLicenseCategory, null)

  // 2. Alta con teléfono alternativo + Madre + Licencia B
  const withMeta = await manageUnionMember.run(req('admin-pun', {
    memberNumber: 'SOC-PR81-02',
    fullName: 'Afiliado Con Contacto y Licencia',
    ci: '4000002',
    phone: '71000002',
    alternatePhone: '71009999',
    alternatePhoneRelationship: 'madre',
    driverLicenseCategory: 'B',
    monthlyFeeBob: 50,
  }))
  assert.equal(withMeta.member.alternatePhoneRelationship, 'madre')
  assert.equal(withMeta.member.alternatePhoneRelationshipOther, null)
  assert.equal(withMeta.member.driverLicenseCategory, 'B')

  // No debe crear automáticamente conductor operativo
  await seedUser('dir-1', 'directiva_admin', 'punata', ['punata', 'cochabamba'])
  const driversAfter = await listActiveDrivers.run(req('dir-1', {}))
  assert.equal(driversAfter.drivers.some((d) => d.fullName === 'Afiliado Con Contacto y Licencia'), false)

  // 3. Validaciones estrictas
  await assert.rejects(
    () => manageUnionMember.run(req('admin-pun', {
      id: withMeta.member.id,
      memberNumber: 'SOC-PR81-02',
      fullName: 'Afiliado Con Contacto y Licencia',
      alternatePhoneRelationship: 'otros',
      alternatePhoneRelationshipOther: '',
    })),
    /Especifique el parentesco/i,
  )
  await assert.rejects(
    () => manageUnionMember.run(req('admin-pun', {
      id: withMeta.member.id,
      memberNumber: 'SOC-PR81-02',
      fullName: 'Afiliado Con Contacto y Licencia',
      alternatePhoneRelationship: 'primo_invalido',
    })),
    /parentesco.*no es válido/i,
  )
  await assert.rejects(
    () => manageUnionMember.run(req('admin-pun', {
      id: withMeta.member.id,
      memberNumber: 'SOC-PR81-02',
      fullName: 'Afiliado Con Contacto y Licencia',
      driverLicenseCategory: 'D',
    })),
    /categoría de licencia/i,
  )

  // 4. Edición parcial cambiando solo teléfono principal NO borra parentesco ni licencia
  const partialEdit = await manageUnionMember.run(req('admin-pun', {
    id: withMeta.member.id,
    memberNumber: 'SOC-PR81-02',
    fullName: 'Afiliado Con Contacto y Licencia',
    phone: '71005555',
  }))
  assert.equal(partialEdit.member.phone, '71005555')
  assert.equal(partialEdit.member.alternatePhone, '71009999')
  assert.equal(partialEdit.member.alternatePhoneRelationship, 'madre')
  assert.equal(partialEdit.member.driverLicenseCategory, 'B')

  // 5. Cambiar a Otros + texto personalizado y probar licencias A y C y limpiar a null
  const updatedOtros = await manageUnionMember.run(req('admin-pun', {
    id: withMeta.member.id,
    memberNumber: 'SOC-PR81-02',
    fullName: 'Afiliado Con Contacto y Licencia',
    alternatePhoneRelationship: 'otros',
    alternatePhoneRelationshipOther: 'Tío',
    driverLicenseCategory: 'A',
  }))
  assert.equal(updatedOtros.member.alternatePhoneRelationship, 'otros')
  assert.equal(updatedOtros.member.alternatePhoneRelationshipOther, 'Tío')
  assert.equal(updatedOtros.member.driverLicenseCategory, 'A')

  const updatedC = await manageUnionMember.run(req('admin-pun', {
    id: withMeta.member.id,
    memberNumber: 'SOC-PR81-02',
    fullName: 'Afiliado Con Contacto y Licencia',
    driverLicenseCategory: 'C',
  }))
  assert.equal(updatedC.member.driverLicenseCategory, 'C')
  assert.equal(updatedC.member.alternatePhoneRelationshipOther, 'Tío')

  // 6. Permiso por agencia: admin de Cochabamba no puede editar afiliado de Punata
  await assert.rejects(
    () => manageUnionMember.run(req('admin-cbb', {
      id: withMeta.member.id,
      memberNumber: 'SOC-PR81-02',
      fullName: 'Intento Otra Agencia',
    })),
    { code: 'permission-denied' },
  )

  // 7. Padrón agrupado devuelve los nuevos campos
  const roster = await getUnionMembersRoster.run(req('dir-1', { memberIds: [withMeta.member.id, baseMember.member.id] }))
  const foundMeta = roster.members.find((m) => m.id === withMeta.member.id)
  assert.equal(foundMeta.alternatePhoneRelationship, 'otros')
  assert.equal(foundMeta.alternatePhoneRelationshipOther, 'Tío')
  assert.equal(foundMeta.driverLicenseCategory, 'C')
  const foundBase = roster.members.find((m) => m.id === baseMember.member.id)
  assert.equal(foundBase.driverLicenseCategory, null)
})

test('PR #81: pasajes funciona con conductores sin Auth, valida vehículo/conductor, QR manual, caja y rendición', async () => {
  await seedUser('sec-pun', 'secretaria', 'punata')
  await seedUser('sec-cbb', 'secretaria', 'cochabamba')
  await seedUser('legacy-drv', 'conductor', 'punata')

  const drv1 = await manageOperationalDriver.run(req('sec-pun', {
    action: 'create',
    driverData: { fullName: 'Juan Pasajes Sin Auth', mobileNumber: '21', plate: '2121-EPN', branchId: 'both' },
  }))
  const drv2 = await manageOperationalDriver.run(req('sec-pun', {
    action: 'create',
    driverData: { fullName: 'Luis Otro Móvil', mobileNumber: '22', plate: '2222-EPN', branchId: 'both' },
  }))

  // Rechazar combinación incompatible: conductor 1 con vehículo asignado al conductor 2 (assignedDriverId)
  await assert.rejects(
    () => createPassengerTicket.run(req('sec-pun', {
      branchId: 'punata',
      originBranchId: 'punata',
      destinationBranchId: 'cochabamba',
      travelDate: '2026-12-27',
      driverId: drv1.driverId,
      driverUid: drv1.driverId,
      vehicleId: drv2.vehicleId,
      quantity: 1,
      unitAmountCents: 1500,
      idempotencyKey: 'pasaje-mismatch-drv-1',
    })),
    /otro conductor/i,
  )

  // Venta válida con conductor sin Auth (3 pasajes × Bs 15 = Bs 45)
  const created = await createPassengerTicket.run(req('sec-pun', {
    branchId: 'punata',
    originBranchId: 'punata',
    destinationBranchId: 'cochabamba',
    travelDate: '2026-12-27',
    driverId: drv1.driverId,
    driverUid: drv1.driverId,
    vehicleId: drv1.vehicleId,
    quantity: 3,
    unitAmountCents: 1500,
    idempotencyKey: 'pasaje-noauth-ok-1',
  }))
  assert.equal(created.success, true)
  assert.equal(created.operation.driverId, drv1.driverId)
  assert.equal(created.operation.driverHasAuthAccount, false)
  assert.equal(created.operation.driverRecordType, 'administrative')
  assert.equal(created.operation.vehiclePlate, '2121-EPN')
  assert.equal(created.operation.vehicleMobileNumber, '21')
  assert.equal(created.operation.totalAmountCents, 4500)
  assert.equal(created.operation.paymentStatus, 'pending_verification')
  // Cero egresos automáticos al emitir
  assert.equal((await db.collection('financial_movements').where('ticketOperationId', '==', created.operation.id).get()).size, 0)

  // Venta válida en sentido inverso con conductor histórico Auth
  const legacyCreated = await createPassengerTicket.run(req('sec-cbb', {
    branchId: 'cochabamba',
    originBranchId: 'cochabamba',
    destinationBranchId: 'punata',
    travelDate: '2026-12-27',
    driverUid: 'legacy-drv',
    quantity: 1,
    unitAmountCents: 1500,
    idempotencyKey: 'pasaje-legacy-ok-1',
  }))
  assert.equal(legacyCreated.operation.driverHasAuthAccount, true)
  assert.equal(legacyCreated.operation.driverRecordType, 'auth_user')

  // Caja cerrada -> rechaza verificar QR
  await assert.rejects(
    () => verifyPassengerTicketPayment.run(req('sec-pun', {
      operationId: created.operation.id,
      confirmedAmountCents: 4500,
      idempotencyKey: 'pasaje-verify-closed-1',
    })),
    /turno de caja/i,
  )

  // Abrir cajas separadas
  const shiftPun = await openCashShift.run(req('sec-pun', { branchId: 'punata', initialCashCents: 10000 }))
  await openCashShift.run(req('sec-cbb', { branchId: 'cochabamba', initialCashCents: 10000 }))

  // Caja de otra agencia -> rechaza verificar
  await assert.rejects(
    () => verifyPassengerTicketPayment.run(req('sec-cbb', {
      operationId: created.operation.id,
      confirmedAmountCents: 4500,
      idempotencyKey: 'pasaje-verify-wrong-branch',
    })),
    { code: 'permission-denied' },
  )

  // Importe incorrecto -> rechaza verificar
  await assert.rejects(
    () => verifyPassengerTicketPayment.run(req('sec-pun', {
      operationId: created.operation.id,
      confirmedAmountCents: 4000,
      idempotencyKey: 'pasaje-verify-bad-amount',
    })),
    /no coincide/i,
  )

  // Confirmación QR válida + replay idempotente
  const verified = await verifyPassengerTicketPayment.run(req('sec-pun', {
    operationId: created.operation.id,
    confirmedAmountCents: 4500,
    paymentReference: 'REF-PR81-QR',
    idempotencyKey: 'pasaje-verify-ok-1',
  }))
  assert.equal(verified.operation.paymentStatus, 'paid_verified')
  const verifyReplay = await verifyPassengerTicketPayment.run(req('sec-pun', {
    operationId: created.operation.id,
    confirmedAmountCents: 4500,
    paymentReference: 'REF-PR81-QR',
    idempotencyKey: 'pasaje-verify-ok-1',
  }))
  assert.equal(verifyReplay.cached, true)
  assert.equal((await db.collection('financial_movements').where('ticketOperationId', '==', created.operation.id).get()).size, 1)

  // Conductor con Auth NO puede validar el pasaje de un conductor sin Auth
  await assert.rejects(
    () => validatePassengerTicket.run(req('legacy-drv', {
      ticketCode: created.operation.ticketCode,
      idempotencyKey: 'pasaje-validate-wrong-drv',
    })),
    { code: 'permission-denied' },
  )

  // Personal de ventanilla SÍ valida pasaje sin simular login del conductor
  const validated = await validatePassengerTicket.run(req('sec-pun', {
    ticketCode: created.operation.ticketCode,
    idempotencyKey: 'pasaje-validate-counter-1',
  }))
  assert.equal(validated.usedCount, 1)
  assert.equal(validated.remainingCount, 2)
  const valDoc = (await db.collection('passenger_ticket_validations').doc(validated.validationId).get()).data()
  assert.equal(valDoc.validatedByUid, 'sec-pun')
  assert.equal(valDoc.validatedByRole, 'secretaria')
  assert.equal(valDoc.driverId, drv1.driverId)

  // Entrega de efectivo al conductor descuenta exactamente de caja de Punata
  const payout = await deliverPassengerTicketToDriver.run(req('sec-pun', {
    operationId: created.operation.id,
    idempotencyKey: 'pasaje-payout-1',
  }))
  assert.equal(payout.newExpectedCashCents, 5500) // 10000 - 4500
  const shiftSnap = await db.collection('cash_shifts').doc(shiftPun.shift.id).get()
  assert.equal(shiftSnap.data().expectedCashCents, 5500)

  const daily = await getDailyOperationsReport.run(req('sec-pun', { branchId: 'punata' }))
  assert.equal(daily.income.tickets, 4500)
})

test('hotfix Nelson: afiliado_admin multisucursal tiene permisos administrativos completos y afiliado_admin de una sola agencia sigue restringido', async () => {
  await seedUser('nelson-admin', 'afiliado_admin', 'punata', ['punata', 'cochabamba'], true)
  await seedUser('single-aff-admin', 'afiliado_admin', 'punata', ['punata'], true)

  // Nelson puede aprovisionar secretarias en Punata y Cochabamba
  const secPun = await adminProvisionUser.run(req('nelson-admin', {
    fullName: 'Secretaria Punata Nueva',
    email: 'sec.pun.nelson@example.test',
    phone: '71710001',
    role: 'secretaria',
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata'],
    isActive: true,
  }))
  const secCbb = await adminProvisionUser.run(req('nelson-admin', {
    fullName: 'Secretaria Cochabamba Nueva',
    email: 'sec.cbb.nelson@example.test',
    phone: '71710002',
    role: 'secretaria',
    primaryBranchId: 'cochabamba',
    allowedBranchIds: ['cochabamba'],
    isActive: true,
  }))
  assert.equal(secPun.success, true)
  assert.equal(secCbb.success, true)
  assert.equal(secPun.profile.role, 'secretaria')
  assert.equal(secCbb.profile.role, 'secretaria')

  // Nelson puede registrar conductores y móviles sin Auth
  const drv = await manageOperationalDriver.run(req('nelson-admin', {
    action: 'create',
    driverData: { fullName: 'Conductor Nelson Test', mobileNumber: '45', plate: '4545-EPN', phone: '71745000', branchId: 'both' },
  }))
  assert.equal(drv.success, true)
  assert.equal(drv.driver.hasAuthAccount, false)

  // Nelson puede editar plantillas de impresión
  const tplBefore = await getDocumentPrintTemplate.run(req('nelson-admin', { documentType: 'shipment_guide' }))
  assert.equal(tplBefore.canEdit, true)

  // Nelson puede consultar todos los reportes administrativos (incl. custodia global y comisiones históricas)
  const shipReport = await getSystemReport.run(req('nelson-admin', { reportType: 'shipments', branchId: 'all' }))
  assert.equal(shipReport.reportType, 'shipments')
  const dashReport = await getSystemReport.run(req('nelson-admin', { reportType: 'consolidated_dashboard', branchId: 'all' }))
  assert.equal(dashReport.reportType, 'consolidated_dashboard')
  const drvReport = await getSystemReport.run(req('nelson-admin', { reportType: 'drivers', branchId: 'all' }))
  assert.equal(drvReport.custodyDataScope, 'global')
  const commReport = await getSystemReport.run(req('nelson-admin', { reportType: 'commissions', branchId: 'all' }))
  assert.equal(commReport.reportType, 'commissions')

  // afiliado_admin de UNA sola sucursal sigue rechazado en todas las operaciones administrativas
  await assert.rejects(
    () => adminProvisionUser.run(req('single-aff-admin', {
      fullName: 'No Autorizada',
      email: 'no.auth@example.test',
      phone: '70001111',
      role: 'secretaria',
      primaryBranchId: 'punata',
      allowedBranchIds: ['punata'],
      isActive: true,
    })),
    { code: 'permission-denied' },
  )
  await assert.rejects(
    () => manageOperationalDriver.run(req('single-aff-admin', {
      action: 'create',
      driverData: { fullName: 'Conductor Bloqueado', mobileNumber: '88', plate: '8888-BLK', branchId: 'punata' },
    })),
    { code: 'permission-denied' },
  )
  await assert.rejects(
    () => getSystemReport.run(req('single-aff-admin', { reportType: 'shipments', branchId: 'punata' })),
    { code: 'permission-denied' },
  )
  await assert.rejects(
    () => saveDocumentPrintTemplate.run(req('single-aff-admin', {
      documentType: 'shipment_guide',
      expectedVersion: 0,
      template: {
        documentType: 'shipment_guide',
        version: 0,
        paperFormat: '80mm',
        marginsMm: 2,
        fontSize: 'normal',
        separator: 'dashed',
        secondCopyEnabled: true,
        cutBetweenCopies: 'page_break',
        cutAtEnd: 'driver',
        cutPreference: 'partial',
        copies: [
          { label: 'CLIENTE', visibleFields: ['title', 'tracking', 'timestamp', 'route', 'footer'], order: ['title', 'tracking', 'timestamp', 'route', 'footer'], showBranchContact: true, showLogo: true, fieldStyles: {}, compact: false },
          { label: 'COPIA AGENCIA', visibleFields: ['title', 'tracking', 'timestamp', 'route', 'footer'], order: ['title', 'tracking', 'timestamp', 'route', 'footer'], showBranchContact: false, showLogo: false, fieldStyles: {}, compact: true },
        ],
      },
    })),
    { code: 'permission-denied' },
  )
})
