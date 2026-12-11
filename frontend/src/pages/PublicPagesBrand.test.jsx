import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { LanguageProvider } from '../context/LanguageContext';
import PublicReturnPortalPage from './PublicReturnPortalPage';
import PublicCheckoutPage from './PublicCheckoutPage';
import PrivacyPage from './PrivacyPage';
import TermsPage from './TermsPage';

const mockCheckReturnEligibility = vi.fn();
const mockCreatePublicReturn = vi.fn();
const mockGetCheckoutDetails = vi.fn();
const mockCreateOttuSession = vi.fn();
const mockProcessPayment = vi.fn();

vi.mock('../services/api', () => ({
  shipmentService: {
    checkReturnEligibility: (...args) => mockCheckReturnEligibility(...args),
    createPublicReturn: (...args) => mockCreatePublicReturn(...args),
  },
  publicCheckoutService: {
    getCheckoutDetails: (...args) => mockGetCheckoutDetails(...args),
    createOttuSession: (...args) => mockCreateOttuSession(...args),
    processPayment: (...args) => mockProcessPayment(...args),
  },
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: false, user: null }),
}));

const renderWithRouter = (initialEntry) =>
  render(
    <LanguageProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/returns" element={<PublicReturnPortalPage />} />
          <Route path="/returns/:trackingNumber" element={<PublicReturnPortalPage />} />
          <Route path="/pay/:trackingNumber" element={<PublicCheckoutPage />} />
          <Route path="/privacy" element={<PrivacyPage />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route path="/track" element={<div>Tracking Home</div>} />
          <Route path="/track/:trackingNumber" element={<div>Tracking Details</div>} />
        </Routes>
      </MemoryRouter>
    </LanguageProvider>
  );

describe('Public pages Target Logistics brand alignment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  describe('PublicReturnPortalPage', () => {
    it('renders inside PublicTrackingShell and toggles EN/AR RTL', () => {
      const { container } = renderWithRouter('/returns');

      const shellRoot = container.querySelector('.tl-public-track');
      expect(shellRoot).toBeInTheDocument();
      expect(shellRoot).toHaveAttribute('dir', 'ltr');
      expect(screen.getByRole('heading', { name: /Customer Self-Service Returns/i })).toBeInTheDocument();
      expect(container.querySelector('.tl-triangle-cluster')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /Switch to Arabic/i }));
      expect(shellRoot).toHaveAttribute('dir', 'rtl');
      expect(screen.getByRole('heading', { name: /إرجاع الشحنات بالخدمة الذاتية/i })).toBeInTheDocument();
    });

    it('verifies eligibility and submits a return waybill', async () => {
      mockCheckReturnEligibility.mockResolvedValue({
        success: true,
        eligible: true,
        data: {
          trackingNumber: 'TRK-KW-DELIVERED-007',
          merchant: 'Bader Trading',
          daysRemaining: 10,
          allowedReasons: ['Defective or Damaged', 'Size / Fit Issue'],
        },
      });
      mockCreatePublicReturn.mockResolvedValue({
        success: true,
        data: {
          trackingNumber: 'RET-KW-007',
          status: 'return_initiated',
          destination: { company: 'Bader Trading Hub' },
        },
      });

      renderWithRouter('/returns');

      fireEvent.change(screen.getByLabelText(/Tracking number/i), {
        target: { value: 'TRK-KW-DELIVERED-007' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Verify Return/i }));

      await waitFor(() => {
        expect(mockCheckReturnEligibility).toHaveBeenCalledWith('TRK-KW-DELIVERED-007');
      });

      expect(await screen.findByText('Bader Trading')).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText(/Reason for Return/i), {
        target: { value: 'Size / Fit Issue' },
      });
      fireEvent.change(screen.getByLabelText(/Defect Description/i), {
        target: { value: 'Needs larger size' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Courier Pickup/i }));
      fireEvent.click(screen.getByRole('button', { name: /Authorize & Create Return/i }));

      await waitFor(() => {
        expect(mockCreatePublicReturn).toHaveBeenCalledWith('TRK-KW-DELIVERED-007', {
          returnReason: 'Size / Fit Issue',
          customerNotes: 'Needs larger size',
          pickupPreference: 'COURIER_PICKUP',
        });
      });

      expect(await screen.findByText(/Return Waybill Generated!/i)).toBeInTheDocument();
      expect(screen.getByText('RET-KW-007')).toBeInTheDocument();
    });

    it('shows already returned state when shipment has an existing return', async () => {
      mockCheckReturnEligibility.mockResolvedValue({
        success: false,
        alreadyReturned: true,
        existingReturnTracking: 'RET-EXISTING-99',
      });

      renderWithRouter('/returns/TRK-ALREADY-99');

      expect(await screen.findByText(/Return Already Authorized/i)).toBeInTheDocument();
      expect(screen.getByText('RET-EXISTING-99')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /Search Another Consignment/i }));
      expect(screen.getByLabelText(/Tracking number/i)).toBeInTheDocument();
    });
  });

  describe('PublicCheckoutPage', () => {
    it('loads invoice, toggles AR RTL, switches tabs, and settles payment', async () => {
      mockGetCheckoutDetails.mockResolvedValue({
        data: {
          trackingNumber: 'TRK-PAY-100',
          amount: 12.5,
          currency: 'KWD',
          carrierName: 'DHL Express',
          parcelsCount: 2,
          totalWeight: 3.5,
          origin: { city: 'Kuwait City', contactPerson: 'Ali' },
          destination: { city: 'Dubai', contactPerson: 'Sara' },
          breakdown: { baseFreight: 10, fuelSurcharge: 1.5, handlingFee: 1 },
        },
      });
      mockCreateOttuSession.mockResolvedValue({ data: {} });
      mockProcessPayment.mockResolvedValue({
        success: true,
        data: { method: 'Visa / Mastercard', reference: 'TX-98765' },
      });

      const { container } = renderWithRouter('/pay/TRK-PAY-100');

      expect(await screen.findByText('TRK-PAY-100')).toBeInTheDocument();
      expect(container.querySelector('.tl-public-track')).toBeInTheDocument();
      expect(screen.getByText('12.500 KWD')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: /Visa \/ Mastercard/i }));
      fireEvent.click(screen.getByRole('button', { name: /Settle 12\.500 KWD Now/i }));

      await waitFor(() => {
        expect(mockProcessPayment).toHaveBeenCalledWith('TRK-PAY-100', {
          paymentMethod: 'CARD',
          customerName: 'Sara',
          bank: undefined,
        });
      });

      expect(await screen.findByText(/Payment Successfully Settled!/i)).toBeInTheDocument();
      expect(screen.getByText('TX-98765')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /Switch to Arabic/i }));
      expect(container.querySelector('.tl-public-track')).toHaveAttribute('dir', 'rtl');
      expect(screen.getByText(/تمت تسوية الدفع بنجاح/i)).toBeInTheDocument();
    });

    it('renders unavailable error card when checkout lookup fails', async () => {
      mockGetCheckoutDetails.mockRejectedValue({
        response: { data: { error: 'Payment link expired' } },
      });

      renderWithRouter('/pay/TRK-BAD-1');

      expect(await screen.findByText(/Checkout Unavailable/i)).toBeInTheDocument();
      expect(screen.getByText('Payment link expired')).toBeInTheDocument();
    });
  });

  describe('PrivacyPage and TermsPage', () => {
    it('renders PrivacyPage inside PublicTrackingShell in EN and AR', () => {
      const { container } = renderWithRouter('/privacy');

      const shellRoot = container.querySelector('.tl-public-track');
      expect(shellRoot).toHaveAttribute('dir', 'ltr');
      expect(screen.getByRole('heading', { name: /Privacy Policy & Data Protection/i })).toBeInTheDocument();
      expect(screen.getByText(/Target Logistics Global Express W\.L\.L\./i)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /View Terms of Service/i })).toHaveAttribute('href', '/terms');

      fireEvent.click(screen.getByRole('button', { name: /Switch to Arabic/i }));
      expect(shellRoot).toHaveAttribute('dir', 'rtl');
      expect(screen.getByRole('heading', { name: /سياسة الخصوصية وحماية البيانات/i })).toBeInTheDocument();
    });

    it('renders TermsPage inside PublicTrackingShell in EN and AR', () => {
      const { container } = renderWithRouter('/terms');

      const shellRoot = container.querySelector('.tl-public-track');
      expect(shellRoot).toHaveAttribute('dir', 'ltr');
      expect(screen.getByRole('heading', { name: /Commercial Terms of Carriage & Service/i })).toBeInTheDocument();
      expect(screen.getByText(/L x W x H \(cm\) \/ 5000/i)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /View Privacy Policy/i })).toHaveAttribute('href', '/privacy');

      fireEvent.click(screen.getByRole('button', { name: /Switch to Arabic/i }));
      expect(shellRoot).toHaveAttribute('dir', 'rtl');
      expect(screen.getByRole('heading', { name: /الشروط التجارية للنقل والخدمة/i })).toBeInTheDocument();
    });
  });
});
