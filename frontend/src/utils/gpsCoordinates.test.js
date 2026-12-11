import { describe, expect, it } from 'vitest';
import {
  buildGoogleMapsPinUrl,
  extractGpsPin,
  formatGpsCoords
} from './gpsCoordinates';

describe('gpsCoordinates utilities', () => {
  describe('extractGpsPin', () => {
    it('prefers finite latitude and longitude with confirmedAt', () => {
      const result = extractGpsPin({
        latitude: 29.3759,
        longitude: 47.9774,
        coordinates: [48.1, 29.1],
        locationConfirmedAt: '2026-12-10T10:30:00.000Z'
      });

      expect(result).toEqual({
        lat: 29.3759,
        lng: 47.9774,
        confirmedAt: '2026-12-10T10:30:00.000Z'
      });
    });

    it('extracts GeoJSON [lng, lat] coordinates array', () => {
      const result = extractGpsPin({
        coordinates: [47.9774, 29.3759]
      });

      expect(result).toEqual({
        lat: 29.3759,
        lng: 47.9774,
        confirmedAt: null
      });
    });

    it('detects and swaps inverted Kuwait [lat, lng] coordinates array', () => {
      const result = extractGpsPin({
        coordinates: [29.3759, 47.9774],
        locationConfirmedAt: '2026-12-10T12:00:00.000Z'
      });

      expect(result).toEqual({
        lat: 29.3759,
        lng: 47.9774,
        confirmedAt: '2026-12-10T12:00:00.000Z'
      });
    });

    it('preserves non-Kuwait GeoJSON [lng, lat] coordinates without swapping', () => {
      const result = extractGpsPin({
        coordinates: [-73.9857, 40.7484]
      });

      expect(result).toEqual({
        lat: 40.7484,
        lng: -73.9857,
        confirmedAt: null
      });
    });

    it('supports { lat, lng } fallback', () => {
      const result = extractGpsPin({
        lat: '29.3375',
        lng: '48.0758'
      });

      expect(result).toEqual({
        lat: 29.3375,
        lng: 48.0758,
        confirmedAt: null
      });
    });

    it('returns null for missing, invalid, out-of-range, or [0, 0] coordinates', () => {
      expect(extractGpsPin(null)).toBeNull();
      expect(extractGpsPin(undefined)).toBeNull();
      expect(extractGpsPin({})).toBeNull();
      expect(extractGpsPin({ formattedAddress: 'Salmiya, Kuwait' })).toBeNull();
      expect(extractGpsPin({ latitude: 95, longitude: 47.9 })).toBeNull();
      expect(extractGpsPin({ latitude: 29.3, longitude: -181 })).toBeNull();
      expect(extractGpsPin({ latitude: 'abc', longitude: 47.9 })).toBeNull();
      expect(extractGpsPin({ coordinates: [] })).toBeNull();
      expect(extractGpsPin({ coordinates: [null, null] })).toBeNull();
      expect(extractGpsPin({ coordinates: [0, 0] })).toBeNull();
      expect(extractGpsPin({ latitude: 0, longitude: 0 })).toBeNull();
      expect(extractGpsPin({ coordinates: [47.9, 91] })).toBeNull();
    });
  });

  describe('formatGpsCoords', () => {
    it('formats coordinates to 6 decimal places', () => {
      expect(formatGpsCoords(29.3759, 47.9774)).toBe('29.375900, 47.977400');
      expect(formatGpsCoords(-33.86882, 151.20929)).toBe('-33.868820, 151.209290');
    });

    it('returns empty string for invalid coordinates', () => {
      expect(formatGpsCoords(null, 47.9)).toBe('');
      expect(formatGpsCoords(91, 47.9)).toBe('');
    });
  });

  describe('buildGoogleMapsPinUrl', () => {
    it('prefers exact lat,lng pin URL when coordinates exist', () => {
      const url = buildGoogleMapsPinUrl({
        latitude: 29.3759,
        longitude: 47.9774,
        formattedAddress: 'Salmiya Block 4, Kuwait'
      });

      expect(url).toBe('https://www.google.com/maps/search/?api=1&query=29.3759,47.9774');
    });

    it('falls back to encoded formattedAddress when no pin exists', () => {
      const url = buildGoogleMapsPinUrl({
        formattedAddress: 'Salmiya Block 4, Street 2, Kuwait'
      });

      expect(url).toBe(
        'https://www.google.com/maps/search/?api=1&query=Salmiya%20Block%204%2C%20Street%202%2C%20Kuwait'
      );
    });

    it('returns null when neither pin nor formattedAddress exists', () => {
      expect(buildGoogleMapsPinUrl(null)).toBeNull();
      expect(buildGoogleMapsPinUrl({})).toBeNull();
      expect(buildGoogleMapsPinUrl({ formattedAddress: '   ' })).toBeNull();
    });
  });
});
