# Expreso Punata — verificación para entrega del 28-11-2026

Estado de esta copia: `codex/final-delivery-integration`, base `baa6805` (`origin/main` al 28-11-2026). Se aplicó el diff local de `codex/mandatory-cash-shipment-gate` y se añadieron las correcciones, pruebas y documentación descritas en el manifiesto. Los cambios siguen locales; no representan la versión publicada.

## Verificado mediante automatización local

- [x] Inicio de sesión y navegación con Secretaría, Tesorería, Directiva, Afiliado y Soporte en Firebase Emulator aislado.
- [x] Secretaría consulta nombres, números de afiliado y cuotas de su sucursal por una Cloud Function limitada; no lee directamente `union_members` ni `union_dues`. Alertas de deudas y operaciones autorizadas siguen disponibles.
- [x] Apertura/cierre de Caja, bloqueo de encomienda nueva para Secretaría con Caja cerrada, precio manual, entrega, COD, custodia, pasajes QR, validación de conductor, liquidaciones, cuotas, préstamos, multas, reportes y tutorial: recorridos críticos de la auditoría anterior y pruebas dirigidas de esta copia.
- [x] Soporte PACHAX: diagnóstico, revisión auditada, limpieza sintética y recuperación dentro del Emulator.
- [x] Gestión de usuarios, configuración B4, plantillas de tickets y navegación con precio manual mediante E2E aislados.
- [x] En esta copia integrada, tras la limpieza completa de ESLint: lint sin errores ni advertencias, typecheck, build, 109/109 unitarias, 206/206 Functions, 37/37 Firestore/Storage Rules, 32/32 pruebas de autorización financiera, 18/18 pruebas dirigidas de reportes y `git diff --check`. Se ejecutaron de nuevo once E2E relevantes sobre el código actualizado. Tras integrar en un commit final deberán repetirse los controles afectados por cualquier resolución de conflictos.
- [x] Veintiún guiones E2E de veinticuatro en esta copia: los diez críticos previos, siete antiguos adaptados al comportamiento actual, preview local, jornada autenticada, navegación/precio manual y ciclo logístico. B4 detectó una carrera al cambiar de área durante la carga inicial; se corrigió y pasó dos repeticiones. Los tres guiones `runSimpleTransfer*` verifican el rechazo de la función simplificada actualmente desactivada; las aserciones históricas siguen disponibles detrás de `SIMPLE_SHIPMENT_TRANSFER=true` y no se ejecutaron como flujo activo.
- [x] Los siete guiones antiguos y el preview local corrieron contra emuladores aislados y datos ficticios. Se actualizaron supuestos obsoletos de `/demo`, roles, selectores, Firebase project ID y rutas de evidencia. Los recorridos de jornada, reportes y tutorial también comprobaron vistas móviles.
- [x] Auditoría digital dirigida de impresión: 20/20 pruebas de motor, plantillas, pasajes y etiquetas; PDF de guía A5 de una página, 15 campos, QR y 39 posiciones sin desbordes ni superposiciones. Se quitó del PDF el aviso fijo de "prueba en desarrollo" y la auditoría volvió a pasar. El manifiesto actualizado está en `MANIFIESTO_INTEGRACION_2026-11-28.md`.

## Verificado en producción

- [ ] Versión exacta de Vercel, commit y correspondencia con Firebase Functions: sin acceso al proyecto desde la conexión de solo lectura disponible. La URL pública sirvió `index-BBOHXTQG.js` el 28-11-2026; no contiene `listSecretaryUnionOfficeData`, presente en el build integrado actual `index-DS-IN-gC.js`. Por tanto, la corrección de Secretaría aún no está publicada, aunque el commit exacto sigue desconocido.
- [ ] Reglas e índices realmente desplegados, Functions, Auth y MFA: Firebase CLI local no está autenticada. El repositorio declara Node 22 para Functions y contiene reglas e índices.
- [ ] Respaldo reciente y recuperable de Firestore: no confirmado. La documentación interna acredita un export del 22-11-2026, pero no una copia actual ni una restauración ensayada.

## Comprobación manual del cliente o desarrolladores

- [ ] Confirmar usuarios iniciales, sucursales, roles, MFA de Soporte y ausencia de cuentas de prueba en producción.
- [ ] Crear/verificar respaldo reciente con estado correcto y ensayar restauración en una base aislada; registrar fecha, alcance y responsable. No restaurar sobre la base operativa.
- [ ] Integrar esta copia sin arrastrar `.runtime/`, `tmp/`, PDF/capturas/logs de prueba; revisar junto con el compañero los archivos compartidos `functions/index.js`, `src/app/App.tsx`, `src/modules/union/UnionMembersView.tsx` y `src/services/unionService.ts`. El lint global terminó con 0 errores y 0 advertencias, sin reducir reglas. El cierre de sesión conserva estado ante rechazo de Firebase; tiene prueba unitaria de transición y reintento, además de cierres normales E2E. La inyección de fallo de Firebase en navegador sigue sin verificarse.
- [ ] Publicar en orden: respaldo verificado, integración revisada, reglas/índices y Functions de Firebase, frontend de Vercel; comprobar que ambos despliegues corresponden al mismo commit. Preparar reversión de frontend y Functions, y restauración de datos por separado.
- [ ] Con usuarios reales autorizados y montos de prueba acordados, comprobar apertura y cierre de Caja, encomienda con Caja inicialmente cerrada, COD y rendición, pasaje QR, validación de chofer, entrega de efectivo, cuotas/préstamos/multas, reportes y tutorial. Conciliar movimientos y saldos antes de operar.
- [ ] Probar en las impresoras físicas los tres comprobantes de encomienda, dos de pasajes, reimpresiones, márgenes, códigos y lectura de QR.

## E2E pendientes

Tres guiones apuntan a producción: `captureProductionLiveDemo.mjs`, `runProductionLiveCheck.mjs`, `runTutorialLiveCheck.mjs`. No se ejecutaron con datos ficticios locales, ni se hicieron cambios en producción. `runPreviewBrowserCheck.mjs` se adaptó y pasó con un servidor local; la identidad y operación del deployment Vercel siguen pendientes de verificación externa.

Siete guiones antiguos ya se adaptaron y pasaron: `runAdministrativeFollowup.mjs`, `runDemoAndTutorialLiveCheck.mjs`, `runPaymentChoicesCheck.mjs`, `runReportsVerification.mjs`, `runSimpleTransferAuthenticatedBrowser.mjs`, `runSimpleTransferDemo.mjs`, `runSimpleTransferEmulator.mjs`. Los tres últimos conservan sus comprobaciones del traslado simplificado para una futura activación; la configuración vigente sólo verifica su bloqueo seguro y el flujo logístico vigente se cubrió con otro E2E.

Hallazgo a decidir con el responsable de negocio: La rama `else if` de excepción COD sin cobro era inalcanzable desde `origin/main` y se retiró del candidato sin cambiar el flujo ejecutable. Ningún cliente envía esos campos; el cobro COD normal pasó sus pruebas. No se habilitó una entrega COD gratuita. Si se espera un flujo excepcional, definir autorización, justificación, estado y trazabilidad antes de permitirlo.

**Decisión:** copia local preparada para revisión de integración, con bloqueo de entrega por respaldo recuperable no confirmado, versión publicada desconocida e impresión física pendiente.

## Procedimiento de publicación cuando se autorice

1. El responsable de Firebase confirma el proyecto correcto, el respaldo reciente, su alcance y fecha. Ensaya restauración en una base aislada y compara conteos y muestras. Conserva por separado configuración, reglas, índices, identidades y asignaciones de Auth, y archivos de Storage: un export de Firestore no los restaura por sí solo.
2. Revisar el diff de `codex/final-delivery-integration` frente a `origin/main`, incluidos los 16 archivos nuevos. Verificar con el compañero cualquier cambio simultáneo en `functions/index.js`, Afiliados, Caja y Soporte. Excluir `.runtime/`, `tmp/`, dependencias enlazadas, perfiles de navegador, capturas y PDFs ficticios.
3. Integrar mediante Git solo después de la revisión y repetir typecheck, build, unitarias, Functions, Rules, autorizaciones financieras y recorridos críticos sobre el commit definitivo.
4. El responsable de Firebase compara reglas e índices desplegados con `firestore.rules`, `storage.rules` y `firestore.indexes.json`; despliega los índices y reglas necesarios, comprueba su estado, luego despliega Functions con Node 22. Incluir `listSecretaryUnionOfficeData` y comprobar que el frontend y backend usan el mismo contrato. No cambiar roles ni reglas comerciales.
5. Publicar el frontend en el proyecto Vercel correcto con las variables requeridas, sin exponer sus valores. Registrar ID de despliegue y commit; comprobar que la URL pública sirve esa versión, no solamente que responde HTTP 200.
6. Con cuentas autorizadas de ambas agencias: iniciar sesión, comprobar acceso por rol, abrir/cerrar Caja, registrar una encomienda con precio manual y Caja inicialmente cerrada, completar una operación COD y una rendición, vender/verificar/validar un pasaje QR, conciliar movimientos y revisar reportes. Usar importes controlados y evitar datos ficticios en producción.
7. En impresoras físicas probar guía de encomienda y sus copias, manifiesto, constancia de entrega, dos tickets de pasajes, recibos de cobro/aporte/préstamo/multa, cierre de Caja, rendición y comisión, reportes/padrón, documentos de personal, gastos y etiqueta patrimonial. Para cada formato comprobar márgenes, legibilidad, corte, número, fecha, importe, estado de pago, QR legible y reimpresión.
8. Si falla el frontend, reasignar el alias de Vercel al despliegue anterior verificado. Si falla una Function, publicar la revisión anterior compatible; no revertir datos financieros a ciegas. Si hay corrupción de datos, detener operaciones, preservar evidencias y usar el respaldo y procedimiento de restauración ensayados bajo control del responsable de Firebase.
