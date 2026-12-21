import React, { useState } from 'react'
import { X, Printer, FileText, ShieldCheck } from 'lucide-react'
import type { UnionMember } from '../../types/index.ts'
import type { UnionMemberChild } from '../../services/unionService.ts'
import {
  buildMemberFichaPrintPayload,
  buildUnionMemberFichaRows,
  downloadUnionMemberFichaPdf,
  MEMBER_FICHA_ADMIN_NOTICE,
} from '../../services/unionMemberFichaPdfService.ts'
import { printEngine } from '../../services/printing/printEngineService.ts'
import { getDefaultPrinter } from '../../services/printing/printerProfiles.ts'
import { getUnionMemberCategoryLabel } from './memberCategories.ts'

interface MemberFichaModalProps {
  isOpen: boolean
  member: UnionMember | null
  childrenList?: UnionMemberChild[]
  operatorName: string
  branchId: string
  onClose: () => void
}

export const MemberFichaModal: React.FC<MemberFichaModalProps> = ({
  isOpen,
  member,
  childrenList = [],
  operatorName,
  branchId,
  onClose,
}) => {
  const [printing, setPrinting] = useState(false)
  const [printFeedback, setPrintFeedback] = useState('')

  if (!isOpen || !member) return null

  const rows = buildUnionMemberFichaRows(member)
  const sections = [...new Set(rows.map((r) => r.section))]

  const handlePrintTemplate = async () => {
    setPrinting(true)
    setPrintFeedback('')
    try {
      const payload = buildMemberFichaPrintPayload(member, operatorName, branchId)
      const res = await printEngine.printDocument(payload, getDefaultPrinter(branchId))
      setPrintFeedback(res.message)
    } catch (err) {
      setPrintFeedback(err instanceof Error ? err.message : 'No se pudo imprimir la ficha.')
    } finally {
      setPrinting(false)
    }
  }

  const handleDownloadPdf = () => {
    downloadUnionMemberFichaPdf(member, {
      children: childrenList,
      operatorName,
    })
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/70 backdrop-blur-sm p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="member-ficha-title"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="bg-[#064e3b] text-white px-5 py-3.5 flex items-center justify-between shrink-0">
          <div>
            <h3 id="member-ficha-title" className="text-sm sm:text-base font-extrabold text-[#facc15]">
              Ficha Individual de Afiliado
            </h3>
            <p className="text-[11px] text-emerald-100">
              {member.memberNumber} · {member.fullName}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar ficha de afiliado"
            className="p-1.5 rounded-lg hover:bg-emerald-800 text-emerald-100 hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs font-bold text-amber-950 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0 text-amber-700" />
            <span>{MEMBER_FICHA_ADMIN_NOTICE}</span>
          </div>

          <div className="p-4 rounded-xl bg-emerald-50/70 border border-emerald-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-lg font-black text-[#064e3b]">{member.fullName}</div>
              <div className="text-xs text-slate-600">
                {getUnionMemberCategoryLabel(member.category)} · Nº Afiliado: <strong className="font-mono">{member.memberNumber}</strong>
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-white border border-emerald-300 text-xs font-extrabold uppercase text-[#064e3b]">
              {member.status === 'active' ? 'Activo' : member.status === 'inactive' ? 'Inactivo' : member.status === 'suspended' ? 'Suspendido' : member.status === 'honorary' ? 'Honorario' : 'Retirado'}
            </span>
          </div>

          <div className="space-y-4">
            {sections.map((section) => (
              <div key={section} className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="bg-slate-50 px-3.5 py-2 border-b border-slate-200 text-[11px] font-black uppercase tracking-wider text-[#064e3b]">
                  {section}
                </div>
                <dl className="divide-y divide-slate-100 text-xs">
                  {rows
                    .filter((r) => r.section === section)
                    .map((r) => (
                      <div key={r.label} className="px-3.5 py-2 grid grid-cols-1 sm:grid-cols-3 gap-1">
                        <dt className="font-bold text-slate-600">{r.label}</dt>
                        <dd className="sm:col-span-2 text-slate-900">{r.value}</dd>
                      </div>
                    ))}
                </dl>
              </div>
            ))}

            {childrenList.length > 0 && (
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="bg-slate-50 px-3.5 py-2 border-b border-slate-200 text-[11px] font-black uppercase tracking-wider text-[#064e3b]">
                  Hijos registrados ({childrenList.length})
                </div>
                <ul className="divide-y divide-slate-100 text-xs">
                  {childrenList.map((child) => (
                    <li key={child.id} className="px-3.5 py-2 flex flex-wrap justify-between gap-1">
                      <span className="font-bold text-slate-900">{child.fullName}</span>
                      <span className="text-slate-500">CI: {child.ci || 'N/D'} · Tel: {child.phone || 'N/D'}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {printFeedback && (
            <p role="status" className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-900">
              {printFeedback}
            </p>
          )}
        </div>

        <div className="bg-slate-50 border-t border-slate-200 px-5 py-3 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleDownloadPdf}
              className="px-4 py-2 bg-[#064e3b] hover:bg-emerald-800 text-[#facc15] rounded-xl text-xs font-extrabold shadow flex items-center gap-1.5"
            >
              <FileText className="w-4 h-4" />
              Descargar PDF (A4)
            </button>
            <button
              type="button"
              disabled={printing}
              onClick={() => void handlePrintTemplate()}
              className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 rounded-xl text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
            >
              <Printer className="w-4 h-4 text-[#064e3b]" />
              {printing ? 'Imprimiendo...' : 'Imprimir ficha'}
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 rounded-xl text-xs font-bold"
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  )
}
