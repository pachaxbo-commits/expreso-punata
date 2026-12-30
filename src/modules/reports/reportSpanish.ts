const names: Record<string,string> = {
  loanDisbursementsCents:'Desembolsos de préstamos (Bs)',id:'Identificador',tipoRegistro:'Tipo de registro',fullName:'Nombre completo',name:'Nombre',memberName:'Afiliado',memberNumber:'N.º de afiliado',memberId:'Identificador del afiliado',
  monthlyFeeBob:'Cuota mensual (Bs)',monthlyFeeCents:'Cuota mensual (Bs)',ci:'CI',ciComplement:'Complemento de CI',birthDate:'Nacimiento',phone:'Teléfono',address:'Dirección',branchId:'Agencia',
  assignedMobileNumber:'N.º de móvil',assignedVehiclePlate:'Placa',category:'Categoría',status:'Estado',isActive:'Activo',loanNumber:'N.º de préstamo',
  principalCents:'Capital (Bs)',principalBob:'Capital (Bs)',grantDate:'Fecha de otorgamiento',firstDueDate:'Primer vencimiento',installmentCount:'N.º de cuotas',installmentAmountCents:'Cuota (Bs)',
  balanceCents:'Saldo (Bs)',balanceBob:'Saldo (Bs)',paidCents:'Pagado (Bs)',paidAmountCents:'Pagado (Bs)',paidAmountBob:'Pagado (Bs)',disbursedCents:'Desembolsado (Bs)',
  disbursementStatus:'Desembolso',notes:'Observaciones',amountCents:'Importe (Bs)',amountBob:'Importe (Bs)',dueDate:'Vencimiento',period:'Período',periodLabel:'Mes',date:'Fecha',
  reason:'Motivo',description:'Descripción',activityName:'Actividad',scheduledTime:'Hora programada',place:'Lugar',attendance:'Asistencia',participantCount:'Convocados',
  createdAtIso:'Fecha de registro',updatedAtIso:'Última modificación',createdByName:'Registrado por',updatedByName:'Modificado por',disbursedAtIso:'Fecha de desembolso',
  disbursedByName:'Desembolsado por',paymentMethod:'Método de pago',receiptNumber:'Recibo',operatorName:'Operador',operatorUid:'Código de operador',
  totalRecords:'Registros',totalMembers:'Afiliados',recoveredCents:'Recuperado (Bs)',pendingCents:'Pendiente (Bs)',collectedCents:'Cobrado (Bs)',overdueBalanceCents:'Saldo vencido (Bs)',
  joinDate:'Ingreso',entryDate:'Ingreso',retirementDate:'Retiro',licenseCategory:'Categoría de licencia',city:'Localidad',alternativePhone:'Teléfono alternativo',
  dues:'Cuotas',loans:'Préstamos',members:'Afiliados',fines:'Multas',sports:'Deportes',cash:'Caja',inventory:'Inventario',financial:'Finanzas',shipments:'Encomiendas',
}
const words: Record<string,string> = {
  member:'afiliado',members:'afiliados',fee:'cuota',fees:'cuotas',dues:'cuotas',due:'cuota',fine:'multa',fines:'multas',loans:'préstamos',loan:'préstamo',monthly:'mensual',
  count:'cantidad',number:'número',amount:'importe',date:'fecha',total:'total',active:'activos',retired:'retirados',inactive:'inactivos',pending:'pendiente',payment:'pago',payments:'pagos',
  paid:'pagado',overdue:'vencido',received:'recibido',remaining:'restante',balance:'saldo',principal:'capital',collected:'recaudado',billed:'emitido',issued:'emitido',recovered:'recuperado',
  income:'ingreso',expenses:'egresos',expense:'egreso',cash:'efectivo',net:'neto',digital:'digital',transfer:'transferencia',qr:'QR',name:'nombre',full:'completo',type:'tipo',detail:'detalle',
  description:'descripción',location:'ubicación',unit:'unidad',units:'unidades',quantity:'cantidad',price:'precio',cost:'costo',value:'valor',assets:'bienes',asset:'bien',stock:'existencias',
  current:'actual',status:'estado',condition:'condición',category:'categoría',code:'código',registration:'registro',registered:'registrado',created:'creación',updated:'actualización',
  createdby:'registrado por',by:'por',at:'fecha',iso:'',uid:'código',id:'identificador',branch:'agencia',source:'origen',origin:'origen',destination:'destino',driver:'conductor',
  vehicle:'vehículo',mobile:'móvil',plate:'placa',purchase:'compra',department:'área',responsible:'responsable',assigned:'asignado',event:'jornada',events:'jornadas',sports:'deportes',
  attendance:'asistencia',late:'tardanzas',absent:'ausentes',present:'presentes',participant:'participante',participants:'participantes',justified:'justificado',exempt:'exento',
  author:'autor',user:'usuario',role:'rol',profile:'ficha',child:'hijo',children:'hijos',alternate:'alternativo',phone:'teléfono',relationship:'parentesco',license:'licencia',address:'dirección',
  period:'período',statuslabel:'estado',label:'etiqueta',document:'documento',physical:'físico',inventory:'inventario',record:'registro',movement:'movimiento',method:'método',receipt:'recibo',
  start:'inicio',end:'fin',installments:'cuotas',installment:'cuota',schedule:'plan',history:'historial',summary:'resumen',disbursement:'desembolso',disbursed:'desembolsado',
}
export function reportLabel(key:string):string {
  if (Object.hasOwn(names,key)) return names[key]
  const text=key.replace(/(Cents|Bob)$/,'').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().split(/[ _]+/).map(word=>Object.hasOwn(words,word)?words[word]:word).filter(Boolean).join(' ')
  return text.charAt(0).toUpperCase()+text.slice(1)+(/(Bob|Cents)$/.test(key)?' (Bs)':'')
}
const values:Record<string,string> = {
  active:'Activo',inactive:'Inactivo',retired:'Retirado',owner:'Propietario',driver:'Chofer',conductor:'Chofer',pending:'Pendiente',disbursed:'Desembolsado',legacy_unknown:'Histórico por verificar',
  paid:'Pagado',partial:'Parcial',overdue:'Vencido',voided:'Anulado',cancelled:'Anulado',completed:'Completado',scheduled:'Programado',late:'Tardanza',present:'Presente',absent:'Ausente',exempt:'Exento',
  all:'Todos',cash:'Efectivo',qr:'Pago QR',transfer:'Transferencia',none:'Sin método',bank:'Banco',punata:'Punata',cochabamba:'Cochabamba',both:'Ambas agencias',
  contribution_income:'Mensualidad',monthly_fee_income:'Mensualidad',loan_disbursement:'Desembolso de préstamo',loan_repayment:'Cobro de préstamo',fine_income:'Cobro de multa',
  shipment_income:'Encomienda en origen',cod_income:'Cobro en destino',initial_cash:'Fondo inicial',expense:'Egreso',general_expense:'Gasto general',worker_payroll:'Haberes',
  passenger_ticket_income:'Venta de pasajes',passenger_ticket_payout:'Liquidación de pasajes',refund:'Devolución',driver_remittance:'Rendición del conductor',
  sports_attendance:'Asistencia deportiva',documento_fisico:'Documento físico',asistencia_deportiva:'Asistencia deportiva',movimiento_insumo:'Movimiento de insumos',
  members:'Afiliados',dues:'Cuotas',loans:'Préstamos',fines:'Multas',sports:'Deportes',physical_inventory:'Inventario físico',consumables:'Insumos',
}
export function reportCell(value:unknown,key=''):string|number {
  if(value==null)return ''
  if(typeof value==='boolean')return value?'Sí':'No'
  if(typeof value==='number')return key.endsWith('Cents')?value/100:value
  const text=String(value)
  if(/(status|type|category|method|attendance|branchId|tipoRegistro|source|role|condition|kind|location)$/i.test(key) && Object.hasOwn(values,text))return values[text]
  return text
}
