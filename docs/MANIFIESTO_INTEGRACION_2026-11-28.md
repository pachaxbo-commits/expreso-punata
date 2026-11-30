# Manifiesto de integración — 28-11-2026

Base comprobada: `origin/main` = `baa680571e90e88ece93f68101bd7c2d570015b4` tras `git fetch origin main`. Candidato: `codex/final-delivery-integration`, con cambios locales sin commit. Este documento no autoriza publicar ni alterar producción.

## Archivos del candidato que deben revisarse y versionarse juntos

Backend y scripts (19):

- `functions/index.js`
- `functions/supportCenter.js`
- `functions/supportCleanup.js`
- `functions/test/adminProvisionUser.test.mjs`
- `functions/test/cashShift.test.mjs`
- `functions/test/deliveryAndLogisticsControls.test.mjs`
- `functions/test/manifestDispatch.test.mjs`
- `functions/test/secretaryUnionOfficeData.test.mjs` (nuevo)
- `functions/test/shipmentNotifications.test.mjs`
- `functions/test/unionMembersAndDues.test.mjs`
- `functions/ticketTemplates.js`
- `functions/userSecurity.js`
- `scripts/controlledFirestorePurge.mjs`
- `scripts/manageAdminAccount.mjs`
- `scripts/restoreFromPrivateBackup.mjs`
- `scripts/run-isolated-firebase-tests.mjs`
- `scripts/runFunctionsSuiteIsolated.mjs`
- `scripts/supportIdentity.mjs`
- `scripts/verify-storage-print.mjs`

Frontend (63):

- `src/adapters/printing/browserDialogPrinterAdapter.ts`
- `src/adapters/printing/documentTemplateRenderer.ts`
- `src/adapters/printing/rawbtPrinterAdapter.ts`
- `src/app/App.tsx`
- `src/domain/driverSettlementReceipt.ts` (nuevo)
- `src/domain/parcelEngine.ts`
- `src/domain/shipmentIncidentStatus.ts` (nuevo)
- `src/firebase/observedCallable.ts`
- `src/firebase/observedFirestore.ts`
- `src/modules/admin/SystemConfigView.tsx`
- `src/modules/admin/printers/PrinterSettingsView.tsx`
- `src/modules/assets/ConsumablesManagementView.tsx`
- `src/modules/assets/FixedAssetsView.tsx`
- `src/modules/assets/PhysicalInventoryDocumentsView.tsx`
- `src/modules/auth/AuthContext.tsx`
- `src/modules/auth/LoginView.tsx`
- `src/modules/auth/authContextValue.ts` (nuevo)
- `src/modules/auth/profileValidation.ts`
- `src/modules/auth/verifiedSignOut.ts` (nuevo)
- `src/modules/cash/CashManagementView.tsx`
- `src/modules/cash/DriverSettlementModal.tsx`
- `src/modules/demo/DemoView.tsx`
- `src/modules/demo/demoInitialData.ts`
- `src/modules/demo/useDemoState.ts`
- `src/modules/dispatch/DispatchManifestView.tsx`
- `src/modules/dispatch/DriverCommissionsView.tsx`
- `src/modules/reports/ReportsManagementView.tsx`
- `src/modules/shipments/NewShipmentWizardModal.tsx`
- `src/modules/shipments/ShipmentDeliveryModal.tsx`
- `src/modules/shipments/ShipmentDetailModal.tsx`
- `src/modules/shipments/ShipmentsManagementView.tsx`
- `src/modules/storage/StorageManagementView.tsx`
- `src/modules/support/B4Settings.tsx`
- `src/modules/support/SupportCenter.tsx`
- `src/modules/tickets/PassengerTicketsView.tsx`
- `src/modules/tutorial/components/TutorialOverlayCard.tsx`
- `src/modules/tutorial/tutorialSectionsData.ts`
- `src/modules/union/AnnualBoardView.tsx`
- `src/modules/union/UnionDebtAlertsView.tsx`
- `src/modules/union/UnionFinesView.tsx`
- `src/modules/union/UnionLoansView.tsx`
- `src/modules/union/UnionMembersView.tsx`
- `src/modules/union/UnionSportsView.tsx`
- `src/modules/users/UserManagementView.tsx`
- `src/modules/users/UserProfileModal.tsx`
- `src/modules/workers/WorkersAndExpensesView.tsx`
- `src/services/b4SettingsService.ts`
- `src/services/cashService.ts`
- `src/services/configService.ts`
- `src/services/dispatchService.ts`
- `src/services/pdfService.ts`
- `src/services/printing/printEngineService.ts`
- `src/services/printing/ticketTemplates.ts`
- `src/services/reportService.ts`
- `src/services/shipmentErrors.ts`
- `src/services/shipmentService.ts`
- `src/services/unionService.ts`
- `src/services/whatsappService.ts`
- `src/types/b4Settings.ts` (nuevo)
- `src/types/index.ts`
- `src/types/printing.ts`
- `src/utils/readableError.ts` (nuevo)
- `src/utils/shipmentLocation.ts` (nuevo)

Pruebas (37):

- `tests/e2e/captureProductionLiveDemo.mjs`
- `tests/e2e/legacyLocalHarness.mjs` (nuevo)
- `tests/e2e/runAdministrativeFollowup.mjs`
- `tests/e2e/runBlockBConfiguration.mjs`
- `tests/e2e/runBrowserVerification.mjs`
- `tests/e2e/runDeepAuditBusinessJourney.mjs`
- `tests/e2e/runDemoAndTutorialLiveCheck.mjs`
- `tests/e2e/runFullAuthenticatedBusinessJourney.mjs`
- `tests/e2e/runNavigationManualPricing.mjs`
- `tests/e2e/runPassengerTicketsJourney.mjs`
- `tests/e2e/runPaymentChoicesCheck.mjs`
- `tests/e2e/runPreviewBrowserCheck.mjs`
- `tests/e2e/runReportsVerification.mjs`
- `tests/e2e/runSimpleTransferAuthenticatedBrowser.mjs`
- `tests/e2e/runSimpleTransferDemo.mjs`
- `tests/e2e/runSimpleTransferEmulator.mjs`
- `tests/e2e/runSupportCenter.mjs`
- `tests/e2e/runTicketTemplateEditor.mjs`
- `tests/e2e/runTutorialJourney.mjs`
- `tests/e2e/runUserSecurityJourney.mjs`
- `tests/performance/shipmentGuidePdfBrowserAudit.mjs`
- `tests/rules/affiliateAdminRules.test.mjs`
- `tests/rules/firestoreRules.test.mjs`
- `tests/rules/storageRules.test.mjs`
- `tests/testPurgeSafetyAndFailures.mjs`
- `tests/unit/branchRbacAndLogin.test.ts`
- `tests/unit/driverSettlementReceipt.test.ts` (nuevo)
- `tests/unit/loginLifecycleAndFormPreservation.test.ts`
- `tests/unit/printingEngine.test.ts`
- `tests/unit/profileValidation.test.ts`
- `tests/unit/readableError.test.ts` (nuevo)
- `tests/unit/shipmentErrorMessages.test.ts`
- `tests/unit/shipmentIncidentStatus.test.ts` (nuevo)
- `tests/unit/shipmentLocation.test.ts` (nuevo)
- `tests/unit/systemConfigNormalization.test.ts`
- `tests/unit/tutorialOrchestrator.test.ts`
- `tests/unit/verifiedSignOut.test.ts` (nuevo)

Configuración (2):

- `.gitignore`
- `eslint.config.mjs`

Documentación (2):

- `docs/ENTREGA_2026-11-28_VERIFICACION.md` (nuevo)
- `docs/MANIFIESTO_INTEGRACION_2026-11-28.md` (nuevo)

Total actual: 107 archivos modificados y 16 nuevos, sin commit. Todos requieren revisión por funcionalidad y selección explícita antes de un PR.

Excluir del versionado: `.runtime/`, `tmp/`, evidencias E2E, perfiles de navegador, cachés, logs, PDFs/capturas ficticios, dependencias generadas y credenciales. Conservarlos físicamente; no borrar ni agregar por patrón amplio. Conservar `CONTEXTO_EXPRESSO_PUNATA.md` en el worktree original.

## Comparación funcional con otros worktrees

- `feature/integracion-optimizada` (`a309747`) y `feature/sidebar-manual-tariffs` (`04c5b89`) son antecesores de `origin/main`: sus commits están integrados. La primera conserva evidencia y `tmp/` sin seguimiento; la segunda conserva documentación y `tmp/` sin seguimiento que requieren clasificación separada.
- `feature/alertas-deudas`, `feature/directiva-anual` y `fix/incidencia-post-entrega` parten de `44e0508` y tienen cambios locales sin commit. `origin/main` y el candidato contienen equivalentes funcionales de las alertas, Directiva anual y preservación de `delivered` tras incidencia. Sus diffs locales no son idénticos al candidato y no se declaran obsoletos; el compañero debe comparar cualquier detalle adicional antes de integrar.
- Comparación precisa de Alertas: el componente `UnionDebtAlertsView.tsx` antiguo y el actual coinciden; el servicio actual agrega observación de llamadas y límite de espera en altas de multas. El backend antiguo excluía multas no deportivas para Secretaría; el actual devuelve todas las categorías de la sucursal autorizada. La ampliación está en `origin/main` (commit `4bfc166`) y tiene prueba específica de multa Transporte para Secretaría. No se revirtió. El compañero confirmó el 28-11-2026 conservar esta visibilidad limitada a la sucursal autorizada. La prueba antigua también usaba un ID de proyecto demo fijo y un rol de Tesorería; la vigente usa el proyecto aislado y un Afiliado administrador de ambas agencias.
- Comparación precisa de Directiva: `AnnualBoardView.tsx` antiguo y actual coinciden. El backend antiguo aceptaba sólo `directiva_admin` y `tesoreria`; `origin/main` usa `hasOperationalRole`, que también admite al `afiliado_admin` configurado como administrador operativo de ambas agencias, coherente con la interfaz. La prueba vigente sólo cambió el ID demo fijo por el del emulador aislado. No se copiaron los permisos más estrechos de la rama antigua.
- Comparación precisa de Incidencia: la protección de `delivered` es funcionalmente igual; sólo cambia el comentario del bloque. La prueba actual es más amplia: registra dos incidencias separadas, conserva auditorías y movimientos y verifica que el reporte mantenga la entrega. No falta el arreglo antiguo.
- `codex/mandatory-cash-shipment-gate` conserva intactos sus cambios sin commit. Las correcciones de Caja/Encomiendas, Secretaría, Soporte y tutorial están en el candidato.
- Puntos de revisión conjunta: `functions/index.js`, `src/app/App.tsx`, `src/modules/union/UnionMembersView.tsx`, `src/services/unionService.ts`, Caja, pasajes, custodia/comisiones y reglas de autorización. No trasladar archivos completos de ramas antiguas ni resolver conflictos ampliando permisos.

## Evidencia disponible y límites

- En el candidato: typecheck, build, 102/102 unitarias, 206/206 Functions, 37/37 Rules, 32/32 autorización financiera y diez E2E críticos aprobaron antes de esta revisión. La corrección B4 pasó dos veces.
- En esta revisión aprobaron once guiones E2E adicionales en emuladores aislados: siete antiguos adaptados (`runAdministrativeFollowup`, `runDemoAndTutorialLiveCheck`, `runPaymentChoicesCheck`, `runReportsVerification` y los tres `runSimpleTransfer*`), `runPreviewBrowserCheck` local, `runFullAuthenticatedBusinessJourney`, `runNavigationManualPricing` y `runLogisticsLifecycle`. Total de guiones E2E ejecutados satisfactoriamente en el candidato: 21 de 24. Los tres `runSimpleTransfer*` conservan las aserciones históricas tras `SIMPLE_SHIPMENT_TRANSFER=true`; en la configuración actual comprueban que la función simplificada desactivada rechaza llamadas sin crear movimientos. El flujo logístico vigente se comprobó con `runLogisticsLifecycle` y previamente con `runDeliveryAndCodLifecycle`.
- Tres guiones de producción continúan sin ejecutarse: `captureProductionLiveDemo`, `runProductionLiveCheck` y `runTutorialLiveCheck`. `runPreviewBrowserCheck` pasó con servidor local, pero su comprobación de un deployment real sigue pendiente.
- La auditoría previa observó 334 errores y 17 advertencias de lint. Comparación reproducible de esta revisión: `origin/main` aislado tuvo 330 errores y 18 advertencias; el candidato al inicio tuvo 328 errores y 17 advertencias, y tras correcciones quedó en 244 errores y 12 advertencias (`npm run lint` aún falla). Los 244 se reparten principalmente en 180 `no-explicit-any`, 35 variables sin uso, 16 bloques vacíos y 11 avisos de dependencias de Hooks; quedan 21 errores en archivos modificados, todos presentes ya en `origin/main`, y 223 en archivos no modificados. Se corrigieron tipos y dependencias de Hooks en Caja, Afiliados y tutorial; encadenamiento de errores en servicios de Caja/Encomiendas; control explícito de subpestañas; imports sin uso y un autoasignado en WhatsApp. Un bloque vacío sí ocultaba un fallo real: `AuthContext.signOut` borraba el perfil local aunque Firebase rechazase el cierre de sesión. Ahora mantiene el estado y muestra un aviso sencillo. `eslint.config.mjs` sólo agrega contexto de navegador a las pruebas que ejecutan callbacks de Playwright y excluye `.runtime/`, sin desactivar reglas. No se observó lint como paso de `npm run build` ni como gate CI en el repositorio. Evitar una reestructuración masiva de tipos y flujos financieros antes de entregar.
- `functions/package.json` declara Node 22. El equipo tiene Node 24 como predeterminado; los recorridos de Emulator se ejecutaron con Node 22.17.0 aislado en `.runtime/`. `firebase.json` referencia reglas e índices presentes; `vercel.json` redirige `/demo` a `/` y reescribe rutas de la SPA. `.env.example` enumera las variables `VITE_FIREBASE_*` y el interruptor de emuladores, sin que esta revisión pueda comprobar los valores desplegados. El build terminó con avisos de chunks mayores a 500 kB y de importación dinámica inefectiva de `configService.ts`; no impidieron compilar ni los E2E locales, y no se hizo una refactorización riesgosa de último momento.
- Existe una rama `else if (requiresCodPayment && !paymentCollected)` inalcanzable en `deliverShipment` (`functions/index.js`), también presente en `origin/main`. Su intención aparente era permitir entrega excepcional COD sin cobro con UID y motivo de supervisor, pero no valida efectivamente esa excepción. No hay cliente que envíe esos campos. El flujo alternativo vigente es cobrar COD en destino mediante `collectShipmentPayment` antes de entregar; `deliverShipment` cobra automáticamente cuando sigue pendiente. Ambos flujos normales pasaron y una segunda entrega queda bloqueada. La rama muerta no habilita entregas gratuitas ni modifica saldos actuales. No se modificó lógica financiera. Si el negocio requiere una excepción sin cobro, debe definir autorización, auditoría, saldo y rendición antes de implementarla.
- Después de la primera limpieza aprobaron 102/102 unitarias, build, typecheck, 32/32 pruebas de autorización financiera y E2E de navegador/roles, Soporte, tutorial y jornada autenticada de 19 etapas, todos con datos ficticios aislados. La ejecución de cierre que figura abajo incluye pruebas nuevas del rechazo de Firebase y repite Functions y Rules.
- En esta revisión: 20/20 pruebas dirigidas de impresión, auditoría de guía PDF A5 aprobada (una página, 15 campos, QR, 39 posiciones, sin desbordes ni superposiciones) antes y después de quitar el rótulo de desarrollo. El PDF resultante está en `tmp/` y no se versiona.
- Falta prueba en impresoras reales 58/80 mm, prueba de lectura del QR con teléfono, comprobación de todos los formatos de reportes y comprobantes físicos, y verificación de que el driver no recorte ni duplique trabajos. La vista previa no acredita hardware.
- No se conoce el commit desplegado en Vercel ni el estado actual de Functions/reglas/índices/backup en Firebase. La URL pública observada anteriormente servía `index-BBOHXTQG.js`, distinto del build candidato; esa observación no identifica el deployment actual ni acredita la Function de Secretaría. Firebase CLI no está autenticada; el navegador solicita contraseña. La cuenta Vercel visible solicita activar 2FA antes de consultar proyectos y el conector no muestra el proyecto.
- `docs/ROADMAP_ESTABILIZACION_SOPORTE_IMPRESORAS.md` documentó el 24-11 cero backups/agendas Firestore y PITR apagado; el export privado del 22-11 no tiene restore probado. Son datos históricos, no certifican el estado del 28-11.

## Cierre de lint y sesión — ejecución anterior

- `npm run lint`: inicio 244 errores/12 advertencias; resultado 199 errores/9 advertencias. Sigue fallando. Entre los restantes hay 153 `no-explicit-any`, 26 variables JS sin uso, 13 bloques vacíos, 8 advertencias de dependencias de Hooks, 3 expresiones de control, 2 variables TS sin uso y una rama `else if` COD duplicada. En archivos modificados quedan 8 errores heredados en `functions/index.js`, 5 tipos dinámicos en B4 y una advertencia de Fast Refresh en `AuthContext.tsx`. Los bloques y tipos de operaciones financieras, plantillas e informes requieren cambios por dominio y pruebas dirigidas; no se forzaron castings ni se desactivaron reglas para conseguir un número artificial.
- Cierre de sesión: `verifiedSignOut` limpia el perfil local sólo tras confirmar Firebase. Dos pruebas unitarias simulan éxito, rechazo con identidad/rol/sucursal conservados, mensaje claro, acceso operativo coherente y reintento exitoso. La prueba de navegador repitió cierres reales normales con cuentas ficticias. El rechazo está cubierto a nivel de la transición de estado, no con un navegador y Firebase real fallando.
- Ejecutado en esta etapa: typecheck, build y 105/105 unitarias; 206/206 Functions, 37/37 Rules, 32/32 autorización financiera en emuladores aislados; E2E de navegador y jornada integral de 19 etapas aprobados; `git diff --check` limpio. Las pruebas de Functions/Rules siguieron sin cambios de reglas comerciales ni permisos. El build mantiene avisos de tamaño de chunks/importación dinámica inefectiva; son de rendimiento, no fallos de compilación.

## Cierre completo de ESLint y verificación del candidato — 28-11-2026

- Punto de partida de esta ejecución: 199 errores y 9 advertencias (`npm run lint` con JSON en `.runtime/lint-start-cleanup.json`). Resultado final: **0 errores y 0 advertencias** con `npm run lint`. No se desactivaron reglas, severidades ni análisis de archivos legítimos. Se sustituyeron tipos dinámicos de Firebase, reportes, impresión, configuración B4 y vistas; se corrigieron dependencias de Hooks, capturas de errores, variables sin uso y los bloques de prueba vacíos. Typecheck y build pasan.
- Defectos reales detectados por el tipado: la ficha local cambiaba una encomienda `delivered` a `damaged` tras registrar incidencia posterior aunque el backend conservaba la entrega; se corrigió y se probó. El comprobante de rendición perdía sucursal y guías conciliadas; ahora usa el resultado del backend y tiene prueba. Los recibos de préstamos y multas leían `amountCents` fuera del objeto `payment` y podían mostrar importe cero; ahora utilizan los centavos confirmados por el backend y tienen regresión unitaria. El método `check` del pago de personal se presenta como cheque en el HTML en lugar de transferencia. No se cambiaron saldos, movimientos ni autorizaciones.
- Se eliminó una rama `else if` COD que el primer `if (requiresCodPayment)` cubría completamente; no se alteró ningún flujo ejecutable de cobro. Ningún cliente envía los campos de esa antigua excepción. La eventual entrega COD sin cobro requiere definición comercial explícita; este candidato no la permite.
- Pruebas actuales: 109/109 unitarias; 206/206 Functions; 37/37 Rules; 32/32 autorización financiera; 18/18 pruebas dirigidas de reportes. Once E2E aislados aprobaron: Caja, entrega/COD, Pasajes, navegador/permisos, Soporte, tutorial, jornada integral de 19 etapas, seguridad de usuarios, reportes/exportaciones, plantillas de tickets y configuración B4. `git diff --check` limpio. Los emuladores usaron Node 22 y datos ficticios; no se ejecutaron pruebas contra producción.
- El build mantiene avisos no bloqueantes de chunks mayores a 500 kB y de importación dinámica inefectiva de `configService.ts`. La impresión física, versión desplegada, Functions/reglas desplegadas y respaldo recuperable siguen sin verificar. La publicación continúa bloqueada hasta comprobar respaldo/restauración, desplegar una versión identificable y probar impresoras reales.
- `git fetch origin main` confirmó nuevamente `baa680571e90e88ece93f68101bd7c2d570015b4`; rama `codex/final-delivery-integration`. El candidato tiene 107 archivos modificados y 16 nuevos sin commit, enumerados arriba. Los otros seis worktrees se conservaron sin edición. No hubo commit, push, merge, rebase ni deploy.

## Confirmación de permisos y acceso Firebase — 28-11-2026

- El compañero confirmó conservar dos comportamientos de `main`: Secretaría consulta multas de todas las categorías sólo en su sucursal autorizada, incluido Transporte; el Afiliado administrador operativo conserva su alcance actual, condicionado a la designación y sucursales registradas. No se amplían reglas ni se asignan roles por pertenecer a la Directiva anual.
- `firebase login:list` indicó `No authorized accounts` y `firebase projects:list --json` devolvió `Failed to authenticate`. La propiedad institucional del proyecto no equivale a una sesión CLI. Ningún estado remoto de Functions, reglas, índices, MFA o respaldos quedó verificado en esta ejecución. Se requiere que el propietario inicie sesión interactivamente en su equipo; no compartir tokens ni claves por chat.

## Validación final por rol sobre el candidato — 28-11-2026

- El código define ocho roles de sesión: `secretaria`, `tesoreria`, `directiva_admin`, `afiliado`, `afiliado_admin`, `encargado_agencia`, `conductor` y `soporte_pachax`. Los trabajadores son registros laborales; no constituyen un noveno rol de acceso. La Directiva anual tampoco asigna roles automáticamente.
- No se modificaron Firestore Rules, Storage Rules ni políticas financieras. `isOperationalAdmin` exige al Afiliado administrador activo con ambas sucursales en su perfil autoritativo. La callable de Secretaría devuelve sólo la proyección de ventanilla de su sucursal; alertas de multas incluyen Transporte por decisión confirmada.
- Sobre este contenido aprobaron: lint 0/0, typecheck, build, 109/109 unitarias, 206/206 Functions, 37/37 Rules, 32/32 autorización financiera, 6/6 consultas de Secretaría y 18/18 reportes. E2E aislados de Caja, entrega/COD, Pasajes, navegador/permisos, Soporte, seguridad de usuarios, tutorial y jornada integral de 19 etapas aprobaron (8/8). No se detectó una autorización incorrecta nueva ni se alteraron datos de producción.
- El resultado local no certifica permisos, MFA ni respaldos realmente desplegados: la CLI de Firebase carece de cuenta autorizada. La comprobación remota sigue pendiente del inicio de sesión interactivo del propietario.

## Comprobaciones que debe hacer el responsable con acceso

1. Firebase Console, proyecto `expreso-punata-dev` (confirmar que es el realmente usado) → Firestore Database → Scheduled backups / Backups: anotar ID, fecha, alcance, estado `READY`, retención y agenda; verificar también PITR. Cloud Storage → Buckets → `pachax-expreso-phase1-backup-00f7eeda9c` → Objects: inventariar exports y metadatos sin descargar datos personales al repositorio. Una copia antigua o un objeto no acreditan recuperación.
2. Con autorización administrativa y costos aprobados, restaurar una copia `READY` en base nombrada o proyecto aislado, nunca sobre `(default)` operativo; comparar colecciones, conteos, documentos de muestra e índices. Registrar resultado y procedimiento de limpieza de la base aislada. Firestore por sí solo no restaura Auth, Storage, Rules, Functions ni variables: inventariar/exportar estos elementos por separado de forma segura.
3. Firebase Console → Authentication → Users y Sign-in method/MFA: comprobar usuarios iniciales, claims/roles mediante procedimiento autorizado y MFA de Soporte; Firestore → Rules/Indexes: comparar con `firestore.rules` y `firestore.indexes.json`; Storage → Rules: comparar con `storage.rules`; Functions: inventariar funciones, región, versión y runtime Node. El código declara Node 22, pero no se verificó el runtime desplegado.
4. Vercel, cuenta/equipo propietario → proyecto asociado a `expreso-punata.vercel.app` → Domains/Deployments: registrar deployment ID activo, commit, rama, fecha, estado, logs y URL; Settings → Git/Build and Deployment/Environment Variables: cotejar repositorio, comando de build y nombres de `VITE_FIREBASE_*` y `VITE_USE_FIREBASE_EMULATORS`, sin copiar valores secretos. Confirmar en la URL pública una marca de versión/asset del commit final.

## Publicación controlada, sólo tras autorización

1. Titular Firebase: confirmar respaldo reciente y restore ensayado; si falla, detener publicación y resolver recuperación.
2. Compañero y responsable Git: comparar y aprobar diffs locales de todos los worktrees; si hay cambio no incorporado, resolverlo en una copia aislada y repetir pruebas afectadas.
3. Responsable Git: seleccionar sólo los 123 archivos listados, revisar secretos y `git diff --check`, crear commit identificable y PR; integrar con revisión y pruebas sobre el commit final. Si hay conflicto, no sobrescribir trabajo local; resolver por funcionalidad. El compañero confirmó conservar la visibilidad de multas de Secretaría por sucursal y el alcance vigente del Afiliado administrador operativo; verificar ambos en el commit final.
4. Responsable Firebase: comparar proyecto real, rules/indexes y Functions con el commit final; publicar índices requeridos y esperar `READY`, luego reglas y Functions compatibles. Validar que `listSecretaryUnionOfficeData` y las otras llamadas nuevas existen antes de publicar el frontend. Si falla, mantener el frontend anterior y corregir backend.
5. Responsable Vercel: publicar el frontend del mismo commit en el proyecto correcto, con variables confirmadas; verificar deployment ID y alias público. Si falla, devolver el alias al despliegue anterior verificado y conservar el backend compatible.
6. Operadores autorizados de ambas agencias: verificar login/roles, apertura/cierre de Caja, encomienda con precio manual y bloqueo con Caja cerrada, COD/rendición, pasaje QR/chofer/liquidación, cuotas/préstamos/multas, saldos/reportes y tutorial. Conciliar movimientos sin crear datos ficticios no autorizados en producción. Ante fallo financiero: detener operaciones, preservar auditoría y diagnosticar; no restaurar Firestore automáticamente como reversión de código.
7. Operadores con impresoras reales: probar 58 y 80 mm según el equipo, guía cliente/agencia y PDF A5, ambos pasajes, recibos/cierre, etiquetas, reportes; comprobar ancho, márgenes, corte, importe, número, estado de pago, QR leído por teléfono, reimpresión y ausencia de movimientos nuevos al imprimir. Si falla, ajustar perfil/driver y repetir antes de entregar.

Referencias oficiales: https://docs.cloud.google.com/firestore/native/docs/backups , https://firebase.google.com/docs/firestore/manage-data/export-import , https://firebase.google.com/docs/cli/auth , https://vercel.com/docs/deployments , https://vercel.com/docs/project-configuration/project-settings .

## Adenda de infraestructura y permisos — 29-11-2026 (posterior a 8ef31aa)

Esta adenda sustituye las afirmaciones históricas de esta página sobre falta de sesión Firebase, ausencia de respaldo y falta de identificación del despliegue. El commit local `8ef31aae2ec4483c6a0fcbab158d165ca12cd856` no se modificó. Los cambios descritos son posteriores a ese commit y deben revisarse como una unidad antes de publicar.

- Firebase CLI autenticada en modo lectura; la web pública usa `expreso-punata-dev`. Se observaron 97 Functions Node 22 en `us-central1` y 22 índices desplegados coincidentes con el repositorio. El candidato exporta 99 Cloud Functions: las 97 existentes más `listSecretaryUnionOfficeData` y `getDriverCommissionOverview`, llamadas por la web. La segunda ya aparece en `origin/main` pero no en el inventario remoto; no hay evidencia del motivo exacto de su omisión. `manageUnionMember` tiene en este parche validaciones nuevas de duplicación de hijos y vínculos de conductor; sus pruebas cubren altas, edición y reasignación. Para el release conjunto se debe desplegar el codebase `default` completo de 99 Functions, sin proponer eliminación de las 97 existentes; una publicación parcial de sólo las dos nuevas dejaría cambios del candidato sin sincronizar.
- Se descargaron las reglas activas por Firebase Rules API sólo para comparar, en `.runtime/firestore-deployed.rules` y `.runtime/storage-deployed.rules` (excluidos de Git). Las únicas diferencias efectivas de Firestore están en lecturas de `financial_movements`, `driver_custody_accounts`, `driver_custody_records` y `driver_settlements`; `cash_shifts` queda semánticamente igual a producción. La propuesta conserva `isAdmin()`/`isTreasury()` de producción para el Afiliado administrador operativo vigente; Secretaría puede leer movimientos únicamente de su sucursal para su vista de Caja, y Secretaría/Encargado quedan limitados a sus sucursales en custodia. Ninguna de esas colecciones concede escritura directa. No cambian `union_members`, `union_dues`, multas, Soporte ni sus restricciones existentes.
- Storage difiere sólo en fotos de encomiendas: la propuesta comprueba con seguridad la existencia y bandera `storagePhotosEnabled`, el perfil autoritativo activo y la identidad/sucursal/conductor antes de lectura o creación de imagen. Mantiene el administrador operativo válido de ambas agencias y la prohibición de update/delete. No se amplía el acceso a Soporte ni afiliados normales.
- El backend de `getDriverCommissionOverview` fue ajustado para reconocer al Afiliado administrador operativo mediante la misma condición autorizada por main y Rules; los administradores limitados siguen rechazados. Para Tesorería limitada a una sucursal devuelve una proyección sumada de sus registros atribuidos, sin revelar el saldo global del conductor; si la consulta supera el límite seguro, falla explícitamente. La función devuelve importes devengados/pagados ya guardados y no recalcula la tarifa comercial. La función aún no está desplegada.
- MFA de Firebase Authentication está `DISABLED`. `verifySupportSession` exige en producción el claim real `firebase.sign_in_second_factor`, valida el token con revocación y, para cambios sensibles, `auth_time` reciente. La web usa `signInWithEmailAndPassword` y no contiene resolución de `auth/multi-factor-auth-required` ni enrolamiento TOTP/SMS. El módulo de Soporte falla cerrado en producción; habilitar MFA en consola sin implementar el flujo web y enrolar la cuenta autorizada no basta. Se requiere aprobación específica para modificar la configuración de Auth y la identidad de Soporte.
- Firestore `(default)` en `nam5`: backup diario, retención 14 días, PITR desactivado. Último backup `e00cccdd-9082-4496-828f-52e8cd89663a`, `READY`, snapshot `2026-11-29T21:54:02Z`, vence `2026-12-13T21:54:02Z`. La base `restore-check-20261124` existe desde el 24/11 y no acredita la recuperación del backup nuevo; no se tocó. La restauración debe crear una base con ID nuevo en `nam5`, con costo de restauración por tamaño de backup y almacenamiento/lecturas de la base adicional; requiere autorización específica y no puede usar `(default)` ni el ID existente.
- Vercel: proyecto `prj_BhLzVEchGhPJU6PDVN9sdV61xILL`, deployment publicado `dpl_5VqYb7rUriq2sooGY9h1hfQ2fD9o`, equipo `pachaxbo-8256s-projects`. La cuenta/conector actual recibe 403 y el navegador 404 del proyecto; no se verificaron variables ni build. Se necesita invitación al equipo o sesión de una cuenta integrante, respetando 2FA.
- Archivos de esta adenda que deben versionarse al aprobarla: `firestore.rules`, `functions/index.js`, `functions/test/commissionsAndConsumables.test.mjs`, `functions/test/unionMembersAndDues.test.mjs`, `tests/rules/firestoreRules.test.mjs` y este manifiesto. Excluir `.runtime/` y `tmp/` sin borrar su contenido. No hubo push, merge ni despliegue.
- Verificación posterior al parche: ESLint 0 errores/0 advertencias; typecheck y build aprobados; 109/109 unitarias; 206/206 Functions en la pasada completa que incluyó el arreglo de hijos; 19/19 pruebas dirigidas de reportes/comisiones después del último ajuste de consulta; 37/37 Rules de Firestore/Storage; 32/32 autorización financiera; recorrido integral E2E de 19 etapas aprobado en emuladores aislados; `git diff --check` limpio. La suite completa de Functions no se repitió después del ajuste de proyección de comisiones porque la suite dirigida cubrió esa Function y el resto no cambió. El build conserva avisos no bloqueantes de chunks e importación dinámica. La restauración real, MFA con cuenta real, despliegue Vercel y pruebas físicas permanecen pendientes.

### Restauración aislada preparada, pendiente de autorización específica

1. Confirmar de nuevo que el backup `projects/expreso-punata-dev/locations/nam5/backups/e00cccdd-9082-4496-828f-52e8cd89663a` continúa `READY`, que pertenece a `(default)` y que el ID nuevo `restore-validation-20261129` no existe. No reutilizar `restore-check-20261124`.
2. Obtener aprobación explícita para crear una base nueva y pagar restauración/almacenamiento/lecturas. La cuenta ejecutora debe disponer de permisos de administración de Firestore y restauración de backups; `roles/datastore.owner` cubre la administración, mientras `roles/datastore.backupsViewer` solo permite lectura. Los costos se calculan por tamaño del backup y uso posterior de la base; el API consultado no devolvió `sizeBytes`, por lo que no se dispone de estimación monetaria confiable.
3. Solo tras la aprobación, ejecutar desde la carpeta del candidato: `firebase firestore:databases:restore --project expreso-punata-dev --backup projects/expreso-punata-dev/locations/nam5/backups/e00cccdd-9082-4496-828f-52e8cd89663a --database restore-validation-20261129`. Verificar que el comando requiere un ID nuevo y detenerse si propone operar sobre `(default)`.
4. Esperar estado `READY`, cotejar conteos por colección, sumas financieras y muestras de IDs sin imprimir datos personales; revisar índices e IAM de la base restaurada. No eliminar automáticamente la base aislada: documentar resultado, costos y pedir autorización para su limpieza. Auth, Storage, Rules, Functions, variables, claims y políticas TTL requieren respaldo/comprobación separados.

Referencias: https://firebase.google.com/docs/firestore/backups , https://firebase.google.com/docs/firestore/pricing , https://firebase.google.com/docs/auth/web/totp-mfa .

## Adenda de cierre MFA e hijos — 30-11-2026 (posterior a 8ef31aa)

El commit `8ef31aae2ec4483c6a0fcbab158d165ca12cd856` permanece intacto. `origin/main` se comprobó de nuevo en `baa680571e90e88ece93f68101bd7c2d570015b4`. Esta adenda sustituye la frase anterior que indicaba que la web carecía de flujo MFA: el flujo web TOTP ya está implementado localmente, pero **todavía no está operativo en Firebase real**.

- Configuración consultada en modo lectura para `expreso-punata-dev`: subtipo de Auth `FIREBASE_AUTH`, `multiFactorConfig.state = DISABLED`. El SDK Web instalado es Firebase `12.19.0` y Admin `13.10.0`; la documentación oficial requiere Web modular >= `9.19.1`, Admin >= `11.6.0` e Identity Platform para TOTP. Activar Identity Platform puede alterar facturación por usuarios activos; TOTP no envía SMS, pero deben revisarse facturación y límites del proyecto antes de habilitar. No se actualizó la configuración ni se inscribieron usuarios reales. Fuentes: https://firebase.google.com/docs/auth/web/totp-mfa y https://cloud.google.com/identity-platform/pricing .
- La web ahora resuelve el reto oficial `auth/multi-factor-auth-required`, solicita el código TOTP y conserva el reto para reintentos. La puerta web de Soporte exige un token cuyo `firebase.sign_in_second_factor` sea TOTP; sin factor presenta un registro con correo verificado, reautenticación por contraseña, QR/clave temporal en memoria y confirmación con el método oficial. Tras inscribir, cierra sesión para exigir un ingreso con segundo factor. Ofrece reautenticación antes de cambios sensibles; el backend mantiene su requisito de segundo factor auténtico, verificación de token revocado y `auth_time` reciente. No se almacenan códigos ni secretos en Firestore, logs o almacenamiento propio; tampoco existen códigos de recuperación personalizados. El bypass de interfaz en Emulator se limita a `isEmulatedEnvironment`, donde el backend existente también simula MFA; se debe confirmar `VITE_USE_FIREBASE_EMULATORS=false` en Vercel antes de publicar.
- El Auth Emulator de la versión instalada no reproduce el enrolamiento/inicio de sesión TOTP real. Se probó el formulario de login con reto simulado, códigos erróneo/caducado, credencial inválida, reintento, cancelación, rol ordinario y vistas 1440/390 px; las 4 pruebas unitarias nuevas verifican formato, detección de reto y uso del resolver. La inscripción, reautenticación y token TOTP reales requieren Identity Platform habilitado y una cuenta controlada tras aprobación específica; no deben declararse probados en producción. Las acciones sensibles de Soporte continúan cerradas en Firebase real hasta completar ese paso.
- El E2E aislado de hijos recorre alta de afiliado, alta/edición de hijo, vínculo de conductor, persistencia tras recarga, rechazo de CI duplicado, vínculo a otro afiliado y denegación a Secretaría/afiliado normal. Detectó que la cabecera del extracto quedaba fuera de la pantalla al centrar un modal más alto que el viewport; el contenedor ahora comienza arriba y permite desplazarse. Las capturas de 1440/390 px y la aserción de cabecera visible comprueban la corrección. La ficha y formulario móvil caben en 390 px. Las pruebas usan sólo el proyecto `demo-expreso-punata-finalization`.
- `storagePhotosEnabled` no existe aún en el documento oficial de configuración consultado en modo lectura; las reglas Storage ya desplegadas exigen la bandera verdadera. La propuesta del candidato no bloquea un flujo antes permitido por ese motivo. Una prueba nueva comprueba que `true` habilita una foto legítima de Punata y bloquea sucursal ajena/inactivo, y que `false` vuelve a bloquear la creación. La habilitación efectiva de fotos exige revisar también las banderas de frontend y Functions; no se hizo ningún cambio de configuración real.
- Archivos modificados después de `8ef31aa`: `docs/MANIFIESTO_INTEGRACION_2026-11-28.md`, `firestore.rules`, `functions/index.js`, `functions/test/commissionsAndConsumables.test.mjs`, `functions/test/unionMembersAndDues.test.mjs`, `scripts/run-isolated-firebase-tests.mjs`, `src/app/App.tsx`, `src/modules/auth/AuthContext.tsx`, `src/modules/auth/LoginView.tsx`, `src/modules/union/UnionMembersView.tsx`, `tests/rules/firestoreRules.test.mjs`, `tests/rules/storageRules.test.mjs`. Archivos nuevos necesarios: `src/modules/auth/totpMfa.ts`, `src/modules/support/SupportMfaGate.tsx`, `tests/e2e/fixtures/totp-login.html`, `tests/e2e/fixtures/totpLoginHarness.tsx`, `tests/e2e/runAffiliateChildrenJourney.mjs`, `tests/e2e/runSupportTotpSimulation.mjs`, `tests/unit/totpMfa.test.ts`. Excluir `.runtime/`, `tmp/`, capturas, logs y Node 22 portátil. Esta adenda corresponde a un commit local posterior al candidato; no hubo push, merge, PR ni despliegue.
- Pruebas de este cierre: ESLint 0 errores y 0 advertencias; typecheck y build aprobados (avisos ya conocidos de bundles/importación dinámica); unitarias 113/113; Functions 207/207; Firestore/Storage Rules 38/38; autorización financiera 32/32. E2E aislados aprobados: hijos, MFA simulado, Soporte, usuarios y permisos, recorrido integral de 19 etapas, ciclo de Caja y ciclo de entrega/COD/custodia. El recorrido integral concilió comisiones, cuotas y reportes; la suite de Functions verificó proyección de comisiones y permisos por sucursal. `git diff --check` limpio. Las pruebas fallidas durante el desarrollo fueron errores del nuevo harness visual (selector y desplazamiento) y descubrieron el modal alto realmente cortado; tras corregirlo, el recorrido final aprobó con clics normales.

### Activación pendiente, sólo tras autorización específica

1. Confirmar plan de facturación y aprobar la actualización de Firebase Authentication a Identity Platform en `expreso-punata-dev` y la habilitación de TOTP MFA mediante `multiFactorConfig.providerConfigs` (ventana `adjacentIntervals` a definir con el responsable de seguridad). Mantener SMS deshabilitado salvo decisión separada; el frontend de Soporte exige TOTP.
2. Publicar primero el código compatible y comprobar proyecto, dominio y `VITE_USE_FIREBASE_EMULATORS=false`. Después, con acceso de propietario, habilitar Identity Platform/TOTP. Usar una cuenta de Soporte controlada, con correo verificado, para inscribir el autenticador y probar contraseña+TOTP, código inválido/caducado, reautenticación y la denegación directa sin segundo factor. No inscribir ni modificar una cuenta real antes de la aprobación.
3. Conservar el procedimiento administrativo de recuperación de cuenta mediante Firebase Auth y la identidad del propietario; no improvisar códigos de recuperación. La restauración aislada del backup READY, acceso al equipo Vercel e impresoras físicas siguen pendientes de sus autorizaciones/verificaciones previas.
