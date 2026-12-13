import React, { useState, useEffect, useLayoutEffect, useRef } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  X,
  Pause,
  HelpCircle,
  CheckCircle2,
  AlertTriangle,
  Lightbulb,
  FileText,
  SkipForward,
} from 'lucide-react'
import type { TutorialStep, TutorialSection } from '../types'

interface TutorialOverlayCardProps {
  section: TutorialSection
  step: TutorialStep
  stepIndex: number
  totalSteps: number
  isContinuous: boolean
  onNext: () => void
  onPrev: () => void
  onPause: () => void
  onExit: () => void
}

type Rect = { top: number; left: number; width: number; height: number; bottom: number; right: number }

function rectFor(selector: string): Rect | null {
  try {
    const el = document.querySelector<HTMLElement>(selector)
    if (!el) return null
    const b = el.getBoundingClientRect()
    if (b.width === 0 && b.height === 0) return null
    return { top: b.top, left: b.left, width: b.width, height: b.height, bottom: b.bottom, right: b.right }
  } catch {
    return null
  }
}

export const TutorialOverlayCard: React.FC<TutorialOverlayCardProps> = ({
  section,
  step,
  stepIndex,
  totalSteps,
  isContinuous,
  onNext,
  onPrev,
  onPause,
  onExit,
}) => {
  const [targetRect, setTargetRect] = useState<Rect | null>(null)
  const [isMissing, setIsMissing] = useState(false)
  const [naturalCardSize, setNaturalCardSize] = useState<{ stepId: string; height: number } | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)

  // Keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onPause()
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLButtonElement || e.target instanceof HTMLSelectElement) return
        e.preventDefault()
        onNext()
      } else if (e.key === 'ArrowLeft') {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLButtonElement || e.target instanceof HTMLSelectElement) return
        if (stepIndex > 0) {
          e.preventDefault()
          onPrev()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onNext, onPrev, onPause, stepIndex])

  // Element tracking & Auto-scroll
  useLayoutEffect(() => {
    let hasScrolled = false
    let timeoutId: number | null = null
    let scrollSettleTimer: number | null = null
    let targetSettleTimer: number | null = null

    const updateRect = () => {
      if (timeoutId !== null) window.clearTimeout(timeoutId)
      let r = rectFor(step.target)
      if (!r && step.fallbackTarget) {
        r = rectFor(step.fallbackTarget)
      }

      if (r) {
        setIsMissing(false)
        if (!hasScrolled) {
          hasScrolled = true
          const targetEl = document.querySelector<HTMLElement>(step.target) || (step.fallbackTarget ? document.querySelector<HTMLElement>(step.fallbackTarget) : null)
          targetEl?.scrollIntoView({ block: 'center', behavior: 'auto' })
          setTargetRect(rectFor(step.target) || r)
        } else {
          setTargetRect(r)
        }
      } else {
        timeoutId = window.setTimeout(() => {
          setIsMissing(true)
          setTargetRect(null)
        }, 350)
      }
    }

    updateRect()
    // Context changes can reveal targets with a CSS transform (for example, the
    // mobile navigation drawer). Measure again after its short transition so
    // the spotlight does not remain at the drawer's previous, off-screen rect.
    targetSettleTimer = window.setTimeout(updateRect, 220)
    const handleResize = () => {
      const targetEl = document.querySelector<HTMLElement>(step.target) || (step.fallbackTarget ? document.querySelector<HTMLElement>(step.fallbackTarget) : null)
      const bounds = targetEl?.getBoundingClientRect()
      if (bounds && (bounds.top >= window.innerHeight || bounds.bottom <= 0)) {
        targetEl?.scrollIntoView({ block: 'center', behavior: 'auto' })
      }
      updateRect()
    }
    window.addEventListener('resize', handleResize)
    const handleScroll = () => {
      updateRect()
      if (scrollSettleTimer) window.clearTimeout(scrollSettleTimer)
      scrollSettleTimer = window.setTimeout(updateRect, 180)
    }
    window.addEventListener('scroll', handleScroll, true)

    const observer = new MutationObserver(updateRect)
    observer.observe(document.body, { childList: true, subtree: true, attributes: true })

    return () => {
      if (timeoutId) window.clearTimeout(timeoutId)
      if (scrollSettleTimer) window.clearTimeout(scrollSettleTimer)
      if (targetSettleTimer) window.clearTimeout(targetSettleTimer)
      window.removeEventListener('resize', handleResize)
      window.removeEventListener('scroll', handleScroll, true)
      observer.disconnect()
    }
  }, [step])

  useLayoutEffect(() => {
    const card = cardRef.current
    if (!card) return
    setNaturalCardSize({ stepId: step.id, height: card.getBoundingClientRect().height })
  }, [step.id])

  const windowH = window.innerHeight
  const windowW = window.innerWidth
  const width = Math.min(420, windowW - 24)
  const gap = 12
  const above = targetRect ? targetRect.top - 2 * gap : 0
  const below = targetRect ? windowH - targetRect.bottom - 2 * gap : 0
  const right = targetRect ? windowW - targetRect.right - 2 * gap : 0
  const left = targetRect ? targetRect.left - 2 * gap : 0
  const beside = targetRect && Math.max(left, right) >= width
  const placeBelow = below >= above
  const available = beside || !targetRect ? windowH - 2 * gap : Math.max(above, below)
  const cardMaxHeight = Math.min(560, Math.max(90, available))
  const measured = naturalCardSize?.stepId === step.id ? naturalCardSize.height : cardMaxHeight
  const height = Math.min(measured, cardMaxHeight)
  const anchorLeft = !targetRect ? windowW - width - gap
    : beside ? (right >= width ? targetRect.right + gap : targetRect.left - width - gap)
      : targetRect.left
  const anchorTop = !targetRect ? gap
    : beside ? targetRect.top
      : placeBelow ? targetRect.bottom + gap : targetRect.top - gap - height
  const clampedTop = Math.max(gap, Math.min(anchorTop, windowH - height - gap))
  const computedLeft = Math.max(gap, Math.min(anchorLeft, windowW - width - gap))

  return (
    <div className="fixed inset-0 z-[1200] pointer-events-none" aria-live="polite">
      {/* Resaltado del elemento enfocado (Spotlight) */}
      {targetRect && (
        <>
          <div
            className="fixed pointer-events-none rounded-xl ring-4 ring-[#facc15] shadow-2xl transition-all duration-300"
            data-tutorial-spotlight="true"
            style={{
              top: targetRect.top - 4,
              left: targetRect.left - 4,
              width: targetRect.width + 8,
              height: targetRect.height + 8,
            }}
          />
          {/* Sombra de atenuación suave alrededor */}
          <div
            className="fixed inset-0 bg-slate-950/40 pointer-events-auto"
            onClick={onPause}
            title="Haz clic para pausar el tutorial"
          />
        </>
      )}

      {/* Tarjeta Educativa del Paso — Rediseño Anti-Desbordamiento con Flexbox Estricto */}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="false"
        aria-label={`${section.title}: ${step.title}`}
        data-tutorial-card="true"
        className="fixed pointer-events-auto bg-white shadow-2xl border border-slate-200 overflow-hidden flex flex-col min-h-0 rounded-2xl z-[1202]"
        style={{ top: clampedTop, left: computedLeft, width, maxHeight: cardMaxHeight }}
      >
        {/* Cabecera Fija (shrink-0) */}
        <div className="bg-[#064e3b] text-white p-3.5 flex items-center justify-between border-b border-emerald-800 shrink-0">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#facc15]">
                {section.shortTitle}
              </span>
              <span className="text-[10px] bg-emerald-900/80 text-emerald-200 px-2 py-0.5 rounded-full font-mono">
                {isContinuous ? 'Ruta Operativa' : 'Módulo Individual'} · {stepIndex + 1}/{totalSteps}
              </span>
            </div>
            <h3 className="font-extrabold text-sm sm:text-base leading-tight mt-0.5 text-white">
              {step.title}
            </h3>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onPause}
              title="Pausar tutorial (Escape)"
              className="p-1.5 hover:bg-emerald-800 text-emerald-200 hover:text-white rounded-lg transition cursor-pointer"
            >
              <Pause className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onExit}
              title="Salir del tutorial"
              className="p-1.5 hover:bg-emerald-800 text-emerald-200 hover:text-white rounded-lg transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Barra de Progreso del Módulo (shrink-0) */}
        <div className="w-full bg-slate-100 h-1 shrink-0">
          <div
            className="bg-[#facc15] h-1 transition-all duration-300"
            style={{ width: `${((stepIndex + 1) / totalSteps) * 100}%` }}
          />
        </div>

        {/* Contenido Pedagógico Scrollable y Legible (flex-1 overflow-y-auto min-h-0) */}
        <div className="p-4 overflow-y-auto flex-1 min-h-0 space-y-3.5 text-xs text-slate-700 overscroll-contain">
          {/* Advertencia si no se detectó el elemento exacto */}
          {isMissing && (
            <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-xs flex items-start gap-2 shrink-0">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">No se encontró el control de este paso</p>
                <p className="text-[11px] text-amber-800 mt-0.5">
                  Puedes revisar la explicación o continuar con el siguiente paso.
                </p>
              </div>
            </div>
          )}

          {/* Bloque 1: ¿Para qué sirve? */}
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-slate-900 font-extrabold text-[11px] uppercase tracking-wider">
              <HelpCircle className="w-3.5 h-3.5 text-emerald-600" />
              <span>¿Para qué sirve?</span>
            </div>
            <p className="text-slate-600 leading-relaxed text-xs">
              {step.whatIsItFor || step.whatIsIt}
            </p>
          </div>

          {/* Bloque 2: ¿Qué debes hacer? */}
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-slate-900 font-extrabold text-[11px] uppercase tracking-wider">
              <FileText className="w-3.5 h-3.5 text-blue-600" />
              <span>¿Qué debes hacer o seleccionar?</span>
            </div>
            <p className="text-slate-600 leading-relaxed text-xs">
              {step.whatToWriteOrSelect}
            </p>
          </div>

          {/* Bloque 3: Ejemplo Práctico (Expreso Punata) */}
          <div className="bg-emerald-50/90 border border-emerald-200/90 rounded-xl p-3">
            <div className="flex items-center gap-1.5 text-emerald-950 font-bold text-[11px] uppercase tracking-wider mb-1">
              <Lightbulb className="w-3.5 h-3.5 text-emerald-700" />
              <span>Ejemplo Práctico (Expreso Punata)</span>
            </div>
            <p className="text-emerald-900 text-xs leading-relaxed font-medium">
              {step.example}
            </p>
          </div>

          {/* Bloque 4: ¿Qué sucede después? */}
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-slate-900 font-extrabold text-[11px] uppercase tracking-wider">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              <span>¿Qué sucede después?</span>
            </div>
            <p className="text-slate-600 leading-relaxed text-xs">
              {step.whatHappensAfter}
            </p>
          </div>

          {/* Bloque 5: Consejo Importante */}
          <div className="bg-amber-50/80 border border-amber-200/80 rounded-xl p-2.5">
            <p className="text-[11px] text-amber-950 leading-snug">
              <strong className="font-extrabold text-amber-950">Consejo: </strong>
              {step.importantTip}
            </p>
          </div>
        </div>

        {/* Barra Inferior Fija de Navegación (shrink-0) — SIEMPRE VISIBLE */}
        <div className="p-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={onPrev}
            disabled={stepIndex === 0}
            className="flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-200 disabled:opacity-30 disabled:pointer-events-none transition cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Anterior</span>
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onNext}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 transition cursor-pointer"
              title="Avanzar directamente al siguiente paso"
            >
              <SkipForward className="w-3 h-3 text-slate-400" />
              <span>Omitir paso</span>
            </button>

            <button
              type="button"
              onClick={onNext}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-black bg-[#064e3b] hover:bg-[#053d2e] text-white shadow-md transition cursor-pointer"
            >
              <span>{stepIndex === totalSteps - 1 ? 'Finalizar Módulo' : 'Siguiente'}</span>
              <ArrowRight className="w-3.5 h-3.5 text-[#facc15]" />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
