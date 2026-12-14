import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { XIcon } from "@phosphor-icons/react"

import { cn } from "../../lib/utils.js"
import { useUI } from "../../i18n/index.js"

const Dialog = DialogPrimitive.Root

const DialogTrigger = DialogPrimitive.Trigger

const DialogPortal = DialogPrimitive.Portal

const DialogClose = DialogPrimitive.Close

const DialogOverlay = React.forwardRef(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-50 bg-black/30 data-[state=open]:[animation:scrim-fade-in_0.2s_ease-out] data-[state=closed]:[animation:scrim-fade-out_0.2s_ease-out_forwards]",
      className
    )}
    {...props} />
))
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName

/**
 * Modal content panel.
 *
 * @param {object}  props
 * @param {boolean} [props.hideClose=false] When true the built-in corner close button is not
 *   rendered at all. Use it for pop-ups that draw their own close control (for example a
 *   `PopupButton variant="close"`). Esc and outside-click still close the dialog, and the
 *   title/description accessibility requirements are unchanged.
 */
const DialogContent = React.forwardRef(({ className, children, hideClose = false, ...props }, ref) => {
  const ui = useUI()
  // Without a dictionary useUI echoes the key: keep the historical English label then (callers and tests rely on it).
  const translated = ui("close")
  const closeLabel = translated === "close" ? "Close" : translated
  return (
  <DialogPortal data-testid="DialogPortal__6a5928">
    <DialogOverlay data-testid="DialogOverlay__6a5928" />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        "fixed left-[50%] top-[50%] z-50 grid w-full max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 border bg-background p-6 shadow-lg sm:rounded-lg data-[state=open]:[animation:modal-enter_0.22s_cubic-bezier(0.16,1,0.3,1)] data-[state=closed]:[animation:modal-exit_0.18s_cubic-bezier(0.4,0,0.2,1)_forwards]",
        className
      )}
      {...props}>
      {children}
      {!hideClose && (
      <DialogPrimitive.Close
        aria-label={closeLabel}
        className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground">
        <XIcon className="h-4 w-4" aria-hidden="true" data-testid="X__6a5928" />
        <span className="sr-only">{closeLabel}</span>
      </DialogPrimitive.Close>
      )}
    </DialogPrimitive.Content>
  </DialogPortal>
  )
})
DialogContent.displayName = DialogPrimitive.Content.displayName

const DialogHeader = ({
  className,
  ...props
}) => (
  <div
    className={cn("flex flex-col space-y-1.5 text-center sm:text-left", className)}
    {...props} />
)
DialogHeader.displayName = "DialogHeader"

const DialogFooter = ({
  className,
  ...props
}) => (
  <div
    className={cn("flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2", className)}
    {...props} />
)
DialogFooter.displayName = "DialogFooter"

const DialogTitle = React.forwardRef(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn("text-lg font-semibold leading-none tracking-tight", className)}
    {...props} />
))
DialogTitle.displayName = DialogPrimitive.Title.displayName

const DialogDescription = React.forwardRef(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props} />
))
DialogDescription.displayName = DialogPrimitive.Description.displayName

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}
