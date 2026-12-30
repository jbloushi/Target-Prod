import React, { createContext, useState, useContext, useCallback, useMemo } from 'react';
import { shipmentService } from '../services/api';

const ShipmentContext = createContext();

export const ShipmentProvider = ({ children }) => {
  const [trackingNumber, setTrackingNumber] = useState('');
  const [shipment, setShipment] = useState(null);
  const [shipments, setShipments] = useState([]);
  const [fetching, setFetching] = useState(false);
  const [mutating, setMutating] = useState(false);
  const loading = fetching || mutating;
  const [error, setError] = useState(null);
  const [routeDistance, setRouteDistance] = useState(null);

  const trackShipment = useCallback(async (number) => {
    try {
      setFetching(true);
      setError(null);
      const data = await shipmentService.getShipment(number);
      setShipment(data);
      setTrackingNumber(number);
    } catch (err) {
      setError(err.message);
      setShipment(null);
    } finally {
      setFetching(false);
    }
  }, []);

  const getShipment = useCallback(async (number) => {
    try {
      setFetching(true);
      setError(null);
      const response = await shipmentService.getShipment(number);

      // Handle different response formats
      let shipmentData;
      if (response.success && response.data) {
        // New API format: { success: true, data: {...} }
        shipmentData = response.data;
      } else if (response.data) {
        // Alternative format: { data: {...} }
        shipmentData = response.data;
      } else {
        // Direct data format
        shipmentData = response;
      }

      setShipment(shipmentData);
      setTrackingNumber(number);
      return shipmentData;
    } catch (err) {
      setError(err.message || 'Failed to fetch shipment details');
      setShipment(null);
      throw err;
    } finally {
      setFetching(false);
    }
  }, []);

  const updateShipmentLocation = useCallback(async (number, locationData) => {
    try {
      setMutating(true);
      setError(null);
      const response = await shipmentService.updateLocation(number, locationData);
      return response;
    } catch (err) {
      setError(err.message || 'Failed to update location');
      throw err;
    } finally {
      setMutating(false);
    }
  }, []);

  const updateShipmentStatus = useCallback(async (number, statusData) => {
    try {
      setMutating(true);
      setError(null);
      const response = await shipmentService.updateStatus(number, statusData);
      setShipment(response.data || response); // Update local state with new data
      return response;
    } catch (err) {
      setError(err.message || 'Failed to update status');
      throw err;
    } finally {
      setMutating(false);
    }
  }, []);

  const getRouteDistance = useCallback(async (number) => {
    try {
      setFetching(true);
      setError(null);
      const response = await shipmentService.getRouteDistance(number);

      // Handle different response formats
      let distanceData;
      if (response.success && response.data) {
        distanceData = response.data;
      } else if (response.data) {
        distanceData = response.data;
      } else {
        distanceData = response;
      }

      setRouteDistance(distanceData);
      return distanceData;
    } catch (err) {
      setError(err.message || 'Failed to fetch route distance');
      throw err;
    } finally {
      setFetching(false);
    }
  }, []);

  const updateLocationManually = useCallback(async (number, locationData) => {
    try {
      setMutating(true);
      setError(null);
      const response = await shipmentService.updateLocationManually(number, locationData);

      // Update local state with new data
      if (response.data) {
        setShipment(response.data);
      } else {
        setShipment(response);
      }

      return response;
    } catch (err) {
      setError(err.message || 'Failed to update location manually');
      throw err;
    } finally {
      setMutating(false);
    }
  }, []);

  // Add a checkpoint to a shipment
  const addCheckpoint = useCallback(async (number, checkpointData) => {
    try {
      setMutating(true);
      setError(null);
      const response = await shipmentService.addCheckpoint(number, checkpointData);

      // Update local state with new data
      if (response.data) {
        setShipment(response.data);
      } else {
        setShipment(response);
      }

      return response;
    } catch (err) {
      setError(err.message || 'Failed to add checkpoint');
      throw err;
    } finally {
      setMutating(false);
    }
  }, []);

  // Update a checkpoint
  const updateCheckpoint = useCallback(async (number, checkpointId, checkpointData) => {
    try {
      setMutating(true);
      setError(null);
      const response = await shipmentService.updateCheckpoint(number, checkpointId, checkpointData);

      // Update local state with new data
      if (response.data) {
        setShipment(response.data);
      } else {
        setShipment(response);
      }

      return response;
    } catch (err) {
      setError(err.message || 'Failed to update checkpoint');
      throw err;
    } finally {
      setMutating(false);
    }
  }, []);

  // Delete a checkpoint
  const deleteCheckpoint = useCallback(async (number, checkpointId) => {
    try {
      setMutating(true);
      setError(null);
      const response = await shipmentService.deleteCheckpoint(number, checkpointId);

      // Update local state with new data
      if (response.data) {
        setShipment(response.data);
      } else {
        setShipment(response);
      }

      return response;
    } catch (err) {
      setError(err.message || 'Failed to delete checkpoint');
      throw err;
    } finally {
      setMutating(false);
    }
  }, []);

  // Update public tracking settings
  const updatePublicSettings = useCallback(async (number, settings) => {
    try {
      setMutating(true);
      setError(null);
      const response = await shipmentService.updatePublicSettings(number, settings);

      // Update local state with new data
      setShipment(prev => ({
        ...prev,
        ...response.data
      }));

      return response;
    } catch (err) {
      setError(err.message || 'Failed to update public settings');
      throw err;
    } finally {
      setMutating(false);
    }
  }, []);

  // Delete shipment
  const deleteShipment = useCallback(async (number) => {
    try {
      setMutating(true);
      setError(null);
      const response = await shipmentService.deleteShipment(number);
      return response;
    } catch (err) {
      setError(err.message || 'Failed to delete shipment');
      throw err;
    } finally {
      setMutating(false);
    }
  }, []);

  // Update shipment details (General)
  const updateShipmentDetails = useCallback(async (number, updates) => {
    try {
      setMutating(true);
      setError(null);
      const response = await shipmentService.updateShipmentDetails(number, updates);

      // Update local state is tricky because updates might be partial.
      // Ideally re-fetch or merge.
      // Let's merge blindly for now if response returns full object.
      if (response && response.success && response.data) {
        setShipment(prev => ({ ...prev, ...response.data }));
      }

      return response;
    } catch (err) {
      setError(err.message || 'Failed to update shipment details');
      throw err;
    } finally {
      setMutating(false);
    }
  }, []);

  const createShipment = useCallback(async (shipmentData) => {
    try {
      setMutating(true);
      setError(null);
      const response = await shipmentService.createShipment(shipmentData);

      // Handle different response formats
      let createdShipment;
      if (response.success && response.data) {
        // New API format: { success: true, data: {...} }
        createdShipment = response.data;
      } else if (response.data) {
        // Alternative format: { data: {...} }
        createdShipment = response.data;
      } else {
        // Direct data format
        createdShipment = response;
      }

      setShipment(createdShipment);

      // Make sure we have a tracking number
      if (createdShipment.trackingNumber) {
        setTrackingNumber(createdShipment.trackingNumber);
      }

      return response; // Return the full response for the component to handle
    } catch (err) {
      setError(err.message || 'Failed to create shipment');
      throw err;
    } finally {
      setMutating(false);
    }
  }, []);

  const clearShipment = useCallback(() => {
    setShipment(null);
    setTrackingNumber('');
    setError(null);
    setRouteDistance(null);
  }, []);

  const fetchAllShipments = useCallback(async (filters = {}) => {
    try {
      setFetching(true);
      setError(null);
      const response = await shipmentService.getAllShipments(filters);
      // Handle different response formats
      let shipmentsList;
      if (response.success && response.data) {
        shipmentsList = response.data;
      } else if (response.data) {
        shipmentsList = response.data;
      } else if (Array.isArray(response)) {
        shipmentsList = response;
      } else {
        shipmentsList = [];
      }
      setShipments(shipmentsList);
      return shipmentsList;
    } catch (err) {
      setError(err.message || 'Failed to fetch shipments');
      setShipments([]);
      return [];
    } finally {
      setFetching(false);
    }
  }, []);

  const value = useMemo(() => ({
    trackingNumber,
    setTrackingNumber,
    shipment,
    shipments,
    loading,
    fetching,
    mutating,
    error,
    routeDistance,
    trackShipment,
    getShipment,
    fetchAllShipments,
    updateShipmentLocation,
    updateShipmentStatus,
    getRouteDistance,
    updateLocationManually,
    addCheckpoint,
    updateCheckpoint,
    deleteCheckpoint,
    updatePublicSettings,
    deleteShipment,
    updateShipmentDetails,
    createShipment,
    clearShipment
  }), [
    trackingNumber,
    shipment,
    shipments,
    loading,
    fetching,
    mutating,
    error,
    routeDistance,
    trackShipment,
    getShipment,
    fetchAllShipments,
    updateShipmentLocation,
    updateShipmentStatus,
    getRouteDistance,
    updateLocationManually,
    addCheckpoint,
    updateCheckpoint,
    deleteCheckpoint,
    updatePublicSettings,
    deleteShipment,
    updateShipmentDetails,
    createShipment,
    clearShipment
  ]);

  return (
    <ShipmentContext.Provider value={value}>
      {children}
    </ShipmentContext.Provider>
  );
};

export const useShipment = () => {
  const context = useContext(ShipmentContext);
  if (!context) {
    throw new Error('useShipment must be used within a ShipmentProvider');
  }
  return context;
};
