import React, { createContext, useState, useContext, useEffect, useCallback, useMemo, useRef } from 'react';
import api from '../services/api';

import { getCapabilitiesForRole, isPlatformRole, isOrgRole } from '../utils/capabilities';
import {
    isValidPreviewRole,
    getStoredPreviewRole,
    setStoredPreviewRole,
    clearStoredPreviewRole,
} from '../utils/rolePreview';

const AuthContext = createContext();

export const useAuth = () => useContext(AuthContext);

const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
const LAST_ACTIVITY_KEY = 'lastActivityAt';
const ACTIVITY_FLUSH_INTERVAL_MS = 20 * 1000; // Flush activity to localStorage at most every 20s

export const AuthProvider = ({ children }) => {
    const [realUser, setRealUser] = useState(null);
    const [previewRoleState, setPreviewRoleState] = useState(() => getStoredPreviewRole());
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);

    const isRealAdmin = realUser?.role === 'admin';
    const previewRole = isRealAdmin && isValidPreviewRole(previewRoleState) ? previewRoleState : null;
    const isPreviewingRole = Boolean(previewRole);

    const effectiveUser = useMemo(() => {
        if (!realUser) return null;
        return previewRole ? { ...realUser, role: previewRole } : realUser;
    }, [realUser, previewRole]);

    useEffect(() => {
        if (realUser && realUser.role !== 'admin') {
            clearStoredPreviewRole();
            setPreviewRoleState(null);
        }
    }, [realUser]);

    const clearPreviewRole = useCallback(() => {
        clearStoredPreviewRole();
        setPreviewRoleState(null);
    }, []);

    const setPreviewRole = useCallback((role) => {
        if (!isRealAdmin) {
            clearStoredPreviewRole();
            setPreviewRoleState(null);
            return false;
        }
        if (!role || role === 'admin') {
            clearStoredPreviewRole();
            setPreviewRoleState(null);
            return true;
        }
        if (!isValidPreviewRole(role)) {
            return false;
        }
        setStoredPreviewRole(role);
        setPreviewRoleState(role);
        return true;
    }, [isRealAdmin]);

    // Derive capabilities from effective user role
    const capabilities = useMemo(
        () => getCapabilitiesForRole(effectiveUser?.role),
        [effectiveUser?.role]
    );

    const can = useCallback(
        (capability) => capabilities.includes(capability),
        [capabilities]
    );

    const lastActivityRef = useRef(0);
    const lastFlushedActivityRef = useRef(0);

    const login = useCallback(async (email, password) => {
        try {
            setLoading(true);
            setError(null);
            const res = await api.post('/auth/login', { email, password });

            const { data } = res.data;
            const now = Date.now();
            lastActivityRef.current = now;
            lastFlushedActivityRef.current = now;
            localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
            clearStoredPreviewRole();
            setPreviewRoleState(null);
            setRealUser(data.user);
            return data.user;
        } catch (err) {
            const message = err.response?.data?.details || 
                            err.response?.data?.message || 
                            err.response?.data?.error || 
                            (err.code === 'ERR_NETWORK' || err.message?.includes('Network Error')
                                ? 'Backend server is unreachable on port 8899. Please ensure backend is running.'
                                : err.message);
            setError(typeof message === 'string' ? message : 'Login failed');
            throw err;
        } finally {
            setLoading(false);
        }
    }, []);

    const requestOtp = useCallback(async (phone) => {
        try {
            setError(null);
            const res = await api.post('/auth/request-otp', { phone });
            return res.data;
        } catch (err) {
            const message = err.response?.data?.details || 
                            err.response?.data?.message || 
                            err.response?.data?.error || 
                            err.message;
            setError(typeof message === 'string' ? message : 'Failed to send OTP');
            throw err;
        }
    }, []);

    const loginWithOtp = useCallback(async (phone, otp) => {
        try {
            setLoading(true);
            setError(null);
            const res = await api.post('/auth/verify-otp', { phone, otp });

            const { data } = res.data;
            const now = Date.now();
            lastActivityRef.current = now;
            lastFlushedActivityRef.current = now;
            localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
            clearStoredPreviewRole();
            setPreviewRoleState(null);
            setRealUser(data.user);
            return data.user;
        } catch (err) {
            const message = err.response?.data?.details || 
                            err.response?.data?.message || 
                            err.response?.data?.error || 
                            err.message;
            setError(typeof message === 'string' ? message : 'OTP verification failed');
            throw err;
        } finally {
            setLoading(false);
        }
    }, []);

    const signup = useCallback(async (userData) => {
        try {
            setLoading(true);
            setError(null);
            const res = await api.post('/auth/signup', userData);

            const { data } = res.data;
            const now = Date.now();
            lastActivityRef.current = now;
            lastFlushedActivityRef.current = now;
            localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
            clearStoredPreviewRole();
            setPreviewRoleState(null);
            setRealUser(data.user);
            return data.user;
        } catch (err) {
            const message = err.response?.data?.details || err.response?.data?.message || err.response?.data?.error;
            setError(typeof message === 'string' ? message : 'Signup failed');
            throw err;
        } finally {
            setLoading(false);
        }
    }, []);

    const logout = useCallback(() => {
        void api.post('/auth/logout').catch(() => {});
        localStorage.removeItem('token');
        localStorage.removeItem(LAST_ACTIVITY_KEY);
        clearStoredPreviewRole();
        setPreviewRoleState(null);
        setRealUser(null);
    }, []);

    const loadUser = useCallback(async () => {
        // Remove tokens left by older builds; browser sessions now use HttpOnly cookies.
        localStorage.removeItem('token');
        try {
            const res = await api.get('users/me');
            // Fix: Controller returns { data: userObject }, not { data: { user: userObject } }
            const fetchedUser = res.data.data;
            if (fetchedUser && fetchedUser.role !== 'admin') {
                clearStoredPreviewRole();
                setPreviewRoleState(null);
            }
            setRealUser(fetchedUser);
        } catch (err) {
            if (err.response?.status === 401) {
                localStorage.removeItem(LAST_ACTIVITY_KEY);
                clearStoredPreviewRole();
                setPreviewRoleState(null);
                setRealUser(null);
            } else {
                console.error('Load user failed:', err.code || 'REQUEST_ERROR');
            }
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadUser();
    }, [loadUser]);


    useEffect(() => {
        if (!realUser) return;

        const touchActivity = () => {
            const now = Date.now();
            lastActivityRef.current = now;
            if (now - lastFlushedActivityRef.current >= ACTIVITY_FLUSH_INTERVAL_MS) {
                lastFlushedActivityRef.current = now;
                localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
            }
        };

        const enforceIdleTimeout = () => {
            const storedActivityAt = Number(localStorage.getItem(LAST_ACTIVITY_KEY) || 0);
            const lastActivityAt = Math.max(lastActivityRef.current, storedActivityAt);
            if (!lastActivityAt) {
                const now = Date.now();
                lastActivityRef.current = now;
                lastFlushedActivityRef.current = now;
                localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
                return;
            }

            if (lastActivityRef.current > storedActivityAt) {
                lastFlushedActivityRef.current = lastActivityRef.current;
                localStorage.setItem(LAST_ACTIVITY_KEY, String(lastActivityRef.current));
            }

            if (Date.now() - lastActivityAt >= IDLE_TIMEOUT_MS) {
                logout();
            }
        };

        const now = Date.now();
        lastActivityRef.current = now;
        lastFlushedActivityRef.current = now;
        localStorage.setItem(LAST_ACTIVITY_KEY, String(now));

        const activityEvents = ['click', 'keydown', 'mousemove', 'scroll', 'touchstart'];
        activityEvents.forEach((eventName) => window.addEventListener(eventName, touchActivity, { passive: true }));

        const intervalId = window.setInterval(enforceIdleTimeout, 30 * 1000);

        return () => {
            activityEvents.forEach((eventName) => window.removeEventListener(eventName, touchActivity));
            window.clearInterval(intervalId);
        };
    }, [realUser, logout]);

    const contextValue = useMemo(() => ({
        user: effectiveUser,
        realUser,
        isRealAdmin,
        previewRole,
        isPreviewingRole,
        setPreviewRole,
        clearPreviewRole,
        loading,
        error,
        login,
        loginWithOtp,
        requestOtp,
        signup,
        register: signup,
        logout,
        refreshUser: loadUser,
        isAuthenticated: !!effectiveUser,
        isPlatform: isPlatformRole(effectiveUser?.role),
        isPlatformRole: isPlatformRole(effectiveUser?.role),
        isOrgRole: isOrgRole(effectiveUser?.role),
        isStaff: ['staff', 'admin', 'manager', 'accounting', 'driver'].includes(effectiveUser?.role),
        isAdmin: effectiveUser?.role === 'admin',
        isManager: effectiveUser?.role === 'manager',
        isAccounting: effectiveUser?.role === 'accounting',
        isAccountant: effectiveUser?.role === 'accounting' || effectiveUser?.role === 'admin',
        can,
    }), [
        effectiveUser,
        realUser,
        isRealAdmin,
        previewRole,
        isPreviewingRole,
        setPreviewRole,
        clearPreviewRole,
        loading,
        error,
        login,
        loginWithOtp,
        requestOtp,
        signup,
        logout,
        loadUser,
        can,
    ]);

    return (
        <AuthContext.Provider value={contextValue}>
            {children}
        </AuthContext.Provider>
    );
};
