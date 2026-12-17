"use client";
import * as React from "react"
import * as SheetPrimitive from "@radix-ui/react-dialog"
import { cva } from "class-variance-authority";
import { XIcon } from "@phosphor-icons/react"

import { cn } from "../../lib/utils.js"
import { useUI } from "../../i18n/index.js"

const Sheet = SheetPrimitive.Root

const SheetTrigger = SheetPrimitive.Trigger

const SheetClose = SheetPrimitive.Close

const SheetPortal = SheetPrimitive.Portal

const SheetOverlay = React.forwardRef(({ className, ...props }, ref) => (
  <SheetPrimitive.Overlay
    className={cn(
      "fixed inset-0 z-50 bg-black/30 data-[state=open]:[animation:scrim-fade-in_0.2s_ease-out] data-[state=closed]:[animation:scrim-fade-out_0.2s_ease-out_forwards]",
      className
    )}
    {...props}
    ref={ref} />
))
SheetOverlay.displayName = SheetPrimitive.Overlay.displayName

const sheetVariants = cva(
  "fixed z-50 gap-4 bg-background p-6 shadow-lg transition ease-in-out",
  {
    variants: {
      side: {
        top: "inset-x-0 top-0 border-b data-[state=open]:[animation:slide-in-from-top_0.3s_ease-out] data-[state=closed]:[animation:slide-out-to-top_0.25s_ease-in_forwards]",
        bottom:
          "inset-x-0 bottom-0 border-t data-[state=open]:[animation:slide-in-from-bottom_0.3s_ease-out] data-[state=closed]:[animation:slide-out-to-bottom_0.25s_ease-in_forwards]",
        left: "inset-y-0 left-0 h-full w-3/4 border-r sm:max-w-sm data-[state=open]:[animation:slide-in-from-left_0.3s_ease-out] data-[state=closed]:[animation:slide-out-to-left_0.25s_ease-in_forwards]",
        right:
          "inset-y-0 right-0 h-full w-3/4 border-l sm:max-w-sm data-[state=open]:[animation:slide-in-from-right_0.3s_ease-out] data-[state=closed]:[animation:slide-out-to-right_0.25s_ease-in_forwards]",
      },
    },
    defaultVariants: {
      side: "right",
    },
  }
)

// --- Resizable side panel (opt-in) -----------------------------------------

const SM_MEDIA_QUERY = "(min-width: 640px)"
const MAX_VIEWPORT_RATIO = 0.95
const KEY_STEP = 24
const KEY_STEP_LARGE = 96
const STORAGE_PREFIX = "sheet-width:"

function readStoredWidth(storageKey) {
  if (!storageKey || typeof window === "undefined") return null
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + storageKey)
    const n = Number(raw)
    return raw !== null && Number.isFinite(n) && n > 0 ? n : null
  } catch {
    return null
  }
}

function writeStoredWidth(storageKey, width) {
  if (!storageKey || typeof window === "undefined") return
  try {
    window.localStorage.setItem(STORAGE_PREFIX + storageKey, String(Math.round(width)))
  } catch {
    // storage unavailable or full: the width simply is not persisted
  }
}

function useIsDesktop(enabled) {
  const query = () =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(SM_MEDIA_QUERY).matches
      : true
  const [isDesktop, setIsDesktop] = React.useState(query)
  React.useEffect(() => {
    if (!enabled || typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined
    const mql = window.matchMedia(SM_MEDIA_QUERY)
    const onChange = () => setIsDesktop(mql.matches)
    onChange()
    mql.addEventListener?.("change", onChange)
    return () => mql.removeEventListener?.("change", onChange)
  }, [enabled])
  return isDesktop
}

function useViewportWidth(enabled) {
  const read = () => (typeof window === "undefined" ? 1280 : window.innerWidth)
  const [vw, setVw] = React.useState(read)
  React.useEffect(() => {
    if (!enabled || typeof window === "undefined") return undefined
    const onResize = () => setVw(window.innerWidth)
    onResize()
    window.addEventListener("resize", onResize)
    return () => window.removeEventListener("resize", onResize)
  }, [enabled])
  return vw
}

/**
 * Resize state for a right-side Sheet. `width` is the user/default width in px
 * (null = let the className decide). The effective width is re-clamped on every
 * render against the live viewport, so shrinking the window never leaves the
 * panel wider than 95vw.
 */
function useSheetResize({ enabled, defaultWidth, minWidth, storageKey, contentRef }) {
  const [width, setWidth] = React.useState(() => readStoredWidth(storageKey) ?? defaultWidth ?? null)
  const [dragging, setDragging] = React.useState(false)
  const viewportWidth = useViewportWidth(enabled)

  const max = Math.floor(viewportWidth * MAX_VIEWPORT_RATIO)
  const min = Math.min(minWidth, max)
  const clamp = React.useCallback((w) => Math.min(Math.max(w, min), max), [min, max])

  const effectiveWidth = enabled && width != null ? clamp(width) : null

  // Current rendered width, measured when the className still decides it.
  const currentWidth = React.useCallback(
    () => effectiveWidth ?? contentRef.current?.getBoundingClientRect().width ?? min,
    [effectiveWidth, contentRef, min]
  )

  const commit = React.useCallback(
    (w) => {
      const next = clamp(w)
      setWidth(next)
      return next
    },
    [clamp]
  )
  const persist = React.useCallback((w) => writeStoredWidth(storageKey, w), [storageKey])

  return { effectiveWidth, currentWidth, min, max, dragging, setDragging, commit, persist }
}

/**
 * Drag handle for the inner (left) edge of a right-side Sheet. All of its
 * markup and classes live here so the look can be swapped in one place.
 */
function SheetResizeHandle({ label, value, min, max, dragging, onDragStart, onDragMove, onDragEnd, onKeyDown }) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-testid="SheetResizeHandle"
      data-dragging={dragging ? "true" : undefined}
      onPointerDown={onDragStart}
      onPointerMove={onDragMove}
      onPointerUp={onDragEnd}
      onPointerCancel={onDragEnd}
      onKeyDown={onKeyDown}
      className={cn(
        "absolute inset-y-0 left-0 z-10 hidden w-1.5 cursor-col-resize touch-none select-none sm:block",
        "bg-transparent transition-colors hover:bg-border focus-visible:bg-ring focus-visible:outline-none",
        dragging && "bg-ring"
      )}
    />
  )
}

function assignRef(ref, node) {
  if (typeof ref === "function") ref(node)
  else if (ref) ref.current = node
}

const SheetContent = React.forwardRef(({
  side = "right",
  className,
  children,
  style,
  resizable = false,
  defaultWidth,
  minWidth = 480,
  storageKey,
  resizeLabel,
  ...props
}, ref) => {
  const ui = useUI()
  const contentRef = React.useRef(null)
  const setRefs = React.useCallback(
    (node) => {
      contentRef.current = node
      assignRef(ref, node)
    },
    [ref]
  )

  const isDesktop = useIsDesktop(resizable)
  // Only right-side sheets resize; the prop is ignored for any other side.
  const active = resizable && side === "right" && isDesktop
  const resize = useSheetResize({ enabled: active, defaultWidth, minWidth, storageKey, contentRef })

  // aria-valuenow needs a number even while the className still decides the width.
  const [measured, setMeasured] = React.useState(null)
  React.useLayoutEffect(() => {
    if (active && resize.effectiveWidth == null) {
      setMeasured(contentRef.current?.getBoundingClientRect().width ?? null)
    }
  }, [active, resize.effectiveWidth])

  const dragStartRef = React.useRef(false)
  const lastWidthRef = React.useRef(null)

  const onDragStart = (e) => {
    if (e.button !== undefined && e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    dragStartRef.current = true
    resize.setDragging(true)
    document.body.style.userSelect = "none"
  }
  const onDragMove = (e) => {
    if (!dragStartRef.current) return
    lastWidthRef.current = resize.commit(window.innerWidth - e.clientX)
  }
  const onDragEnd = (e) => {
    if (!dragStartRef.current) return
    dragStartRef.current = false
    e.currentTarget.releasePointerCapture?.(e.pointerId)
    document.body.style.userSelect = ""
    resize.setDragging(false)
    if (lastWidthRef.current != null) resize.persist(lastWidthRef.current)
    lastWidthRef.current = null
  }
  // Never leave the page unselectable if the sheet closes mid-drag.
  React.useEffect(() => () => {
    if (dragStartRef.current) document.body.style.userSelect = ""
  }, [])

  const onKeyDown = (e) => {
    const step = e.shiftKey ? KEY_STEP_LARGE : KEY_STEP
    let next = null
    // The panel grows towards the left, so ArrowLeft widens it.
    if (e.key === "ArrowLeft") next = resize.currentWidth() + step
    else if (e.key === "ArrowRight") next = resize.currentWidth() - step
    else if (e.key === "Home") next = resize.max
    else if (e.key === "End") next = resize.min
    if (next == null) return
    e.preventDefault()
    resize.persist(resize.commit(next))
  }

  const translated = ui("resizePanel")
  const label = resizeLabel ?? (translated === "resizePanel" ? "Resize panel" : translated)

  const mergedStyle = active && resize.effectiveWidth != null
    ? { ...style, width: resize.effectiveWidth, maxWidth: "none" }
    : style

  return (
    <SheetPortal data-testid="SheetPortal__36174a">
      <SheetOverlay data-testid="SheetOverlay__36174a" />
      <SheetPrimitive.Content
        ref={setRefs}
        className={cn(sheetVariants({ side }), className)}
        style={mergedStyle}
        {...props}>
        {active && (
          <SheetResizeHandle
            label={label}
            value={resize.effectiveWidth ?? measured ?? resize.min}
            min={resize.min}
            max={resize.max}
            dragging={resize.dragging}
            onDragStart={onDragStart}
            onDragMove={onDragMove}
            onDragEnd={onDragEnd}
            onKeyDown={onKeyDown}
            data-testid="SheetResizeHandle__36174a" />
        )}
        <SheetPrimitive.Close
          aria-label="Close"
          className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none data-[state=open]:bg-secondary">
          <XIcon className="h-4 w-4" aria-hidden="true" data-testid="X__36174a" />
          <span className="sr-only">Close</span>
        </SheetPrimitive.Close>
        {children}
      </SheetPrimitive.Content>
    </SheetPortal>
  );
})
SheetContent.displayName = SheetPrimitive.Content.displayName

const SheetHeader = ({
  className,
  ...props
}) => (
  <div
    className={cn("flex flex-col space-y-2 text-center sm:text-left", className)}
    {...props} />
)
SheetHeader.displayName = "SheetHeader"

const SheetFooter = ({
  className,
  ...props
}) => (
  <div
    className={cn("flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2", className)}
    {...props} />
)
SheetFooter.displayName = "SheetFooter"

const SheetTitle = React.forwardRef(({ className, ...props }, ref) => (
  <SheetPrimitive.Title
    ref={ref}
    className={cn("text-lg font-semibold text-foreground", className)}
    {...props} />
))
SheetTitle.displayName = SheetPrimitive.Title.displayName

const SheetDescription = React.forwardRef(({ className, ...props }, ref) => (
  <SheetPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props} />
))
SheetDescription.displayName = SheetPrimitive.Description.displayName

export {
  Sheet,
  SheetPortal,
  SheetOverlay,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
