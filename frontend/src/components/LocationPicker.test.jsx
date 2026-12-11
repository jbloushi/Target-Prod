import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import LocationPicker, { getValidCoords } from './LocationPicker';
import { LanguageProvider } from '../context/LanguageContext';

const mockUseJsApiLoader = vi.fn();
const mockGetGoogleMapsApiKey = vi.fn();

vi.mock('@react-google-maps/api', () => ({
  useJsApiLoader: (...args) => mockUseJsApiLoader(...args),
  GoogleMap: ({ children, onLoad, onClick }) => {
    // Simulate real @react-google-maps/api behavior: throw if global `google` is absent
    if (typeof window === 'undefined' || !window.google?.maps) {
      throw new ReferenceError('google is not defined');
    }
    return (
      <div
        data-testid="google-map-mock"
        onClick={() =>
          onClick?.({
            latLng: { lat: () => 29.38, lng: () => 47.98 },
          })
        }
      >
        <button
          type="button"
          onClick={() =>
            onLoad?.({
              panTo: vi.fn(),
              setZoom: vi.fn(),
            })
          }
        >
          Trigger Map Load
        </button>
        {children}
      </div>
    );
  },
}));

vi.mock('../utils/env', async () => {
  const actual = await vi.importActual('../utils/env');
  return {
    ...actual,
    getGoogleMapsApiKey: () => mockGetGoogleMapsApiKey(),
  };
});

describe('LocationPicker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    delete window.google;
    delete window.__googleMapsAuthFailed;
    delete window.gm_authFailure;
    mockGetGoogleMapsApiKey.mockReturnValue('test-maps-key');
    mockUseJsApiLoader.mockReturnValue({ isLoaded: false, loadError: null });
  });

  afterEach(() => {
    delete window.google;
    delete window.__googleMapsAuthFailed;
    delete window.gm_authFailure;
  });

  it('never mounts GoogleMap or throws "google is not defined" while SDK is loading', () => {
    mockUseJsApiLoader.mockReturnValue({ isLoaded: false, loadError: null });

    render(
      <LocationPicker
        initialLocation={{ lat: 29.3759, lng: 47.9774 }}
        onLocationChange={vi.fn()}
      />
    );

    expect(screen.getAllByText(/loading interactive map/i).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('google-map-mock')).not.toBeInTheDocument();
  });

  it('also guards against isLoaded=true when window.google.maps is still undefined', () => {
    mockUseJsApiLoader.mockReturnValue({ isLoaded: true, loadError: null });
    delete window.google;

    render(<LocationPicker onLocationChange={vi.fn()} />);

    expect(screen.getAllByText(/loading interactive map/i).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('google-map-mock')).not.toBeInTheDocument();
  });

  it('mounts GoogleMap and creates/cleans up Marker when SDK and window.google.maps are ready', () => {
    const markerInstance = {
      addListener: vi.fn(),
      setPosition: vi.fn(),
      setMap: vi.fn(),
    };
    const MarkerSpy = vi.fn(function MarkerMock() {
      return markerInstance;
    });
    const clearListenersSpy = vi.fn();

    window.google = {
      maps: {
        Map: vi.fn(),
        Marker: MarkerSpy,
        Animation: { DROP: 1 },
        event: { clearInstanceListeners: clearListenersSpy },
      },
    };
    mockUseJsApiLoader.mockReturnValue({ isLoaded: true, loadError: null });

    const onLocationChange = vi.fn();
    const { unmount } = render(
      <LocationPicker
        initialLocation={{ lat: 29.31, lng: 47.48 }}
        onLocationChange={onLocationChange}
      />
    );

    expect(screen.getByTestId('google-map-mock')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /trigger map load/i }));
    expect(MarkerSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('google-map-mock'));
    expect(onLocationChange).toHaveBeenCalledWith({ lat: 29.38, lng: 47.98 });

    unmount();
    expect(markerInstance.setMap).toHaveBeenCalledWith(null);
    expect(clearListenersSpy).toHaveBeenCalledWith(markerInstance);
  });

  it('renders graceful manual fallback without invoking useJsApiLoader when API key is missing', () => {
    mockGetGoogleMapsApiKey.mockReturnValue('');

    const onLocationChange = vi.fn();
    render(<LocationPicker onLocationChange={onLocationChange} />);

    expect(mockUseJsApiLoader).not.toHaveBeenCalled();
    expect(screen.getByText(/interactive map preview offline/i)).toBeInTheDocument();

    const latInput = screen.getByLabelText(/latitude/i);
    fireEvent.change(latInput, { target: { value: '29.4123' } });
    expect(onLocationChange).toHaveBeenCalledWith(
      expect.objectContaining({ lat: 29.4123 })
    );
  });

  it('renders graceful fallback on loadError or window.gm_authFailure', () => {
    mockUseJsApiLoader.mockReturnValue({
      isLoaded: false,
      loadError: new Error('Script failed to load'),
    });

    const { rerender } = render(<LocationPicker onLocationChange={vi.fn()} />);
    expect(screen.getByText(/interactive map preview offline/i)).toBeInTheDocument();

    // Also verify runtime gm_authFailure switches to fallback cleanly
    mockUseJsApiLoader.mockReturnValue({ isLoaded: true, loadError: null });
    window.google = { maps: { Map: vi.fn() } };
    rerender(<LocationPicker onLocationChange={vi.fn()} />);

    act(() => {
      window.gm_authFailure();
    });
    expect(screen.getByText(/interactive map preview offline/i)).toBeInTheDocument();
  });

  it('supports Arabic RTL labels in fallback UI via LanguageProvider', () => {
    mockGetGoogleMapsApiKey.mockReturnValue('');
    window.localStorage.setItem('target_app_lang', 'ar');

    render(
      <LanguageProvider>
        <LocationPicker onLocationChange={vi.fn()} />
      </LanguageProvider>
    );

    expect(screen.getByText(/معاينة الخريطة التفاعلية غير متاحة/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /استخدام موقعي الحالي/i })).toBeInTheDocument();
  });

  describe('getValidCoords', () => {
    it('supports GeoJSON coordinates, latitude/longitude, and lat/lng shapes', () => {
      expect(getValidCoords({ coordinates: [47.9774, 29.3759] })).toEqual({
        lat: 29.3759,
        lng: 47.9774,
      });
      expect(getValidCoords({ latitude: 29.31, longitude: 47.48 })).toEqual({
        lat: 29.31,
        lng: 47.48,
      });
      expect(getValidCoords({ lat: 29.5, lng: 47.8 })).toEqual({
        lat: 29.5,
        lng: 47.8,
      });
      expect(getValidCoords({ lat: 0, lng: 0 })).toBeNull();
      expect(getValidCoords(null)).toBeNull();
    });
  });
});
