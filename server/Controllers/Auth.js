import Otp from '../Models/Otp.js';
import User from '../Models/User.js';
import otpGenerator from 'otp-generator';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken'; 
import ResetPasswordToken from '../Models/ResetPasswordToken.js';
import { disconnectUserSockets } from '../Realtime.js';
import { isValidEmail, isValidPassword } from '../Util/validation.js';
import { logError } from '../Util/logger.js';

// sendotp
export const sendOtp = async (req, res) => {
    try {
        const { email } = req.body || {};
        if (!isValidEmail(email)) {
            return res.status(400).json({
                success: false,
                message: 'A valid email address is required'
            });
        }

        // Check if user already exists
        const userFind = await User.findOne({ emailId: email });
        if (userFind) {
            return res.status(401).json({
                success: false,
                message: "User already exists"
            });
        }

        const latestOtp = await Otp.findOne({ email }).sort({ createdAt: -1 }).select('createdAt');
        if (latestOtp) {
            const retryAfterSeconds = Math.ceil(
                60 - (Date.now() - latestOtp.createdAt.getTime()) / 1000
            );
            if (retryAfterSeconds > 0) {
                return res.status(429).json({
                    success: false,
                    message: 'Please wait before requesting another verification code',
                    retryAfterSeconds
                });
            }
        }

        // Generate OTP
        let otp = otpGenerator.generate(4, {
            lowerCaseAlphabets: false,
            specialChars: false,
            upperCaseAlphabets: false
        });

        // Check if OTP is unique
        let result = await Otp.findOne({ otp });
        while (result) {
            otp = otpGenerator.generate(4, {
                lowerCaseAlphabets: false,
                specialChars: false,
                upperCaseAlphabets: false
            });
            result = await Otp.findOne({ otp });
        }

        // Create OTP entry in DB
        await Otp.create({ email, otp });

        return res.status(200).json({
            success: true,
            message: "OTP sent successfully",
            retryAfterSeconds: 60
        });
    } catch (err) {
        logError('auth.otp_request_failed', err, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: "Unable to send verification email"
        });
    }
}

// signUp
export const signUp = async (req, res) => {
    try {
        const { name, userName, emailId, password, cnfPassword, otp } = req.body || {};

        // Validate data
        if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 ||
            typeof userName !== 'string' || !userName.trim() || userName.trim().length > 32 ||
            !isValidEmail(emailId) || !isValidPassword(password) ||
            typeof cnfPassword !== 'string' || !isValidPassword(cnfPassword) ||
            typeof otp !== 'string' || !/^\d{4}$/.test(otp)) {
            return res.status(400).json({
                success: false,
                message: "Please provide valid signup details and a password that meets the requirements"
            });
        }

        // Check if password and confirm password match
        if (password !== cnfPassword) {
            return res.status(400).json({
                success: false,
                message: "Passwords do not match"
            });
        }

        // Check if user already exists
        const findUser = await User.findOne({ emailId });
        if (findUser) {
            return res.status(400).json({
                success: false,
                message: "User already exists"
            });
        }

        // Validate OTP
        const otpFind = await Otp.findOne({ email: emailId }).sort({ createdAt: -1 });
        if (!otpFind || otpFind.otp !== otp ||
            Date.now() - otpFind.createdAt.getTime() > 2 * 60 * 1000) {
            return res.status(400).json({
                success: false,
                message: "OTP does not match"
            });
        }

        // Hash password
        const hashPassword = await bcrypt.hash(password, 10);

        // Create new user
        await User.create({
            fullName: name.trim(),
            userName: userName.trim(),
            emailId,
            password: hashPassword,
            profilePhoto: `https://api.dicebear.com/9.x/initials/svg?seed=${encodeURIComponent(name.trim())}`
        });
        await Otp.deleteOne({ _id: otpFind._id });

        return res.status(200).json({
            success: true,
            message: "User created successfully"
        });
    } catch (err) {
        logError('auth.signup_failed', err, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: 'Unable to create account'
        });
    }
}

// login
export const login = async (req, res) => {
    try {
        const { emailId, password } = req.body || {};

        // Validate inputs
        if (!isValidEmail(emailId) || typeof password !== 'string' ||
            !password || Buffer.byteLength(password, 'utf8') > 72) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid email address and password"
            });
        }

        // Check if user exists
        const user = await User.findOne({ emailId });
        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User not found"
            });
        }

        // Compare password
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({
                success: false,
                message: "Incorrect password"
            });
        }

        // check user is currently logged in or not
        if (user.socketId && user.socketId !== 'None' && user.socketIdExpiry > Date.now()) {
            return res.status(401).json({
                success: false,
                message: "Already logged in another device"
            });
        }

        // Create JWT token
        const token = jwt.sign({
            id: user._id,
            email: user.emailId,
            tokenVersion: user.tokenVersion ?? 0
        }, process.env.JWT_SECRET, {
            expiresIn: '12h'
        });

        // Send token as cookie
        res.cookie('token', token, {
            expires: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000), // 3 days
            httpOnly: true
        });

        return res.status(200).json({
            success: true,
            message: "Logged in successfully",
            token
        });
    } catch (err) {
        logError('auth.login_failed', err, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: 'Unable to log in'
        });
    }
}

export const logout = async (req, res) => {
    try {
        const user = await User.findByIdAndUpdate(
            req.auth.userId,
            {
                $set: {
                    socketId: 'None',
                    socketIdExpiry: new Date(0),
                    currStatus: 'offline'
                },
                $inc: { tokenVersion: 1 }
            },
            { new: true }
        );
        if (!user) {
            return res.status(401).json({
                success: false,
                message: 'Your account is no longer available'
            });
        }

        disconnectUserSockets(req.auth.emailId);
        res.clearCookie('token', { path: '/' });
        return res.status(200).json({ success: true, message: 'Logged out successfully' });
    } catch (error) {
        logError('auth.logout_failed', error, { requestId: req.requestId });
        return res.status(500).json({ success: false, message: 'Unable to log out' });
    }
};

// reset Password Link send part
export const resetPassword = async (req, res) => {
    const { emailId } = req.body || {};
    if (!isValidEmail(emailId)) {
        return res.status(400).json({
            success: false,
            message: 'A valid email address is required'
        });
    }

    try {
        const userFind = await User.findOne({ emailId });
        if (!userFind) {
            return res.status(401).json({
                success: false,
                message: "User not exists"
            });
        }

        const token = jwt.sign({ email: emailId }, process.env.JWT_SECRET, {
            expiresIn: '10m'
        });
        await ResetPasswordToken.create({ emailId, token });

        return res.status(200).json({
            success: true,
            message: "Reset Link send to your emailId"
        });
    } catch (error) {
        logError('auth.password_reset_request_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: "Unable to send password reset email"
        });
    }
}

// reset password in DB
export const resetPasswordDB = async (req,res) => {
    const { token, password } = req.body || {};
    if (typeof token !== 'string' || token.length > 2048 || !isValidPassword(password)) {
        return res.status(400).json({
            success: false,
            message: 'A valid reset token and password are required'
        });
    }

    try {
        const decodedToken = jwt.verify(token, process.env.JWT_SECRET);
        if (!decodedToken || typeof decodedToken !== 'object' ||
            typeof decodedToken.email !== 'string' || !isValidEmail(decodedToken.email)) {
            return res.status(404).json({
                success: false,
                message: 'Invalid or expired reset token'
            });
        }

        const tokenVerify = await ResetPasswordToken.findOneAndDelete({
            token,
            emailId: decodedToken.email
        });
        if (!tokenVerify) {
            return res.status(404).json({
                success: false,
                message: "Token Expired.."
            });
        }

        // password hash
        const hashPassword = await bcrypt.hash(password, 10);

        // upload to db
        const newUser = await User.findOneAndUpdate(
            { emailId: decodedToken.email },
            {
                $set: {
                    password: hashPassword,
                    socketId: 'None',
                    socketIdExpiry: new Date(0),
                    currStatus: 'offline'
                },
                $inc: { tokenVersion: 1 }
            },
            { new: true }
        );
        if (!newUser) {
            return res.status(404).json({
                success: false,
                message: 'Account no longer exists'
            });
        }
        await ResetPasswordToken.deleteMany({ emailId: decodedToken.email });
        disconnectUserSockets(decodedToken.email);
        res.clearCookie('token', { path: '/' });

        
        return res.status(200).json({
            success:true,
            message:"Password Updated Successfully"
        })
    } catch (error) {
        if (['JsonWebTokenError', 'TokenExpiredError'].includes(error.name)) {
            return res.status(401).json({
                success: false,
                message: 'Invalid or expired reset token'
            });
        }
        logError('auth.password_reset_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success:false,
            message:'Unable to reset password'
        })
    }
    
}