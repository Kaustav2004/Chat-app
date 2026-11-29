import { rateLimit } from 'express-rate-limit';

const tenMinutes = 10 * 60 * 1000;
const fifteenMinutes = 15 * 60 * 1000;

const emailKey = (field) => (req) => {
    const email = req.body?.[field];
    return typeof email === 'string' ? email.trim().toLowerCase() : 'invalid-email';
};

const createEmailLimit = (field, limit, windowMs, message) => rateLimit({
    windowMs,
    limit,
    keyGenerator: emailKey(field),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { success: false, message }
});

export const loginRateLimit = rateLimit({
    windowMs: fifteenMinutes,
    limit: 5,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { success: false, message: 'Too many login attempts. Please try again later.' }
});

export const signupOtpIpRateLimit = rateLimit({
    windowMs: tenMinutes,
    limit: 3,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { success: false, message: 'Too many verification code requests. Please try again later.' }
});

export const signupOtpEmailRateLimit = createEmailLimit(
    'email',
    3,
    tenMinutes,
    'Too many verification code requests for this email. Please try again later.'
);

export const signupVerificationIpRateLimit = rateLimit({
    windowMs: fifteenMinutes,
    limit: 5,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { success: false, message: 'Too many verification attempts. Please try again later.' }
});

export const signupVerificationEmailRateLimit = createEmailLimit(
    'emailId',
    5,
    fifteenMinutes,
    'Too many verification attempts for this email. Please try again later.'
);

export const resetPasswordIpRateLimit = rateLimit({
    windowMs: tenMinutes,
    limit: 3,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { success: false, message: 'Too many password reset requests. Please try again later.' }
});

export const resetPasswordEmailRateLimit = createEmailLimit(
    'emailId',
    3,
    tenMinutes,
    'Too many password reset requests for this email. Please try again later.'
);
