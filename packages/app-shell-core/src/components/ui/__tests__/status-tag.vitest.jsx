// @covers packages/app-shell-core/src/components/ui/status-tag.jsx
import { render, screen } from '@testing-library/react';
import { StatusTag } from '../status-tag';

describe('StatusTag', () => {
  it('renders label text', () => {
    render(<StatusTag status="CO" label="Completed" />);
    expect(screen.getByText('Completed')).toBeInTheDocument();
  });

  it('falls back to status as text when no label', () => {
    render(<StatusTag status="CO" />);
    expect(screen.getByText('CO')).toBeInTheDocument();
  });

  it.each([
    ['CO', 'success'],
    ['completed', 'success'],
    ['true', 'success'],
    ['IP', 'warning'],
    ['in process', 'warning'],
    ['VO', 'destructive'],
    ['voided', 'destructive'],
    ['DR', 'neutral'],
    ['unknown-status', 'neutral'],
  ])('maps status="%s" to tone="%s"', (status, expectedTone) => {
    render(<StatusTag status={status} label={`s-${status}`} />);
    const el = screen.getByText(`s-${status}`);
    expect(el.className).toContain(`status-tag--${expectedTone}`);
  });

  it('accepts explicit tone prop that overrides status-derived tone', () => {
    // CO would normally map to "success", but explicit tone overrides
    render(<StatusTag status="CO" tone="destructive" label="Override" />);
    const el = screen.getByText('Override');
    expect(el.className).toContain('status-tag--destructive');
    expect(el.className).not.toContain('status-tag--success');
  });

  it('renders the blue tone with the Figma Badge Blue palette (ETP-6516)', () => {
    render(<StatusTag status="SB" tone="blue" label="Sent" />);
    const el = screen.getByText('Sent');
    expect(el.className).toContain('status-tag--blue');
    expect(el).toHaveStyle({ background: '#EBEFFF', color: '#2B48BC' });
  });

  it('renders the peach and gray tones with the Figma Badge palettes (ETP-6516)', () => {
    const { rerender } = render(<StatusTag status="X" tone="peach" label="p" />);
    expect(screen.getByText('p').className).toContain('status-tag--peach');
    expect(screen.getByText('p')).toHaveStyle({ background: '#FFF2EE', color: '#B82E00' });
    rerender(<StatusTag status="X" tone="gray" label="g" />);
    expect(screen.getByText('g')).toHaveStyle({ background: '#F3F5F9', color: '#40465C' });
  });

  it('applies correct CSS classes per tone', () => {
    const { rerender } = render(<StatusTag status="CO" label="s" />);
    expect(screen.getByText('s').className).toContain('status-tag--success');

    rerender(<StatusTag status="VO" label="d" />);
    expect(screen.getByText('d').className).toContain('status-tag--destructive');
  });

  it('merges custom className', () => {
    render(<StatusTag status="CO" label="cls" className="my-cls" />);
    const el = screen.getByText('cls');
    expect(el.className).toContain('my-cls');
  });

  it('forwards extra props to the span and merges style after the token styles', () => {
    render(<StatusTag status="CO" label="x" data-testid="t" aria-label="al" title="ti" style={{ color: 'rgb(1, 2, 3)' }} />);
    const el = screen.getByTestId('t');
    expect(el).toHaveAttribute('aria-label', 'al');
    expect(el).toHaveAttribute('title', 'ti');
    expect(el).toHaveStyle({ color: 'rgb(1, 2, 3)', whiteSpace: 'nowrap' });
  });
});
