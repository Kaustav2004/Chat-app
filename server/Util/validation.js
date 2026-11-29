export const isValidEmail = (value) => (
    typeof value === 'string' &&
    value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
);

export const isValidPassword = (value) => (
    typeof value === 'string' &&
    Buffer.byteLength(value, 'utf8') <= 72 &&
    value.length >= 8 &&
    /[A-Z]/.test(value) &&
    /[0-9]/.test(value) &&
    /[!@#$%^&*(),.?":{}|<>]/.test(value)
);
