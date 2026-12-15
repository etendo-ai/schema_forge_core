// @covers packages/app-shell-core/src/components/ui/dialog.jsx
import { render, screen } from '@testing-library/react';
import { LocaleProvider } from '../../../i18n/index.js';
import { Dialog, DialogContent, DialogTitle } from '../dialog.jsx';

const body = (
  <Dialog open>
    <DialogContent aria-describedby={undefined}>
      <DialogTitle>t</DialogTitle>
    </DialogContent>
  </Dialog>
);

describe('DialogContent close button', () => {
  it('translates aria-label and sr-only text from genericLabels.close', () => {
    render(
      <LocaleProvider locale="es_ES" dictionaries={{ es_ES: { genericLabels: { close: 'Cerrar' } } }}>
        {body}
      </LocaleProvider>,
    );
    const btn = screen.getByRole('button', { name: 'Cerrar' });
    expect(btn).toHaveAttribute('aria-label', 'Cerrar');
    expect(btn.querySelector('.sr-only')).toHaveTextContent('Cerrar');
  });

  it('falls back to English Close without a locale dictionary', () => {
    render(body);
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });
});

describe('DialogContent hideClose', () => {
  const make = (contentProps) => (
    <Dialog open>
      <DialogContent aria-describedby={undefined} data-testid="dlg" {...contentProps}>
        <DialogTitle>title</DialogTitle>
        <p>body</p>
      </DialogContent>
    </Dialog>
  );

  it('renders the built-in close button by default', () => {
    render(make({}));
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('renders no built-in close button when hideClose is set', () => {
    render(make({ hideClose: true }));
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
  });

  it('does not leak hideClose to the DOM and keeps children and other props', () => {
    render(make({ hideClose: true, className: 'extra' }));
    const dlg = screen.getByTestId('dlg');
    expect(dlg).not.toHaveAttribute('hideclose');
    expect(dlg).not.toHaveAttribute('hideClose');
    expect(dlg).toHaveClass('extra');
    expect(screen.getByText('body')).toBeInTheDocument();
    expect(screen.getByText('title')).toBeInTheDocument();
  });
});
