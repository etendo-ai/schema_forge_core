// @covers packages/etendo-go-core/src/onboarding/steps/LoginLinkStep.jsx
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * ETP-6782 — registering opens no session any more, so the one-time login link of the welcome mail
 * is a new sign-up's first session. The per-account capabilities (ETP-5806) that the register
 * answer used to carry must therefore arrive through this step.
 */

vi.mock('@etendo-ai/app-shell-core/i18n', () => ({
  useUI: () => key => key,
}));

vi.mock('../../api.js', () => ({
  consumeLoginLink: vi.fn(),
  resolveAuthErrorMessage: () => 'login link failed',
}));

const api = await import('../../api.js');
const { LoginLinkStep } = await import('../LoginLinkStep.jsx');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderStep(props = {}) {
  const handlers = {
    setToken: vi.fn(),
    setAccountName: vi.fn(),
    setCapabilities: vi.fn(),
    onAccountChange: vi.fn(),
    routeByEnvironments: vi.fn().mockResolvedValue(undefined),
  };
  render(
    <LoginLinkStep
      config={{ apiBase: '', brandLabel: 'Etendo' }}
      loginToken="tok-1"
      goToStep={vi.fn()}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

describe('LoginLinkStep capabilities (ETP-6782)', () => {
  it('hands the capabilities of the opened session to the flow', async () => {
    api.consumeLoginLink.mockResolvedValue({
      csrfToken: 'csrf-1',
      account: { name: 'Ada', email: 'ada@example.com' },
      capabilities: { structuredAddressForSepa: true },
    });
    const handlers = renderStep();

    fireEvent.click(screen.getByTestId('login-link-enter'));

    await waitFor(() => expect(handlers.routeByEnvironments).toHaveBeenCalledWith('csrf-1'));
    expect(handlers.setToken).toHaveBeenCalledWith('csrf-1');
    expect(handlers.setCapabilities).toHaveBeenCalledWith({ structuredAddressForSepa: true });
  });

  it('defaults to no capabilities when an older backend does not send any', async () => {
    api.consumeLoginLink.mockResolvedValue({
      csrfToken: 'csrf-1',
      account: { name: 'Ada' },
    });
    const handlers = renderStep();

    fireEvent.click(screen.getByTestId('login-link-enter'));

    await waitFor(() => expect(handlers.setCapabilities).toHaveBeenCalledWith({}));
  });

  it('does not touch the capabilities when the link is spent', async () => {
    api.consumeLoginLink.mockRejectedValue(Object.assign(new Error('spent'), {
      code: 'LOGIN_LINK_INVALID',
    }));
    const handlers = renderStep();

    fireEvent.click(screen.getByTestId('login-link-enter'));

    await screen.findByTestId('login-link-invalid');
    expect(handlers.setCapabilities).not.toHaveBeenCalled();
  });
});
