import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import PublicLocationPage from './PublicLocationPage';
import { LanguageProvider } from '../context/LanguageContext';

// Mock GoogleMap so we verify LocationPicker never mounts it before window.google.maps exists
const mockUseJsApiLoader = vi.fn();

vi.mock('@react-google-maps/api', () => ({
  useJsApiLoader: (...args) => mockUseJsApiLoader(...args),
  GoogleMap: () => {
    if (typeof window === 'undefined' || !window.google?.maps) {
      throw new ReferenceError('google is not defined');
    }
    return <div data-testid="google-map-mock" />;
  },
}));

const renderLocationPage = (initialEntry = '/track/DGR-2RVN36ZRHRG0/location') =>
  render(
    <LanguageProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/track/:trackingNumber/location" element={<PublicLocationPage />} />
          <Route path="/location/:token" element={<PublicLocationPage />} />
          <Route path="/track/:trackingNumber" element={<div>Tracking Page</div>} />
          <Route path="/track" element={<div>Track Landing</div>} />
        </Routes>
      </MemoryRouter>
    </LanguageProvider>
  );

const SAMPLE_SHIPMENT = {
  trackingNumber: 'DGR-2RVN36ZRHRG0',
  status: 'out_for_delivery',
  receiverPhoneMasked: '****5678',
  receiverPhoneLast4: '5678',
  hasReceiverPhone: true,
  receiverCountryDialCode: '+965',
  destination: {
    city: 'Kuwait City',
    countryCode: 'KW',
    formattedAddress: 'Salmiya, Kuwait',
  },
};

describe('PublicLocationPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.history.replaceState(null, '', '/');
    delete window.google;
    delete window.__googleMapsAuthFailed;
    mockUseJsApiLoader.mockReturnValue({ isLoaded: false, loadError: null });
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete window.google;
  });

  it('shows masked receiver phone hint and blocks empty or last-4-only phone input client-side', async () => {
    globalThis.fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, data: SAMPLE_SHIPMENT }),
    });

    renderLocationPage();

    expect(await screen.findByText('****5678')).toBeInTheDocument();
    expect(screen.getByText('1. Verify Phone')).toBeInTheDocument();
    expect(screen.getByText('2. Enter OTP')).toBeInTheDocument();
    expect(screen.getByText('3. Pin Location')).toBeInTheDocument();

    const sendBtn = screen.getByRole('button', { name: /verify & send whatsapp otp/i });

    // Empty submit -> inline error, no fetch call
    fireEvent.click(sendBtn);
    expect(await screen.findByRole('alert')).toHaveTextContent(/enter the receiver mobile number/i);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    // Only last 4 digits -> inline error, no fetch call
    const phoneInput = screen.getByLabelText(/full receiver mobile number/i);
    fireEvent.change(phoneInput, { target: { value: '5678' } });
    fireEvent.click(sendBtn);
    expect(await screen.findByRole('alert')).toHaveTextContent(/not just the last 4 digits/i);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByPlaceholderText(/123456/i)).not.toBeInTheDocument();
  });

  it('keeps user on Step 1 and shows backend mismatch error when phone does not match', async () => {
    globalThis.fetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: SAMPLE_SHIPMENT }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({
          success: false,
          code: 'PHONE_MISMATCH',
          error: 'The mobile number entered does not match the registered receiver phone number.',
        }),
      });

    renderLocationPage();

    const phoneInput = await screen.findByLabelText(/full receiver mobile number/i);
    fireEvent.change(phoneInput, { target: { value: '+965 9911 0000' } });
    fireEvent.click(screen.getByRole('button', { name: /verify & send whatsapp otp/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/does not match the registered receiver phone/i);
    expect(screen.queryByPlaceholderText(/123456/i)).not.toBeInTheDocument();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/public/shipments/DGR-2RVN36ZRHRG0/location/send-otp'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ phone: '+965 9911 0000' }),
      })
    );
  });

  it('completes 3-step phone -> OTP -> map pin flow without throwing "google is not defined"', async () => {
    globalThis.fetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: SAMPLE_SHIPMENT }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          message: 'OTP sent via WhatsApp to registered receiver phone (****5678)',
          maskedPhone: '****5678',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          otpToken: 'TOKEN_ABC',
        }),
      });

    renderLocationPage();

    // Step 1: enter full phone and request OTP
    const phoneInput = await screen.findByLabelText(/full receiver mobile number/i);
    fireEvent.change(phoneInput, { target: { value: '+965 9911 5678' } });
    fireEvent.click(screen.getByRole('button', { name: /verify & send whatsapp otp/i }));

    // Step 2: OTP input appears with Change Phone / Resend option
    const otpInput = await screen.findByPlaceholderText(/123456/i);
    expect(screen.getByRole('button', { name: /change phone \/ resend/i })).toBeInTheDocument();

    fireEvent.change(otpInput, { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: /verify otp & unlock map pin/i }));

    // Step 3: Map pin UI mounts safely even while window.google is still undefined
    await waitFor(() => {
      expect(screen.getByText(/update delivery gps & address/i)).toBeInTheDocument();
    });
    expect(screen.getAllByText(/loading interactive map/i).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('google-map-mock')).not.toBeInTheDocument();
  });

  it('allows returning to Step 1 via "Change Phone / Resend"', async () => {
    globalThis.fetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: SAMPLE_SHIPMENT }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          maskedPhone: '****5678',
        }),
      });

    renderLocationPage();

    const phoneInput = await screen.findByLabelText(/full receiver mobile number/i);
    fireEvent.change(phoneInput, { target: { value: '99115678' } });
    fireEvent.click(screen.getByRole('button', { name: /verify & send whatsapp otp/i }));

    const changeBtn = await screen.findByRole('button', { name: /change phone \/ resend/i });
    fireEvent.click(changeBtn);

    expect(await screen.findByLabelText(/full receiver mobile number/i)).toBeInTheDocument();
  });

  it('disables Send OTP when shipment has no registered receiver phone', async () => {
    globalThis.fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          ...SAMPLE_SHIPMENT,
          receiverPhoneMasked: null,
          receiverPhoneLast4: null,
          hasReceiverPhone: false,
        },
      }),
    });

    renderLocationPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(/no receiver mobile number is registered/i);
    expect(screen.getByRole('button', { name: /verify & send whatsapp otp/i })).toBeDisabled();
  });

  it('supports bilingual EN/AR toggle and RTL layout', async () => {
    globalThis.fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, data: SAMPLE_SHIPMENT }),
    });

    renderLocationPage();

    await screen.findByText('****5678');
    const langBtn = screen.getByRole('button', { name: /switch to arabic/i });
    fireEvent.click(langBtn);

    expect(screen.getAllByText(/تأكيد موقع المستلم عبر GPS/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/١\. تأكيد الهاتف/)).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('keeps single-use token mode working directly without OTP', async () => {
    globalThis.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        trackingNumber: 'DGR-TOKEN-123',
        recipientName: 'Noura',
        currentDestination: {
          city: 'Salmiya',
          countryCode: 'KW',
          formattedAddress: 'Salmiya Block 4',
          latitude: 29.33,
          longitude: 48.07,
        },
      }),
    });

    renderLocationPage('/location/tok_abc123');

    await waitFor(() => {
      expect(screen.getByText(/whatsapp verified link/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/update delivery gps & address/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/full receiver mobile number/i)).not.toBeInTheDocument();
  });

  it('renders a single PublicTrackingShell header & footer with .tl-public-track styling', async () => {
    globalThis.fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, data: SAMPLE_SHIPMENT }),
    });

    const { container } = renderLocationPage();

    await screen.findByText('****5678');
    expect(container.querySelectorAll('header')).toHaveLength(1);
    expect(container.querySelectorAll('footer')).toHaveLength(1);
    expect(container.querySelector('.tl-public-track')).not.toBeNull();
    expect(container.querySelector('.tl-triangle-cluster')).not.toBeNull();
  });

  it('submits PATCH location payload with default Kuwait coordinates and address fields without dragging pin', async () => {
    globalThis.fetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: SAMPLE_SHIPMENT }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          maskedPhone: '****5678',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          otpToken: 'OTP_TOKEN_XYZ',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          message: 'Location pinned successfully!',
        }),
      });

    renderLocationPage();

    fireEvent.change(await screen.findByLabelText(/full receiver mobile number/i), {
      target: { value: '+965 9911 5678' },
    });
    fireEvent.click(screen.getByRole('button', { name: /verify & send whatsapp otp/i }));

    fireEvent.change(await screen.findByPlaceholderText(/123456/i), {
      target: { value: '654321' },
    });
    fireEvent.click(screen.getByRole('button', { name: /verify otp & unlock map pin/i }));

    await screen.findByText(/update delivery gps & address/i);

    fireEvent.change(screen.getByPlaceholderText(/near mosque/i), {
      target: { value: 'Call on arrival' },
    });

    fireEvent.click(screen.getByRole('button', { name: /confirm exact location/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /location confirmed!/i })).toBeInTheDocument();
    });

    const patchCall = globalThis.fetch.mock.calls.find(
      ([url, opts]) =>
        String(url).includes('/public/shipments/DGR-2RVN36ZRHRG0/location') &&
        opts?.method === 'PATCH'
    );
    expect(patchCall).toBeDefined();
    const sentPayload = JSON.parse(patchCall[1].body);
    expect(sentPayload).toMatchObject({
      coordinates: [47.9774, 29.3759],
      latitude: 29.3759,
      longitude: 47.9774,
      formattedAddress: 'Salmiya, Kuwait',
      address: 'Salmiya, Kuwait',
      city: 'Kuwait City',
      countryCode: 'KW',
      country: 'Kuwait',
      landmark: 'Call on arrival',
      deliveryNotes: 'Call on arrival',
      otpToken: 'OTP_TOKEN_XYZ',
    });
  });
});
