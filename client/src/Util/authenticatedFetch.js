import { apiFetch } from './logger.js';

export const AUTH_SESSION_EXPIRED_EVENT = 'auth:expired';

export const notifySessionExpired = () => {
    window.dispatchEvent(new Event(AUTH_SESSION_EXPIRED_EVENT));
};

const authenticatedFetch = async (input, init = {}) => {
    const token = localStorage.getItem('token');
    const headers = new Headers(init.headers);

    if (token) {
        headers.set('Authorization', `Bearer ${token}`);
    }

    const response = await apiFetch(input, { ...init, headers });

    if (token && response.status === 401) {
        notifySessionExpired();
    }

    return response;
};

export default authenticatedFetch;
