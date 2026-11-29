const serializeError = (error) => {
    if (!error) return undefined;
    return {
        name: error.name,
        message: error.message,
        stack: error.stack
    };
};

export const createRequestId = () => {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

export const logClient = (level, event, fields = {}) => {
    const output = JSON.stringify({
        timestamp: new Date().toISOString(),
        level,
        service: 'chat-web',
        event,
        ...fields,
        ...(fields.error instanceof Error ? { error: serializeError(fields.error) } : {})
    });
    if (level === 'error') console.error(output);
    else if (level === 'warn') console.warn(output);
    else console.info(output);
};

export const apiFetch = async (input, init = {}) => {
    const headers = new Headers(init.headers);
    const requestId = headers.get('X-Request-Id') || createRequestId();
    headers.set('X-Request-Id', requestId);
    const url = new URL(input, globalThis.location?.origin || 'http://localhost');
    const method = (init.method || 'GET').toUpperCase();
    const fields = { requestId, method, path: url.pathname };

    try {
        const response = await fetch(input, { ...init, headers });
        if (!response.ok) {
            logClient(response.status >= 500 ? 'error' : 'warn', 'api.response.failed', {
                ...fields,
                statusCode: response.status,
                serverRequestId: response.headers.get('X-Request-Id')
            });
        }
        return response;
    } catch (error) {
        logClient('error', 'api.request.failed', { ...fields, error: serializeError(error) });
        throw error;
    }
};

export const installGlobalErrorLogging = () => {
    const onError = (event) => {
        logClient('error', 'browser.unhandled_error', {
            message: event.message,
            filename: event.filename,
            line: event.lineno,
            column: event.colno,
            error: serializeError(event.error)
        });
    };
    const onUnhandledRejection = (event) => {
        logClient('error', 'browser.unhandled_rejection', {
            error: serializeError(event.reason instanceof Error
                ? event.reason
                : new Error(String(event.reason)))
        });
    };

    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => {
        window.removeEventListener('error', onError);
        window.removeEventListener('unhandledrejection', onUnhandledRejection);
    };
};
