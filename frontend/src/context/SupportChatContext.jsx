import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import PropTypes from 'prop-types';
import { useAuth } from './AuthContext';
import supportChatService from '../services/supportChatService';

const HIDDEN_SUPPORT_INBOX_IDS = new Set(['3']);
const isHiddenSupportInbox = (id, name) =>
    (id !== undefined && id !== null && HIDDEN_SUPPORT_INBOX_IDS.has(String(id).trim())) ||
    String(name || '').toLowerCase().includes('mawthook');

const SupportChatContext = createContext(null);
export const SupportUnreadContext = createContext(null);

export const useSupportUnread = () => {
    const context = useContext(SupportUnreadContext);
    const chatContext = useContext(SupportChatContext);
    if (context) {
        return context;
    }
    if (chatContext) {
        return {
            unreadCount: chatContext.unreadCount || 0,
            refreshUnreadCount: chatContext.refreshUnreadCount
        };
    }
    return { unreadCount: 0, refreshUnreadCount: async () => {} };
};

const messageIdentityValues = (message) => {
    const values = [];
    if (message?.id !== undefined && message?.id !== null && message.id !== '') {
        values.push(`id:${String(message.id)}`);
    }
    if (message?.clientMessageId) {
        values.push(`client:${String(message.clientMessageId)}`);
    }
    return values;
};

const messageTimestamp = (value) => {
    if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) {
        const numeric = Number(value);
        return numeric < 1e12 ? numeric * 1000 : numeric;
    }
    const parsed = Date.parse(value || '');
    return Number.isNaN(parsed) ? null : parsed;
};

const normalizeMessages = (items, conversationId) => {
    const seen = new Set();
    return (Array.isArray(items) ? items : [])
        .map((message, index) => ({
            ...message,
            conversationId: message.conversationId || conversationId,
            __originalIndex: index
        }))
        .filter((message) => {
            const identities = messageIdentityValues(message);
            if (identities.some((identity) => seen.has(identity))) return false;
            identities.forEach((identity) => seen.add(identity));
            return true;
        })
        .sort((a, b) => {
            const aTime = messageTimestamp(a.createdAt);
            const bTime = messageTimestamp(b.createdAt);
            if (aTime === null || bTime === null || aTime === bTime) {
                return a.__originalIndex - b.__originalIndex;
            }
            return aTime - bTime;
        })
        .map(({ __originalIndex, ...message }) => message);
};

export const useSupportChat = () => {
    const context = useContext(SupportChatContext);
    if (!context) {
        throw new Error('useSupportChat must be used within a SupportChatProvider');
    }
    return context;
};

export const SupportChatProvider = ({ children }) => {
    const { user } = useAuth();
    const isSupportStaff = ['admin', 'staff', 'manager', 'accounting'].includes(user?.role);

    // Core Conversation & Navigation State
    const [inboxes, setInboxes] = useState([]);
    const [loadingInboxes, setLoadingInboxes] = useState(false);
    const [conversations, setConversations] = useState([]);
    const [activeConversation, setActiveConversation] = useState(null);
    const [messages, setMessages] = useState([]);
    const [unreadCount, setUnreadCount] = useState(0);
    const [windowStatus, setWindowStatus] = useState({
        inside24hWindow: true,
        remainingSeconds: 0,
        expiresAt: null,
        lastIncomingTimestamp: null,
        reason: 'CHECKING'
    });
    const [logisticsContext, setLogisticsContext] = useState(null);
    const [activePartyRole, setActivePartyRole] = useState(null);
    const [shipmentParties, setShipmentParties] = useState(null);
    const [pendingDraftConversation, setPendingDraftConversation] = useState(null);
    const [conversationError, setConversationError] = useState(null);
    const [messagesError, setMessagesError] = useState(null);

    // Filters state
    const [filters, setFilters] = useState({
        status: 'open',
        label: '',
        inboxId: '',
        unread: false,
        search: ''
    });

    // Loading states
    const [loadingConversations, setLoadingConversations] = useState(false);
    const [loadingMessages, setLoadingMessages] = useState(false);
    const [loadingContext, setLoadingContext] = useState(false);
    const [sendingMessage, setSendingMessage] = useState(false);

    // Active refs to avoid stale closure in event handlers & intervals
    const activeConvRef = useRef(activeConversation);
    activeConvRef.current = activeConversation;

    const pendingDraftConvRef = useRef(pendingDraftConversation);
    pendingDraftConvRef.current = pendingDraftConversation;

    const filtersRef = useRef(filters);
    filtersRef.current = filters;

    const conversationsRef = useRef(conversations);
    conversationsRef.current = conversations;

    const prevSearchRef = useRef(filters.search);
    const trackingRequestSeqRef = useRef(0);
    const contextRequestSeqRef = useRef(0);

    const clearActiveConversation = useCallback(() => {
        activeConvRef.current = null;
        pendingDraftConvRef.current = null;
        setActiveConversation(null);
        setMessages([]);
        setWindowStatus({
            inside24hWindow: false,
            remainingSeconds: 0,
            expiresAt: null,
            lastIncomingTimestamp: null,
            reason: 'LOADING'
        });
        setLogisticsContext(null);
        setPendingDraftConversation(null);
        setConversationError(null);
        setMessagesError(null);
    }, []);

    /**
     * Refresh aggregate unread count for navbar badge
     */
    const refreshUnreadCount = useCallback(async () => {
        if (!user || !isSupportStaff) return;
        try {
            const data = await supportChatService.getUnreadCount();
            if (data?.success && typeof data.unreadCount === 'number') {
                setUnreadCount(data.unreadCount);
            }
        } catch (err) {
            console.error('[SupportChatContext] refreshUnreadCount error:', err);
        }
    }, [user, isSupportStaff]);

    /**
     * Load all configured Chatwoot inboxes / channels for the account
     */
    const loadInboxes = useCallback(async () => {
        if (!user || !isSupportStaff || typeof supportChatService.getInboxes !== 'function') return;
        setLoadingInboxes(true);
        try {
            const data = await supportChatService.getInboxes();
            if (data?.success && Array.isArray(data.inboxes)) {
                setInboxes(data.inboxes.filter((inbox) => !isHiddenSupportInbox(inbox?.id, inbox?.name)));
            }
        } catch (err) {
            console.error('[SupportChatContext] loadInboxes error:', err);
        } finally {
            setLoadingInboxes(false);
        }
    }, [user, isSupportStaff]);

    /**
     * Load conversations list with current filters
     */
    const loadConversations = useCallback(async (customFilters = null) => {
        if (!user || !isSupportStaff) return;
        setLoadingConversations(true);
        try {
            const f = customFilters || filtersRef.current;
            const params = {
                status: f.status || 'open',
                inboxId: f.inboxId || undefined,
                unread: f.unread ? 'true' : undefined,
                label: f.label || undefined,
                q: f.search ? f.search.trim() : undefined
            };
            const data = await supportChatService.getConversations(params);
            if (data?.success && Array.isArray(data.conversations)) {
                const visibleConversations = data.conversations.filter(
                    (conv) => !isHiddenSupportInbox(conv?.inboxId, conv?.inboxName)
                );
                setConversations(visibleConversations);
                setInboxes((prev) => {
                    if (prev.length > 0) return prev;
                    const derived = new Map();
                    visibleConversations.forEach((conv) => {
                        if (conv.inboxId !== undefined && conv.inboxId !== null && !derived.has(String(conv.inboxId))) {
                            derived.set(String(conv.inboxId), {
                                id: conv.inboxId,
                                name: conv.inboxName || `Inbox #${conv.inboxId}`,
                                channelType: conv.channelType || 'whatsapp',
                                isReadOnly: Boolean(conv.isReadOnly),
                                capabilities: conv.channelCapabilities || null
                            });
                        }
                    });
                    return derived.size > 0 ? Array.from(derived.values()) : prev;
                });
                if (typeof data.meta?.unreadTotal === 'number') {
                    // Update unread count if returned by list
                    setUnreadCount(data.meta.unreadTotal);
                }
            }
        } catch (err) {
            console.error('[SupportChatContext] loadConversations error:', err);
        } finally {
            setLoadingConversations(false);
        }
    }, [user, isSupportStaff]);

    /**
     * Load messages and 24h window for an active conversation
     */
    const loadConversationMessages = useCallback(async (conversationId, options = {}) => {
        if (!conversationId) return;
        const silent = Boolean(options?.silent);
        if (!silent) {
            setLoadingMessages(true);
            setMessagesError(null);
        }
        try {
            const data = await supportChatService.getMessages(conversationId);
            // Check if active or legacy draft conversation changed while fetching: discard stale response
            const isCurrentActive = Boolean(activeConvRef.current?.id && String(conversationId) === String(activeConvRef.current?.id));
            const isCurrentLegacy = Boolean(pendingDraftConvRef.current?.legacyConversationId && String(conversationId) === String(pendingDraftConvRef.current?.legacyConversationId));
            if (!isCurrentActive && !isCurrentLegacy) {
                return;
            }
            if (data?.success) {
                const incoming = normalizeMessages(data.messages, conversationId);
                setMessages(prev => {
                    if (prev.length === 0) return incoming;
                    const incomingIds = new Set(incoming.flatMap(messageIdentityValues));
                    const pendingLocal = prev.filter(m =>
                        !messageIdentityValues(m).some(identity => incomingIds.has(identity)) &&
                        (!m.conversationId || String(m.conversationId) === String(conversationId))
                    );
                    if (pendingLocal.length === 0) return incoming;
                    return normalizeMessages([...incoming, ...pendingLocal], conversationId);
                });
                if (isCurrentActive && data.windowStatus) {
                    setWindowStatus(data.windowStatus);
                }
            }
        } catch (err) {
            console.error('[SupportChatContext] loadConversationMessages error:', err);
            const isCurrentActive = Boolean(activeConvRef.current?.id && String(conversationId) === String(activeConvRef.current?.id));
            const isCurrentLegacy = Boolean(pendingDraftConvRef.current?.legacyConversationId && String(conversationId) === String(pendingDraftConvRef.current?.legacyConversationId));
            if (!silent && (isCurrentActive || isCurrentLegacy || (!activeConvRef.current?.id && !pendingDraftConvRef.current?.legacyConversationId))) {
                setMessagesError(err?.response?.data?.error || err?.message || 'Failed to load messages');
            }
        } finally {
            const isCurrentActive = Boolean(activeConvRef.current?.id && String(conversationId) === String(activeConvRef.current?.id));
            const isCurrentLegacy = Boolean(pendingDraftConvRef.current?.legacyConversationId && String(conversationId) === String(pendingDraftConvRef.current?.legacyConversationId));
            if (!silent && (isCurrentActive || isCurrentLegacy || (!activeConvRef.current?.id && !pendingDraftConvRef.current?.legacyConversationId))) {
                setLoadingMessages(false);
            }
        }
    }, []);

    /**
     * Load customer logistics context (profile, active shipments, history)
     */
    const loadLogisticsContext = useCallback(async (conversationId, params = {}) => {
        contextRequestSeqRef.current += 1;
        const seq = contextRequestSeqRef.current;
        setLoadingContext(true);
        try {
            const data = await supportChatService.getLogisticsContext(params, conversationId);
            if (seq !== contextRequestSeqRef.current) return;
            if (conversationId && activeConvRef.current?.id && String(conversationId) !== String(activeConvRef.current.id)) {
                return;
            }
            if (data?.success) {
                setLogisticsContext(data);
            }
        } catch (err) {
            console.error('[SupportChatContext] loadLogisticsContext error:', err);
        } finally {
            if (seq === contextRequestSeqRef.current) {
                setLoadingContext(false);
            }
        }
    }, []);

    /**
     * Select a conversation and load its messages and context
     */
    const selectConversation = useCallback(async (conversationOrId) => {
        if (!conversationOrId) {
            clearActiveConversation();
            setActivePartyRole(null);
            return;
        }

        let conv = null;
        let convId = null;

        if (typeof conversationOrId === 'object' && conversationOrId.id) {
            conv = conversationOrId;
            convId = conversationOrId.id;
        } else {
            convId = conversationOrId;
            // Find in current conversations list if available
            conv = conversationsRef.current.find(c => String(c.id) === String(convId)) || { id: convId };
        }

        if (String(convId) !== String(activeConvRef.current?.id)) {
            setMessages([]);
            setLogisticsContext(null);
            setPendingDraftConversation(null);
            setConversationError(null);
            setMessagesError(null);
            setWindowStatus({
                inside24hWindow: false,
                remainingSeconds: 0,
                expiresAt: null,
                lastIncomingTimestamp: null,
                reason: 'CHECKING'
            });
            activeConvRef.current = conv;
        }

        setActiveConversation(conv);

        // Mark as read locally if had unread
        if (conv.unreadCount > 0) {
            setUnreadCount(prev => Math.max(0, prev - 1));
            setConversations(prev => prev.map(c => c.id === convId ? { ...c, unreadCount: 0 } : c));
        }

        await Promise.all([
            loadConversationMessages(convId),
            loadLogisticsContext(convId, {
                trackingNumber: conv.activeShipment?.trackingNumber,
                phone: conv.contact?.phone
            })
        ]);
    }, [clearActiveConversation, loadConversationMessages, loadLogisticsContext]);

    /**
     * Load Shipper & Receiver conversation summaries for a shipment
     */
    const loadShipmentConversations = useCallback(async (trackingNumber) => {
        if (!trackingNumber || typeof supportChatService.getShipmentConversations !== 'function') {
            return null;
        }
        try {
            const data = await supportChatService.getShipmentConversations(trackingNumber);
            if (data?.success) {
                const summary = {
                    sender: data.parties?.sender || data.sender || null,
                    receiver: data.parties?.receiver || data.receiver || null,
                    defaultRole: data.defaultRole || null,
                    sameContact: Boolean(data.sameContact),
                    accountId: data.accountId || null,
                    activeInboxId: data.activeInboxId || null
                };
                setShipmentParties(summary);
                return summary;
            }
        } catch (err) {
            console.error('[SupportChatContext] loadShipmentConversations error:', err);
        }
        return null;
    }, []);

    /**
     * Load/bind conversation by shipment tracking number (party-aware, race-guarded)
     */
    const loadConversationByTrackingNumber = useCallback(async (trackingNumber, options = {}) => {
        if (!trackingNumber) return null;
        const { role = null, create = false } = options || {};

        trackingRequestSeqRef.current += 1;
        const seq = trackingRequestSeqRef.current;

        clearActiveConversation();
        if (role) {
            setActivePartyRole(role);
        }

        try {
            const data = (role || create)
                ? await supportChatService.getShipmentConversation(trackingNumber, { role, create })
                : await supportChatService.getShipmentConversation(trackingNumber);

            if (seq !== trackingRequestSeqRef.current) {
                return null;
            }

            if (data?.success) {
                const resolvedRole = data.partyRole || role || null;
                if (resolvedRole) {
                    setActivePartyRole(resolvedRole);
                }

                if (data.parties) {
                    setShipmentParties({
                        sender: data.parties.sender || null,
                        receiver: data.parties.receiver || null,
                        defaultRole: data.defaultRole || resolvedRole || null,
                        sameContact: Boolean(data.sameContact),
                        accountId: data.accountId || null,
                        activeInboxId: data.activeInboxId || null
                    });
                }

                if (data.exists === false) {
                    const legacyConversation = data.legacyConversation || null;
                    const legacyConversationId = data.legacyConversationId || legacyConversation?.id || null;
                    const draftPayload = {
                        trackingNumber,
                        partyRole: resolvedRole || 'sender',
                        party: data.party || null,
                        exists: false,
                        accountId: data.accountId || null,
                        inboxId: data.inboxId || null,
                        legacyConversation,
                        legacyConversationId
                    };
                    activeConvRef.current = null;
                    pendingDraftConvRef.current = draftPayload;
                    setActiveConversation(null);
                    setMessages([]);
                    setPendingDraftConversation(draftPayload);
                    setWindowStatus(data.windowStatus || {
                        inside24hWindow: false,
                        remainingSeconds: 0,
                        expiresAt: null,
                        lastIncomingTimestamp: null,
                        reason: 'NO_CONVERSATION'
                    });
                    const tasks = [];
                    if (legacyConversationId) {
                        tasks.push(loadConversationMessages(legacyConversationId));
                    }
                    if (data.party?.phone || trackingNumber) {
                        tasks.push(loadLogisticsContext(null, {
                            trackingNumber,
                            phone: data.party?.phone
                        }));
                    }
                    if (tasks.length > 0) {
                        await Promise.all(tasks);
                    }
                    return null;
                }

                const conv = data.conversation || (data.conversationId ? { id: data.conversationId } : null);
                const convId = data.conversationId || conv?.id;
                setPendingDraftConversation(null);
                activeConvRef.current = conv;
                setActiveConversation(conv);
                if (data.windowStatus) setWindowStatus(data.windowStatus);
                if (Array.isArray(data.messages) && data.messages.length > 0) {
                    setMessages(normalizeMessages(data.messages, convId));
                }
                if (convId) {
                    await Promise.all([
                        loadConversationMessages(convId),
                        loadLogisticsContext(convId, { trackingNumber })
                    ]);
                }
                return conv;
            }
        } catch (err) {
            console.error('[SupportChatContext] loadConversationByTrackingNumber error:', err);
            if (seq === trackingRequestSeqRef.current) {
                setConversationError(err?.response?.data?.error || err?.message || 'Failed to load shipment conversation');
            }
        }
        return null;
    }, [clearActiveConversation, loadConversationMessages, loadLogisticsContext]);

    /**
     * Load conversation by phone number
     */
    const loadConversationByPhone = useCallback(async (phone, meta = {}) => {
        if (!phone) return null;
        if (meta.trackingNumber) {
            return await loadConversationByTrackingNumber(meta.trackingNumber, meta.role ? { role: meta.role } : undefined);
        }

        // Try finding in current conversations list
        const cleanPhone = String(phone).replace(/\D/g, '');
        const match = conversationsRef.current.find(c => {
            const p = String(c.contact?.phone || '').replace(/\D/g, '');
            return p.endsWith(cleanPhone.slice(-8)) || cleanPhone.endsWith(p.slice(-8));
        });

        if (match) {
            await selectConversation(match);
            return match;
        }

        // Search via API
        try {
            const data = await supportChatService.getConversations({ q: phone });
            if (data?.success && data.conversations?.[0]) {
                const found = data.conversations[0];
                await selectConversation(found);
                return found;
            }
        } catch (err) {
            console.error('[SupportChatContext] loadConversationByPhone error:', err);
            setConversationError(err?.response?.data?.error || err?.message || 'Failed to search conversation by phone');
        }

        return null;
    }, [loadConversationByTrackingNumber, selectConversation]);

    /**
     * Send agent reply message (free text or approved Meta template)
     */
    const sendMessage = useCallback(async ({
        content,
        isTemplate = false,
        templateName = null,
        templateParams = null,
        language = 'en',
        isPrivate = false
    }) => {
        const activeId = activeConvRef.current?.id;
        const draft = !activeId ? pendingDraftConversation : null;
        if (!activeId && !draft) {
            throw new Error('No active conversation selected');
        }

        setSendingMessage(true);
        const clientMessageId = globalThis.crypto?.randomUUID?.() || `client-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const optimisticId = `pending-${clientMessageId}`;
        const optimisticConvId = activeId || `draft-${draft.trackingNumber}`;
        const optimisticMsg = {
            id: optimisticId,
            clientMessageId,
            conversationId: optimisticConvId,
            content: content || `[Template: ${templateName}]`,
            messageType: isPrivate ? 'note' : 'outgoing',
            private: Boolean(isPrivate),
            isTemplate: Boolean(isTemplate || templateName),
            templateName,
            templateParams,
            sender: { id: user?.id, name: user?.name, type: 'user' },
            createdAt: new Date().toISOString(),
            status: 'sending'
        };

        if (activeId) {
            setMessages(prev => normalizeMessages([...prev, optimisticMsg], activeId));
        }

        try {
            let result;
            let targetConvId = activeId;

            if (draft) {
                result = await supportChatService.sendShipmentConversationMessage(draft.trackingNumber, {
                    role: draft.partyRole,
                    content,
                    isTemplate,
                    templateName,
                    templateParams,
                    language,
                    isPrivate,
                    clientMessageId
                });
                const promotedConv = result?.conversation || (result?.conversationId ? { id: result.conversationId } : null);
                if (promotedConv?.id) {
                    targetConvId = promotedConv.id;
                    activeConvRef.current = promotedConv;
                    setActiveConversation(promotedConv);
                    setPendingDraftConversation(null);
                    if (result?.windowStatus) {
                        setWindowStatus(result.windowStatus);
                    }
                    setShipmentParties(prev => {
                        if (!prev || !draft.partyRole || !prev[draft.partyRole]) return prev;
                        return {
                            ...prev,
                            [draft.partyRole]: {
                                ...prev[draft.partyRole],
                                exists: true,
                                conversationId: promotedConv.id
                            }
                        };
                    });
                }
            } else {
                result = await supportChatService.sendMessage(activeId, {
                    content,
                    isTemplate,
                    templateName,
                    templateParams,
                    language,
                    isPrivate,
                    clientMessageId
                });

                // Guard against conversation switch while request was in flight
                if (activeConvRef.current?.id && String(activeConvRef.current.id) !== String(activeId)) {
                    return result;
                }
            }

            // Reconcile optimistic message with server response
            const reconciledMsg = {
                ...optimisticMsg,
                id: result?.message?.id ?? optimisticId,
                conversationId: targetConvId,
                status: result?.message?.status || 'delivered'
            };

            setMessages(prev => {
                const withoutPending = prev.filter(m => m.clientMessageId !== clientMessageId);
                return normalizeMessages([...withoutPending, reconciledMsg], targetConvId);
            });

            // Update conversation card preview
            setConversations(prev => prev.map(c => {
                if (c.id === targetConvId) {
                    return {
                        ...c,
                        lastMessage: reconciledMsg,
                        updatedAt: new Date().toISOString()
                    };
                }
                return c;
            }));

            return result;
        } catch (err) {
            if (activeId) {
                const errorText = err?.response?.data?.error || err?.message || 'Failed to send';
                setMessages(prev => prev.map(m => (
                    m.clientMessageId === clientMessageId
                        ? { ...m, status: 'failed', error: errorText }
                        : m
                )));
            }
            throw err;
        } finally {
            setSendingMessage(false);
        }
    }, [user, pendingDraftConversation]);

    /**
     * Toggle conversation status (open vs resolved)
     */
    const toggleConversationStatus = useCallback(async (conversationId, newStatus) => {
        const id = conversationId || activeConvRef.current?.id;
        if (!id) return;

        try {
            const res = await supportChatService.toggleStatus(id, newStatus);
            if (res?.success) {
                const status = res.status || newStatus;
                setActiveConversation(prev => prev && prev.id === id ? { ...prev, status } : prev);
                setConversations(prev => prev.map(c => c.id === id ? { ...c, status } : c));
                refreshUnreadCount();
            }
        } catch (err) {
            console.error('[SupportChatContext] toggleConversationStatus error:', err);
            throw err;
        }
    }, [refreshUnreadCount]);

    /**
     * Update conversation labels
     */
    const updateConversationLabels = useCallback(async (conversationId, labels) => {
        const id = conversationId || activeConvRef.current?.id;
        if (!id) return;

        try {
            const res = await supportChatService.updateLabels(id, labels);
            if (res?.success) {
                const updatedLabels = res.labels || labels;
                setActiveConversation(prev => prev && prev.id === id ? { ...prev, labels: updatedLabels } : prev);
                setConversations(prev => prev.map(c => c.id === id ? { ...c, labels: updatedLabels } : c));
            }
        } catch (err) {
            console.error('[SupportChatContext] updateConversationLabels error:', err);
            throw err;
        }
    }, []);

    /**
     * 1-Click action: Send customer GPS pin location request
     */
    const sendLocationRequest = useCallback(async (trackingNumber, phone, name, options = {}) => {
        try {
            const res = await supportChatService.requestLocation({
                trackingNumber,
                phone,
                name,
                ...(options && typeof options === 'object' ? options : {})
            });
            if (res?.success) {
                // Refresh active thread to show newly dispatched template message
                if (activeConvRef.current?.id) {
                    await loadConversationMessages(activeConvRef.current.id, { silent: true });
                }
            }
            return res;
        } catch (err) {
            console.error('[SupportChatContext] sendLocationRequest error:', err);
            throw err;
        }
    }, [loadConversationMessages]);

    // Reactive filter synchronization with debounce for search query
    useEffect(() => {
        if (!user || !isSupportStaff) return;

        const searchChanged = prevSearchRef.current !== filters.search;
        prevSearchRef.current = filters.search;

        if (searchChanged && filters.search) {
            const timer = setTimeout(() => {
                loadConversations(filters);
            }, 300);
            return () => clearTimeout(timer);
        }

        loadConversations(filters);
    }, [user, isSupportStaff, filters.status, filters.label, filters.inboxId, filters.unread, filters.search, loadConversations]);

    /**
     * Real-time handling: SSE + Visibility-aware polling
     */
    useEffect(() => {
        if (!user || !isSupportStaff) return;

        // 1. Initial unread count & channel inbox list fetch
        refreshUnreadCount();
        loadInboxes();

        // 2. Setup Server-Sent Events (SSE) listener
        let eventSource = null;
        try {
            eventSource = supportChatService.createEventsSource();

            if (eventSource) {
                eventSource.addEventListener('message', (e) => {
                    try {
                        const event = JSON.parse(e.data);
                        const convId = event.conversationId;
                        const incomingMsg = event.message;

                        // Case A: Incoming message belongs to the currently active conversation
                        if (activeConvRef.current && String(activeConvRef.current.id) === String(convId)) {
                            const messageWithConv = incomingMsg.conversationId
                                ? incomingMsg
                                : { ...incomingMsg, conversationId: convId };
                            setMessages(prev => normalizeMessages([...prev, messageWithConv], convId));

                            // Re-evaluate 24h window
                            if (incomingMsg.messageType === 'incoming') {
                                setWindowStatus({
                                    inside24hWindow: true,
                                    remainingSeconds: 24 * 3600,
                                    expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
                                    lastIncomingTimestamp: new Date(),
                                    reason: 'INSIDE_WINDOW'
                                });
                            }
                        } else {
                            // Case B: Message belongs to another conversation -> increment unread badge
                            setUnreadCount(prev => prev + 1);
                            setConversations(prev => prev.map(c => {
                                if (String(c.id) === String(convId)) {
                                    return {
                                        ...c,
                                        unreadCount: (c.unreadCount || 0) + 1,
                                        lastMessage: incomingMsg,
                                        updatedAt: new Date().toISOString()
                                    };
                                }
                                return c;
                            }));
                        }
                    } catch (parseErr) {
                        console.error('[SupportChatContext] SSE message parse error:', parseErr);
                    }
                });

                eventSource.addEventListener('unread_update', (e) => {
                    try {
                        const event = JSON.parse(e.data);
                        if (typeof event?.unreadCount === 'number') {
                            setUnreadCount(event.unreadCount);
                        } else {
                            refreshUnreadCount();
                        }
                    } catch (_) {
                        refreshUnreadCount();
                    }
                });

                eventSource.onerror = (err) => {
                    // Fall back cleanly to polling without crashing
                    console.debug('[SupportChatContext] SSE connection fallback to smart polling');
                };
            }
        } catch (sseErr) {
            console.debug('[SupportChatContext] SSE unavailable:', sseErr);
        }

        // 3. Tab visibility smart polling fallback (only when SSE is not OPEN)
        const isEventSourceOpen = () => {
            if (!eventSource) return false;
            const openState = typeof EventSource !== 'undefined' ? EventSource.OPEN : 1;
            return eventSource.readyState === openState;
        };

        const unreadInterval = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !isEventSourceOpen()) {
                refreshUnreadCount();
            }
        }, 15000); // Poll unread every 15s when SSE is not OPEN

        const activeMsgInterval = setInterval(() => {
            if (
                typeof document !== 'undefined' &&
                document.visibilityState === 'visible' &&
                activeConvRef.current?.id &&
                !isEventSourceOpen() &&
                (typeof window === 'undefined' || window.location.pathname === '/' || window.location.pathname.startsWith('/support'))
            ) {
                // Poll active conversation messages silently every 4s when SSE is not OPEN
                loadConversationMessages(activeConvRef.current.id, { silent: true });
            }
        }, 4000);

        // 4. Handle tab refocus (immediately sync)
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                refreshUnreadCount();
                if (activeConvRef.current?.id) {
                    loadConversationMessages(activeConvRef.current.id, { silent: true });
                }
            }
        };

        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', handleVisibilityChange);
        }

        return () => {
            if (eventSource) {
                eventSource.close();
            }
            clearInterval(unreadInterval);
            clearInterval(activeMsgInterval);
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', handleVisibilityChange);
            }
        };
    }, [user, isSupportStaff, refreshUnreadCount, loadInboxes, loadConversationMessages]);

    // Live countdown timer for 24h window (only when a conversation is active)
    const hasActiveConversation = Boolean(activeConversation?.id);
    const hasRemainingWindowSeconds = hasActiveConversation && windowStatus.inside24hWindow && windowStatus.remainingSeconds > 0;
    useEffect(() => {
        if (!hasRemainingWindowSeconds) return;

        const timer = setInterval(() => {
            setWindowStatus(prev => {
                if (!prev.inside24hWindow || prev.remainingSeconds <= 1) {
                    return {
                        ...prev,
                        inside24hWindow: false,
                        remainingSeconds: 0,
                        reason: 'OUTSIDE_24H_WINDOW'
                    };
                }
                return {
                    ...prev,
                    remainingSeconds: prev.remainingSeconds - 1
                };
            });
        }, 1000);

        return () => clearInterval(timer);
    }, [hasRemainingWindowSeconds]);

    const unreadValue = useMemo(() => ({
        unreadCount,
        refreshUnreadCount
    }), [unreadCount, refreshUnreadCount]);

    const value = useMemo(() => ({
        inboxes,
        loadingInboxes,
        loadInboxes,
        conversations,
        activeConversation,
        messages,
        unreadCount,
        windowStatus,
        logisticsContext,
        activePartyRole,
        shipmentParties,
        pendingDraftConversation,
        conversationError,
        messagesError,
        filters,
        setFilters,
        loadingConversations,
        loadingMessages,
        loadingContext,
        sendingMessage,
        loadConversations,
        clearActiveConversation,
        selectConversation,
        loadShipmentConversations,
        loadConversationByPhone,
        loadConversationByTrackingNumber,
        sendMessage,
        toggleConversationStatus,
        updateConversationLabels,
        sendLocationRequest,
        refreshUnreadCount
    }), [
        inboxes,
        loadingInboxes,
        loadInboxes,
        conversations,
        activeConversation,
        messages,
        unreadCount,
        windowStatus,
        logisticsContext,
        activePartyRole,
        shipmentParties,
        pendingDraftConversation,
        conversationError,
        messagesError,
        filters,
        loadingConversations,
        loadingMessages,
        loadingContext,
        sendingMessage,
        loadConversations,
        clearActiveConversation,
        selectConversation,
        loadShipmentConversations,
        loadConversationByPhone,
        loadConversationByTrackingNumber,
        sendMessage,
        toggleConversationStatus,
        updateConversationLabels,
        sendLocationRequest,
        refreshUnreadCount
    ]);

    return (
        <SupportUnreadContext.Provider value={unreadValue}>
            <SupportChatContext.Provider value={value}>
                {children}
            </SupportChatContext.Provider>
        </SupportUnreadContext.Provider>
    );
};

SupportChatProvider.propTypes = {
    children: PropTypes.node.isRequired
};

export default SupportChatContext;
