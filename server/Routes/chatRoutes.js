import express from 'express';
import { acknowledgeUndeliveredMessages, addMember, backUpChat, checkGroupName, checkUser, createGroup, deleteAccount, deleteGroup, fetchGroupInfo, fetchGroupMessages, fetchStatus, getMyOfflineMessages, getUndeliveredMessages, groupMessageStore, imageUpload, makeAdmin, removeAdmin, removeMember, undeliveredMessageStore, updateName, updatePassword, uploadFile, uploadMiddleware } from '../Controllers/Chat.js';
import { getConversationHistory, sendDirectMessage, sendGroupMessage } from '../Controllers/Messages.js';
import requireAuth from '../Middleware/requireAuth.js';

const router = express.Router();

router.use(requireAuth);

router.post("/checkUser", checkUser);
router.post("/verifyGroup", checkGroupName);
router.post("/createGroup", createGroup);
router.post("/imageUpload",uploadMiddleware, imageUpload);
router.post('/fileUpload',uploadMiddleware, uploadFile);
router.post("/updateName",updateName);
router.post("/updatePassword",updatePassword);
router.post("/deleteAccount",deleteAccount);
router.post("/fetchStatus",fetchStatus);
router.post("/fetchGroupInfo",fetchGroupInfo);
router.post("/addMember",addMember);
router.post("/removeMember",removeMember);
router.post("/makeAdmin",makeAdmin);
router.post("/removeAdmin",removeAdmin);
router.post("/deleteGroup",deleteGroup);
router.post("/storeUndeliveredMessage",undeliveredMessageStore);
router.post("/getUndeliveredMessage",getUndeliveredMessages);
router.post("/ackUndeliveredMessages",acknowledgeUndeliveredMessages);
router.post("/getMyOfflineMessages",getMyOfflineMessages);
router.post("/groupMessageStore",groupMessageStore);
router.post("/fetchGroupMessages", fetchGroupMessages);
router.post('/messages/direct/send', sendDirectMessage);
router.post('/messages/group/send', sendGroupMessage);
router.post('/messages/history', getConversationHistory);
router.post("/backUpChat", backUpChat);

export default router;