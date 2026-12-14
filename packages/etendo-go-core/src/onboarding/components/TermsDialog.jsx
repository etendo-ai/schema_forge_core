import React from 'react';
import { ArrowSquareOutIcon, CircleNotchIcon } from '@phosphor-icons/react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@etendo-ai/app-shell-core/components/ui/dialog';
import { Button } from '@etendo-ai/app-shell-core/components/ui/button';
import { TermsContent } from './TermsContent.jsx';
import { useTermsDocument } from './useTermsDocument.js';

/** ETP-6648 — the published terms on the website, linked from the dialog's footer. */
export const TERMS_WEB_URL = 'https://etendo.ai/terminos-y-condiciones/';

/**
 * ETP-6081 — the terms and conditions in force, over the register screen so nothing typed in the
 * form is lost. Closes with its button, Escape or a click outside (the Radix dialog's own
 * behaviour).
 *
 * ETP-6244 — the text is the Word document attached in Classic to the version, converted to HTML
 * by `loadDocument` the first time the dialog opens and rebuilt from an allowlist by
 * `TermsContent`.
 */
/**
 * The terms and conditions of the register screen.
 *
 * ETP-6648 — the footer links the published terms on the website. The consent to promotional
 * mail it used to hold (ETP-6081) is now on the register form itself.
 */
export function TermsDialog({
  open, onOpenChange, terms, loading, error, onRetry, ui, loadDocument,
}) {
  const termsDocument = useTermsDocument(open, terms, loadDocument);
  const isLoading = loading || (!error && termsDocument.loading);
  const loadError = error || termsDocument.error;
  const retry = error ? onRetry : termsDocument.retry;
  const content = termsDocument.html;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} data-testid="Dialog__terms">
      <DialogContent
        className="flex max-h-[85vh] max-w-3xl flex-col gap-4 sm:rounded-2xl"
        data-testid="terms-dialog">
        <DialogHeader data-testid="DialogHeader__terms">
          <DialogTitle data-testid="DialogTitle__terms">{ui('onboardingTermsTitle')}</DialogTitle>
          <DialogDescription className="sr-only" data-testid="DialogDescription__terms">
            {ui('onboardingTermsTitle')}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto pr-2" data-testid="terms-dialog-body">
          {isLoading && (
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <CircleNotchIcon className="h-4 w-4 animate-spin" data-testid="Loader2__terms" />
              {ui('onboardingTermsLoading')}
            </div>
          )}
          {!isLoading && loadError && (
            <div className="space-y-3">
              <p className="text-sm text-rose-600" data-testid="terms-dialog-error">
                {ui('onboardingTermsUnavailable')}
              </p>
              {retry && (
                <Button type="button" variant="outline" onClick={retry} data-testid="terms-dialog-retry">
                  {ui('onboardingTermsRetry')}
                </Button>
              )}
            </div>
          )}
          {!isLoading && !loadError && terms && <TermsContent content={content} data-testid="TermsContent__962863" />}
        </div>
        <div className="flex items-center justify-between gap-4 border-t border-slate-200 pt-4">
          <a
            href={TERMS_WEB_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-900 underline underline-offset-2 hover:text-slate-700"
            data-testid="terms-dialog-web-link">
            {ui('onboardingTermsViewOnWeb')}
            <ArrowSquareOutIcon className="h-4 w-4" aria-hidden="true" data-testid="ExternalLink__terms" />
          </a>
          <Button
            type="button"
            onClick={() => onOpenChange(false)}
            className="h-10 rounded-lg bg-[#121217] px-5 text-white hover:bg-accent-highlight hover:text-accent-highlight-foreground"
            data-testid="terms-dialog-close">
            {ui('onboardingTermsClose')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default TermsDialog;
