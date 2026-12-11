import React, { useState, useCallback, useMemo, useRef, useEffect, useContext } from 'react';
import { GoogleMap, useJsApiLoader } from '@react-google-maps/api';
import { getGoogleMapsApiKey } from '../utils/env';
import LanguageContext from '../context/LanguageContext';

const libraries = ['places'];

const mapContainerStyle = {
  width: '100%',
  height: '350px',
  borderRadius: '12px',
};

const defaultCenter = { lat: 29.3759, lng: 47.9774 }; // Kuwait City / GCC regional default

const PICKER_COPY = {
  en: {
    offlineTitle: 'Interactive Map Preview Offline',
    offlineDesc: 'Map interface is unavailable. Specify GPS coordinates manually or use your device location.',
    loadingMap: 'Loading interactive map...',
    latitude: 'Latitude',
    longitude: 'Longitude',
    useMyLocation: 'Use My Location',
    detectingLocation: 'Detecting Location...',
    openExternalMap: 'Open External Map',
    clickOrDrag: 'Click map or drag the pin marker to set coordinates',
    useMyGps: 'Use My GPS',
    locating: 'Locating...',
    geoUnsupported: 'Geolocation is not supported by your browser',
    geoDenied: 'Location access denied. Please enable location permissions.',
    geoUnavailable: 'Location unavailable',
    geoTimeout: 'Location request timed out',
    geoUnknown: 'Unable to get your location',
  },
  ar: {
    offlineTitle: 'معاينة الخريطة التفاعلية غير متاحة',
    offlineDesc: 'واجهة الخريطة غير متاحة حالياً. يمكنك إدخال إحداثيات GPS يدوياً أو استخدام موقع جهازك الحالي.',
    loadingMap: 'جاري تحميل الخريطة التفاعلية...',
    latitude: 'خط العرض (Latitude)',
    longitude: 'خط الطول (Longitude)',
    useMyLocation: 'استخدام موقعي الحالي',
    detectingLocation: 'جاري تحديد الموقع...',
    openExternalMap: 'فتح في خرائط Google',
    clickOrDrag: 'اضغط على الخريطة أو اسحب الدبوس لتحديد الإحداثيات',
    useMyGps: 'تحديد موقعي GPS',
    locating: 'جاري التحديد...',
    geoUnsupported: 'المتصفح لا يدعم تحديد الموقع الجغرافي',
    geoDenied: 'تم رفض إذن الموقع. يرجى تفعيل صلاحيات الموقع من إعدادات المتصفح.',
    geoUnavailable: 'الموقع غير متاح حالياً',
    geoTimeout: 'انتهت مهلة طلب تحديد الموقع',
    geoUnknown: 'تعذر الحصول على موقعك الحالي',
  },
};

export const getValidCoords = (loc) => {
  if (!loc) return null;
  if (Array.isArray(loc.coordinates) && loc.coordinates[0] != null && loc.coordinates[1] != null) {
    const lng = Number(loc.coordinates[0]);
    const lat = Number(loc.coordinates[1]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
      return { lat, lng };
    }
  }
  if (loc.latitude != null && loc.longitude != null) {
    const lat = Number(loc.latitude);
    const lng = Number(loc.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
      return { lat, lng };
    }
  }
  if (loc.lat != null && loc.lng != null) {
    const lat = Number(loc.lat);
    const lng = Number(loc.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
      return { lat, lng };
    }
  }
  return null;
};

const LocationFallback = ({
  copy,
  markerPosition,
  locationError,
  gettingLocation,
  onManualChange,
  onUseCurrentLocation,
}) => (
  <div className="card bg-base-100 border border-base-200 p-6 text-center space-y-4">
    <div className="space-y-1">
      <h4 className="font-black text-sm text-base-content">{copy.offlineTitle}</h4>
      <p className="text-xs text-base-content/60">{copy.offlineDesc}</p>
    </div>

    {locationError && (
      <div className="alert alert-warning text-xs py-2 px-3">
        <span className="material-symbols-outlined text-base">warning</span>
        <span>{locationError}</span>
      </div>
    )}

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className="space-y-1 text-start">
        <label className="text-xs font-bold text-base-content/70 uppercase">{copy.latitude}</label>
        <input
          type="number"
          step="any"
          dir="ltr"
          aria-label={copy.latitude}
          value={Number.isFinite(markerPosition.lat) ? markerPosition.lat : ''}
          onChange={(e) => onManualChange('lat', e.target.value)}
          className="input input-bordered w-full text-xs font-mono focus:input-primary"
        />
      </div>
      <div className="space-y-1 text-start">
        <label className="text-xs font-bold text-base-content/70 uppercase">{copy.longitude}</label>
        <input
          type="number"
          step="any"
          dir="ltr"
          aria-label={copy.longitude}
          value={Number.isFinite(markerPosition.lng) ? markerPosition.lng : ''}
          onChange={(e) => onManualChange('lng', e.target.value)}
          className="input input-bordered w-full text-xs font-mono focus:input-primary"
        />
      </div>
    </div>

    <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
      <button
        type="button"
        onClick={onUseCurrentLocation}
        disabled={gettingLocation}
        className="btn btn-primary btn-sm font-bold text-xs gap-1.5 shadow-md shadow-primary/20"
      >
        {gettingLocation ? (
          <span className="loading loading-spinner loading-xs" />
        ) : (
          <span className="material-symbols-outlined text-base">my_location</span>
        )}
        <span>{gettingLocation ? copy.detectingLocation : copy.useMyLocation}</span>
      </button>

      {markerPosition.lat !== 0 && markerPosition.lng !== 0 && (
        <a
          href={`https://www.google.com/maps/search/?api=1&query=${markerPosition.lat},${markerPosition.lng}`}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-outline border-base-300 btn-sm font-bold text-xs gap-1.5"
        >
          <span className="material-symbols-outlined text-base">open_in_new</span>
          <span>{copy.openExternalMap}</span>
        </a>
      )}
    </div>
  </div>
);

const GoogleMapPickerInner = ({
  apiKey,
  copy,
  startLocation,
  markerPosition,
  setMarkerPosition,
  locationError,
  setLocationError,
  gettingLocation,
  onLocationChange,
  onUseCurrentLocation,
  onManualChange,
  authFailed,
  map,
  setMap,
}) => {
  const { isLoaded, loadError } = useJsApiLoader({
    id: 'google-map-script',
    googleMapsApiKey: apiKey,
    libraries,
  });

  const markerRef = useRef(null);
  const onLocationChangeRef = useRef(onLocationChange);
  onLocationChangeRef.current = onLocationChange;

  const isMapsReady =
    isLoaded &&
    typeof window !== 'undefined' &&
    Boolean(window.google?.maps?.Map);

  const onMapClick = useCallback(
    (e) => {
      if (!e?.latLng) return;
      const newPos = {
        lat: e.latLng.lat(),
        lng: e.latLng.lng(),
      };
      setMarkerPosition(newPos);
      if (typeof onLocationChangeRef.current === 'function') {
        onLocationChangeRef.current(newPos);
      }
      setLocationError(null);
    },
    [setLocationError, setMarkerPosition]
  );

  const onMapLoad = useCallback(
    (mapInstance) => {
      setMap(mapInstance);
    },
    [setMap]
  );

  const onMapUnmount = useCallback(() => {
    if (markerRef.current) {
      if (typeof window !== 'undefined' && window.google?.maps?.event?.clearInstanceListeners) {
        window.google.maps.event.clearInstanceListeners(markerRef.current);
      }
      markerRef.current.setMap(null);
      markerRef.current = null;
    }
    setMap(null);
  }, [setMap]);

  useEffect(() => {
    if (!map || typeof window === 'undefined' || !window.google?.maps?.Marker) {
      return;
    }

    if (!markerRef.current) {
      markerRef.current = new window.google.maps.Marker({
        position: markerPosition,
        map,
        draggable: true,
        animation: window.google.maps.Animation?.DROP,
      });

      markerRef.current.addListener('dragend', (e) => {
        if (!e?.latLng) return;
        const newPos = { lat: e.latLng.lat(), lng: e.latLng.lng() };
        setMarkerPosition(newPos);
        if (typeof onLocationChangeRef.current === 'function') {
          onLocationChangeRef.current(newPos);
        }
        setLocationError(null);
      });
    } else {
      markerRef.current.setPosition(markerPosition);
    }
  }, [map, markerPosition, setLocationError, setMarkerPosition]);

  useEffect(() => {
    return () => {
      if (markerRef.current) {
        if (typeof window !== 'undefined' && window.google?.maps?.event?.clearInstanceListeners) {
          window.google.maps.event.clearInstanceListeners(markerRef.current);
        }
        markerRef.current.setMap(null);
        markerRef.current = null;
      }
    };
  }, []);

  if (loadError || authFailed) {
    return (
      <LocationFallback
        copy={copy}
        markerPosition={markerPosition}
        locationError={locationError}
        gettingLocation={gettingLocation}
        onManualChange={onManualChange}
        onUseCurrentLocation={onUseCurrentLocation}
      />
    );
  }

  if (!isMapsReady) {
    return (
      <div className="border border-base-200 rounded-xl overflow-hidden bg-base-100">
        <div className="p-3 bg-base-200/50 border-b border-base-200 flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-base-content/70 flex items-center gap-1.5">
            <span className="loading loading-spinner loading-xs text-primary" />
            <span>{copy.loadingMap}</span>
          </span>
          <button
            type="button"
            onClick={onUseCurrentLocation}
            disabled={gettingLocation}
            className="btn btn-primary btn-xs font-bold gap-1 shadow-sm"
          >
            {gettingLocation ? (
              <span className="loading loading-spinner loading-xs" />
            ) : (
              <span className="material-symbols-outlined text-xs">my_location</span>
            )}
            <span>{gettingLocation ? copy.locating : copy.useMyGps}</span>
          </button>
        </div>
        <div className="h-[350px] flex flex-col items-center justify-center gap-3 bg-base-200/30 text-base-content/60">
          <span className="loading loading-ring loading-md text-primary" />
          <p className="text-xs font-medium">{copy.loadingMap}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="border border-base-200 rounded-xl overflow-hidden bg-base-100">
      <div className="p-3 bg-base-200/50 border-b border-base-200 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-base-content/70 flex items-center gap-1.5">
          <span className="material-symbols-outlined text-base text-primary">touch_app</span>
          <span>{copy.clickOrDrag}</span>
        </span>
        <button
          type="button"
          onClick={onUseCurrentLocation}
          disabled={gettingLocation}
          className="btn btn-primary btn-xs font-bold gap-1 shadow-sm"
        >
          {gettingLocation ? (
            <span className="loading loading-spinner loading-xs" />
          ) : (
            <span className="material-symbols-outlined text-xs">my_location</span>
          )}
          <span>{gettingLocation ? copy.locating : copy.useMyGps}</span>
        </button>
      </div>

      {locationError && (
        <div className="alert alert-error text-xs py-2 px-3 rounded-none">
          <span className="material-symbols-outlined text-base">error</span>
          <span>{locationError}</span>
        </div>
      )}

      <GoogleMap
        mapContainerStyle={mapContainerStyle}
        center={markerPosition.lat === 0 && markerPosition.lng === 0 ? startLocation : markerPosition}
        zoom={startLocation.lat === 0 && startLocation.lng === 0 ? 2 : 12}
        onClick={onMapClick}
        onLoad={onMapLoad}
        onUnmount={onMapUnmount}
        options={{
          streetViewControl: false,
          mapTypeControl: false,
          fullscreenControl: true,
          gestureHandling: 'greedy',
        }}
      />
    </div>
  );
};

export const LocationPicker = ({ initialLocation, fallbackLocation, onLocationChange }) => {
  const langCtx = useContext(LanguageContext);
  const lang = langCtx?.lang === 'ar' ? 'ar' : 'en';
  const copy = PICKER_COPY[lang];

  const apiKey = getGoogleMapsApiKey();
  const [map, setMap] = useState(null);
  const [gettingLocation, setGettingLocation] = useState(false);
  const [locationError, setLocationError] = useState(null);
  const [authFailed, setAuthFailed] = useState(() =>
    Boolean(typeof window !== 'undefined' && window.__googleMapsAuthFailed)
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const origAuthFailure = window.gm_authFailure;
    const handleScriptError = (event) => {
      const filename = String(event?.filename || '');
      const msg = String(event?.message || event?.error?.message || '');
      if (
        filename.includes('maps.googleapis.com') ||
        msg.includes('ApiNotActivatedMapError') ||
        msg.includes('InvalidKeyMapError') ||
        msg.includes('RefererNotAllowedMapError')
      ) {
        window.__googleMapsAuthFailed = true;
        setAuthFailed(true);
      }
    };

    window.gm_authFailure = () => {
      window.__googleMapsAuthFailed = true;
      setAuthFailed(true);
      if (typeof origAuthFailure === 'function') origAuthFailure();
    };

    window.addEventListener('error', handleScriptError, true);
    if (window.__googleMapsAuthFailed) {
      setAuthFailed(true);
    }

    return () => {
      window.removeEventListener('error', handleScriptError, true);
      window.gm_authFailure = origAuthFailure;
    };
  }, []);

  const startLocation = useMemo(() => {
    return getValidCoords(initialLocation) || getValidCoords(fallbackLocation) || defaultCenter;
  }, [initialLocation, fallbackLocation]);

  const [markerPosition, setMarkerPosition] = useState(startLocation);

  const onLocationChangeRef = useRef(onLocationChange);
  onLocationChangeRef.current = onLocationChange;

  const handleUseCurrentLocation = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocationError(copy.geoUnsupported);
      return;
    }

    setGettingLocation(true);
    setLocationError(null);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const newPos = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
        };
        setMarkerPosition(newPos);
        if (typeof onLocationChangeRef.current === 'function') {
          onLocationChangeRef.current(newPos);
        }
        setGettingLocation(false);

        if (map && typeof map.panTo === 'function') {
          map.panTo(newPos);
          if (typeof map.setZoom === 'function') {
            map.setZoom(15);
          }
        }
      },
      (error) => {
        let errorMsg = copy.geoUnknown;
        switch (error.code) {
          case error.PERMISSION_DENIED:
            errorMsg = copy.geoDenied;
            break;
          case error.POSITION_UNAVAILABLE:
            errorMsg = copy.geoUnavailable;
            break;
          case error.TIMEOUT:
            errorMsg = copy.geoTimeout;
            break;
          default:
            errorMsg = copy.geoUnknown;
        }
        setLocationError(errorMsg);
        setGettingLocation(false);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  }, [copy.geoDenied, copy.geoTimeout, copy.geoUnavailable, copy.geoUnknown, copy.geoUnsupported, map]);

  const handleManualChange = useCallback((axis, rawValue) => {
    const parsed = parseFloat(rawValue);
    const numeric = Number.isFinite(parsed) ? parsed : 0;
    setMarkerPosition((prev) => {
      const next = { ...prev, [axis]: numeric };
      if (typeof onLocationChangeRef.current === 'function') {
        onLocationChangeRef.current(next);
      }
      return next;
    });
  }, []);

  // Update marker if initialLocation changes externally
  useEffect(() => {
    const coords = getValidCoords(initialLocation);
    if (coords) {
      setMarkerPosition((prev) => {
        if (coords.lat === prev.lat && coords.lng === prev.lng) {
          return prev;
        }
        return coords;
      });
      if (map && typeof map.panTo === 'function') {
        map.panTo(coords);
        if (typeof map.setZoom === 'function') {
          map.setZoom(14);
        }
      }
    }
  }, [initialLocation, map]);

  if (!apiKey || authFailed) {
    return (
      <LocationFallback
        copy={copy}
        markerPosition={markerPosition}
        locationError={locationError}
        gettingLocation={gettingLocation}
        onManualChange={handleManualChange}
        onUseCurrentLocation={handleUseCurrentLocation}
      />
    );
  }

  return (
    <GoogleMapPickerInner
      apiKey={apiKey}
      copy={copy}
      startLocation={startLocation}
      markerPosition={markerPosition}
      setMarkerPosition={setMarkerPosition}
      locationError={locationError}
      setLocationError={setLocationError}
      gettingLocation={gettingLocation}
      onLocationChange={onLocationChange}
      onUseCurrentLocation={handleUseCurrentLocation}
      onManualChange={handleManualChange}
      authFailed={authFailed}
      map={map}
      setMap={setMap}
    />
  );
};

export default LocationPicker;
