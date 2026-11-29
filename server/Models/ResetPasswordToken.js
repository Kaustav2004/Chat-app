import mongoose from "mongoose";
import sendResetPasswordLink from "../Util/sendResetPasswordLink.js";

const resetPasswordTokenSchema = new mongoose.Schema({
    emailId:{
        type:String,
        required:true
    },
    token:{
        type:String,
        required:true
    },
    createdAt: {
        type: Date,
        default: Date.now,
        expires: '10m'  // Link will expire in 10 minutes
    }
})

resetPasswordTokenSchema.pre('save', async function () {
    await sendResetPasswordLink(this.emailId, "Reset Password Mail", this.token);
});

const ResetPasswordToken=mongoose.model("ResetPasswordToken",resetPasswordTokenSchema);
export default ResetPasswordToken;