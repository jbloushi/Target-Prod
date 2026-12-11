import { describe, expect, it, vi } from 'vitest';
import api, { financeService, redactFailedRequest, whatsappService } from '../api';

describe('API error logging redaction', () => {
    it('uses cookie credentials without adding a JavaScript-readable bearer token', () => {
        expect(api.defaults.withCredentials).toBe(true);
        expect(api.defaults.headers.common.Authorization).toBeUndefined();
    });

    it('removes credentials, bodies, and query parameters from errors before they are logged', () => {
        const error = {
            message: 'Request failed: Authorization: Bearer private-token?access_token=private-query-token',
            config: {
                url: '/users/search?phone=private-number',
                headers: { Authorization: 'Bearer private-token' },
                data: JSON.stringify({ password: 'private-password' }),
                params: { access_token: 'private-query-token' }
            },
            response: {
                status: 500,
                config: {
                    url: '/users/search?phone=private-number',
                    headers: { Authorization: 'Bearer private-token' }
                },
                request: { privateToken: 'private-token' },
                data: { error: 'Request failed', access_token: 'private-query-token', details: 'Checkout?session_id=private-session' }
            },
            request: { privateToken: 'private-token' }
        };

        redactFailedRequest(error);

        const loggedError = JSON.stringify(error);
        expect(loggedError).not.toContain('private-token');
        expect(loggedError).not.toContain('private-password');
        expect(loggedError).not.toContain('private-number');
        expect(loggedError).not.toContain('private-query-token');
        expect(loggedError).not.toContain('private-session');
        expect(error.config.headers).toEqual({});
        expect(error.config.data).toBeUndefined();
        expect(error.config.params).toBeUndefined();
        expect(error.response.request).toBeUndefined();
    });

    it('forwards quiet-hours exception payload in financeService.sendInvoiceWhatsApp and whatsappService.resendShipmentUpdate', async () => {
        const postSpy = vi.spyOn(api, 'post').mockResolvedValue({ data: { success: true } });

        const quietPayload = {
            operatorReason: 'Urgent billing notice',
            quietHoursExceptionRequested: true,
            confirmed: true
        };

        await financeService.sendInvoiceWhatsApp('inv-42', quietPayload);
        expect(postSpy).toHaveBeenCalledWith('finance/invoices/inv-42/send-whatsapp', quietPayload);

        await whatsappService.resendShipmentUpdate('TRK-42', quietPayload);
        expect(postSpy).toHaveBeenCalledWith('shipments/TRK-42/whatsapp/send', {
            eventType: 'shipment_created',
            templateName: 'shipment_confirmation_2',
            force: true,
            isResend: true,
            ...quietPayload
        });

        postSpy.mockRestore();
    });
});
