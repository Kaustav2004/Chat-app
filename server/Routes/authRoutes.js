import express from 'express';
import { login, logout, resetPassword, resetPasswordDB, sendOtp, signUp } from '../Controllers/Auth.js';
import requireAuth from '../Middleware/requireAuth.js';
import {
    loginRateLimit,
    resetPasswordEmailRateLimit,
    resetPasswordIpRateLimit,
    signupOtpEmailRateLimit,
    signupOtpIpRateLimit,
    signupVerificationEmailRateLimit,
    signupVerificationIpRateLimit
} from '../Middleware/authRateLimits.js';

const router = express.Router();

router.post("/signUp", signupVerificationIpRateLimit, signupVerificationEmailRateLimit, signUp);
router.post("/logIn", loginRateLimit, login);
router.post("/logout", requireAuth, logout);
router.post("/otp", signupOtpIpRateLimit, signupOtpEmailRateLimit, sendOtp);
router.post("/resetPassword", resetPasswordIpRateLimit, resetPasswordEmailRateLimit, resetPassword);
router.post("/resetPasswordDB", resetPasswordDB);

export default router;