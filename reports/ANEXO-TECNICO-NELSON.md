# Anexo técnico · Expreso Punata

Índice de archivos y operaciones de la rama auditada. Las colecciones listadas son referencias literales del código. Las referencias dinámicas y los validadores delegados se deben seguir hasta su implementación. Los roles de menú figuran en el informe principal.

## Pantallas y servicios

### admin

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/admin/printers/DocumentTemplateCenter.tsx|printing/documentTemplateService.ts, printing/documentTemplates.ts, printing/printCatalog.ts, printing/printEngineService.ts, printing/printerProfiles.ts, printing/ticketTemplateService.ts|
|src/modules/admin/printers/PrinterOperationsView.tsx|Ver componentes hijos o acceso local|
|src/modules/admin/printers/PrinterSettingsView.tsx|printing/printEngineService.ts, printing/printerProfiles.ts|
|src/modules/admin/printers/RongtaPrintTestPage.tsx|printing/printEngineService.ts, printing/printerProfiles.ts, printing/syntheticShipmentTicket.ts|
|src/modules/admin/printers/TicketTemplateEditor.tsx|printing/printEngineService.ts, printing/syntheticShipmentTicket.ts, printing/ticketTemplateService.ts, printing/ticketTemplates.ts|
|src/modules/admin/SystemConfigView.tsx|configService.ts|

### assets

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/assets/ConsumablesManagementView.tsx|b4SettingsService.ts, consumableService.ts|
|src/modules/assets/FixedAssetsView.tsx|assetService.ts, b4SettingsService.ts, fixedAssetLabelsPdfService.ts, printing/printEngineService.ts|
|src/modules/assets/PhysicalInventoryDocumentsView.tsx|assetService.ts|

### auth

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/auth/AuthContext.tsx|Ver componentes hijos o acceso local|
|src/modules/auth/LoginView.tsx|Ver componentes hijos o acceso local|

### cash

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/cash/CashManagementView.tsx|cashService.ts|
|src/modules/cash/CashTicket80mm.tsx|pdfService.ts, printing/printEngineService.ts|
|src/modules/cash/DriverSettlementModal.tsx|dispatchService.ts, printing/printEngineService.ts|

### demo

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/demo/DemoRoleSwitcherModal.tsx|Ver componentes hijos o acceso local|
|src/modules/demo/DemoTransfer.tsx|Ver componentes hijos o acceso local|
|src/modules/demo/DemoView.tsx|Ver componentes hijos o acceso local|

### dispatch

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/dispatch/BranchCommissionView.tsx|Ver componentes hijos o acceso local|
|src/modules/dispatch/DispatchManifestView.tsx|dispatchService.ts, pdfService.ts, printing/printEngineService.ts, shipmentService.ts|
|src/modules/dispatch/DriverCommissionsView.tsx|commissionService.ts, dispatchService.ts, printing/printEngineService.ts|

### reports

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/reports/DailyOperationsView.tsx|Ver componentes hijos o acceso local|
|src/modules/reports/ReportsManagementView.tsx|b4SettingsService.ts, configService, reportService.ts|

### shipments

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/shipments/AffiliateShipmentsView.tsx|Ver componentes hijos o acceso local|
|src/modules/shipments/NewShipmentWizardModal.tsx|cashService.ts, configService.ts, pdfService.ts, printing/printEngineService.ts, shipmentService.ts|
|src/modules/shipments/ShipmentCustody.tsx|dispatchService|
|src/modules/shipments/ShipmentDeliveryModal.tsx|branchContactService.ts, dispatchService.ts, pdfService.ts, printing/printEngineService.ts, shipmentService.ts|
|src/modules/shipments/ShipmentDetailModal.tsx|incidentService, pdfService, printing/printEngineService, shipmentService|
|src/modules/shipments/ShipmentsManagementView.tsx|b4SettingsService, incidentService, shipmentNotificationService, shipmentService|
|src/modules/shipments/ShipmentTransfer.tsx|dispatchService|

### storage

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/storage/StorageManagementView.tsx|dispatchService.ts, pdfService.ts|

### support

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/support/B4Settings.tsx|Ver componentes hijos o acceso local|
|src/modules/support/CleanupCenter.tsx|Ver componentes hijos o acceso local|
|src/modules/support/CommercialSettings.tsx|Ver componentes hijos o acceso local|
|src/modules/support/InstitutionalSettings.tsx|Ver componentes hijos o acceso local|
|src/modules/support/SupportCenter.tsx|Ver componentes hijos o acceso local|

### tickets

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/tickets/AffiliatePassengerTicketsView.tsx|Ver componentes hijos o acceso local|
|src/modules/tickets/PassengerTicketsView.tsx|configService.ts, dispatchService.ts, passengerTicketPrintService.ts, passengerTicketService.ts, printing/documentTemplateService.ts, printing/documentTemplates.ts|

### tutorial

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/tutorial/components/TutorialCenterModal.tsx|Ver componentes hijos o acceso local|
|src/modules/tutorial/components/TutorialCompletionModal.tsx|Ver componentes hijos o acceso local|
|src/modules/tutorial/components/TutorialOverlayCard.tsx|Ver componentes hijos o acceso local|
|src/modules/tutorial/components/TutorialTransitionToast.tsx|Ver componentes hijos o acceso local|

### union

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/union/AffiliateAccountView.tsx|unionService.ts|
|src/modules/union/AffiliateOperationsView.tsx|Ver componentes hijos o acceso local|
|src/modules/union/AnnualBoardView.tsx|unionService.ts|
|src/modules/union/UnionDebtAlertsView.tsx|unionService.ts|
|src/modules/union/UnionFinesView.tsx|printing/printEngineService.ts, unionService.ts|
|src/modules/union/UnionLoansView.tsx|printing/printEngineService.ts, unionService.ts|
|src/modules/union/UnionMembersView.tsx|cashService.ts, printing/printEngineService.ts, unionRosterPdfService.ts, unionService.ts|
|src/modules/union/UnionSportsView.tsx|unionService.ts|

### users

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/users/UserManagementView.tsx|unionService.ts, userService|
|src/modules/users/UserProfileModal.tsx|userService|

### workers

|Pantalla|Servicios importados directamente|
|---|---|
|src/modules/workers/WorkersAndExpensesView.tsx|b4SettingsService.ts, cashService.ts, expenseService.ts, printing/printEngineService.ts, workerService.ts|

## Functions y operaciones privilegiadas

La tabla sitúa cada declaración callable estática. Un tramo puede delegar en otros archivos. Las marcas de autorización son puntos de lectura del código y no acreditan una prueba E2E por operación.

|Callable|Archivo y línea|Colecciones literales próximas|
|---|---|---|
|getB4Settings|functions/b4Settings.js L91|b4_settings, history, users|
|updateB4Settings|functions/b4Settings.js L107|audit_logs, b4_settings, history, users|
|getCommercialSettings|functions/commercialSettings.js L58|history, system_config, users|
|updateCommercialSettings|functions/commercialSettings.js L80|audit_logs, history, system_config, users|
|ensureLocalUserProfile|functions/index.js L51|users|
|createShipment|functions/index.js L95|cash_shift_active_locks, cash_shifts, counters, financial_movements, idempotency_keys, shipment_notifications, shipments, status_logs, system_config, users|
|listShipmentNotifications|functions/index.js L681|shipment_notifications, shipments|
|markShipmentNotificationRead|functions/index.js L712|audit_logs, shipment_notifications|
|updateShipment|functions/index.js L749|audit_logs, shipments, users|
|cancelShipment|functions/index.js L961|audit_logs, shipments, users|
|adminProvisionUser|functions/index.js L1011|audit_logs, system_locks, union_members, users|
|adminSendPasswordReset|functions/index.js L1379|audit_logs, users|
|openCashShift|functions/index.js L1441|audit_logs, cash_shift_active_locks, cash_shifts, counters, financial_movements, users|
|closeCashShift|functions/index.js L1680|audit_logs, cash_shift_active_locks, cash_shifts, financial_movements, users|
|createExpenseAuthorization|functions/index.js L1883|audit_logs, expense_authorizations, users|
|registerCashExpense|functions/index.js L1984|audit_logs, cash_shift_active_locks, cash_shifts, expense_authorizations, financial_movements, idempotency_keys, users|
|collectShipmentPayment|functions/index.js L2254|audit_logs, cash_shift_active_locks, cash_shifts, counters, driver_directory, financial_movements, manifests, shipments, status_logs, users, vehicles|
|createDispatchManifest|functions/index.js L2745|Implementación delegada o referencia dinámica|
|driverConfirmCustody|functions/index.js L2750|audit_logs, manifests, shipments, status_logs, users, vehicles|
|receiveDispatchManifest|functions/index.js L3147|users|
|confirmShipmentDeparture|functions/index.js L3169|Implementación delegada o referencia dinámica|
|confirmShipmentReception|functions/index.js L3185|Implementación delegada o referencia dinámica|
|assignShipmentStorage|functions/index.js L3205|audit_logs, branches, modules, shelves, shipments, status_logs, storage_moves, system_config, users|
|manageVehicle|functions/index.js L3458|users, vehicles|
|listActiveDrivers|functions/index.js L3597|driver_directory, users|
|manageShelf|functions/index.js L3645|branches, modules, shelves, shipments, users|
|deliverShipment|functions/index.js L3929|audit_logs, cash_shift_active_locks, cash_shifts, driver_custody_accounts, driver_custody_records, financial_movements, manifests, shipments, status_logs, storage_moves, users|
|settleDriverCash|functions/index.js L4318|audit_logs, cash_shift_active_locks, cash_shifts, driver_custody_accounts, driver_custody_records, driver_settlements, financial_movements, idempotency_keys, shipments, users|
|getShipmentSignatureUrl|functions/index.js L4720|shipments, users|
|getDriverCustodyBalance|functions/index.js L4804|driver_custody_accounts, driver_custody_records, users|
|manageUnionMember|functions/index.js L4880|audit_logs, children, driver_directory, union_members, users|
|generateMonthlyDues|functions/index.js L5231|audit_logs, b4_settings, system_locks, union_dues, union_members, users|
|collectMemberDue|functions/index.js L5451|audit_logs, cash_shifts, counters, financial_movements, idempotency_keys, payments, union_dues, users|
|getMemberAccountStatement|functions/index.js L5782|children, payments, union_dues, union_members, users|
|getUnionMembersRoster|functions/index.js L5900|children, union_members, users|
|manageWorker|functions/index.js L5989|audit_logs, b4_settings, counters, union_workers, users|
|registerWorkerPayment|functions/index.js L6156|audit_logs, cash_shifts, counters, financial_movements, idempotency_keys, union_worker_payments, union_workers, users|
|registerGeneralExpense|functions/index.js L6377|audit_logs, cash_shifts, counters, financial_movements, idempotency_keys, union_expenses, users|
|manageFixedAsset|functions/index.js L6613|audit_logs, b4_settings, counters, fixed_asset_batches, fixed_assets, users|
|managePhysicalInventoryDocument|functions/index.js L7072|audit_logs, physical_inventory_documents|
|listPhysicalInventoryDocuments|functions/index.js L7102|financial_movements, physical_inventory_documents, shipments|
|listAffiliateOperations|functions/index.js L7224|Implementación delegada o referencia dinámica|
|listAffiliateShipments|functions/index.js L7230|shipments|
|listAffiliatePassengerTickets|functions/index.js L7262|passenger_ticket_operations|
|getDailyOperationsReport|functions/index.js L7284|Implementación delegada o referencia dinámica|
|getSystemReport|functions/index.js L7332|branch_consumables, cash_shifts, consumable_movements, driver_commission_accounts, driver_commission_records, driver_custody_accounts, fixed_assets, installments, manifests, participants, payments, physical_inventory_documents, shipment_incidents, union_dues, union_expenses, union_fines, union_loans, union_members, union_sports_events, union_worker_payments, union_workers, users|
|accrueDriverCommission|functions/index.js L8723|audit_logs, driver_commission_accounts, driver_commission_records, idempotency_keys, manifests, shipments, system_config|
|listBranchCommissionAccruals|functions/index.js L8851|driver_commission_records|
|getDriverCommissionOverview|functions/index.js L8868|driver_commission_accounts, driver_commission_records|
|settleDriverCommission|functions/index.js L8923|cash_shift_active_locks, cash_shifts, counters, driver_commission_accounts, driver_commission_records, driver_commission_vouchers, financial_movements|
|manageConsumable|functions/index.js L9155|b4_settings, branch_consumables, consumable_movements|
|registerShipmentIncident|functions/index.js L9445|audit_logs, cash_shift_active_locks, cash_shifts, counters, shipment_incidents, shipments, status_logs, union_expenses|
|registerShipmentContact|functions/index.js L9732|shipment_contacts, shipments|
|getSystemConfig|functions/index.js L9762|system_config|
|updateSystemConfig|functions/index.js L9822|audit_logs, system_config, users|
|listSecretaryUnionOfficeData|functions/index.js L9989|union_dues, union_members, users|
|getMyUnionAccount|functions/index.js L10066|installments, payments, union_dues, union_fines, union_loans, union_members|
|createUnionLoan|functions/index.js L10115|audit_logs, counters, installments, union_loans, union_members|
|disburseUnionLoan|functions/index.js L10186|audit_logs, cash_shifts, counters, disbursements, financial_movements, idempotency_keys, union_loans, union_members|
|collectUnionLoanPayment|functions/index.js L10250|audit_logs, cash_shifts, counters, financial_movements, idempotency_keys, installments, payments, union_loans, union_members|
|listUnionLoans|functions/index.js L10393|installments, payments, union_loans, union_members|
|listUnionDebtAlerts|functions/index.js L10435|union_members, users|
|listAnnualBoards|functions/index.js L10543|union_boards|
|saveAnnualBoard|functions/index.js L10549|audit_logs, revisions, union_boards, union_members|
|createUnionFine|functions/index.js L10627|audit_logs, union_fines, union_members|
|createUnionSportsEvent|functions/index.js L10766|audit_logs, idempotency_keys, participants, union_members, union_sports_events|
|setUnionSportsAttendance|functions/index.js L10825|audit_logs, idempotency_keys, participants, union_sports_events|
|requestUnionSportsJustification|functions/index.js L10866|audit_logs, idempotency_keys, justifications, participants, union_sports_events|
|decideUnionSportsJustification|functions/index.js L10912|audit_logs, idempotency_keys, justifications, participants, union_sports_events|
|completeUnionSportsEvent|functions/index.js L10968|audit_logs, idempotency_keys, participants, union_sports_events|
|listUnionSportsEvents|functions/index.js L11000|justifications, participants, union_fines, union_sports_events|
|listUnionFines|functions/index.js L11040|payments, union_fines, union_members|
|collectUnionFinePayment|functions/index.js L11074|audit_logs, cash_shifts, counters, financial_movements, idempotency_keys, payments, union_fines, users|
|createPassengerTicket|functions/index.js L11266|passenger_ticket_counters, passenger_ticket_operations, vehicles|
|verifyPassengerTicketPayment|functions/index.js L11368|cash_shift_active_locks, cash_shifts, financial_movements, passenger_ticket_operations|
|cancelPassengerTicketOperation|functions/index.js L11459|passenger_ticket_operations|
|validatePassengerTicket|functions/index.js L11510|passenger_ticket_operations, passenger_ticket_validations|
|deliverPassengerTicketToDriver|functions/index.js L11578|cash_shift_active_locks, cash_shifts, expense_authorizations, financial_movements, passenger_ticket_operations|
|getSupportOverview|functions/supportCenter.js L65|system_config|
|getSupportConfiguration|functions/supportCenter.js L74|support_config_history, system_config, users|
|updateSupportConfiguration|functions/supportCenter.js L87|audit_logs, support_config_history, system_config, users|
|listSupportDiagnostics|functions/supportCenter.js L165|support_diagnostics|
|reportClientDiagnostic|functions/supportCenter.js L185|support_diagnostic_limits, support_diagnostics, users|
|updateSupportDiagnostic|functions/supportCenter.js L222|audit_logs, support_diagnostics, users|
|recordSupportDiagnostic|functions/supportCenter.js L241|audit_logs, support_diagnostics, users|
|getSupportCleanupInventory|functions/supportCleanup.js L370|Implementación delegada o referencia dinámica|
|simulateSupportCleanup|functions/supportCleanup.js L375|records|
|getSupportCleanupPlan|functions/supportCleanup.js L403|Implementación delegada o referencia dinámica|
|listSupportCleanupOperations|functions/supportCleanup.js L412|Implementación delegada o referencia dinámica|
|executeSupportCleanup|functions/supportCleanup.js L418|records, users|
|restoreSupportCleanup|functions/supportCleanup.js L522|records, users|
|getDocumentPrintTemplate|functions/ticketTemplates.js L93|history, users|
|saveDocumentPrintTemplate|functions/ticketTemplates.js L105|audit_logs, history, users|
|getShipmentTicketTemplate|functions/ticketTemplates.js L149|history, users|
|saveShipmentTicketTemplate|functions/ticketTemplates.js L163|audit_logs, history, users|
|adminRevokeUserSessions|functions/userSecurity.js L51|audit_logs, users|
|adminRetireUser|functions/userSecurity.js L75|audit_logs, system_locks, user_retirement_operations, users|
|adminDeleteRetiredUser|functions/userSecurity.js L132|audit_logs, system_locks, user_deletion_operations, users|
|getUserDeletionStatus|functions/userSecurity.js L196|users|

## Reglas e índices

|Archivo|Ruta protegida|Línea|
|---|---|---|
|firestore.rules|/databases/{database}/documents|4|
|firestore.rules|/branches/{branchId}|71|
|firestore.rules|/shelves/{shelfId}|76|
|firestore.rules|/modules/{moduleId}|80|
|firestore.rules|/users/{userId}|90|
|firestore.rules|/counters/{counterId}|100|
|firestore.rules|/idempotency_keys/{keyId}|107|
|firestore.rules|/financial_movements/{movementId}|114|
|firestore.rules|/shipments/{shipmentId}|126|
|firestore.rules|/status_logs/{logId}|144|
|firestore.rules|/storage_moves/{moveId}|159|
|firestore.rules|/audit_logs/{auditId}|172|
|firestore.rules|/vehicles/{vehicleId}|188|
|firestore.rules|/shipment_incidents/{incidentId}|193|
|firestore.rules|/shipment_contacts/{contactId}|202|
|firestore.rules|/driver_directory/{driverId}|213|
|firestore.rules|/driver_custody_accounts/{driverUid}|221|
|firestore.rules|/driver_custody_records/{recordId}|235|
|firestore.rules|/driver_settlements/{settlementId}|250|
|firestore.rules|/manifests/{manifestId}|265|
|firestore.rules|/cash_shifts/{shiftId}|283|
|firestore.rules|/cash_shift_active_locks/{lockId}|298|
|firestore.rules|/system_locks/{lockId}|316|
|firestore.rules|/expense_authorizations/{authId}|323|
|firestore.rules|/branch_consumables/{consumableId}|331|
|firestore.rules|/movements/{movementId}|338|
|firestore.rules|/consumable_movements/{movementId}|348|
|firestore.rules|/fixed_assets/{assetId}|359|
|firestore.rules|/audit_logs/{auditId}|366|
|firestore.rules|/shipment_notifications/{notificationId}|373|
|firestore.rules|/union_loans/{loanId}|380|
|firestore.rules|/installments/{installmentId}|383|
|firestore.rules|/payments/{paymentId}|387|
|firestore.rules|/union_fines/{fineId}|393|
|firestore.rules|/payments/{paymentId}|396|
|firestore.rules|/union_sports_events/{eventId}|402|
|firestore.rules|/participants/{participantId}|405|
|firestore.rules|/union_members/{memberId}|413|
|firestore.rules|/union_dues/{dueId}|418|
|firestore.rules|/payments/{paymentId}|426|
|firestore.rules|/union_workers/{workerId}|436|
|firestore.rules|/union_worker_payments/{paymentId}|441|
|firestore.rules|/driver_commission_accounts/{driverId}|447|
|firestore.rules|/driver_commission_records/{recordId}|452|
|firestore.rules|/passenger_ticket_operations/{operationId}|458|
|firestore.rules|/validations/{validationId}|466|
|firestore.rules|/passenger_ticket_validations/{validationId}|477|
|firestore.rules|/union_expenses/{expenseId}|486|
|firestore.rules|/audit_logs/{auditId}|494|
|firestore.rules|/{document=**}|502|
|storage.rules|/b/{bucket}/o|4|
|storage.rules|/shipments/{shipmentId}/{allPaths=**}|89|
|storage.rules|/assets/{assetId}/{fileName}|101|
|storage.rules|/{allPaths=**}|107|

### Índices compuestos declarados

|Colección|Alcance|Campos|
|---|---|---|
|driver_commission_records|COLLECTION|originBranchId ASCENDING, createdAtIso DESCENDING|
|shipments|COLLECTION|originBranchId ASCENDING, createdAtIso ASCENDING|
|shipments|COLLECTION|deliveryRecord.branchId ASCENDING, deliveredAtIso ASCENDING|
|financial_movements|COLLECTION|branchId ASCENDING, createdAt ASCENDING|
|financial_movements|COLLECTION|branchId ASCENDING, createdAtIso ASCENDING|
|financial_movements|COLLECTION|branchId ASCENDING, timestamp ASCENDING|
|driver_commission_records|COLLECTION|driverUid ASCENDING, status ASCENDING, createdAtIso ASCENDING|
|driver_commission_records|COLLECTION|driverUid ASCENDING, createdAtIso DESCENDING|
|shipment_notifications|COLLECTION|destinationBranchId ASCENDING, createdAtIso DESCENDING|
|shipments|COLLECTION|destinationBranchId ASCENDING, status ASCENDING, createdAt DESCENDING|
|shipments|COLLECTION|originBranchId ASCENDING, createdAt DESCENDING|
|cash_shifts|COLLECTION|branchId ASCENDING, operatorUid ASCENDING, openedAt DESCENDING|
|fixed_assets|COLLECTION|branchId ASCENDING, category ASCENDING|
|cash_shifts|COLLECTION|branchId ASCENDING, openedAt DESCENDING|
|financial_movements|COLLECTION|shiftId ASCENDING, timestamp DESCENDING|
|financial_movements|COLLECTION|branchId ASCENDING, timestamp DESCENDING|
|shipments|COLLECTION|originBranchId ASCENDING, createdAtIso DESCENDING|
|shipments|COLLECTION|destinationBranchId ASCENDING, createdAtIso DESCENDING|
|shipments|COLLECTION|destinationBranchId ASCENDING, createdAt DESCENDING|
|passenger_ticket_operations|COLLECTION|branchId ASCENDING, createdAtIso DESCENDING|
|passenger_ticket_operations|COLLECTION|driverUid ASCENDING, createdAtIso DESCENDING|
|support_cleanup_operations|COLLECTION|operatorUid ASCENDING, createdAtIso DESCENDING|
