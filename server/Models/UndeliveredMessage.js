import mongoose from "mongoose";

const undeliveredMessageSchema = new mongoose.Schema({
    senderId:{
        type:String,
        required:true
    },
    fullName:{
        type:String,
        required:true
    },
    receiverIds:[{
        type:String,
        required:true
    }],
    sentIds:[{
        type:String
    }],
    messageStoreId:{
        type:String,
        required:true
    },
    message:{
        type:String,
        required:true
    },
    messageId:{
        type:Number,
        required:true
    },
    clientMessageId:{
        type:String
    },
    time:{
        type:String,
        required:true
    },
    type:{
        type:String,
        required:true
    },
    isSeen:{
        type:Boolean,
        required:true
    },
    editedAt: Date
})

undeliveredMessageSchema.index(
    { senderId: 1, messageStoreId: 1, clientMessageId: 1 },
    {
        unique: true,
        partialFilterExpression: { clientMessageId: { $type: 'string' } },
        name: 'unique_direct_delivery_per_conversation_message'
    }
);

const UndeliverdMessage=mongoose.model("UndeliverdMessage",undeliveredMessageSchema);
export default UndeliverdMessage;