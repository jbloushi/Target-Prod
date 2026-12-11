import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import axios from 'axios';
import { LanguageProvider } from '../context/LanguageContext';
import PublicTrackingLandingPage from './PublicTrackingLandingPage';

vi.mock('axios');

const mockAuthState = {
  isAuthenticated: false,
  user: null
};

vi.mock('../context/AuthContext', () => ({
  useAuth: () => mockAuthState
}));

const renderTrackingPage = (initialEntry = '/track') =>
  render(
    <LanguageProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/track" element={<PublicTrackingLandingPage />} />
          <Route path="/track/:trackingNumber" element={<PublicTrackingLandingPage />} />
          <Route path="/track/:trackingNumber/location" element={<div>GPS Pin Page</div>} />
          <Route path="/returns/:trackingNumber" element={<div>Returns Portal</div>} />
        </Routes>
      </MemoryRouter>
    </LanguageProvider>
  );

const SAMPLE_SHIPMENT = {
  trackingNumber: 'TRK-38298485901',
  dhlTrackingNumber: 'DHL-99887766',
  status: 'in_transit',
  carrierCode: 'DHL',
  shipmentType: 'package',
  codAmount: 24.5,
  codCurrency: 'KWD',
  codStatus: 'pending',
  isDangerousGoods: true,
  dgClass: '3',
  unNumber: 'UN1266',
  properShippingName: 'Perfumery Products',
  origin: { city: 'Kuwait City', countryCode: 'KW' },
  destination: { city: 'London', countryCode: 'GB' },
  estimatedDelivery: '2026-12-20T12:00:00Z',
  parcels: [{ weight: 1.5 }, { weight: 2.25 }],
  totalPieces: 2,
  createdAt: '2026-12-10T09:00:00Z',
  events: [
    {
      source: 'carrier',
      status: 'delivered',
      description: 'Delivered - Signed for by Ahmad',
      timestamp: '2026-12-12T14:30:00Z',
      localTimestamp: '2026-12-12T14:30:00',
      timezoneOffset: '+00:00',
      location: { city: 'London', countryCode: 'GB' },
      pod: {
        recipientName: 'Ahmad Al-Sabah',
        recipientRelationship: 'Consignee',
        driverName: 'J. Smith',
        signatureDataUrl: 'data:image/png;base64,iVBORw0KGgo='
      }
    },
    {
      source: 'carrier',
      status: 'exception',
      description: 'Customs hold awaiting invoice',
      timestamp: '2026-12-11T10:00:00Z',
      location: 'Heathrow Gateway, GB'
    },
    {
      source: 'staff',
      status: 'in_transit',
      description: 'Internal note: phenix ledger cost price check',
      timestamp: '2026-12-11T09:00:00Z',
      location: 'Kuwait Hub'
    }
  ]
};

describe('PublicTrackingLandingPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    mockAuthState.isAuthenticated = false;
    mockAuthState.user = null;
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('renders the branded empty state in English and toggles cleanly to Arabic RTL', () => {
    renderTrackingPage('/track');

    expect(screen.getByRole('heading', { name: /track your shipment in real time/i })).toBeInTheDocument();
    expect(screen.getByText('Air Cargo Radar')).toBeInTheDocument();
    expect(screen.getByText('GCC Customs Gateways')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /login/i }).length).toBeGreaterThan(0);

    const langToggle = screen.getByRole('button', { name: /switch to arabic/i });
    fireEvent.click(langToggle);

    expect(screen.getByRole('heading', { name: /تتبّع شحنتك لحظة بلحظة/i })).toBeInTheDocument();
    expect(screen.getByText('رادار الشحن الجوي')).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ar');

    const arInput = screen.getByLabelText(/رقم التتبع/i);
    expect(arInput).toHaveAttribute('dir', 'rtl');
    fireEvent.change(arInput, { target: { value: 'TRK-38298485901' } });
    expect(arInput).toHaveAttribute('dir', 'ltr');
  });

  it('honors ?lang=ar query parameter on initial load and shows Dashboard for authenticated users', () => {
    mockAuthState.isAuthenticated = true;
    renderTrackingPage('/track?lang=ar');

    expect(screen.getByRole('heading', { name: /تتبّع شحنتك لحظة بلحظة/i })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /لوحة التحكم/i }).length).toBeGreaterThan(0);
  });

  it('validates empty search submission without calling API', () => {
    renderTrackingPage('/track');

    fireEvent.click(screen.getByRole('button', { name: /^track$/i }));

    expect(screen.getByRole('alert')).toHaveTextContent(/enter a valid tracking number/i);
    expect(axios.get).not.toHaveBeenCalled();
  });

  it('loads shipment from URL param, filters internal events, computes parcel weight, and supports tabs & actions', async () => {
    axios.get.mockResolvedValueOnce({
      data: { success: true, data: SAMPLE_SHIPMENT }
    });

    const writeText = vi.fn();
    Object.assign(navigator, { clipboard: { writeText } });

    renderTrackingPage('/track/TRK-38298485901');

    await waitFor(() => {
      expect(screen.getByText('TRK-38298485901')).toBeInTheDocument();
    });

    expect(axios.get).toHaveBeenCalledWith(expect.stringContaining('/public/shipments/TRK-38298485901'));
    expect(screen.getByText('DHL-99887766')).toBeInTheDocument();
    expect(screen.getByText('Kuwait City')).toBeInTheDocument();
    expect(screen.getByText('London')).toBeInTheDocument();

    // Dossier tab: summed parcel weight (1.5 + 2.25 = 3.75 kg), COD, and DGR banner
    expect(screen.getByText('3.75 kg')).toBeInTheDocument();
    expect(screen.getByText(/24\.500 KWD/i)).toBeInTheDocument();
    expect(screen.getByText(/IATA Dangerous Goods Declared/i)).toBeInTheDocument();

    // Copy button
    fireEvent.click(screen.getByRole('button', { name: /^copy$/i }));
    expect(writeText).toHaveBeenCalledWith('TRK-38298485901');
    expect(screen.getByText(/copied/i)).toBeInTheDocument();

    // Switch to Milestone Timeline tab: internal staff/phenix event must be hidden; POD must show
    fireEvent.click(screen.getByRole('tab', { name: /milestone timeline/i }));
    expect(screen.queryByText(/phenix ledger/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Resolved hold/i)).toBeInTheDocument();
    expect(screen.getByText('Ahmad Al-Sabah')).toBeInTheDocument();
    expect(screen.getByAltText(/recipient digital signature/i)).toBeInTheDocument();

    // Switch to Carrier Telemetry tab
    fireEvent.click(screen.getByRole('tab', { name: /carrier telemetry/i }));
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.queryByText(/phenix ledger/i)).not.toBeInTheDocument();
  });

  it('renders actionable not-found error state when API returns 404', async () => {
    axios.get.mockRejectedValueOnce({
      response: { data: { error: 'Tracking number not found in system.' } }
    });

    renderTrackingPage('/track/TRK-DOES-NOT-EXIST');

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });

    expect(screen.getByText(/we could not find this shipment/i)).toBeInTheDocument();
    expect(screen.getByText('Tracking number not found in system.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /contact support/i })).toBeInTheDocument();
  });
});
