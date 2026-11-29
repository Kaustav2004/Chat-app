import mongoose from "mongoose";
import sendEmail from "../Util/sendEmail.js";

const otpSchema = new mongoose.Schema({
    email: {
        type: String,
        required: true
    },
    otp: {
        type: String,
        required: true
    },
    createdAt: {
        type: Date,
        default: Date.now,
        expires: '2m'  // OTP will expire in 2 minutes
    }
});

otpSchema.pre('save', async function () {
    await sendEmail(this.email, "Verification Mail", this.otp);
});

const Otp = mongoose.model("Otp", otpSchema);
export default Otp;
