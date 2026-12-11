import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { ShipmentDetailsV2Page } from './ShipmentDetailsV2Page';

const mockGetShipment = vi.fn();
const mockEnqueueSnackbar = vi.fn();
let mockShipmentValue = null;

vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: mockEnqueueSnackbar }),
}));

vi.mock('../../context/ShipmentContext', () => ({
  useShipment: () => ({
    shipment: mockShipmentValue,
    loading: false,
    error: null,
    getShipment: mockGetShipment,
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'admin-1', role: 'admin', organizationId: null },
  }),
}));

vi.mock('../../context/LanguageContext', () => ({
  useLanguage: () => ({ lang: 'en', setLang: vi.fn(), t: (key) => key }),
}));

vi.mock('../../services/api', () => ({
  __esModule: true,
  default: { get: vi.fn(), post: vi.fn() },
  BACKEND_URL: 'http://localhost:5000',
  financeService: {
    getShipmentAccounting: vi.fn(() => Promise.resolve({ data: null })),
  },
  shipmentService: {
    ensureInternalShipmentReceipt: vi.fn(() => Promise.resolve({})),
    generateTargetShipmentReceipt: vi.fn(() => Promise.resolve({})),
  },
  whatsappService: {
    sendLocationRequest: vi.fn(() => Promise.resolve({})),
  },
}));

vi.mock('../../components/ProofOfDeliveryModal', () => ({
  default: () => null,
}));

vi.mock('../../components/support/NativeChatDrawer', () => ({
  default: () => null,
}));

vi.mock('../../components/shipments/ManualPaymentLinkModal', () => ({
  default: () => null,
}));

vi.mock('../../components/whatsapp/operator', () => ({
  WhatsAppConfirmSendModal: () => null,
}));

vi.mock('./shipment-details/ShipmentTimelineTabsV2', () => ({
  default: () => <div data-testid="timeline-tabs-mock" />,
}));

vi.mock('./shipment-details/ShipmentSidebarV2', () => ({
  default: () => <div data-testid="sidebar-mock" />,
}));

const baseShipment = {
  id: 'ship-1',
  trackingNumber: 'TRK-GPS-1001',
  status: 'pending',
  carrier: 'INTERNAL',
  internallyManaged: true,
  currency: 'KWD',
  price: 12.5,
  documents: [{ type: 'target_shipment_receipt', receiptVersion: 2, url: '/receipt.pdf' }],
  origin: {
    company: 'Target Logistics',
    phone: '+96522223333',
    formattedAddress: 'Shuwaikh Industrial Area, Kuwait',
    city: 'Kuwait City',
    countryCode: 'KW',
  },
  parcels: [{ weight: 2, quantity: 1 }],
  history: [],
};

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/shipment-v2/TRK-GPS-1001']}>
      <Routes>
        <Route path="/shipment-v2/:trackingNumber" element={<ShipmentDetailsV2Page />} />
      </Routes>
    </MemoryRouter>
  );

describe('ShipmentDetailsV2Page GPS pin UI', () => {
  const writeTextMock = vi.fn(() => Promise.resolve());

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });
  });

  afterEach(() => {
    mockShipmentValue = null;
  });

  it('renders GPS Pin Confirmed badge, exact lat/lng, Copy button, and Google Maps pin link when destination has a pin', async () => {
    mockShipmentValue = {
      ...baseShipment,
      destination: {
        contactPerson: 'Fatima Al-Ali',
        phone: '+96599887766',
        formattedAddress: 'Salmiya Block 4, Street 2, Building 10',
        city: 'Salmiya',
        countryCode: 'KW',
        coordinates: [47.9774, 29.3759],
        locationConfirmedAt: '2026-12-10T10:30:00.000Z',
      },
    };

    renderPage();

    expect(screen.getByText('GPS Pin Confirmed')).toBeInTheDocument();
    expect(screen.getByText(/2026/)).toBeInTheDocument();
    const coordsEl = screen.getByText('29.375900, 47.977400');
    expect(coordsEl).toBeInTheDocument();
    expect(coordsEl).toHaveAttribute('dir', 'ltr');

    const mapsLink = screen.getByRole('link', { name: /open pin in google maps/i });
    expect(mapsLink).toHaveAttribute(
      'href',
      'https://www.google.com/maps/search/?api=1&query=29.3759,47.9774'
    );
    expect(mapsLink).toHaveAttribute('target', '_blank');
    expect(mapsLink).toHaveAttribute('rel', 'noopener noreferrer');

    const copyButton = screen.getByRole('button', { name: /^copy$/i });
    fireEvent.click(copyButton);

    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith('29.375900, 47.977400');
    });
    expect(screen.getByRole('button', { name: /copied/i })).toBeInTheDocument();
  });

  it('also extracts GPS pin from shipment.destination when shipment.receiver has no coordinates', () => {
    mockShipmentValue = {
      ...baseShipment,
      receiver: {
        contactPerson: 'Fatima Al-Ali',
        phone: '+96599887766',
        formattedAddress: 'Salmiya Block 4',
        city: 'Salmiya',
        countryCode: 'KW',
      },
      destination: {
        latitude: 29.3375,
        longitude: 48.0758,
      },
    };

    renderPage();

    expect(screen.getByText('GPS Pin Confirmed')).toBeInTheDocument();
    expect(screen.getByText('29.337500, 48.075800')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /open pin in google maps/i })).toHaveAttribute(
      'href',
      'https://www.google.com/maps/search/?api=1&query=29.3375,48.0758'
    );
  });

  it('renders muted "No GPS pin confirmed yet" indicator when destination is unpinned', () => {
    mockShipmentValue = {
      ...baseShipment,
      destination: {
        contactPerson: 'Ahmed',
        phone: '+96555443322',
        formattedAddress: 'Hawalli Block 3, Kuwait',
        city: 'Hawalli',
        countryCode: 'KW',
      },
    };

    renderPage();

    expect(screen.getByText('No GPS pin confirmed yet')).toBeInTheDocument();
    expect(screen.queryByText('GPS Pin Confirmed')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /open pin in google maps/i })).not.toBeInTheDocument();
  });
});
