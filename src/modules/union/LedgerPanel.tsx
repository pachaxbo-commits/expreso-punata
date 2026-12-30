import { useState } from 'react'
import { observedHttpsCallable } from '../../firebase/observedCallable'
import { functions } from '../../firebase/config'
import { formatCurrencyBob } from '../../domain/parcelEngine'

const titles = {dues:'Mensualidades',loans:'Préstamos internos',fines:'Multas',sports:'Deportes'}
type Kind = keyof typeof titles
type Payment = {id:string; receipt:string; amount:number; date:string; voided:boolean; shift:boolean}
type Row = {id:string;day:string;number:string;name:string;detail:string;status:string;amount:number;paid:number;balance:number;payments?:Payment[]}
const statuses:Record<string,string> = {paid:'Pagado',pending:'Pendiente',partial:'Parcial',overdue:'Vencido',active:'Vigente',pending_disbursement:'Sin desembolsar',cancelled:'Anulado',voided:'Anulada',late:'Tardanza',absent:'Ausente',present:'Presente',exempt:'Exento',justified:'Justificado'}
const list = observedHttpsCallable<{kind:Kind;branchId:string;cursor:string|null;start:string;end:string},{rows:Row[];cursor:string|null}>(functions,'unionLedgerPage')
const reverse = observedHttpsCallable<{dueId:string;paymentId:string;branchId:string;reason:string},{success:boolean}>(functions,'voidMemberDuePayment')
const money = (v:number)=>v == null ? '—' : formatCurrencyBob(v,true)
export function LedgerPanel({kind,branchId}:{kind:Kind;branchId:string}) {
  const [mode,setMode]=useState('all')
  const [from,setFrom]=useState('')
  const [to,setTo]=useState('')
  const [rows,setRows]=useState<Row[]>()
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const [pending,setPending]=useState<{row:Row;payment:Payment}>()
  const [reason,setReason]=useState('')
  const title=titles[kind]+' · '+(branchId==='punata'?'Punata':'Cochabamba')
  const headers=[kind==='dues'?'Vencimiento':kind==='loans'?'Otorgado':'Fecha','N.º','Afiliado',kind==='dues'?'Período':kind==='sports'?'Jornada':kind==='loans'?'Préstamo':'Motivo','Estado',...(kind==='sports'?[]:['Importe','Pagado','Saldo'])]
  const cells=(r:Row)=>[r.day || 'Sin fecha',r.number,r.name,r.detail,statuses[r.status] || 'Sin clasificar',...(kind==='sports'?[]:[money(r.amount),money(r.paid),money(r.balance)])]
  const start=mode==='month'?from+'-01':from
  const end=mode==='month' && from ? new Date(Date.UTC(Number(from.slice(0,4)),Number(from.slice(5)),0)).toISOString().slice(0,10):mode==='range'?to:from
  async function load(success='') {
    setBusy(true);setRows(undefined);setMessage(success)
    try {
      const data:Row[]=[]
      let cursor:string|null=null
      do {
        const response:{rows:Row[];cursor:string|null}=(await list({kind,branchId,cursor,start,end})).data
        data.push(...response.rows)
        cursor=response.cursor
      } while(cursor)
      setRows(data.sort((a,b)=>(b.day || '').localeCompare(a.day || '') || String(a.name).localeCompare(String(b.name))))
    } catch(e){setMessage(success+' '+(e instanceof Error?e.message:'Error al consultar el listado.'))}
    finally {setBusy(false)}
  }
  function print() {
    const win=window.open('','_blank')
    if(!win) {setMessage('Permita abrir la ventana de impresión.');return}
    win.document.title=title
    const style=win.document.createElement('style')
    style.textContent='@page{size:A4 landscape;margin:12mm}body{font:12px Arial;color:#143630}table{width:100%;border-collapse:collapse}td,th{padding:6px;border:1px solid #abc;text-align:left}tr{break-inside:avoid}thead{display:table-header-group}'
    win.document.head.append(style)
    const heading=win.document.createElement('h2')
    heading.textContent=title+' · '+(start?start+' al '+end:'Todo el historial')+' · '+rows?.length+' registros'
    win.document.body.append(heading)
    const table=win.document.createElement('table')
    const tr=table.createTHead().insertRow()
    for(const label of headers){const th=win.document.createElement('th');th.textContent=label;tr.append(th)}
    const body=table.createTBody()
    for(const row of rows || []){const line=body.insertRow();for(const cell of cells(row))line.insertCell().textContent=cell || '—'}
    win.document.body.append(table);win.print()
  }
  async function cancel() {
    if(!pending || busy)return
    setBusy(true)
    try{
      await reverse({dueId:pending.row.id,paymentId:pending.payment.id,branchId,reason:reason.trim()})
      setPending(undefined); setReason(''); await load('Pago anulado. Se corrigieron el saldo y la caja original.')
    }catch(e){setMessage(e instanceof Error?e.message:'No se pudo anular el pago.');setBusy(false)}
  }
  return <details className="mb-4 rounded-xl border bg-white p-3 text-sm">
    <summary className="cursor-pointer font-bold text-emerald-900">Historial e impresión · {title}{kind==='dues'?' · Anular pago':''}</summary>
    <form onSubmit={e=>{e.preventDefault();void load()}}>
      <fieldset disabled={busy || !!pending} className="my-3 flex flex-wrap items-center gap-2">
        <label>Filtrar por {headers[0].toLowerCase()} <select className="rounded border p-2" value={mode} onChange={e=>{setMode(e.target.value);setFrom('');setTo('');setRows(undefined)}}>
          <option value="all">Todo el historial</option><option value="day">Día</option><option value="month">Mes</option><option value="range">Rango de fechas</option>
        </select></label>
        {mode!=='all' && <input aria-label="Desde" required type={mode==='month'?'month':'date'} value={from} onChange={e=>{setFrom(e.target.value);setRows(undefined)}}/>}
        {mode==='range' && <input aria-label="Hasta" required type="date" min={from} value={to} onChange={e=>{setTo(e.target.value);setRows(undefined)}}/>}
        <button className="rounded bg-emerald-800 p-2 text-white">{busy?'Consultando…':'Consultar listado'}</button>
        {!!rows?.length && <button type="button" onClick={print} className="rounded border p-2 font-bold">Imprimir listado ({rows.length})</button>}
      </fieldset>
    </form>
    {pending && <div role="alertdialog" aria-label="Anular pago" className="rounded border border-red-300 bg-rose-50 p-3">
      <strong>{pending.row.name} · {pending.row.detail} · {pending.payment.receipt} · {money(pending.payment.amount)}</strong>
      <p>Solo corrige el registro en la caja original abierta. No devuelve dinero.</p>
      <input className="my-2 w-full rounded p-2" value={reason} maxLength={300} placeholder="Motivo de anulación" onChange={e=>setReason(e.target.value)}/>
      <button disabled={busy||reason.trim().length<5} onClick={()=>void cancel()} className="rounded bg-rose-800 p-2 text-white disabled:opacity-40">Confirmar anulación</button>
      <button disabled={busy} className="ml-3" onClick={()=>{setPending(undefined);setReason('');setMessage('')}}>Cancelar</button>
    </div>}
    {message && <p role="status">{message}</p>}
    {rows && !rows.length && <p>Sin registros en la agencia y fechas seleccionadas.</p>}
    {!!rows?.length && !pending && <div className="max-h-96 overflow-auto"><table className="w-full text-left text-xs"><thead><tr>{headers.map(h=><th key={h} className="p-2">{h}</th>)}{kind==='dues' && <th>Recibos</th>}</tr></thead><tbody>
      {rows.map(r=><tr key={r.id} className="border-t">{cells(r).map((v,i)=><td className="p-2" key={headers[i]}>{v}</td>)}
        {kind==='dues' && <td>{r.payments?.map(payment=><div className="my-2" key={payment.id}>{payment.receipt} · {money(payment.amount)} {payment.voided?'Anulado':!payment.shift?'Sin turno':<button onClick={()=>{setPending({row:r,payment});setMessage('')}} className="rounded border px-2 text-rose-800">Anular pago</button>}</div>)}</td>}
      </tr>)}
    </tbody></table></div>}
  </details>
}
