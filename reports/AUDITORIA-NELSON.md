# Expreso Punata · Reunión operativa con Nelson
**10 de diciembre de 2026 · Bolivia.** Base publicada b04a014e88d4c28a464ea46547c419299568f279. Las correcciones de este informe están en codex/auditoria-nelson. La verificación combina lectura de código, consultas de metadatos en Production y operaciones sintéticas en Firebase Emulator Suite.

## I. Cómo se usa el sistema

La columna de acceso describe la navegación. Un botón visible no acredita permiso de escritura. Secretaría tiene una vista de oficina restringida. Directiva administra, Tesorería cumple funciones financieras, el encargado opera por agencia y el conductor trabaja sobre asignaciones. Afiliado y administrador de afiliados tienen facultades distintas. Los permisos por acción y por estación requieren comprobar perfil activo, rol y agencia en el servidor.

|Menú y acceso visible|Datos, operación y alcance|Registro, efectos y salida|
|---|---|---|
|Encomiendas · Secretaría, encargado, Directiva|Seleccionar origen y destino, identificar remitente y destinatario, bultos, peso, importe y condición. Emitir guía, seguir por código y entregar previa identificación.|shipments, counters, shipment_contacts, shipment_notifications, incidencias y bitácora. El pago en origen se refleja en caja. Guía de cliente/agencia y constancia de entrega. Un nombre de cliente no identifica una guía.|
|Pasajes / Validar pasajes · oficina, Directiva, Tesorería y conductor según acción|Ruta, fecha de viaje, móvil, conductor, pasajeros, cantidad y tarifa. La oficina verifica QR y el conductor valida uso.|passenger_ticket_operations, passenger_ticket_validations, counters de pasajes y financial_movements. El uso y la entrega de fondos tienen estados propios. Copia de oficina y ticket para conductor.|
|Módulos de Almacén · Secretaría, encargado y Directiva|Ubicar una guía recibida en estante de destino. Registrar ubicación, condición y fotografía cuando corresponde.|shipments, estantes y evidencia en Storage. La entrega libera ubicación. No confundir bultos de clientes con insumos de la agencia.|
|Despachos y Ruta · oficina y conductor|Agrupar guías de la misma ruta, elegir móvil y conductor, confirmar custodia y recibir bultos. Registrar diferencias.|manifests, vehicles, shipments e historial. Imprime manifiesto. La asignación logística y el ingreso en caja se producen en momentos distintos.|
|Encomiendas asignadas · conductor con transferencia simplificada|Ver carga propia, aceptar custodia y completar acciones de entrega autorizadas.|Manifiesto, entrega, driver_custody_accounts y driver_custody_records si cobra. Al rendir genera driver_settlements, movimiento y comprobante.|
|Caja del Turno · Secretaría, encargado, Tesorería y Directiva según acción|Abrir con fondo inicial, registrar ingresos/egresos por método, contar denominaciones, cerrar y consultar movimientos.|cash_shifts, financial_movements y cash_shift_active_locks. El candado combina UID y agencia. El cierre imprime arqueo. Un pago QR afecta ventas pero no efectivo físico.|
|Afiliados & Aportes · Secretaría, Tesorería, Directiva y afiliado administrador según perfil|Registrar número, identidad, categoría, datos de contacto y agencia. Consultar padrón y estado de cuenta.|union_members, hijos y obligaciones vinculadas por identificador. La ficha y el estado de cuenta agrupan datos sensibles.|
|Cuotas y Mensualidades · dentro de Afiliados|Emitir obligación por afiliado y período. Cobrar por importe, método y turno. Consultar saldo, historial y reimprimir pago.|union_dues/{id}/payments, financial_movements, counters, idempotency_keys, audit_logs. Recibo de mensualidad. La consulta del saldo actual no sustituye al saldo al pagar.|
|Préstamos · Afiliados|Seleccionar afiliado, capital, condiciones y cuotas. Desembolsar y registrar amortizaciones.|union_loans, cuotas y pagos. Desembolso y recuperación tienen efectos diferentes en caja. Comprobante de pago comparte el motor de recibos.|
|Multas · Afiliados; acceso directo de Secretaría|Afiliado, fecha, importe, motivo y categoría. Cobrar total o parcialmente y consultar pagos individuales.|union_fines, pagos, caja y auditoría. El recibo se reconstruye a partir del pago. La pantalla de reimpresión rechaza saldo histórico irreconstruible.|
|Deportes · Afiliados|Crear jornada, marcar asistencia, registrar solicitud y decisión de justificación y completar jornada.|union_sports_events y participantes. Las ausencias pueden originar multas. Una justificación requiere considerar si existe pago previo.|
|Transporte y Conflictos · Multas|Elegir la categoría al registrar una sanción. Consultar al afiliado y cobrar en el mismo flujo que Deportes y Otros.|union_fines, movimiento y recibo. No hay una operación independiente de transporte sindical o mediación en estos dos conceptos.|
|Deudas · Afiliados|Consultar alertas por afiliado y obligaciones pendientes.|Cruza cuotas, multas, préstamos y vencimientos. La alerta es una consulta. Registrar el pago en la obligación fuente.|
|Directiva · Afiliados|Gestionar composición y año de directiva con miembros identificados.|union_boards. Historial por gestión. Administración institucional.|
|Comisiones · Despachos o Comisiones de conductores; Devengos de la agencia para afiliado administrador aprobado|Consultar devengos por conductor y origen financiero y liquidar según regla institucional.|driver_commission_records, driver_commission_accounts, driver_commission_vouchers y egreso. Imprime vale. Evitar sumar devengo y pago como dos gastos.|
|Personal & Gastos · encargado, Tesorería y Directiva|Registrar trabajadores, salarios y anticipos. Gestionar gasto, categoría, monto y autorización.|union_workers, union_worker_payments, union_expenses, expense_authorizations y caja. Recibo de personal y vale de egreso.|
|Inventario / Bienes Fijos · encargado, Tesorería y Directiva|Registrar activo, valor y ubicación, altas/bajas, documentos físicos; controlar entradas y consumo de insumos.|fixed_assets, fixed_asset_batches, physical_inventory_documents, branch_consumables y consumable_movements. Etiquetas de activos. Stock por agencia.|
|Reportes & Estadísticas / Reporte del día|Elegir período y agencia autorizada; aplicar filtros según informe. Secretaría tiene consulta diaria y el conductor un alcance específico.|Proyecciones sobre guías, movimientos, turnos, custodia, padrón, obligaciones, personal y activos. Reportes y exportaciones. Una guía puede aparecer en dos consultas logísticas.|
|Configuración · Directiva y editores técnicos según acción|Usuarios y roles, configuración institucional, tarifas, estación, impresoras y plantillas.|users, system_config, documentos de configuración y ticket_templates. Versionado y restauración de plantillas. La estación tiene perfil de impresión propio.|
|Centro de Soporte · identidad técnica|Consultar resumen y diagnóstico; editar campos institucionales autorizados y gestionar diagnósticos con auditoría.|Historial de configuración y diagnósticos. El inventario de limpieza tiene controles específicos de entorno. Véase sección VI.|

## II. Solicitudes de Nelson

El padrón, la categoría, las cuotas mensuales y el registro de pagos con saldo existen. Para la demostración conviene mostrar un pago parcial y reimprimirlo después del segundo abono. Las pruebas de Secretaría distinguen efectivo, QR y transferencia, exigen turno autorizado y comprueban los movimientos fuente. La emisión de cuotas y la sanción deportiva se tratan en las pruebas de Functions; el anexo de resultados identifica las que terminaron. Transporte y Conflictos ya clasifican multas. Una nueva pantalla solo tendría sentido si Nelson identifica otra operación que deba registrar.

## III. Comprobantes

En Production, mensualidades usa **member_due_receipt** y multas usa **payment_receipt**, también utilizado por préstamos y cobros ordinarios. En la rama de auditoría, **union_fine_receipt** guarda la presentación de multas bajo una clave propia. Comparte el motor, el editor y el historial existentes. Un selector muestra Deportes, Transporte, Conflictos y Otros. La mensualidad tiene su propia tarjeta. Las modificaciones al estilo de multa requieren publicar tanto el frontend como la Function de plantillas.

La impresión se solicita después de confirmar el cobro. Número, importe y método proceden del pago. Las multas incorporan categoría, motivo, cobrado y saldo. El diseño térmico usa el logotipo oficial y tiene rutas de 58 y 80 mm. El ajuste de ancho y la vista HTML no certifican alimentación de papel, márgenes efectivos del controlador ni autocorte de una Rongta. Para registros antiguos sin agencia fiable hace falta revisar el documento fuente. La rama impide emitir una multa con una agencia de pago desconocida.

## IV. Despachos y transferencia

La compilación pública expone ambas banderas VITE en true. La Function de salida desplegada tiene SIMPLE_SHIPMENT_TRANSFER=true. Con ambas opciones se habilita el flujo por guía y se mantiene visible Despachos. ShipmentTransfer solicita conductor, vehículo y constancia al salir. Remite origen/destino de la guía. La recepción envía identificador de manifiesto, bultos, condición y observación. confirmShipmentDeparture y confirmShipmentReception delegan en createDispatch y receiveDispatch para una sola guía. ShipmentCustody se apoya en las asignaciones del conductor. La foto/ubicación, la entrega, el COD, la rendición y la comisión conservan sus propios registros. La selección anticipada al crear y el modo exacto de uso por turno quedan para demostración con el personal.

|Alternativa|Operación y trazabilidad|Dinero, complejidad y migración|
|---|---|---|
|A. Mantener Despachos|Una salida puede agrupar varias guías. El manifiesto deja constancia de carga y discrepancias.|Menor cambio técnico. Añade una pantalla a la tarea de ventanilla. Adecuado si se opera por vehículo o viaje.|
|B. Usar la pantalla de Encomiendas|Salida por guía con conductor responsable, custodia y recepción enlazadas al manifiesto interno.|Recomendación para un piloto si el trabajo se organiza por guía. Menor riesgo contable que migrar. Medir repetición de captura y probar comisiones, rendiciones y reportes antes de ocultar Despachos.|
|C. Transporte independiente por guía|Habría que reconstruir agrupación, aceptación, incidencias y referencias históricas.|Mayor complejidad. Exige definir reglas financieras, equivalencias históricas, migración reversible y conciliación por viaje. Sin autorización de implementación.|

## V. Dos agencias y conciliación

|Escenario aislado|Resultado con fuente|
|---|---|
|Arqueo individual|Fondo Bs 100 + efectivo Bs 15 − egreso Bs 10 = Bs 105. Ventas Bs 35 incluyen QR Bs 20. Diferencia Bs 0 y candado liberado. runCajaLifecycle.mjs.|
|Salida de Punata y recepción en Cochabamba|Dos guías PUN, tres bultos y 20,5 kg. Origen cobró Bs 15 y declaró COD Bs 20 pendiente. Conductor aceptó custodia; Cochabamba recibió y ubicó en almacén. runLogisticsLifecycle.mjs.|
|Cobro en destino y rendición|Cochabamba abrió con Bs 50 y recibió Bs 39 de COD de ventanilla: gaveta Bs 89. Otros Bs 30 cobrados en ruta quedaron bajo custodia. Rendiciones Bs 10 y Bs 20 dejaron custodia en cero y gaveta en Bs 119. runDeliveryAndCodLifecycle.mjs.|
|Reporte logístico con ambas direcciones|Dos guías fuente, una por sentido, tres bultos, Bs 85 facturados, Bs 50 pagados y Bs 35 de COD pendiente. Es prueba de consulta bidireccional; la emisión operativa en sentido inverso es un escenario diferente.|
|Caja y finanzas|El fixture de B2 separa Bs 60 comerciales, Bs 50 aportes, Bs 40 remesa y Bs 15 egresos. Neto operativo del fixture Bs 95. El reporte deduplica por ID documentos con dos fechas.|
|Candados|Funciones operativas, reglas y cashService emplean cash_shift_active_locks con UID y agencia. El antiguo nombre cash_active_locks no aparece en la búsqueda del código versionado. La búsqueda no inventaría colecciones reales.|
|Reglas|38 pruebas aisladas de Firestore/Storage aprobadas. Las proyecciones con Admin SDK necesitan controles adicionales en cada callable. El anexo ubica las operaciones; una entrada allí no es certificación del permiso.|
|Reintento de mensualidad|Dos claves distintas para dos cobros parciales con el mismo saldo observado. La regresión exige un pago, saldo Bs 40 y un movimiento de Bs 10. Repetir la clave ganadora devuelve el mismo recibo.|

Distinguir cuatro ejes al leer resultados. **Origen** cuenta emisiones. **Destino** cuenta recepciones y entregas. **Agencia recaudadora** se toma del movimiento. **Operador** debe corresponder a la acción consultada. B1 consulta guías por participación en la ruta; su importe de guías pagadas puede figurar en ambas agencias. Para el ingreso por caja consultar movimientos por agencia del cobro. Los resultados de exportación, revisión de históricos y condiciones de carrera no ejercitados se identifican en la sección de cobertura.

## VI. Hallazgos y Soporte

|Prioridad · módulo|Causa, caso concreto e impacto|Corrección y estado|
|---|---|---|
|CRÍTICO · mensualidades|UnionMembersView generaba una nueva clave en cada confirmación. Si se pierde la respuesta a un abono parcial y sigue existiendo saldo suficiente, un reintento puede registrar otro movimiento.|Clave estable para el intento en el formulario y validación transaccional del saldo observado después de la comprobación de idempotencia. Prueba concurrente con identidades y documentos sintéticos.|
|ALTO · recibo de multa|buildFromUnionFinePayment daba prioridad a la agencia de la vista. En la prueba el pago dice Punata y la vista Cochabamba. El recibo original mostraba Cochabamba. Impacto demostrado en el documento; el movimiento fuente no cambió.|Usar la agencia guardada en el pago. Regresión de impresión antes y después.|
|ALTO · reimpresión de guía|ShipmentDetailModal pasa el usuario actual al constructor. Reimprimir una guía registrada por otra secretaria cambiaba el operador del documento. Ante IDs inválidos el constructor también elegía agencias predeterminadas.|Usar creador de la guía o responsable de entrega registrado y rechazar ruta no identificada; prueba de guía histórica.|
|ALTO · reportes históricos|B1 intentaba Timestamp, después ISO solo si la primera consulta estaba vacía. En un período con ambos formatos se omitían guías. El consolidado comparaba createdAt solamente con cadenas. La consulta financiera también podía omitir timestamps nativos sin copia ISO.|Unir por ID las fuentes de fecha, paginar y usar una fecha autoritativa. Regresión con registros mixtos. El consolidado pagina conjuntos que antes limitaba a 500, 50 o 200.|
|ALTO · consolidado por sucursal|Directiva que elegía una agencia podía ver totales de afiliados globales, porque el filtro dependía del rol de encargado. El contador deportivo usaba el tamaño del conjunto previo al filtro.|Aplicar ámbito regional a la selección efectiva y contar las jornadas visibles. Regresión con obligaciones de ambas agencias.|
|MEDIO · plantillas|No había muestra de multas en el centro y editar el recibo genérico afectaba otros conceptos.|Diseño exclusivo de multas, selector de categoría y ejemplos sintéticos de pagos parciales. Sin migración de pagos o recibos.|
|Pendiente de definición · B1|La etiqueta de importe cobrado puede interpretarse como recaudación de caja aunque la consulta siga guías emitidas en el período y filtre por cualquiera de los extremos.|Nelson debe distinguir el total de guías pagadas del total efectivamente ingresado por agencia en la presentación. No sumar las vistas por ruta para obtener caja.|

**Soporte en Production.** El frontend publicado utiliza expreso-punata-dev. Consulta Firestore de solo lectura a users por role=soporte_pachax: **cero perfiles**. Por tanto, la condición de perfil activo para operar el centro no estaba satisfecha. Esto no enumera identidades Auth sin perfil. Las Functions verifican segundo factor, token revocado, identidad habilitada y, cuando procede, autenticación reciente. Pueden consultar configuración, estado y diagnósticos y editar únicamente las acciones institucionales autorizadas. En main, simular limpieza, ejecutar y restaurar comprueban Emulator Suite y proyecto demo. La Function de restauración figura ACTIVE en el inventario remoto; esa presencia no concede capacidad de restaurar en Production.

La PR #73 sigue en borrador en 31cac1d. Su diferencia con el ancestro común abarca 37 archivos, entre ellos App, reglas, despachos, administración de usuarios, impresión y configuración. Revisar los cruces con #75 y #77 antes de cualquier integración. La #72 sigue abierta. El alias Production expreso-punata.vercel.app resuelve al despliegue dpl_EZ3aEFfNmBU4GoXNLkwQ32uYS6Eh. El inventario remoto de solo lectura devolvió 99 Functions; la revisión de Vercel por sí sola no determina su versión de código.

## VII. Decisiones para Nelson

1. ¿Qué categorías de afiliado pagan cada mensualidad y quién autoriza excepciones o cambios de categoría?
2. ¿Puede Tesorería cobrar en otra agencia o fuera de turno por QR/transferencia? ¿Qué dato exige para conciliar?
3. ¿En qué momento queda firme una ausencia deportiva? Si ya hubo abono, ¿quién autoriza una corrección y qué comprobante se entrega?
4. ¿Transporte y Conflictos necesitan registrar algún hecho adicional a motivo, afiliado, fecha, importe y pagos?
5. ¿Qué datos de identidad se deben imprimir en la copia del cliente y en la copia de agencia? ¿Se requiere un diseño distinto por categoría de multa?
6. ¿Quién selecciona conductor y móvil, en qué momento se conoce cada dato y quién acepta la custodia?
7. ¿Se carga y recibe por viaje o guía por guía? ¿Quién concilia las discrepancias antes de entregar?
8. ¿Qué pasos repite hoy una secretaria al pasar de Encomiendas a Despachos? ¿En qué agencia conviene pilotar la alternativa B?
9. ¿Qué reporte usa cada responsable al cierre: emitidas, recibidas, entregadas, dinero de ventanilla o custodia? ¿Quién debe acceder al consolidado?

## VIII. Observaciones adicionales de Production · 12 de diciembre

|Prioridad y reproducción|Causa y corrección en la rama|Prueba y estado|
|---|---|---|
|CRÍTICO · Afiliados → abrir extracto|La Function getMemberAccountStatement pedía una consulta memberId + orden por period sin índice compuesto desplegado. Los logs reales de esa Function registraron FAILED_PRECONDITION y “requires an index”. La vista enviaba el error detrás del modal y una respuesta nula mantenía el indicador. La consulta usa memberId y ordena el resultado autorizado en servidor. El modal muestra error, reintento, cierre y avisos por sección. Conserva el extracto cuando falla un complemento y protege contra respuestas de una apertura anterior.|La regresión en unionMembersAndDues comprueba cuotas antiguas sin período, ámbito de agencia y pagos propios. Como los emuladores no reproducen la exigencia de todos los índices compuestos, la evidencia del 500 viene de los logs de Production. Sin cambios de datos reales.|
|CRÍTICO · Cuotas y Mensualidades → elegir período|La consulta directa pedía period con orden de memberNumber, y podía excluir históricos sin ese campo. El índice compuesto tampoco figura en Production. La ruta de Secretaría pedía cuotas de las dos agencias antes de aplicar el límite de 1.000. Ahora aplica agencia en la consulta. La ruta directa conserva el ámbito impuesto por las Rules y ordena en cliente. La sección distingue falla, período vacío y filtros sin coincidencias. Agregué búsqueda por nombre/número y estado.|Las pruebas de oficina, Rules y cuotas ejercitan permisos y cobros sintéticos. No se ha correlacionado el mensaje de Production con una traza concreta de Secretaría.|
|ALTO · Comisiones → cargar cuentas y seleccionar un conductor|La vista consultaba manifiestos incluso para leer comisiones. Una falla de ese acceso se mostraba sobre el listado financiero. El error al leer asientos solo iba a consola. La consulta de manifiestos se abre al devengar y el historial muestra su propio error. Devengo, vale, egreso de liquidación y rendición conservan sus relaciones.|El inventario de logs consultado no mostró una excepción de getDriverCommissionOverview. Queda pendiente reproducir el fallo específico con el perfil y agencia afectados. Ocultar el menú retiraría la consulta y acciones de esa pantalla; los registros, reportes y callables seguirían sujetos a sus controles actuales.|
|MEDIO · Tutorial → reanudar o avanzar|Un progreso guardado para una sección que el perfil ya no puede abrir producía un retorno silencioso. La reanudación vuelve al recorrido disponible. El resaltado y la tarjeta parten del rectángulo del mismo objetivo, con espacio lateral o vertical y contenido desplazable. Un temporizador pendiente ya no borra un objetivo que apareció después. Los botones enfocados conservan su activación por teclado.|Reintento de tutoría aprobado en el conjunto de perfiles y tamaños de la suite. Queda pendiente completar la matriz por rol y tamaño. El cambio usa los contextos de demostración existentes.|
|MEDIO · Consulta e impresión por sección|Multas conserva afiliado, estado, categoría e historial de pagos; agregué rango de fechas al listado cargado. Mensualidades conserva la reimpresión desde el extracto. La plantilla separada de multas cubre las cuatro categorías. Reportes deportivos y constancias informativas deben tratarse como consultas operativas; jornada y multa pendiente no constituyen un pago.|Acordar con Nelson si la constancia deportiva requiere firma, datos de asistencia, muestra de justificaciones y versión por jornada o período. La rama no incorpora un formato oficial nuevo.|

### Formularios para revisar con Nelson

|Formulario|Datos que explican la operación|Campos o decisiones para revisar|
|---|---|---|
|Multa de Deportes, Transporte, Conflictos u Otros|Afiliado, categoría, motivo, fecha e importe.|Separar motivo de notas internas solo si el personal usa ambos. Mostrar referencia de jornada cuando exista. Número, UID y agencia se leen del registro, sin pedirlos de nuevo al operador.|
|Préstamo|Afiliado, capital, calendario o cantidad de cuotas, primera fecha y condiciones autorizadas.|Confirmar quién define interés, excepciones y desembolso. Mostrar el calendario resultante antes de confirmar. Mostrar saldo, número y responsable como resultado.|
|Jornada y justificación|Fecha, hora, actividad, afiliado, asistencia y motivo de la justificación.|Acordar qué campos son obligatorios en cada paso, quién autoriza y cómo revisar una sanción ya abonada.|
|Gastos, personal y activos|Concepto o bien, importe o valor, fecha y responsable según la operación.|Confirmar cuándo se exige autorización y evitar repetir agencia, UID, folio o estado derivados. Tomar Nueva Encomienda como referencia para agrupar captura, revisión y confirmación.|

### Cobertura y límites de las pruebas

- El primer ciclo aislado completó las 38 pruebas de reglas, 209 pruebas de Functions, el recorrido autenticado de navegador y los recorridos de caja, logística y entrega/COD. Los registros están en .runtime/audit. La segunda ronda vuelve a verificar los cambios adicionales.
- El escenario integral de navegador cubrió Secretaría de Punata. El recorrido de servicio en sentido Cochabamba → Punata se comprobó en la segunda ronda. Queda pendiente completar el cruce de pantallas, roles, períodos y agencias. Las pruebas de reportes ejercitaron ambas direcciones con documentos fuente.
- El primer E2E de Centro de Plantillas quedó esperando la dirección de prueba dentro de la vista previa. Quedaron pendientes la equivalencia completa PDF/Excel/CSV, la prueba física 58/80 mm en Rongta, el autocorte y el conjunto completo de escenarios de red, roles cambiantes y datos históricos.
- El manifiesto local de índices y el inventario remoto se consultaron en modo de lectura. Las reglas activas de Firestore y del bucket operativo coincidieron con las del checkout en la comparación de textos.

### Diferencia de Soporte en el borrador #73

El borrador permite simular fuera del emulador y presenta ese entorno como «Production · solo vista previa». La simulación escribe un plan técnico, copias de los documentos incluidos y un evento de auditoría. La ejecución y la restauración mantienen el bloqueo de emulador. Antes de integrar el borrador, revisar la autorización de la simulación, la retención de sus copias y la compatibilidad del inventario con mensualidades, multas, configuración e impresión. La auditoría comprobó esta diferencia en Git y no invocó el flujo.

### Resultados adicionales verificados

- El recorrido autenticado de navegador pasó. La prueba interceptó getMemberAccountStatement con HTTP 500, confirmó el error y el botón Reintentar dentro del extracto, quitó la intercepción y cargó la respuesta real del emulador. También comprobó las cuotas visibles de Secretaría Punata y el padrón de ambas agencias en sus respectivos perfiles.
- El reintento del E2E de tutoriales pasó con los perfiles sintéticos incorporados en esa suite, incluidos Secretaría y Directiva y los casos previstos de escritorio y móvil. El primer intento detectó que Mi cuenta carecía de ancla durante carga o error. El ancla ahora sigue al panel visible. La suite no cubre un recorrido completo de Encargado en ambos tamaños.
- En el inventario de Firestore se compararon los 22 índices compuestos desplegados con los 22 del repositorio. Coincidieron colección, alcance, campos y orden. El arreglo de Afiliados evita los índices adicionales que pedían sus consultas.
- El E2E de plantillas pasó después de ajustar las aserciones a las direcciones institucionales aprobadas y al texto que imprime el motor. El recorrido verificó edición, guardado, restauración, vista previa 58/80 mm, diseño en móvil y envío de impresión sintética sin altas de guías ni movimientos. La muestra de multas mostró Deportes, Transporte y Conflictos con su saldo.
- La segunda ejecución general de Functions aprobó 208 de 209 pruebas. La prueba fallida de diagnósticos cruzó el límite del minuto contra el que cuenta el servidor. Se fijó el reloj de esa prueba y se ejecutaron 52 regresiones enfocadas de Soporte, cuotas, extracto, reportes y plantillas. Las 52 pasaron. Los logs originales y de reintento están en .runtime/audit.
- El recorrido logístico ampliado pasó en ambos sentidos. Se emitió CBB202600001 con registro y cobro en Cochabamba, aviso y recepción en Punata, conductor y custodia enlazados a su manifiesto. Con tres turnos concurrentes, el cobro de Bs 18 dejó Bs 68 en Cochabamba y conservó Bs 115 y Bs 20 en los turnos separados de Punata.

## IX. Cierre de revisión en PR #78

### Comisiones y manifiestos

La pantalla publicada cargaba en paralelo la suscripción de manifiestos y la callable getDriverCommissionOverview. En Production, sendas consultas de solo lectura a manifests con filtro de agencia de origen o destino y orden descendente por createdAt devolvieron HTTP 400, FAILED_PRECONDITION por índice. Ambas ramas corresponden a la consulta OR de la suscripción. Los logs consultados de getDriverCommissionOverview no mostraron excepciones de consulta. Una lectura con proyección y límite encontró dos manifiestos, cero cuentas de comisión y cero asientos ordenados por createdAtIso. El diagnóstico identifica una falla de la dependencia de manifiestos. La validación interactiva requiere un operador autenticado y los índices activos.

La PR declara los dos índices y conserva la consulta de manifiestos para el devengo. Antes de publicar, verificar los dos índices en estado READY y comprobar la pantalla con los perfiles autorizados. El emulador permite comprobar permisos y flujo; el error de índice se reprodujo contra Firestore Production con una lectura. La vista tolera manifiestos históricos sin resumen de bultos y reglas de comisión sin valor numérico, sin sustituir ni recalcular saldos.

### Reportes y descargas

El consolidado descontaba egresos pero omitía devoluciones, a diferencia de Caja. La regresión compara un COD de Bs 70 menos una devolución de Bs 12 con Caja y Consolidado. Ambos deben devolver Bs 58 por agencia recaudadora. Se invalida el resultado anterior al cambiar filtros y se ignoran respuestas desplazadas por otra consulta. PDF y archivo tabular usan la agencia efectiva del reporte. Las pruebas de exportación cubren Excel, PDF paginado y serialización CSV. Queda pendiente confrontar cada sección, cada formato y sus páginas con una misma muestra de origen a fin, incluidos los límites de lectura.

### Soporte y compatibilidad

El procedimiento autorizado está en docs/PROCEDIMIENTO_ACCESO_SOPORTE.md. Parte de una identidad técnica individual aprobada, ya inscrita en MFA, y requiere un operador de identidad autorizado y una referencia de aprobación. La auditoría no aprovisionó identidad ni modificó permisos. La limpieza y restauración siguen acotadas al emulador en main.

La simulación de integración Git con #72 reportó conflictos en impresión, incluidos documentTemplates.ts, printEngineService.ts y pruebas de plantillas. La simulación con #73 reportó conflictos en reglas, validación de perfiles, Centro de Soporte, impresión y pruebas. Resolverlos solo si se decide avanzar con esas PR por separado. La PR #78 se mantiene en borrador mientras se completa la verificación de publicación.

En el reporte de encomiendas, el PDF ahora distingue contraentrega pagada de un cobro pendiente. CSV y Excel conservan el estado de pago. En PDF de Caja y Encomiendas, una agencia histórica ausente figura como «Sin agencia registrada».

### Pruebas de cierre y decisión de publicación

Pasaron compilación, ESLint, 119 unitarias, 209 pruebas de Functions y 38 pruebas de reglas Firestore/Storage. Pasaron los recorridos de caja, logística, custodia y entrega, la recuperación del extracto en navegador, el editor de plantillas y el recorrido de tutoriales. El recorrido de cierre agrega Encargado y Directiva a la comprobación de controles en escritorio y móvil. Caja comprobó el filtro de operador con dos movimientos de Cochabamba de operadores distintos.

El recorrido de reportes abrió las secciones principales y contrastó un COD sintético de Bs 70,17 de Cochabamba con la pantalla, el archivo CSV, el libro Excel y el PDF. Pasó la prueba. Queda abierta la comparación integral de cada módulo y combinación de filtros en todos los formatos.

La PR #78 está en borrador. Production continúa READY en b04a014e. Los índices de manifiestos se incluyen en Git y todavía no están desplegados. La verificación interactiva autenticada de los módulos con los cambios aplicados se realizará después de una publicación autorizada. Las decisiones de Nelson sobre Despachos, formularios, constancias deportivas y continuidad visible de Comisiones se mantienen separadas de esos controles técnicos.

## X. Cierre de publicación · PR #78

### Inventario de exportaciones

|Pantalla|PDF|CSV|Excel|Alcance del detalle|
|---|---|---|---|---|
|Tablero Consolidado|Sí|Sí|Sí|Indicadores de logística, caja, afiliados y patrimonio.|
|Encomiendas y Logística|Sí|Sí|Sí|Guías, ruta, condición y estado de pago. La recaudación por agencia se verifica en Caja.|
|Caja y Finanzas|Sí|Sí|Sí|Movimientos financieros de la consulta, incluidos operador, agencia y método.|
|Conductores y Custodia|Sí|Sí|Sí|Viajes y datos de custodia disponibles para el perfil.|
|Socios y Mensualidades|Sí|Sí|Sí|Detalle exportable de deudores. El PDF incluye indicadores del período.|
|Personal y Gastos|Sí|Sí|Sí|Pagos de personal y egresos.|
|Bienes Fijos e Inventario|Sí|Sí|Sí|Bienes fijos con valor y estado.|
|Afiliados y obligaciones|Sí|Sí|Sí|Padrón y obligaciones según filtros.|
|Préstamos|Sí|Sí|Sí|Préstamos, cuotas y pagos disponibles.|
|Multas y sanciones|Sí|Sí|Sí|Multas y pagos disponibles.|
|Deportes y asistencia|Sí|Sí|Sí|Jornadas y asistentes de la página.|
|Patrimonio y documentos|Sí|Sí|Sí|Detalle combinado. Excel ofrece hojas adicionales por tipo.|
|Comisiones de conductores|Sí|Sí|Sí|Asientos por agencia financiera o, en su ausencia, por origen registrado.|
|Almacén logístico|Sí|Sí|Sí|Insumos y movimientos.|
|Incidencias de encomiendas|Sí|Sí|Sí|Novedades operativas.|
|Pasajes|Comprobantes operativos|—|—|El módulo tiene comprobantes de pasaje y el consolidado muestra indicadores; no hay una pestaña de exportación dedicada.|
|Reporte del día de Secretaría|Impresión operativa|—|—|Consulta diaria con el ámbito propio del perfil.|

Las descargas del Centro de Reportes consignan la página del detalle. Las consultas limitadas por el servidor se señalan en pantalla y en la descarga. Se añadió navegación entre páginas. Se corrigió el ámbito regional de Comisiones, préstamos, multas y documentos patrimoniales y la cantidad de páginas de Patrimonio cuando hay dos tipos de detalle.

### Índices y acceso

La comparación previa encontró 22 índices remotos y 24 declarados. Los dos faltantes eran de manifests. La comparación no encontró índices remotos ausentes en el archivo. Se ejecutó el procedimiento documentado, con firebase deploy --project expreso-punata-dev --only firestore:indexes. No se promovió código, reglas ni Functions con ese comando.

Los dos índices de manifests quedaron READY. Las consultas de origen o destino por Punata y Cochabamba devolvieron HTTP 200 con dos resultados por consulta. También se comprobó Production en Chrome con el perfil operativo Afiliado Admin. En ambas sedes, Comisiones mostró cero importes y estado de cuentas vacías. En Cochabamba el selector de devengo cargó dos manifiestos y se cerró con Cancelar. No se ejecutó ninguna operación. Los perfiles restringidos y la liquidación se comprobaron con datos sintéticos.

El inventario posterior contiene 24 índices. Conserva los 22 anteriores y coincide con el archivo versionado. El E2E descargó los tres formatos de las 15 secciones del Centro de Reportes. En Caja confrontó el documento fuente, la pantalla y los tres archivos. Con 501 movimientos de una agencia y fechas nativas e ISO mezcladas, el último movimiento quedó en la segunda página, apareció en sus tres archivos y se excluyó el primer movimiento. La conciliación de contenido con datos representativos sigue pendiente para las otras secciones, aunque sus descargas abren correctamente.

La lectura de metadatos de Production identificó también dos manifiestos con createdAt de tipo Timestamp y sin createdAtIso. El reporte de Conductores ahora usa la misma consulta paginada de fechas que Encomiendas y deduplica por ID. La regresión usa un manifiesto con fecha nativa sin copia ISO. La exportación de Bienes Fijos ahora incluye el período y conserva «Sin agencia registrada» si el documento histórico carece de agencia.
