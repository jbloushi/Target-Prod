import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DriverRunV2Page from './DriverRunV2Page';
import DriverRunPage from '../DriverRunPage';
import FleetDispatchV2Page from './FleetDispatchV2Page';

const mocks = vi.hoisted(() => ({
    getDriverActiveRun: vi.fn(),
    getDispatchDeck: vi.fn(),
    getRuns: vi.fn(),
    getRunDetails: vi.fn(),
    getVehicles: vi.fn(),
    getAllShipments: vi.fn(),
    getCodVaults: vi.fn(),
    enqueueSnackbar: vi.fn()
}));

vi.mock('../../services/api', () => ({
    fleetService: {
        getDriverActiveRun: mocks.getDriverActiveRun,
        getDispatchDeck: mocks.getDispatchDeck,
        getRuns: mocks.getRuns,
        getRunDetails: mocks.getRunDetails,
        getVehicles: mocks.getVehicles
    },
    shipmentService: {
        getAllShipments: mocks.getAllShipments
    },
    financeService: {
        getCodVaults: mocks.getCodVaults
    }
}));

vi.mock('../../context/LanguageContext', () => ({
    useLanguage: () => ({ lang: 'en', toggleLanguage: vi.fn(), t: (key) => key })
}));

vi.mock('../../context/AuthContext', () => ({
    useAuth: () => ({ user: { id: 'usr-1', role: 'admin', name: 'Test Admin' } })
}));

vi.mock('notistack', () => ({
    useSnackbar: () => ({ enqueueSnackbar: mocks.enqueueSnackbar })
}));

describe('Driver & Dispatch GPS Pin Navigation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(window, 'open').mockImplementation(() => null);
        mocks.getCodVaults.mockResolvedValue({ success: true, data: { drivers: [] } });
        mocks.getAllShipments.mockResolvedValue({ success: true, data: [] });
        mocks.getVehicles.mockResolvedValue({ success: true, data: [] });
    });

    it('DriverRunV2Page uses exact lat,lng pin URL when pinned and shows GPS Pinned badge only on pinned stops', async () => {
        mocks.getDriverActiveRun.mockResolvedValue({
            success: true,
            data: {
                runNumber: 'RUN-2026-001',
                status: 'in_progress',
                zone: 'Hawalli',
                completedStops: 0,
                totalStops: 2,
                totalCodCollected: 0,
                shipments: [
                    {
                        id: 'shp-pinned',
                        trackingNumber: 'TRK-PIN-1',
                        status: 'out_for_delivery',
                        codAmount: 0,
                        destination: {
                            contactPerson: 'Pinned Customer',
                            phone: '99887766',
                            formattedAddress: 'Salmiya Block 4 Street 2',
                            latitude: 29.3759,
                            longitude: 47.9774,
                            locationConfirmedAt: '2026-12-11T04:00:00.000Z'
                        }
                    },
                    {
                        id: 'shp-unpinned',
                        trackingNumber: 'TRK-NOPIN-2',
                        status: 'out_for_delivery',
                        codAmount: 0,
                        destination: {
                            contactPerson: 'Text Address Customer',
                            phone: '55443322',
                            formattedAddress: 'Hawalli Block 2 Street 5'
                        }
                    }
                ]
            }
        });

        render(
            <MemoryRouter>
                <DriverRunV2Page />
            </MemoryRouter>
        );

        await screen.findByText('TRK-PIN-1');

        const pinnedBadges = screen.getAllByText('GPS Pinned');
        expect(pinnedBadges).toHaveLength(1);

        const pinnedCard = screen.getByText('TRK-PIN-1').closest('article');
        const unpinnedCard = screen.getByText('TRK-NOPIN-2').closest('article');

        expect(within(pinnedCard).getByText('GPS Pinned')).toBeInTheDocument();
        expect(within(unpinnedCard).queryByText('GPS Pinned')).toBeNull();

        fireEvent.click(within(pinnedCard).getByRole('button', { name: /Maps/i }));
        expect(window.open).toHaveBeenCalledWith(
            'https://www.google.com/maps/search/?api=1&query=29.3759,47.9774',
            '_blank',
            'noopener,noreferrer'
        );

        fireEvent.click(within(unpinnedCard).getByRole('button', { name: /Maps/i }));
        expect(window.open).toHaveBeenCalledWith(
            'https://www.google.com/maps/search/?api=1&query=Hawalli%20Block%202%20Street%205',
            '_blank',
            'noopener,noreferrer'
        );
    });

    it('DriverRunPage (V1) uses buildGoogleMapsPinUrl and displays GPS Pinned pill on pinned stops', async () => {
        mocks.getDriverActiveRun.mockResolvedValue({
            success: true,
            data: {
                runNumber: 'RUN-V1-009',
                zone: 'Salmiya',
                completedStops: 0,
                totalStops: 2,
                totalCodCollected: 0,
                shipments: [
                    {
                        id: 'v1-pinned',
                        trackingNumber: 'TRK-V1-PIN',
                        status: 'out_for_delivery',
                        codAmount: 0,
                        destination: {
                            contactPerson: 'V1 Pinned',
                            phone: '99112233',
                            formattedAddress: 'Jabriya Block 1',
                            coordinates: [47.99, 29.36]
                        }
                    },
                    {
                        id: 'v1-unpinned',
                        trackingNumber: 'TRK-V1-NOPIN',
                        status: 'out_for_delivery',
                        codAmount: 0,
                        destination: {
                            contactPerson: 'V1 Unpinned',
                            phone: '66112233',
                            formattedAddress: 'Mishref Block 3'
                        }
                    }
                ]
            }
        });

        render(
            <MemoryRouter>
                <DriverRunPage />
            </MemoryRouter>
        );

        await screen.findByText('TRK-V1-PIN');
        expect(screen.getAllByText('GPS Pinned')).toHaveLength(1);

        const mapButtons = screen.getAllByRole('button', { name: /Maps & PACI/i });
        fireEvent.click(mapButtons[0]);
        expect(window.open).toHaveBeenCalledWith(
            'https://www.google.com/maps/search/?api=1&query=29.36,47.99',
            '_blank',
            'noopener,noreferrer'
        );

        fireEvent.click(mapButtons[1]);
        expect(window.open).toHaveBeenCalledWith(
            'https://www.google.com/maps/search/?api=1&query=Mishref%20Block%203',
            '_blank',
            'noopener,noreferrer'
        );
    });

    it('FleetDispatchV2Page renders GPS Pinned badge and direct Google Maps pin link in dispatch clusters and run drawer', async () => {
        const pinnedShipment = {
            id: 'shp-disp-1',
            trackingNumber: 'TRK-DISP-PIN',
            status: 'at_hub',
            codAmount: 12.5,
            destination: {
                contactPerson: 'Dispatch Pinned',
                phone: '99001122',
                formattedAddress: 'Salmiya Block 10 Street 1',
                latitude: 29.3759,
                longitude: 47.9774
            }
        };
        const unpinnedShipment = {
            id: 'shp-disp-2',
            trackingNumber: 'TRK-DISP-NOPIN',
            status: 'at_hub',
            codAmount: 0,
            destination: {
                contactPerson: 'Dispatch Unpinned',
                phone: '55001122',
                formattedAddress: 'Fahaheel Block 7 Street 3'
            }
        };

        mocks.getDispatchDeck.mockResolvedValue({
            success: true,
            data: {
                totalPending: 2,
                drivers: [],
                vehicles: [],
                clusters: {
                    Hawalli: [pinnedShipment, unpinnedShipment]
                }
            }
        });
        mocks.getRuns.mockResolvedValue({
            success: true,
            data: {
                runs: [
                    {
                        id: 'run-42',
                        runNumber: 'RUN-42',
                        status: 'dispatched',
                        zone: 'Hawalli',
                        completedStops: 0,
                        totalStops: 2,
                        totalCodExpected: 12.5,
                        totalCodCollected: 0,
                        driver: { name: 'Ali' },
                        vehicle: { plateNumber: 'KW-101' }
                    }
                ]
            }
        });
        mocks.getRunDetails.mockResolvedValue({
            success: true,
            data: {
                id: 'run-42',
                runNumber: 'RUN-42',
                zone: 'Hawalli',
                driver: { name: 'Ali' },
                shipments: [pinnedShipment, unpinnedShipment]
            }
        });

        render(
            <MemoryRouter>
                <FleetDispatchV2Page />
            </MemoryRouter>
        );

        await screen.findByText('TRK-DISP-PIN');

        expect(screen.getAllByText('GPS Pinned')).toHaveLength(1);
        const clusterLink = screen.getByRole('link', { name: /Open GPS pin in Google Maps for TRK-DISP-PIN/i });
        expect(clusterLink).toHaveAttribute('href', 'https://www.google.com/maps/search/?api=1&query=29.3759,47.9774');
        expect(clusterLink).toHaveAttribute('target', '_blank');
        expect(clusterLink).toHaveAttribute('rel', 'noopener noreferrer');
        expect(screen.queryByRole('link', { name: /TRK-DISP-NOPIN/i })).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: /^Runs \(/i }));
        await waitFor(() => expect(mocks.getRuns).toHaveBeenCalled());

        const viewStopsBtns = await screen.findAllByRole('button', { name: /View Stops|View Run Stops/i });
        fireEvent.click(viewStopsBtns[0]);

        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getAllByText('GPS Pinned')).toHaveLength(1);
        const drawerLink = within(dialog).getByRole('link', { name: /Open GPS pin in Google Maps for TRK-DISP-PIN/i });
        expect(drawerLink).toHaveAttribute('href', 'https://www.google.com/maps/search/?api=1&query=29.3759,47.9774');
        expect(drawerLink).toHaveAttribute('target', '_blank');
        expect(drawerLink).toHaveAttribute('rel', 'noopener noreferrer');
    });
});
