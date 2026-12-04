import express from 'express';
import { acknowledgeUndeliveredMessages, addMember, checkGroupName, checkUser, createGroup, deleteAccount, deleteGroup, fetchGroupInfo, fetchStatus, getMyOfflineMessages, getUndeliveredMessages, imageUpload, makeAdmin, removeAdmin, removeMember, saveChatSummaries, updateName, updatePassword, uploadFile, uploadMiddleware } from '../Controllers/Chat.js';
import {
    getConversationHistory,
    getGroupMessageReports,
    editMessage,
    moderateMessage,
    resolveGroupMessageReport,
    searchConversationMessages,
    sendDirectMessage,
    sendGroupMessage,
    toggleMessageReaction
} from '../Controllers/Messages.js';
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
router.post("/getUndeliveredMessage",getUndeliveredMessages);
router.post("/ackUndeliveredMessages",acknowledgeUndeliveredMessages);
router.post("/getMyOfflineMessages",getMyOfflineMessages);
router.post('/messages/direct/send', sendDirectMessage);
router.post('/messages/group/send', sendGroupMessage);
router.post('/messages/history', getConversationHistory);
router.post('/messages/search', searchConversationMessages);
router.post('/messages/reactions/toggle', toggleMessageReaction);
router.post('/messages/edit', editMessage);
router.post('/messages/moderate', moderateMessage);
router.post('/messages/reports/group', getGroupMessageReports);
router.post('/messages/reports/group/review', resolveGroupMessageReport);
router.post("/saveChatSummaries", saveChatSummaries);

export default router;