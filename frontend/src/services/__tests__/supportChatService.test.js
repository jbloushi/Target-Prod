import { afterEach, describe, expect, it, vi } from 'vitest';

const mockApi = vi.hoisted(() => ({
    get: vi.fn(),
    post: vi.fn()
}));

vi.mock('../api', () => ({
    default: mockApi,
    API_URL: 'https://api.example.test/api'
}));

import supportChatService from '../supportChatService';

describe('supportChatService SSE authentication & resilience', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('authenticates the event stream with an HttpOnly cookie instead of a URL token', async () => {
        const body = new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('event: message\ndata: {"conversationId":18}\n\n'));
            }
        });
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, body });
        vi.stubGlobal('fetch', fetchMock);

        localStorage.setItem('token', 'sensitive-test-token');
        const source = supportChatService.createEventsSource();
        const receivedEvent = new Promise((resolve) => source.addEventListener('message', resolve));
        const event = await receivedEvent;

        expect(event.data).toBe('{"conversationId":18}');
        expect(fetchMock).toHaveBeenCalledWith(
            'https://api.example.test/api/support/events',
            expect.objectContaining({
                headers: { Accept: 'text/event-stream' },
                credentials: 'include'
            })
        );
        expect(fetchMock.mock.calls[0][0]).not.toContain('sensitive-test-token');
        expect(JSON.stringify(fetchMock.mock.calls[0][1])).not.toContain('sensitive-test-token');
        localStorage.removeItem('token');

        source.close();
    });

    it('backs off exponentially on SSE errors and transitions to polling after 5 consecutive failures', async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, 'random').mockReturnValue(0.4); // zero jitter offset

        const fetchMock = vi.fn().mockRejectedValue(new Error('ERR_QUIC_PROTOCOL_ERROR'));
        vi.stubGlobal('fetch', fetchMock);

        const stateChanges = [];
        const source = supportChatService.createEventsSource();
        source.onStateChange = (state) => stateChanges.push(state);

        // Failure 1 -> reconnecting, waits 1s
        await vi.advanceTimersByTimeAsync(0);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(source.getState()).toBe('reconnecting');

        // Failure 2 (after 1s) -> waits 2s
        await vi.advanceTimersByTimeAsync(1100);
        expect(fetchMock).toHaveBeenCalledTimes(2);

        // Failure 3 (after 2s) -> waits 4s
        await vi.advanceTimersByTimeAsync(2100);
        expect(fetchMock).toHaveBeenCalledTimes(3);

        // Failure 4 (after 4s) -> waits 8s
        await vi.advanceTimersByTimeAsync(4100);
        expect(fetchMock).toHaveBeenCalledTimes(4);

        // Failure 5 (after 8s) -> transitions to polling (60s pause)
        await vi.advanceTimersByTimeAsync(8100);
        expect(fetchMock).toHaveBeenCalledTimes(5);
        expect(source.getState()).toBe('polling');
        expect(stateChanges).toContain('polling');

        // Remains paused in polling for 30s without hammering /api/support/events
        await vi.advanceTimersByTimeAsync(30000);
        expect(fetchMock).toHaveBeenCalledTimes(5);

        source.close();
    });

    it('fetches live Meta templates with optional refresh query parameter', async () => {
        mockApi.get.mockResolvedValue({ data: { success: true, source: 'chatwoot', templates: [] } });

        await supportChatService.getTemplates();
        expect(mockApi.get).toHaveBeenCalledWith('/support/templates', { params: undefined });

        await supportChatService.getTemplates({ refresh: true });
        expect(mockApi.get).toHaveBeenCalledWith('/support/templates', { params: { refresh: 'true' } });
    });
});
