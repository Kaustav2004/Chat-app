import { apiFetch } from './logger.js';

const authenticatedFetch = async (input, init = {}) => {
    const token = localStorage.getItem('token');
    const headers = new Headers(init.headers);

    if (token) {
        headers.set('Authorization', `Bearer ${token}`);
    }

    const response = await apiFetch(input, { ...init, headers });
    const requestUrl = new URL(input, globalThis.location?.origin || 'http://localhost');

    if (token && response.status === 401 && !requestUrl.pathname.endsWith('/logout')) {
        window.dispatchEvent(new Event('auth:expired'));
    }

    return response;
};

export default authenticatedFetch;
