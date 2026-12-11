import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import LoginPage from './LoginPage';
import { LanguageProvider } from '../context/LanguageContext';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    login: vi.fn(),
    loginWithOtp: vi.fn(),
    requestOtp: vi.fn(),
    loading: false,
    error: null,
    isAuthenticated: false,
    user: null,
  }),
}));

const renderLoginPage = () =>
  render(
    <LanguageProvider>
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>
    </LanguageProvider>
  );

describe('LoginPage', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('renders a bilingual <a href="/"> Back to Home link and logo anchor', () => {
    renderLoginPage();

    const backHomeLink = screen.getByRole('link', { name: /back to home/i });
    expect(backHomeLink).toHaveAttribute('href', '/');

    const logoLink = screen.getByRole('link', { name: /target logistics/i });
    expect(logoLink).toHaveAttribute('href', '/');

    const langToggle = screen.getByRole('button', { name: /عربي/i });
    fireEvent.click(langToggle);

    const backHomeAr = screen.getByRole('link', { name: /العودة للرئيسية/i });
    expect(backHomeAr).toHaveAttribute('href', '/');
    expect(document.documentElement.dir).toBe('rtl');
  });
});
