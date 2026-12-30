import type { FinancialMovement as Movement } from '../types/index.ts'

const labels: Record<string,string> = {
  shipment_income:'Cobro Encomienda (Origen)', origin_paid:'Cobro Encomienda (Origen)', cod_income:'Cobro en destino ingresado a caja',
  passenger_ticket_income:'Ingreso por pasajes', passenger_ticket_payout:'Pago de pasajes al conductor',
  driver_route_cod_collected:'Cobro en ruta', worker_payroll:'Pago de haberes', initial_cash:'Fondo base',
  contribution_income:'Mensualidad', monthly_fee_income:'Mensualidad', loan_disbursement:'Desembolso de préstamo',
  loan_repayment:'Pago de préstamo', fine_income:'Pago de multa', expense:'Egreso', general_expense:'Gasto general',
  adjustment:'Ajuste',refund:'Devolución',driver_remittance:'Rendición del conductor',
}
export function movementLabel(m: Movement) {
  return m.category === 'anulacion_mensualidad' ? 'Anulación de mensualidad' : labels[m.type] || 'Otro movimiento'
}
export function outgoing(m: Movement) {
  return m.category !== 'anulacion_mensualidad' && (m.amountCents < 0 || ['loan_disbursement','expense','passenger_ticket_payout','worker_payroll','general_expense','refund'].includes(m.type))
}
