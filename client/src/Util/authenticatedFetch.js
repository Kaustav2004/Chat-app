import { apiFetch } from './logger.js';

const authenticatedFetch = (input, init = {}) => {
    const token = localStorage.getItem('token');
    const headers = new Headers(init.headers);

    if (token) {
        headers.set('Authorization', `Bearer ${token}`);
    }

    return apiFetch(input, { ...init, headers });
};

export default authenticatedFetch;
