import User from '../Models/User.js';
import Group from '../Models/Group.js'
import { uploadCloudinary } from '../Util/uploadCloudinary.js';
import multer from 'multer';
import { deleteCloudinary } from '../Util/deleteCloudinary.js';
import path from 'path';
import fs from 'fs';
import mongoose from "mongoose";
import UndeliverdMessage from '../Models/UndeliveredMessage.js';
import bcrypt from 'bcryptjs';
import ResetPasswordToken from '../Models/ResetPasswordToken.js';
import { randomUUID } from 'node:crypto';
import { fileTypeFromFile } from 'file-type';
import { disconnectUserSockets, emitToRoom, removeUserFromRoom } from '../Realtime.js';
import { isValidPassword } from '../Util/validation.js';
import { persistDirectMessage, persistGroupMessage } from '../Services/messageStore.js';
import Message from '../Models/Message.js';
import { logError } from '../Util/logger.js';

const uploadDir = path.join(process.cwd(), 'uploads');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
        cb(null, uploadDir);
    },
    filename: (_req, file, cb) => {
        const extension = path.extname(file.originalname).toLowerCase();
        const safeExtension = /^\.[a-z0-9]{1,10}$/.test(extension) ? extension : '';
        cb(null, `${randomUUID()}${safeExtension}`);
    }
});

const upload = multer({
    storage,
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1,
        fields: 4,
        fieldSize: 16 * 1024,
        parts: 5
    }
});

// Function to delete an image file
const deleteImage = async (filename) => {
    try {
        await fs.promises.unlink(path.join(uploadDir, filename));
    } catch (error) {
        if (error.code !== 'ENOENT') {
            logError('upload.temporary_file_cleanup_failed', error);
        }
    }
};

export const checkUser = async (req, res) => {
    try {
        const {emailId} = req.body;
        const response = await User.findOne({emailId:emailId})
            .populate({ path: 'groups', select: 'groupName members admins groupProfilePic' });
        if(response){
            response.password=undefined;
            const userData = response.toObject();
            delete userData.password;
            delete userData.socketId;
            delete userData.socketIdExpiry;
            delete userData.tokenVersion;
            const responseData = emailId === req.auth.emailId
                ? userData
                : {
                    _id: userData._id,
                    fullName: userData.fullName,
                    userName: userData.userName,
                    profilePhoto: userData.profilePhoto,
                    emailId: userData.emailId,
                    currStatus: userData.currStatus
                };
            if (emailId === req.auth.emailId && responseData.chats) {
                for (const chat of Object.values(responseData.chats)) {
                    if (chat && typeof chat === 'object') chat.messages = [];
                }
            }
            return res.status(200).json({
                success:true,
                response:responseData,
                message:"User Found"
            })
        }
        else{
            return res.status(404).json({
                success:false,
                message:"User not exists"
            })
        }
    } catch (error) {
        logError('user.lookup_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: error.message
        });
    }
}

export const checkGroupName = async (req,res) => {
    try{
        const {groupName} = req.body;
        const response = await Group.findOne({groupName:groupName});

        if(response){
            return res.json({
                success:false,
                message:"Group name already registered"
            })
        }
        else{
            return res.status(200).json({
                success:true,
                message:""
            })
        }
    }
    catch(err){
        logError('group.name_check_failed', err, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: err.message
        });
    }
}

export const createGroup = async (req,res) => {
    try{
        const {groupName,members,groupProfilePic} = req.body;
        if (typeof groupName !== 'string' || !groupName.trim() || !Array.isArray(members)) {
            return res.status(400).json({ success: false, message: 'A group name and member list are required' });
        }
        const groupMembers = [...new Set([...members, req.auth.emailId])];
        const groupAdmins = [req.auth.emailId];
        const existingMembers = await User.countDocuments({ emailId: { $in: groupMembers } });
        if (existingMembers !== groupMembers.length) {
            return res.status(400).json({ success: false, message: 'One or more group members do not exist' });
        }
        
        const group = await Group.create({
            groupName,
            members: groupMembers,
            groupProfilePic,
            admins: groupAdmins
        });
        
        // Update each member to include this new group ID in their list of groups
        await Promise.all(
            groupMembers.map(async (emailId) => {
                await User.findOneAndUpdate(
                    {emailId:emailId},
                    { $push: { groups: group._id } },
                    { new: true }
                )
            })
        );

        return res.status(200).json({
            success:true,
            message:"Group Created Successfully",
            group:group
        })
    }
    catch(err){
        logError('group.create_failed', err, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: err.message
        });
    }
}

export const makeAdmin = async (req,res) => {
    const {groupId, userId} = req.body;

    try {
        const group = await Group.findById(groupId);
        if (!group) {
            return res.status(404).json({ success: false, message: 'Group not found' });
        }
        if (!group.admins.includes(req.auth.emailId)) {
            return res.status(403).json({ success: false, message: 'Only group admins can manage admins' });
        }
        if (!group.members.includes(userId)) {
            return res.status(400).json({ success: false, message: 'User is not a group member' });
        }

        await Group.findByIdAndUpdate(groupId,
            { $addToSet: { admins: userId } },
            {new:true}
        )
        return res.status(200).json({
            success:true
        })
    } catch (error) {
        return res.status(500).json({
            success:false,
            message:error
        })
    }
   
}

export const removeAdmin = async (req,res) => {
    const {groupId, userId} = req.body;

    try {
        const group = await Group.findById(groupId);
        if (!group) {
            return res.status(404).json({ success: false, message: 'Group not found' });
        }
        if (!group.admins.includes(req.auth.emailId)) {
            return res.status(403).json({ success: false, message: 'Only group admins can manage admins' });
        }
        if(group.admins.length==1){
            return res.json({
                success:false,
                message:"Minimum one admin required"
            })
        }
        await Group.findByIdAndUpdate(groupId,
            { $pull: { admins: userId } },
            {new:true}
        )
        return res.status(200).json({
            success:true
        })
    } catch (error) {
        return res.status(500).json({
            success:false,
            message:error
        })
    }
   
}

export const imageUpload = async (req, res) => {
    const file = req.file;
    if (!file) {
        return res.status(400).json({ success: false, message: 'Image file is required' });
    }

    try {
        const detectedType = await fileTypeFromFile(file.path);
        if (!detectedType?.mime.startsWith('image/') || detectedType.mime === 'image/svg+xml') {
            return res.status(400).json({
                success: false,
                message: 'Only valid raster image files are allowed'
            });
        }

        const { type, emailId: groupId } = req.body || {};
        if (type !== 'Group' && type !== 'Personal') {
            return res.status(400).json({ success: false, message: 'Invalid image target' });
        }

        let previousURL;
        if (type === 'Group') {
            if (typeof groupId !== 'string' || !mongoose.isValidObjectId(groupId)) {
                return res.status(400).json({ success: false, message: 'A valid group ID is required' });
            }
            const group = await Group.findById(groupId);
            if (!group) {
                return res.status(404).json({ success: false, message: 'Group not found' });
            }
            if (!group.admins.includes(req.auth.emailId)) {
                return res.status(403).json({ success: false, message: 'Only group admins can update the group photo' });
            }
            previousURL = group.groupProfilePic;
        } else {
            const user = await User.findById(req.auth.userId).select('profilePhoto');
            if (!user) {
                return res.status(401).json({ success: false, message: 'Your account is no longer available' });
            }
            previousURL = user.profilePhoto;
        }

        const uploadResult = await uploadCloudinary(file.path, { resource_type: 'image' });
        const imageUrl = uploadResult.secure_url;

        if (type === 'Group') {
            await Group.findByIdAndUpdate(groupId, { groupProfilePic: imageUrl });
        } else {
            await User.findByIdAndUpdate(req.auth.userId, { profilePhoto: imageUrl });
        }

        if (previousURL?.includes('res.cloudinary.com')) {
            await deleteCloudinary(previousURL);
        }

        return res.status(200).json({
            success: true,
            message: 'Image Updated',
            response: imageUrl
        });
    } catch (error) {
        logError('profile.image_upload_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: 'Unable to upload image'
        });
    } finally {
        await deleteImage(file.filename);
    }
};

const singleFileUpload = upload.single('file');
export const uploadMiddleware = (req, res, next) => {
    singleFileUpload(req, res, (error) => {
        if (error instanceof multer.MulterError) {
            const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
            return res.status(status).json({
                success: false,
                message: error.code === 'LIMIT_FILE_SIZE'
                    ? 'Files must be 5 MiB or smaller'
                    : 'Invalid upload'
            });
        }
        return error ? next(error) : next();
    });
};

export const uploadFile = async (req, res) => {
    const file = req.file;
    if (!file) {
        return res.status(400).json({ success: false, message: 'File is required' });
    }

    try {
        const data = await uploadCloudinary(file.path);
        return res.status(200).json({
            success: true,
            message: 'File uploaded Successfully',
            url: data.secure_url
        });
    } catch (error) {
        logError('chat.file_upload_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: 'Unable to upload file'
        });
    } finally {
        await deleteImage(file.filename);
    }
}

export const updateName = async (req,res) => {
    try {
        const {fullName} = req.body;
        
        await User.findByIdAndUpdate(req.auth.userId,{
            fullName:fullName
        })

        return res.status(200).json({
            success:true,
            message:"Name Updated Successfully"
        })
    } catch (error) {
        logError('profile.name_update_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: error.message
        });
    }
}

export const updatePassword = async (req,res) => {
    const { prevPass, newPass } = req.body || {};
    if (typeof prevPass !== 'string' || !prevPass || Buffer.byteLength(prevPass, 'utf8') > 72 ||
        !isValidPassword(newPass)) {
        return res.status(400).json({
            success: false,
            message: 'Please provide your current password and a valid new password'
        });
    }

    try {
        // check prevpassword right or wrong
        const userInfo = await User.findById(req.auth.userId);
        if (!userInfo) {
            return res.status(401).json({ success: false, message: 'Your account is no longer available' });
        }
        const isMatch = await bcrypt.compare(prevPass, userInfo.password);
        if(!isMatch){
            return res.status(400).json({
                success:false,
                message:"Your Current Password is wrong"
            })
        }

        const hashPassword = await bcrypt.hash(newPass, 10);
        await User.findByIdAndUpdate(req.auth.userId, {
            $set: {
                password: hashPassword,
                socketId: 'None',
                socketIdExpiry: new Date(0),
                currStatus: 'offline'
            },
            $inc: { tokenVersion: 1 }
        });
        await ResetPasswordToken.deleteMany({ emailId: req.auth.emailId });
        disconnectUserSockets(req.auth.emailId);
        res.clearCookie('token', { path: '/' });

        return res.status(200).json({
            success:true,
            message:"Password Updated Successfully"
        })
    } catch (error) {
        logError('account.password_update_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success:false,
            message:'Unable to update password'
        })
    }
    
}

export const deleteAccount = async (req,res) => {
    try {
        const emailId = req.auth.emailId;
        const user = await User.findById(req.auth.userId);
        if (!user) {
            return res.status(401).json({ success: false, message: 'Your account is no longer available' });
        }
        const result = await User.findByIdAndDelete(req.auth.userId);

        if (result) {
            // remove from all added group and delete dp from cloudinary
            const profilePic=user.profilePhoto;
            await deleteCloudinary(profilePic);

            // Remove user from all groups
            await Group.updateMany(
                { members: emailId },
                { $pull: { members: emailId, admins: emailId } }
            );

            return res.status(200).json({
                success:true,
                message:"Account Deleted"
            })
        } else {
            return res.json({
                success:false,
                message:"Account not Deleted"
            })
        }
        

    } catch (error) {
        logError('account.delete_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: error.message
        });
    }
}

export const fetchStatus = async (req,res)=>{
    try{
        const {emailId} = req.body;
        const user = await User.findOne({emailId:emailId});
        return res.status(200).json({
            success:true,
            message:"fetched Successfully",
            status:user.currStatus
        })

    }
    catch(err){
        logError('account.status_fetch_failed', err, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: err.message
        });
    }
}

export const fetchGroupInfo = async (req,res) => {
    
    const {id} = req.body;

    try {
        const response = await Group.findById(id);
        if (!response) {
            return res.status(404).json({ success: false, message: 'Group not found' });
        }
        if (!response.members.includes(req.auth.emailId)) {
            return res.status(403).json({ success: false, message: 'You are not a member of this group' });
        }
        return res.status(200).json({
            success:true,
            message:"Successfully fetched group info",
            response:response
        })
    } catch (error) {
        return res.status(500).json({
            success:false,
            message:error
        })
    }
}

export const addMember = async (req,res) => {
    try {
        const {groupId,newMember} = req.body;
        const group = await Group.findById(groupId);
        if (!group) {
            return res.status(404).json({ success: false, message: 'Group not found' });
        }
        if (!group.admins.includes(req.auth.emailId)) {
            return res.status(403).json({ success: false, message: 'Only group admins can add members' });
        }
        if (group.members.includes(newMember)) {
            return res.status(409).json({ success: false, message: 'User is already a group member' });
        }
        const user = await User.findOne({ emailId: newMember }).select('_id');
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        // add in group
        const upadtedGroup = await Group.findByIdAndUpdate( groupId,
            { $push: { members: newMember } },
            { new: true } 
        );

        // add group in user
        const updatedUser = await User.findOneAndUpdate({emailId: newMember},
            { $push: { groups: upadtedGroup._id}},
            { new: true }
        )

        return res.status(200).json({
            success: true,
            message: "User added successfully"
        })

    } catch (error) {
        logError('group.member_add_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success:false,
            message:error
        })
    }
}

export const removeMember = async (req, res) => {
    const { groupId, member } = req.body;

    try {
        // Check if the group exists and if the member is in the group
        const group = await Group.findById(groupId);
        if (!group) {
            return res.status(404).json({ success: false, message: "Group not found" });
        }
        if (!group.members.includes(member)) {
            return res.status(400).json({ success: false, message: "Member not in group" });
        }
        if (req.auth.emailId !== member && !group.admins.includes(req.auth.emailId)) {
            return res.status(403).json({ success: false, message: 'Only group admins can remove other members' });
        }
        if (group.admins.includes(member) && group.admins.length === 1) {
            return res.status(400).json({ success: false, message: 'Promote another admin before leaving this group' });
        }

        const memberUser = await User.findOne({ emailId: member }).select('_id');
        if (!memberUser) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        const messageResult = await persistGroupMessage({
            sender: req.auth,
            groupId,
            payload: {
                messageId: randomUUID(),
                message: member === req.auth.emailId
                    ? `${member} left the group`
                    : `${member} removed by ${req.auth.emailId}`,
                time: new Date().toISOString(),
                type: 'AlertMessage'
            }
        });

        // Remove member from the group
        const updatedGroup = await Group.findByIdAndUpdate(
            groupId,
            { $pull: { members: member, admins: member } },
            { new: true }
        );
        if (!updatedGroup) {
            await Message.deleteOne({ _id: messageResult.message._id });
            return res.status(404).json({ success: false, message: 'Group not found' });
        }


        // Convert groupId to ObjectId for user update
        const objectGroupId = new mongoose.Types.ObjectId(groupId);

        // Remove group from user's groups array
        const updatedUser = await User.findOneAndUpdate(
            { emailId: member },
            { $pull: { groups: objectGroupId } },
            { new: true }
        );

        if (!updatedUser) {
            return res.status(404).json({
                success: false,
                message: "User not found or group not in user's groups",
            });
        }

        const roomId = updatedGroup._id.toString();
        removeUserFromRoom(member, roomId, 'disableGroup', { groupName: roomId });
        emitToRoom(roomId, 'receiveGroupMessage', {
            messageId: messageResult.message.messageId,
            sender: req.auth.emailId,
            senderEmail: req.auth.emailId,
            message: messageResult.message.message,
            time: messageResult.message.time,
            createdAt: messageResult.message.createdAt,
            fullName: messageResult.message.senderName,
            type: messageResult.message.type,
            groupName: roomId
        });

        // Send a success response
        return res.status(200).json({
            success: true,
            message: "User removed successfully",
        });

    } catch (error) {
        logError('group.member_remove_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

export const deleteGroup = async (req,res) => {
    const {groupId} = req.body;

    try {
        // check group exist or not
        const group = await Group.findById(groupId);
        
        if(!group){
            return res.status(404).json({
                success:false,
                message: "Group is not exist"
            })
        }
        // userId is admin or not
        const isAdmin = group.admins.includes(req.auth.emailId);

        if(!isAdmin){
            return res.status(401).json({
                success:false,
                message:"Only Admin can delete group"
            })
        }

        // remove groupId from all user profile
        await Promise.all(
            group.members.map(async (member) => {
                const user = await User.findOne({ emailId: member });
                if (user) {
                    const newGroups = user.groups.filter((userGroup) => userGroup.toString() !== groupId);
                    await User.findOneAndUpdate(
                        { emailId: member },
                        { groups: newGroups }
                    );
                }
            })
        );

        // remove dp
        await deleteCloudinary(group.groupProfilePic);

        // delete group
        await Group.findByIdAndDelete(groupId);

        res.status(200).json({
            success:true,
            message:"Group deleted successfully"
        })

    } catch (error) {
        return res.status(500).json({
            success:false,
            message:error
        })
    }
}

export const undeliveredMessageStore = async (req,res) => {
    const {receiverIds, message, messageId, time, type, isSeen, messageStoreId} = req.body;

    if (!Array.isArray(receiverIds) || receiverIds.length !== 1 || message == null ||
        !messageId || !time || !type || !messageStoreId || receiverIds[0] !== messageStoreId) {
        return res.status(400).json({
          success: false,
          message: "Missing required fields",
        });
    }

    try {
        const result = await persistDirectMessage({
            sender: req.auth,
            recipientEmail: receiverIds[0],
            payload: { messageId, message, time, type }
        });
        return res.status(200).json({
            success:true,
            message:"Stored in message history",
            response:result.message,
            deliveryId:result.deliveryId
        })

    } catch (error) {
        logError('message.delivery_queue_store_failed', error, { requestId: req.requestId });
        if (error instanceof TypeError || error.name === 'IdempotencyConflictError') {
            return res.status(400).json({ success: false, message: error.message });
        }
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        return res.status(500).json({
            success:false,
            message:"Problem storing message"
        })
    }
}

export const getUndeliveredMessages = async (req,res) => {
    const receiverId = req.auth.emailId;

    try {
        const messages = await UndeliverdMessage.find({
          receiverIds: receiverId,
        });
    
        res.status(200).json({
          success: true,
          response: messages,
        });
    } catch (error) {
        logError('message.delivery_queue_fetch_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success:false,
            message:'Unable to fetch undelivered messages'
        })
    }

}

export const acknowledgeUndeliveredMessages = async (req,res) => {
    const receiverId = req.auth.emailId;
    const { messageIds } = req.body;

    if (!Array.isArray(messageIds) || messageIds.length === 0 ||
        !messageIds.every((id) => typeof id === 'string' && mongoose.isValidObjectId(id))) {
        return res.status(400).json({
            success: false,
            message: 'Valid message IDs are required'
        });
    }

    try {
        const ids = messageIds.map((id) => new mongoose.Types.ObjectId(id));
        const deliveries = await UndeliverdMessage.find({
            _id: { $in: ids },
            receiverIds: receiverId
        }).select('senderId clientMessageId').lean();
        await UndeliverdMessage.updateMany(
            { _id: { $in: ids }, receiverIds: receiverId },
            { $pull: { receiverIds: receiverId } }
        );
        await Promise.all(deliveries.filter((delivery) => delivery.clientMessageId).map((delivery) =>
            Message.updateOne(
                {
                    conversationType: 'direct',
                    senderId: delivery.senderId,
                    messageId: delivery.clientMessageId,
                    recipientId: receiverId
                },
                { $set: { deliveredAt: new Date() } }
            )
        ));

        return res.status(200).json({ success: true });
    } catch (error) {
        logError('message.delivery_ack_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: 'Unable to acknowledge undelivered messages'
        });
    }
}

export const getMyOfflineMessages = async (req,res) => {
    const senderId = req.auth.emailId;

    try {
        const messages = await UndeliverdMessage.find({senderId:senderId});

        res.status(200).json({
            success:true,
            response:messages
        })

        // if isSeen true delete from DB
        for (const message of messages) {    
          // If receiverIds is now empty, delete the message; otherwise, save the updated message
          if (message.receiverIds.length === 0) {
            await UndeliverdMessage.deleteOne({ _id: message._id });
          }
        }

    } catch (error) {
        logError('message.sender_status_fetch_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success:false,
            message:error
        })
    }
   
}

export const groupMessageStore = async (req,res) => {
    const {message, groupId} = req.body;
    try {
        if (!message || (Array.isArray(message) && message.length === 0)) {
            return res.status(400).json({ success: false, message: 'Message content is required' });
        }
        const messages = Array.isArray(message) ? message : [message];
        const results = [];
        for (const item of messages) {
            results.push(await persistGroupMessage({
                sender: req.auth,
                groupId,
                payload: item
            }));
        }
        return res.status(200).json({
            success:true,
            message:"Message added successfully",
            createdCount:results.filter((result) => result.created).length
        });

    } catch (error) {
        logError('message.group_store_failed', error, { requestId: req.requestId });
        if (error instanceof TypeError || error.name === 'IdempotencyConflictError') {
            return res.status(400).json({ success: false, message: error.message });
        }
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        return res.status(500).json({
            success:false,
            message:'Unable to store group message'
        })
    }
}

export const fetchGroupMessages = async (req,res) => {
    const {groupId} = req.body;
    try {
        const groupInfo = await Group.findById(groupId);

        if(!groupInfo){
            return res.status(404).json({
                success:false,
                message: "This group is not available"
            })
        }
        if (!groupInfo.members.includes(req.auth.emailId)) {
            return res.status(403).json({ success: false, message: 'You are not a member of this group' });
        }

        return res.status(200).json({
            success:true,
            messages:groupInfo.messages
        })

    } catch (error) {
        logError('group.legacy_message_fetch_failed', error, { requestId: req.requestId });
        return res.status(500).json({
            success:false,
            messages:error.message
        })
    }
}

export const backUpChat = async (req,res)=>{
    try{
        const {chats} = req.body;
        const updatedUser = await User.findByIdAndUpdate(req.auth.userId,{
            chats:chats
        })

        if(updatedUser){
            return res.status(200).json({
                success:true,
                message:"Chats backed up successfully"
            })
        }

        return res.status(404).json({
            success:true,
            message:"Try again..."
        })

    }
    catch(err){
        logError('chat.backup_failed', err, { requestId: req.requestId });
        return res.status(500).json({
            success: false,
            message: err.message
        });
    }
}
