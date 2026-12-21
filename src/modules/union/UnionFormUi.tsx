import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Search, UserRound } from 'lucide-react'
import type { UnionMember } from '../../types/index.ts'

export const unionField = 'mt-1 w-full rounded-lg border border-slate-400 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-700'
export const unionLabel = 'block text-sm font-semibold text-slate-800'
export const unionCard = 'rounded-xl border border-slate-300 bg-white p-4 shadow-sm sm:p-5'
export const unionPrimary = 'inline-flex items-center justify-center gap-2 rounded-lg bg-[#064e3b] px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 disabled:opacity-50'

const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es').trim()
export const memberMatchesSearch = (member: Pick<UnionMember, 'fullName' | 'memberNumber'>, query: string) =>
  normalize(`${member.memberNumber} ${member.fullName}`).includes(normalize(query))

export function MemberPicker({ members, value, onChange, label = 'Afiliado', disabled = false }: {
  members: UnionMember[]; value: string; onChange: (id: string) => void; label?: string; disabled?: boolean
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const selected = members.find((member) => member.id === value)
  const matches = useMemo(() => members.filter((member) => memberMatchesSearch(member, query)).slice(0, 12), [members, query])
  useEffect(() => {
    input.current?.setCustomValidity(value && selected ? '' : 'Seleccione un afiliado de la lista.')
  }, [value, selected, query])
  const choose = (member: UnionMember) => { onChange(member.id); setQuery(''); setOpen(false); setActive(-1) }
  return <div className="relative" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setOpen(false); setActive(-1) }
  }}>
    <label htmlFor={id} className={unionLabel}>{label} <span className="text-red-700">*</span></label>
    {selected ? <div className="mt-1 flex min-h-10 items-center gap-2 rounded-lg border border-emerald-700 bg-emerald-50 px-3 py-2 text-sm text-emerald-950">
      <UserRound className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 break-words font-semibold">{selected.memberNumber} · {selected.fullName}</span>
      <button type="button" disabled={disabled} className="rounded p-1 text-emerald-900 underline" onClick={() => {
        onChange(''); setQuery(''); setOpen(true); setActive(-1)
        requestAnimationFrame(() => input.current?.focus())
      }}>Cambiar</button>
    </div> : <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-4 h-4 w-4 text-slate-600" aria-hidden="true" />
      <input ref={input} id={id} role="combobox" aria-autocomplete="list" aria-expanded={open}
        aria-controls={`${id}-list`} aria-activedescendant={open && active >= 0 ? `${id}-option-${active}` : undefined}
        required disabled={disabled} value={query} placeholder="Buscar por nombre o código"
        className={`${unionField} pl-9`} onFocus={() => setOpen(true)}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); setActive(-1) }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { setOpen(false); setActive(-1) }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault(); setOpen(true)
            setActive((current) => matches.length ? (event.key === 'ArrowDown' ? Math.min(current + 1, matches.length - 1) : Math.max(current - 1, 0)) : -1)
          }
          if (event.key === 'Enter' && open) { event.preventDefault(); if (matches[active >= 0 ? active : 0]) choose(matches[active >= 0 ? active : 0]) }
        }} />
      {open && <div id={`${id}-list`} role="listbox" className="absolute z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-lg border border-slate-300 bg-white p-1 shadow-lg">
        {matches.length ? matches.map((member, index) => <button key={member.id} id={`${id}-option-${index}`} role="option" aria-selected={active === index}
          type="button" tabIndex={-1} className={`block w-full rounded px-3 py-2 text-left text-sm text-slate-900 ${active === index ? 'bg-emerald-100' : 'hover:bg-emerald-50'}`}
          onMouseDown={(event) => event.preventDefault()} onClick={() => choose(member)}>{member.memberNumber} · {member.fullName}</button>)
          : <p className="px-3 py-2 text-sm text-slate-600">Sin coincidencias.</p>}
        {matches.length === 12 && <p className="px-3 py-1 text-xs text-slate-600">Afine la búsqueda para ver más resultados.</p>}
      </div>}
    </div>}
  </div>
}
