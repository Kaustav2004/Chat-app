import React, { useCallback, useEffect, useLayoutEffect, useState, useRef } from 'react';
import { io } from 'socket.io-client';
import { Avatar, Box, Button, Container, TextField, Typography, IconButton,InputAdornment,Tooltip,List,ListItem,ListItemText,Backdrop,CircularProgress } from '@mui/material';
import Popper from '@mui/material/Popper';
import Skeleton from '@mui/material/Skeleton';
import toast from 'react-hot-toast';
import { useParams, useNavigate } from 'react-router-dom';
import CloseIcon from '@mui/icons-material/Close';
import { useMediaQuery } from '@mui/material';
import SearchOutlinedIcon from '@mui/icons-material/SearchOutlined';
import SendRoundedIcon from '@mui/icons-material/SendRounded';
import GroupAddIcon from '@mui/icons-material/GroupAdd';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText'
import DialogTitle from '@mui/material/DialogTitle';
import CheckCircleIcon from '@mui/icons-material/CheckCircle'; 
import AccessTimeIcon from '@mui/icons-material/AccessTime';
import DoneIcon from '@mui/icons-material/Done';
import DoneAllOutlinedIcon from '@mui/icons-material/DoneAllOutlined';
import ReplyRoundedIcon from '@mui/icons-material/ReplyRounded';
import FlagOutlinedIcon from '@mui/icons-material/FlagOutlined';
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import { styled } from '@mui/material/styles';
import Badge from '@mui/material/Badge';
import EmojiPicker from 'emoji-picker-react'
import LogoutIcon from '@mui/icons-material/Logout';
import AttachFileOutlinedIcon from '@mui/icons-material/AttachFileOutlined';
import '@react-pdf-viewer/core/lib/styles/index.css';
import PdfPreview from '../Util/PdfViewer';
import NotificationsActiveOutlinedIcon from '@mui/icons-material/NotificationsActiveOutlined';
import authenticatedFetch, { notifySessionExpired } from '../Util/authenticatedFetch';
import { createRequestId, logClient } from '../Util/logger';

const createMessageId = () => globalThis.crypto.randomUUID();
const getActiveConversationStorageKey = (emailId) => `chat-app:${emailId}:active-conversation`;
const getMessageDraftStorageKey = (emailId, conversationId) =>
    `chat-app:${emailId}:draft:${conversationId}`;

const clearStoredChatDrafts = (emailId) => {
    const activeConversationKey = getActiveConversationStorageKey(emailId);
    const draftPrefix = `chat-app:${emailId}:draft:`;
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
        const key = sessionStorage.key(index);
        if (key === activeConversationKey || key?.startsWith(draftPrefix)) {
            sessionStorage.removeItem(key);
        }
    }
};

const getChatSummaries = (emailId) => {
    try {
        const savedChats = JSON.parse(localStorage.getItem(emailId) || '{}');
        return Object.fromEntries(Object.entries(savedChats || {}).map(([chatId, chat]) => [
            chatId,
            {
                ...chat,
                messages: [],
                messageIds: new Set(),
                lastMessage: {
                    ...(chat?.lastMessage?.time ? { time: chat.lastMessage.time } : {}),
                    ...(chat?.lastMessage?.createdAt ? { createdAt: chat.lastMessage.createdAt } : {})
                }
            }
        ]));
    } catch (error) {
        logClient('error', 'chat.cache.load_failed', { error });
        return {};
    }
};

const toChatSummaries = (chats) => Object.fromEntries(
    Object.entries(chats || {}).map(([conversationId, chat]) => {
        const summary = { ...chat };
        delete summary.messages;
        delete summary.messageIds;
        summary.lastMessage = {
            ...(summary.lastMessage?.time ? { time: summary.lastMessage.time } : {}),
            ...(summary.lastMessage?.createdAt ? { createdAt: summary.lastMessage.createdAt } : {})
        };
        return [conversationId, summary];
    })
);

const applyEditedMessage = (chats, update) => {
    const chat = chats[update.conversationId];
    if (!chat) return chats;

    let matched = false;
    const messages = (chat.messages || []).map((item) => {
        if (String(item.messageId) !== String(update.messageId)) return item;
        matched = true;
        return { ...item, message: update.message, editedAt: update.editedAt };
    });
    if (!matched) return chats;

    const latestMessage = messages[messages.length - 1];
    return {
        ...chats,
        [update.conversationId]: {
            ...chat,
            messages,
            ...(String(latestMessage?.messageId) === String(update.messageId)
                ? {
                    lastMessage: {
                        ...(chat.lastMessage || {}),
                        message: update.message,
                        editedAt: update.editedAt
                    }
                }
                : {})
        }
    };
};

const parseTimestamp = (value) => {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value.getTime();
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value !== 'string' || !value.trim()) return null;

    const legacyDate = value.trim().match(
        /^(?:[A-Za-z]{3}\s+)?([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})$/
    );
    if (legacyDate) {
        const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
            .indexOf(legacyDate[1]);
        if (month === -1) return null;
        const [, , day, year, hour, minute, second] = legacyDate;
        const date = new Date(
            Number(year),
            month,
            Number(day),
            Number(hour),
            Number(minute),
            Number(second)
        );
        if (date.getFullYear() !== Number(year) ||
            date.getMonth() !== month ||
            date.getDate() !== Number(day) ||
            date.getHours() !== Number(hour) ||
            date.getMinutes() !== Number(minute) ||
            date.getSeconds() !== Number(second)) {
            return null;
        }
        return date.getTime();
    }

    const timestamp = Date.parse(value);
    return Number.isNaN(timestamp) ? null : timestamp;
};

const messageTimestamp = (message) =>
    parseTimestamp(message?.createdAt) ?? parseTimestamp(message?.time) ?? 0;

const conversationTimestamp = (chat) =>
    (chat?.messages || []).reduce(
        (latest, message) => Math.max(latest, messageTimestamp(message)),
        messageTimestamp(chat?.lastMessage)
    );

const CHAT_SUMMARY_SYNC_INTERVAL_MS = 30_000;
const CHAT_SUMMARY_SYNC_INITIAL_DELAY_MS = 1_500;
const CHAT_SUMMARY_SYNC_JITTER_MS = 5_000;

const parseDisplayDate = (value) => {
    const timestamp = parseTimestamp(value);
    return timestamp === null ? null : new Date(timestamp);
};

const formatMessageTime = (value) => {
    const date = parseDisplayDate(value);
    return date
        ? new Intl.DateTimeFormat('en-US', {
            hour: 'numeric',
            minute: '2-digit',
            hour12: true
        }).format(date)
        : '';
};

const formatMessageDateHeader = (value) => {
    const date = parseDisplayDate(value);
    if (!date) return '';

    const now = new Date();
    const dayDifference = Math.floor(
        (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) -
            Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())) / 86400000
    );
    if (dayDifference === 0) return 'Today';
    if (dayDifference === 1) return 'Yesterday';
    if (dayDifference > 1 && dayDifference < 7) {
        return new Intl.DateTimeFormat('en', { weekday: 'long' }).format(date);
    }

    const day = date.getDate();
    const suffix = day % 100 >= 11 && day % 100 <= 13
        ? 'th'
        : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] || 'th');
    const month = new Intl.DateTimeFormat('en', { month: 'long' }).format(date);
    return `${day}${suffix} ${month} ${date.getFullYear()}`;
};

const formatConversationTime = (value) => {
    const date = parseDisplayDate(value);
    if (!date) return '';

    const now = new Date();
    const dayDifference = Math.floor(
        (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) -
            Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())) / 86400000
    );
    if (dayDifference === 0) return formatMessageTime(date);
    if (dayDifference === 1) return 'Yesterday';
    if (dayDifference > 1 && dayDifference < 7) {
        return new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(date);
    }

    return new Intl.DateTimeFormat(undefined, {
        month: 'numeric',
        day: 'numeric',
        ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' })
    }).format(date);
};

const mergeMessages = (...messageLists) => {
    const uniqueMessages = new Map();
    messageLists.flat().forEach((message) => {
        if (message?.messageId !== undefined && message?.messageId !== null) {
            uniqueMessages.set(String(message.messageId), message);
        }
    });
    return [...uniqueMessages.values()].sort((first, second) =>
        messageTimestamp(first) - messageTimestamp(second)
    );
};

const ChatPage = ({emailIdCurr,logOutHandler}) => {
    const { emailId } = useParams();
    const BackendUrl = import.meta.env.VITE_BASE_URL;
    const navigate = useNavigate();
    const messagesEndRef = useRef(null);
    const messageListRef = useRef(null);
    const historyRequestRef = useRef(new Set());
    const historyLoadedRef = useRef(new Set());
    const preserveScrollRef = useRef(null);
    const previousVisibleMessagesRef = useRef({ conversationId: null, lastMessageId: null });
    const messageSendQueueRef = useRef([]);
    const messageRef = useRef('');
    const draftRevisionRef = useRef(new Map());
    const isProcessingMessageQueueRef = useRef(false);
    const isNearBottomRef = useRef(true);
    const logoutHandledRef = useRef(false);
    const logoutInProgressRef = useRef(false);
    const activeConversationToRestoreRef = useRef(
        sessionStorage.getItem(getActiveConversationStorageKey(emailId))
    );
    const lastScheduledSummarySnapshotRef = useRef(null);
    const chatSummarySyncRef = useRef({
        pending: null,
        timer: null,
        inFlight: null,
        retryCount: 0,
        errorNotified: false,
        nextSyncAt: 0
    });
    const flushChatSummarySyncRef = useRef(null);
    const localStorageChats = getChatSummaries(emailId);
    const myFullName = useRef('');
    const myProfilePic = useRef('');
    const sentMessageIds = useRef(new Set());
    const receiveMessageIds = useRef(new Set());
    const [socket, setSocket] = useState(null);
    const [receiverEmailID, setReceiverEmailID] = useState('');
    const [message, setMessage] = useState('');
    const [editingMessage, setEditingMessage] = useState(null);
    const [isSavingMessageEdit, setIsSavingMessageEdit] = useState(false);
    const [replyTarget, setReplyTarget] = useState(null);
    const [reportTarget, setReportTarget] = useState(null);
    const [reportReason, setReportReason] = useState('spam');
    const [deleteTarget, setDeleteTarget] = useState(null);
    const [isDeletingMessage, setIsDeletingMessage] = useState(false);
    const [messageActionsAnchor, setMessageActionsAnchor] = useState(null);
    const messageActionsTimeoutRef = useRef(null);
    const [searchOpen, setSearchOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [searchResults, setSearchResults] = useState([]);
    const [groupReports, setGroupReports] = useState([]);
    const [reportsOpen, setReportsOpen] = useState(false);
    const [notificationsEnabled, setNotificationsEnabled] = useState(
        localStorage.getItem('chat-notifications-enabled') === 'true'
    );
    const [chats, setChats] = useState(localStorageChats);
    const [chatSummariesReady, setChatSummariesReady] = useState(false);
    const [historyPagination, setHistoryPagination] = useState({});
    const [historyLoading, setHistoryLoading] = useState({});
    const [currEmailID, setCurrEmailID] = useState('');
    const currentMessages = chats[currEmailID]?.messages || [];
    const currEmailIDRef = useRef(currEmailID);
    currEmailIDRef.current = currEmailID;
    messageRef.current = message;
    const setMessageDraft = useCallback((
        draft,
        conversationId = currEmailIDRef.current,
        persist = true
    ) => {
        messageRef.current = draft;
        setMessage(draft);
        if (!conversationId) return;

        if (persist) {
            const revision = draftRevisionRef.current.get(conversationId) || 0;
            draftRevisionRef.current.set(conversationId, revision + 1);
            const key = getMessageDraftStorageKey(emailId, conversationId);
            if (draft) sessionStorage.setItem(key, draft);
            else sessionStorage.removeItem(key);
        }
    }, [emailId]);
    const [mainPageLoad, setmainPageLoad] = useState(false);
    const [openGroupForm, setopenGroupForm] = useState(false);
    const [showChatList, setShowChatList] = useState(true);
    const [groupFormData, setGroupFormData] = useState({
        groupName: '',
        members: [emailId],
        admins: [emailId]
    });
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [emailInput, setEmailInput] = useState('');
    const [allRooms, setallRooms] = useState([emailId]);
    const [profileDetails, setprofileDetails] = useState(false);
    const [profileSkeleton, setprofileSkeleton] = useState(false);
    const [userDetails, setuserDetails] = useState('');
    const isSmallScreen = useMediaQuery('(max-width: 760px)');
    const emailInputRef = useRef(null);
    const [showImageFullscreen, setShowImageFullscreen] = useState(false);
    const [newMember, setnewMember] = useState('');
    const [isEmojiPickerVisible, setIsEmojiPickerVisible] = useState(false);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [fullscreenFileUrl, setFullscreenFileUrl] = useState(null);
    const [isUploading, setIsUploading] = useState(false);
    const [loadDp, setloadDp] = useState(false);
    const [logoutDialogOpen, setLogoutDialogOpen] = useState(false);
    const [logoutInProgress, setLogoutInProgress] = useState(false);
    const searchUserInputRef = useRef(null);

    const showBrowserNotification = (title, body, tag) => {
        if (!notificationsEnabled || !document.hidden ||
            !('Notification' in window) || Notification.permission !== 'granted') return;
        const notification = new Notification(title, { body, tag });
        notification.onclick = () => {
            window.focus();
            notification.close();
        };
    };

    const persistChatSummaries = useCallback(async (chatSummaries) => {
        const response = await authenticatedFetch(`${BackendUrl}/api/v1/saveChatSummaries`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chatSummaries })
        });
        const data = await response.json();
        if (!response.ok || !data.success) {
            throw new Error(data.message || 'Unable to sync chat list');
        }
    }, [BackendUrl]);

    const schedulePendingSummarySync = useCallback(() => {
        const sync = chatSummarySyncRef.current;
        if (!sync.pending || sync.timer || sync.inFlight) return;

        if (!sync.nextSyncAt) {
            sync.nextSyncAt = Date.now() + CHAT_SUMMARY_SYNC_INITIAL_DELAY_MS +
                Math.random() * CHAT_SUMMARY_SYNC_JITTER_MS;
        }

        sync.timer = window.setTimeout(() => {
            sync.timer = null;
            void flushChatSummarySyncRef.current?.();
        }, Math.max(0, sync.nextSyncAt - Date.now()));
    }, []);

    const flushChatSummarySync = useCallback((force = false) => {
        const sync = chatSummarySyncRef.current;
        window.clearTimeout(sync.timer);
        sync.timer = null;

        if (sync.inFlight) {
            if (!force) return sync.inFlight;
            return sync.inFlight.then((succeeded) =>
                succeeded && sync.pending ? flushChatSummarySyncRef.current?.(true) : succeeded
            );
        }
        if (!sync.pending) return Promise.resolve(true);
        if (!force && Date.now() < sync.nextSyncAt) {
            schedulePendingSummarySync();
            return Promise.resolve(true);
        }

        const attemptedSummaries = sync.pending;
        sync.pending = null;
        sync.nextSyncAt = Date.now() + CHAT_SUMMARY_SYNC_INTERVAL_MS +
            Math.random() * CHAT_SUMMARY_SYNC_JITTER_MS;

        sync.inFlight = (async () => {
            try {
                await persistChatSummaries(attemptedSummaries);
                sync.retryCount = 0;
                sync.errorNotified = false;
                return true;
            } catch (error) {
                if (!localStorage.getItem('token')) {
                    sync.pending = null;
                    return false;
                }
                sync.pending = sync.pending || attemptedSummaries;
                sync.retryCount += 1;
                logClient('error', 'chat.summary_sync.failed', { error });
                if (!sync.errorNotified) {
                    toast.error('Chat list sync failed. Retrying automatically.');
                    sync.errorNotified = true;
                }
                if (sync.retryCount <= 3) {
                    schedulePendingSummarySync();
                }
                return false;
            } finally {
                sync.inFlight = null;
                if (sync.pending && sync.retryCount <= 3) {
                    schedulePendingSummarySync();
                }
            }
        })();

        return sync.inFlight;
    }, [persistChatSummaries, schedulePendingSummarySync]);
    flushChatSummarySyncRef.current = flushChatSummarySync;

    const scheduleChatSummarySync = useCallback((chatSummaries) => {
        const sync = chatSummarySyncRef.current;
        sync.pending = chatSummaries;
        sync.retryCount = 0;
        schedulePendingSummarySync();
    }, [schedulePendingSummarySync]);

    useEffect(() => {
        window.clearTimeout(messageActionsTimeoutRef.current);
        setReplyTarget(null);
        setEditingMessage(null);
        setSearchResults([]);
        setReportsOpen(false);
        setMessageActionsAnchor(null);
    }, [currEmailID]);

    useEffect(() => () => {
        window.clearTimeout(messageActionsTimeoutRef.current);
    }, []);

    const showMessageActions = (messageId, anchorEl) => {
        window.clearTimeout(messageActionsTimeoutRef.current);
        setMessageActionsAnchor({ messageId: String(messageId), anchorEl });
    };

    const hideMessageActionsSoon = () => {
        window.clearTimeout(messageActionsTimeoutRef.current);
        messageActionsTimeoutRef.current = window.setTimeout(() => {
            setMessageActionsAnchor(null);
        }, 180);
    };

    const StyledBadge = styled(Badge)(({ theme }) => ({
        '& .MuiBadge-badge': {
          backgroundColor: '#44b700',
          color: '#44b700',
          boxShadow: `0 0 0 2px ${theme.palette.background.paper}`,
          '&::after': {
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: '100%',
            borderRadius: '50%',
            animation: 'ripple 1.2s infinite ease-in-out',
            border: '1px solid currentColor',
            content: '""',
          },
        },
        '@keyframes ripple': {
          '0%': {
            transform: 'scale(.8)',
            opacity: 1,
          },
          '100%': {
            transform: 'scale(2.4)',
            opacity: 0,
          },
        },
      }));

    const GreyStyledBadge = styled(Badge)(({ theme }) => ({
    '& .MuiBadge-badge': {
        backgroundColor: '#b0b0b0',
        color: '#b0b0b0',
        boxShadow: `0 0 0 2px ${theme.palette.background.paper}`,
    },
    }));
      
    useEffect(() => {
        if(emailId!==emailIdCurr){
            navigate('/auth');
            return;
        }
        setmainPageLoad(true);
        const socketRequestId = createRequestId();
        const newSocket = io(`${BackendUrl}/`, {
            auth: {
                token: localStorage.getItem('token'),
                requestId: socketRequestId
            }
        });
    
        const fetchUserInfo = async () => {
            try {
                const response = await authenticatedFetch(`${BackendUrl}/api/v1/checkUser`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ emailId: emailId }),
                });
                const data = await response.json();
                if (!response.ok || !data.success || !data.response) {
                    throw new Error(data.message || 'Unable to load your account');
                }

                setChats((prevChats) => {
                    const updatedChats = { ...(prevChats || {}) };
                    Object.entries(data.response.chats || {}).forEach(([conversationId, summary]) => {
                        const existingChat = updatedChats[conversationId] || {};
                        updatedChats[conversationId] = {
                            ...existingChat,
                            ...summary,
                            messages: existingChat.messages || summary.messages || [],
                            lastMessage: {
                                ...(existingChat.lastMessage || {}),
                                ...(summary.lastMessage || {})
                            }
                        };
                    });
                    return updatedChats;
                });
                // Update profile info
                myFullName.current = data.response.fullName;
                myProfilePic.current = data.response.profilePhoto;

                const groups = data.response.groups;
                
                // Create a local Set to track the current groups
                const updatedGroups = new Set(groups.map(group => group._id));
                
                // Update allRooms with new group IDs
                setallRooms(() => {
                    const updatedRooms = {};
                    groups.forEach((group, index) => {
                        updatedRooms[index] = group._id;
                    });
                    updatedRooms[Object.keys(updatedRooms).length] = emailId;
                    return updatedRooms;
                });
                
                // Update chats
                setChats((prevChats) => {
                    const updatedChats = { ...prevChats };
                
                    // Add or update chats for current groups
                    groups.forEach(group => {
                        if (!updatedChats[group._id]) {
                            // Add new group
                            updatedChats[group._id] = {
                                type: 'Group',
                                messages: [],
                                lastMessage: {},
                                fullName: group.groupName,
                                groupId: group._id,
                                profilePhoto: group.groupProfilePic,
                                unreadMessages: 0,
                                members: group.members,
                                admins: group.admins,
                                messageIds: new Set([]) ,
                                in: true
                            };
                        } else {
                            updatedChats[group._id] = {
                                ...updatedChats[group._id],
                                type: 'Group',
                                fullName: group.groupName,
                                groupId: group._id,
                                profilePhoto: group.groupProfilePic,
                                members: group.members,
                                admins: group.admins,
                                messageIds: new Set()
                            };
                        }
                    });
                
                    // Remove chats that are no longer in the current groups
                    Object.keys(updatedChats).forEach(chatId => {
                        if (!updatedGroups.has(chatId) && updatedChats[chatId].type==='Group') {
                            delete updatedChats[chatId];
                        }
                    });
                
                    return updatedChats;
                });
                    
                // }
                
                await fetchChatStatuses(chats || data.response.chats || {});
                setChatSummariesReady(true);

            } catch (error) {
                logClient('error', 'chat.account.load_failed', { error });
            } finally {
                setmainPageLoad(false);
            }
        };
    
        const fetchChatStatuses = async (chatsToCheck) => {
            if(chatsToCheck){
                try {
                    const promises = Object.keys(chatsToCheck).map(async (email) => {
                        if(chatsToCheck[email]?.type !== 'Group'){
                            const response = await authenticatedFetch(`${BackendUrl}/api/v1/fetchStatus`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ emailId: email }),
                            });
            
                            // Check for response validity
                            if (!response.ok) {
                                throw new Error('Network response was not ok');
                            }
            
                            const data = await response.json();
                            return data.success ? { email, status: data.status } : null; // Return status
                        }
                        
                    });
        
                    // Wait for all promises to resolve
                    const results = await Promise.all(promises);
                    
                    // Update chats state with valid results
                    setChats((prevChats) => {
                        const updatedChats = { ...prevChats };
                        results.forEach((result) => {
                            if (result) {
                                updatedChats[result.email] = {
                                    ...updatedChats[result.email],
                                    status: result.status,
                                };
                            }
                        });
                        return updatedChats;
                    });
                } catch (error) {
                    logClient('error', 'chat.presence.fetch_failed', { error });
                }    
            }
            
        };

        const fetchUndeliveredMessages = async () => {
            try {
                const response = await authenticatedFetch(`${BackendUrl}/api/v1/getUndeliveredMessage`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ receiverId: emailId }),
                });
                if (!response.ok) {
                    throw new Error('Unable to fetch pending messages');
                }
                const data = await response.json();
                if (!data.success) {
                    throw new Error(data.message || 'Unable to fetch pending messages');
                }

                const messages = data.response || [];
                messages.forEach((msg) => {
                    const messageId = msg.clientMessageId || String(msg.messageId);
                    receiveMessageIds.current.add(messageId);
                    setChats((prevChats) => {
                        const updatedChats = { ...prevChats };
                        if (!updatedChats[msg.senderId]) {
                            updatedChats[msg.senderId] = { messages: [], lastMessage: {}, profilePhoto: '', unreadMessages: 0, in: true };
                        }
                        updatedChats[msg.senderId].messages ||= [];

                        const messageExists = updatedChats[msg.senderId].messages.some(
                            (existingMessage) => String(existingMessage.messageId) === messageId
                        );

                        if (!messageExists) {
                            updatedChats[msg.senderId].fullName = msg.fullName;
                            updatedChats[msg.senderId].unreadMessages = (updatedChats[msg.senderId].unreadMessages || 0) + 1;
                            updatedChats[msg.senderId].messages.push({
                                messageId,
                                sender: msg.fullName,
                                senderEmail: msg.senderId,
                                message: msg.message,
                                time: msg.time,
                                type: msg.type,
                                isSeen: false,
                                createdAt: msg.createdAt,
                                editedAt: msg.editedAt
                            });
                            updatedChats[msg.senderId].lastMessage = {
                                message: msg.message,
                                time: msg.time
                            };
                        }

                        return updatedChats;
                    });
                });

                if (messages.length > 0) {
                    const acknowledgeResponse = await authenticatedFetch(`${BackendUrl}/api/v1/ackUndeliveredMessages`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ messageIds: messages.map((msg) => msg._id) }),
                    });
                    const acknowledgement = await acknowledgeResponse.json();
                    if (!acknowledgeResponse.ok || !acknowledgement.success) {
                        throw new Error(acknowledgement.message || 'Unable to acknowledge pending messages');
                    }
                }
            } catch (error) {
                logClient('error', 'chat.pending_messages.fetch_failed', { error });
            }
        }

        const fetchMyOfflineMessagesStatus = async () => {
            try {
                const response = await authenticatedFetch(`${BackendUrl}/api/v1/getMyOfflineMessages`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ senderId: emailId }),
                });
                const data = await response.json();

                if(data.success){
                    (data.response || []).forEach((msg) => {
                        const messageId = String(msg.clientMessageId || msg.messageId);
                        const isDelivered = Boolean(msg.isSeen) ||
                            (Array.isArray(msg.receiverIds) && !msg.receiverIds.includes(msg.messageStoreId));
                        if (!isDelivered) return;

                        setChats((prevChats) => {
                            const chat = prevChats[msg.messageStoreId];
                            const messages = chat?.messages || [];
                            const messageIndex = messages.findIndex(
                                (item) => String(item.messageId) === messageId
                            );
                            if (messageIndex === -1) return prevChats;

                            const updatedMessages = [...messages];
                            updatedMessages[messageIndex] = {
                                ...updatedMessages[messageIndex],
                                ...(isDelivered ? { delivered: true } : {}),
                                ...(msg.isSeen ? { isSeen: true } : {})
                            };
                            return {
                                ...prevChats,
                                [msg.messageStoreId]: { ...chat, messages: updatedMessages }
                            };
                        });
                    });
                }
            } catch (error) {
             logClient('error', 'chat.offline_status.fetch_failed', { error });
            }
        }

        fetchUserInfo();

        newSocket.on('connect', () => {
            logClient('info', 'socket.connected', { requestId: socketRequestId, socketId: newSocket.id });
            fetchUndeliveredMessages();
            fetchMyOfflineMessagesStatus();
        });
        newSocket.on('disconnect', (reason) => {
            logClient('warn', 'socket.disconnected', { requestId: socketRequestId, reason });
            if (reason === 'io server disconnect' &&
                localStorage.getItem('token') &&
                !logoutInProgressRef.current) {
                notifySessionExpired();
                return;
            }
            logClient('warn', 'socket.disconnected', { reason });
        });
    
        newSocket.on('connect_error', (err) => {
            logClient('error', 'socket.connection_failed', {
                requestId: socketRequestId,
                message: err.message
            });
            if (['SESSION_EXPIRED', 'SESSION_INVALID'].includes(err.data?.code)) {
                newSocket.disconnect();
                notifySessionExpired();
            }
        });
    
        setSocket(newSocket); // Set the socket state
        return () => {
            newSocket.disconnect(); // Clean up the socket on unmount
        };
    }, []);
    
    const toggleFullscreen = (fileUrl) => {
        setFullscreenFileUrl(fileUrl);
        setIsFullscreen(!isFullscreen);
    };

    const deliverDirectMessage = async (payload) => {
        if (socket?.connected) {
            try {
                const result = await socket.timeout(10000).emitWithAck('sendMessage', payload);
                if (result?.success) return true;
                throw new Error(result?.message || 'Message could not be sent');
            } catch (socketError) {
                logClient('warn', 'message.socket_send_retrying_http', { error: socketError });
            }
        }

        const response = await authenticatedFetch(`${BackendUrl}/api/v1/messages/direct/send`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const result = await response.json();
        if (!response.ok || !result.success) {
            throw new Error(result.message || 'Message could not be sent');
        }
        return true;
    };

    const deliverGroupMessage = async (payload) => {
        if (socket?.connected) {
            try {
                const result = await socket.timeout(10000).emitWithAck('sendGroupMessage', payload);
                if (result?.success) return true;
                throw new Error(result?.message || 'Group message could not be sent');
            } catch (socketError) {
                logClient('warn', 'message.group_socket_send_retrying_http', { error: socketError });
            }
        }

        const response = await authenticatedFetch(`${BackendUrl}/api/v1/messages/group/send`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                groupId: payload.groupName,
                messageId: payload.messageId,
                message: payload.message,
                time: payload.time,
                type: payload.type,
                replyToMessageId: payload.replyToMessageId
            })
        });
        const result = await response.json();
        if (!response.ok || !result.success) {
            throw new Error(result.message || 'Group message could not be sent');
        }
        return true;
    };

    const enableBrowserNotifications = async () => {
        if (notificationsEnabled) {
            setNotificationsEnabled(false);
            localStorage.setItem('chat-notifications-enabled', 'false');
            toast.success('Browser notifications disabled');
            return;
        }
        if (!('Notification' in window)) {
            toast.error('This browser does not support notifications');
            return;
        }
        const permission = Notification.permission === 'default'
            ? await Notification.requestPermission()
            : Notification.permission;
        const enabled = permission === 'granted';
        setNotificationsEnabled(enabled);
        localStorage.setItem('chat-notifications-enabled', String(enabled));
        if (!enabled) toast.error('Allow notifications in your browser settings to enable them');
        else toast.success('Browser notifications enabled');
    };

    const searchMessages = async (event) => {
        event?.preventDefault();
        if (!currEmailID || !searchQuery.trim()) {
            setSearchResults([]);
            return;
        }
        try {
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/messages/search`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    conversationType: chats[currEmailID]?.type === 'Group' ? 'group' : 'direct',
                    conversationId: currEmailID,
                    query: searchQuery.trim()
                })
            });
            const data = await response.json();
            if (!response.ok || !data.success) {
                throw new Error(data.message || 'Message search failed');
            }
            setSearchResults(data.messages || []);
        } catch (error) {
            logClient('error', 'chat.search.failed', { error });
            toast.error(error.message || 'Message search failed');
        }
    };

    const loadGroupReports = async () => {
        try {
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/messages/reports/group`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ groupId: currEmailID })
            });
            const data = await response.json();
            if (!response.ok || !data.success) {
                throw new Error(data.message || 'Unable to load reports');
            }
            setGroupReports(data.reports || []);
            setReportsOpen(true);
        } catch (error) {
            logClient('error', 'chat.reports.load_failed', { error });
            toast.error(error.message || 'Unable to load reports');
        }
    };

    const resolveGroupReport = async (reportId, status) => {
        try {
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/messages/reports/group/review`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ groupId: currEmailID, reportId, status })
            });
            const data = await response.json();
            if (!response.ok || !data.success) {
                throw new Error(data.message || 'Unable to review report');
            }
            setGroupReports((previous) => previous.filter((report) => report._id !== reportId));
        } catch (error) {
            logClient('error', 'chat.report.review_failed', { error });
            toast.error(error.message || 'Unable to review report');
        }
    };

    const jumpToSearchResult = (result) => {
        const target = {
            ...result,
            side: result.senderId === emailId ? 'me' : undefined,
            sender: result.senderId === emailId ? undefined : result.senderName
        };
        setChats((previous) => ({
            ...previous,
            [currEmailID]: {
                ...previous[currEmailID],
                messages: mergeMessages(previous[currEmailID]?.messages || [], [target])
            }
        }));
        window.setTimeout(() => {
            document.getElementById(`message-${encodeURIComponent(result.messageId)}`)
                ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 0);
    };

    const toggleReaction = async (targetMessage, emoji) => {
        try {
            const conversationType = chats[currEmailID]?.type === 'Group' ? 'group' : 'direct';
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/messages/reactions/toggle`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    conversationType,
                    conversationId: currEmailID,
                    messageId: targetMessage.messageId,
                    emoji
                })
            });
            const data = await response.json();
            if (!response.ok || !data.success) {
                throw new Error(data.message || 'Unable to update reaction');
            }
            setChats((previous) => ({
                ...previous,
                [currEmailID]: {
                    ...previous[currEmailID],
                    messages: (previous[currEmailID]?.messages || []).map((item) =>
                        String(item.messageId) === String(targetMessage.messageId)
                            ? { ...item, reactions: data.reactions }
                            : item
                    )
                }
            }));
        } catch (error) {
            logClient('error', 'chat.reaction.failed', { error });
            toast.error(error.message || 'Unable to update reaction');
        }
    };

    const editMessageHandler = async (event) => {
        event.preventDefault();
        if (!editingMessage || !currEmailID || isSavingMessageEdit) return;

        const updatedText = editingMessage.text.trim();
        if (!updatedText) {
            toast.error('Message cannot be empty');
            return;
        }

        const conversationId = currEmailID;
        const targetMessageId = editingMessage.messageId;
        const conversationType = chats[conversationId]?.type === 'Group' ? 'group' : 'direct';
        setIsSavingMessageEdit(true);
        try {
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/messages/edit`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    conversationType,
                    conversationId,
                    messageId: targetMessageId,
                    message: updatedText
                })
            });
            const data = await response.json();
            if (!response.ok || !data.success) {
                throw new Error(data.message || 'Unable to edit message');
            }

            setChats((previous) => applyEditedMessage(previous, {
                ...data,
                conversationId,
                messageId: targetMessageId
            }));
            setEditingMessage(null);
            toast.success('Message edited');
        } catch (error) {
            logClient('error', 'chat.message_edit.failed', { error });
            toast.error(error.message || 'Unable to edit message');
        } finally {
            setIsSavingMessageEdit(false);
        }
    };

    const moderateMessage = async (targetMessage, action, reason = 'other') => {
        try {
            const conversationType = chats[currEmailID]?.type === 'Group' ? 'group' : 'direct';
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/messages/moderate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    conversationType,
                    conversationId: currEmailID,
                    messageId: targetMessage.messageId,
                    action,
                    reason
                })
            });
            const data = await response.json();
            if (!response.ok || !data.success) {
                throw new Error(data.message || 'Unable to complete moderation action');
            }
            if (action === 'report') {
                toast.success(data.message);
                return true;
            }
            setChats((previous) => ({
                ...previous,
                [currEmailID]: {
                    ...previous[currEmailID],
                    messages: (previous[currEmailID]?.messages || []).map((item) =>
                        String(item.messageId) === String(targetMessage.messageId)
                            ? { ...item, message: data.message, isDeleted: true, reactions: [] }
                            : item
                    )
                }
            }));
            toast.success('Message deleted');
            return true;
        } catch (error) {
            logClient('error', 'chat.moderation.failed', { error, action });
            toast.error(error.message || 'Unable to complete moderation action');
            return false;
        }
    };

    const confirmDeleteMessage = async () => {
        if (!deleteTarget || isDeletingMessage) return;
        setIsDeletingMessage(true);
        try {
            if (await moderateMessage(deleteTarget, 'delete')) {
                setDeleteTarget(null);
            }
        } finally {
            setIsDeletingMessage(false);
        }
    };

    const processMessageSendQueue = async () => {
        if (isProcessingMessageQueueRef.current) return;
        isProcessingMessageQueueRef.current = true;

        try {
            while (messageSendQueueRef.current.length > 0) {
                const queuedMessage = messageSendQueueRef.current.shift();
                try {
                    if (queuedMessage.conversationType === 'group') {
                        await deliverGroupMessage(queuedMessage.payload);
                    } else {
                        await deliverDirectMessage(queuedMessage.payload);
                    }

                    const draftKey = getMessageDraftStorageKey(emailId, queuedMessage.conversationId);
                    if ((draftRevisionRef.current.get(queuedMessage.conversationId) || 0) ===
                        queuedMessage.draftRevision &&
                        sessionStorage.getItem(draftKey) === queuedMessage.message) {
                        sessionStorage.removeItem(draftKey);
                        if (currEmailIDRef.current === queuedMessage.conversationId &&
                            messageRef.current === queuedMessage.message) {
                            setMessageDraft('', queuedMessage.conversationId, false);
                        }
                    }

                    setChats((previousChats) => {
                        const currentChat = previousChats[queuedMessage.conversationId] || {
                            messages: [],
                            lastMessage: {},
                            unreadMessages: 0
                        };
                        const messages = currentChat.messages || [];
                        const messageExists = messages.some(
                            (item) => String(item.messageId) === queuedMessage.messageId
                        );
                        const updatedMessages = messageExists
                            ? messages.map((item) => String(item.messageId) === queuedMessage.messageId
                                ? { ...item, sending: false }
                                : item)
                            : [...messages, { ...queuedMessage.optimisticMessage, sending: false }];
                        const updatedChat = {
                            ...currentChat,
                            messages: updatedMessages,
                            lastMessage: {
                                side: 'me',
                                message: queuedMessage.message,
                                time: queuedMessage.timestamp,
                                createdAt: queuedMessage.optimisticMessage.createdAt
                            }
                        };

                        if (queuedMessage.conversationType === 'group') {
                            updatedChat.messageIds = new Set(currentChat.messageIds || []);
                            updatedChat.messageIds.add(queuedMessage.messageId);
                        }

                        return {
                            ...previousChats,
                            [queuedMessage.conversationId]: updatedChat
                        };
                    });
                } catch (error) {
                    setChats((previousChats) => {
                        const currentChat = previousChats[queuedMessage.conversationId];
                        if (!currentChat) return previousChats;
                        return {
                            ...previousChats,
                            [queuedMessage.conversationId]: {
                                ...currentChat,
                                messages: (currentChat.messages || []).filter(
                                    (item) => String(item.messageId) !== queuedMessage.messageId
                                )
                            }
                        };
                    });
                    if (currEmailIDRef.current === queuedMessage.conversationId) {
                        setMessageDraft(
                            messageRef.current || queuedMessage.message,
                            queuedMessage.conversationId
                        );
                    }
                    toast.error(error.message || 'Message could not be sent. Please try again.');
                    sentMessageIds.current.delete(queuedMessage.messageId);
                }
            }
        } finally {
            isProcessingMessageQueueRef.current = false;
        }
    };

    const enqueueTextMessage = (event, conversationType) => {
        event.preventDefault();
        if (!message.trim() || !currEmailID) return;
        if (conversationType === 'group' && !chats[currEmailID]?.in) return;

        const messageText = message;
        const conversationId = currEmailID;
        const draftRevision = draftRevisionRef.current.get(conversationId) || 0;
        const messageId = createMessageId();
        const timestamp = new Date().toISOString();
        const replySnapshot = replyTarget ? {
            messageId: replyTarget.messageId,
            senderName: replyTarget.senderName,
            message: replyTarget.message
        } : undefined;
        const optimisticMessage = {
            side: 'me',
            messageId,
            message: messageText,
            time: timestamp,
            createdAt: timestamp,
            type: conversationType === 'group' ? 'Normal Message' : 'text',
            isSeen: false,
            sending: true,
            replyTo: replySnapshot
        };
        const payload = conversationType === 'group'
            ? {
                messageId,
                groupName: conversationId,
                message: messageText,
                time: timestamp,
                type: 'Normal Message',
                replyToMessageId: replySnapshot?.messageId
            }
            : {
                messageId,
                receiver: conversationId,
                message: messageText,
                time: timestamp,
                type: 'text',
                replyToMessageId: replySnapshot?.messageId
            };

        sentMessageIds.current.add(messageId);
        setChats((previousChats) => {
            const currentChat = previousChats[conversationId] || { messages: [], lastMessage: {} };
            const messages = currentChat.messages || [];
            if (messages.some((item) => String(item.messageId) === messageId)) return previousChats;
            return {
                ...previousChats,
                [conversationId]: {
                    ...currentChat,
                    messages: [...messages, optimisticMessage]
                }
            };
        });
        messageSendQueueRef.current.push({
            conversationType,
            conversationId,
            messageId,
            message: messageText,
            draftRevision,
            timestamp,
            optimisticMessage,
            payload
        });
        setMessageDraft('', conversationId, false);
        setReplyTarget(null);
        void processMessageSendQueue();
    };

    const sendHandler = (event) => enqueueTextMessage(event, 'direct');
    const sendGroupMessage = (event) => enqueueTextMessage(event, 'group');

    const changeHandler = (e) => {
        const tempMessage=e.target.value;
        tempMessage.trim();
        setMessageDraft(tempMessage);
    };

    const onEmojiClick = (emojiObject) => {
        if (editingMessage) {
            setEditingMessage((previous) => previous
                ? { ...previous, text: `${previous.text}${emojiObject.emoji}` }
                : previous);
            return;
        }
        setMessageDraft(`${messageRef.current}${emojiObject.emoji}`);
    };

    const roomChangeHandler = (e) => {
        setReceiverEmailID(e.target.value);
    };

    const getUserInfo = async (email)=> {

        try {
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/checkUser`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ emailId: email })
            });

            const data = await response.json();
            
            setChats((prevChats) => {
                const updatedChats = { ...prevChats };
    
                if (updatedChats[email]) {
                    updatedChats[email].profilePhoto = data.response.profilePhoto;
                }
    
                return updatedChats;
            });

        } catch (error) {
            logClient('error', 'chat.user_lookup.failed', { error });
        }
        
    }

    const startChatHandler = async (e) => {
        e.preventDefault();
        if (receiverEmailID !== '') {
            if(receiverEmailID===emailId){
                toast.error("It's Your email !!!");
                return;
            }
            try {
                const response = await authenticatedFetch(`${BackendUrl}/api/v1/checkUser`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ emailId: receiverEmailID })
                });

                const data = await response.json();
                if (data.success) {
                    toast.success(`${data.message}`);
                    preserveScrollRef.current = null;
                    setCurrEmailID(receiverEmailID);
                    loadConversationHistory(
                        receiverEmailID,
                        null,
                        'direct'
                    );
                     // Store the userName in chats if the email doesn't exist yet
                    setChats((prevChats) => {
                        const updatedChats = { ...prevChats };
                        if (!updatedChats[receiverEmailID]) {
                            updatedChats[receiverEmailID] = { messages: [], lastMessage: {}, fullName: data.response.fullName,profilePhoto:data.response.profilePhoto,unreadMessages:0 };
                        }
                        return updatedChats;
                    });

                    // Automatically hide chat list and show chat area on small screens
                    if (isSmallScreen) {
                        setShowChatList(false);
                    }
                } else {
                    toast.error(`${data.message}`);
                }
            } catch (error) {
                logClient('error', 'chat.user_lookup.failed', { error });
            }
            setReceiverEmailID('');
        }
    };

    const currentEmailHandler = (email) => {
        preserveScrollRef.current = null;
        setCurrEmailID(email);
        const conversationType = chats[email]?.type === 'Group' ? 'group' : 'direct';
        loadConversationHistory(email, null, conversationType);

        if (isSmallScreen) {
            setShowChatList(false);  // Hide chat list on small screens when a chat is selected
        }
    };

    const loadConversationHistory = async (
        conversationId,
        before = null,
        knownConversationType = null
    ) => {
        if (!conversationId) return;
        if (!before && historyLoadedRef.current.has(conversationId)) return;
        const conversationType = knownConversationType ||
            (chats[conversationId]?.type === 'Group' ? 'group' : 'direct');
        const requestKey = `${conversationType}:${conversationId}:${before || 'latest'}`;
        if (historyRequestRef.current.has(requestKey)) return;
        historyRequestRef.current.add(requestKey);
        setHistoryLoading((previous) => ({ ...previous, [conversationId]: true }));

        try {
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/messages/history`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ conversationType, conversationId, before, limit: 30 })
            });
            const data = await response.json();
            if (!response.ok || !data.success) {
                throw new Error(data.message || 'Unable to load message history');
            }

            const page = (data.messages || []).map((storedMessage) => ({
                messageId: storedMessage.messageId,
                side: storedMessage.senderId === emailId ? 'me' : undefined,
                sender: storedMessage.senderId === emailId ? undefined : storedMessage.senderName,
                senderEmail: storedMessage.senderId,
                message: storedMessage.message,
                time: storedMessage.time,
                type: storedMessage.type,
                isSeen: storedMessage.isSeen,
                deliveredAt: storedMessage.deliveredAt,
                createdAt: storedMessage.createdAt,
                editedAt: storedMessage.editedAt,
                replyTo: storedMessage.replyTo,
                reactions: storedMessage.reactions || [],
                isDeleted: storedMessage.isDeleted || false
            }));

            setChats((previousChats) => {
                const currentChat = previousChats[conversationId] || {
                    messages: [],
                    lastMessage: {},
                    unreadMessages: 0
                };
                const messages = before
                    ? mergeMessages(page, currentChat.messages || [])
                    : mergeMessages(currentChat.messages || [], page);
                const latestMessage = messages[messages.length - 1];
                return {
                    ...previousChats,
                    [conversationId]: {
                        ...currentChat,
                        messages,
                        lastMessage: latestMessage
                            ? {
                                message: latestMessage.message,
                                time: latestMessage.time,
                                createdAt: latestMessage.createdAt
                            }
                            : currentChat.lastMessage
                    }
                };
            });
            setHistoryPagination((previous) => ({
                ...previous,
                [conversationId]: {
                    hasMore: Boolean(data.hasMore),
                    cursor: data.nextCursor || null
                }
            }));
            if (!before) historyLoadedRef.current.add(conversationId);
        } catch (error) {
            logClient('error', 'chat.history.load_failed', { error });
            toast.error(error.message || 'Unable to load message history');
        } finally {
            historyRequestRef.current.delete(requestKey);
            setHistoryLoading((previous) => ({ ...previous, [conversationId]: false }));
        }
    };

    useEffect(() => {
        if (currEmailID && chats[currEmailID] && !historyLoadedRef.current.has(currEmailID)) {
            loadConversationHistory(currEmailID);
        }
    }, [currEmailID, chats]);

    const loadOlderMessages = () => {
        const pagination = historyPagination[currEmailID];
        if (!pagination?.hasMore || !pagination.cursor || historyLoading[currEmailID]) return;

        const messageList = messageListRef.current;
        preserveScrollRef.current = messageList
            ? { height: messageList.scrollHeight, top: messageList.scrollTop }
            : null;
        loadConversationHistory(currEmailID, pagination.cursor);
    };

    const handleMessageListScroll = (event) => {
        const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
        isNearBottomRef.current = scrollHeight - clientHeight - scrollTop <= 100;
        if (event.currentTarget.scrollTop <= 40) {
            loadOlderMessages();
        }
    };

    const handleCloseGroupForm = () => {
        setopenGroupForm(false);
    };

    const newMemberChangeHandler = (e) => {
        setnewMember(e.target.value);
    }

    useLayoutEffect(() => {
        const scrollPosition = preserveScrollRef.current;
        if (!scrollPosition || !messageListRef.current) return;
        const messageList = messageListRef.current;
        messageList.scrollTop = scrollPosition.top + (messageList.scrollHeight - scrollPosition.height);
        preserveScrollRef.current = null;
    }, [currEmailID, chats[currEmailID]?.messages]);

    useLayoutEffect(() => {
        const previous = previousVisibleMessagesRef.current;
        const messages = chats[currEmailID]?.messages || [];
        const lastMessage = messages[messages.length - 1];
        const lastMessageId = lastMessage?.messageId === undefined
            ? lastMessage
            : String(lastMessage.messageId);
        const conversationChanged = previous.conversationId !== currEmailID;
        const newestMessageChanged = previous.lastMessageId !== lastMessageId;

        if (conversationChanged) {
            isNearBottomRef.current = true;
        }
        if (messageListRef.current && (conversationChanged ||
            (newestMessageChanged && isNearBottomRef.current))) {
            messageListRef.current.scrollTop = messageListRef.current.scrollHeight;
        }

        previousVisibleMessagesRef.current = {
            conversationId: currEmailID,
            lastMessageId
        };
    }, [currEmailID, chats[currEmailID]?.messages]);

    useEffect(() => {
        const chatSummaries = toChatSummaries(chats);
        localStorage.setItem(`${emailId}`, JSON.stringify(chatSummaries));
    }, [chats, emailId])

    useEffect(() => {
        if (!chatSummariesReady) return undefined;

        const chatSummaries = toChatSummaries(chats);
        const snapshotKey = JSON.stringify([emailId, chatSummaries]);
        if (snapshotKey === lastScheduledSummarySnapshotRef.current) return undefined;

        lastScheduledSummarySnapshotRef.current = snapshotKey;
        scheduleChatSummarySync(chatSummaries);
        return undefined;
    }, [chats, emailId, chatSummariesReady, scheduleChatSummarySync]);

    useEffect(() => {
        const retryPendingSync = () => {
            const sync = chatSummarySyncRef.current;
            if (!sync.pending || sync.inFlight) return;
            sync.retryCount = 0;
            void flushChatSummarySyncRef.current?.(true);
        };

        window.addEventListener('online', retryPendingSync);
        return () => window.removeEventListener('online', retryPendingSync);
    }, []);

    useEffect(() => {
        if (currEmailID) {
            activeConversationToRestoreRef.current = null;
            return;
        }
        if (!chatSummariesReady) return;

        const savedConversationId = activeConversationToRestoreRef.current;
        if (!savedConversationId) return;
        activeConversationToRestoreRef.current = null;

        if (chats[savedConversationId]) {
            setCurrEmailID(savedConversationId);
            if (isSmallScreen) setShowChatList(false);
        } else {
            sessionStorage.removeItem(getActiveConversationStorageKey(emailId));
        }
    }, [chatSummariesReady, chats, currEmailID, emailId, isSmallScreen]);

    useEffect(() => {
        if (!currEmailID) return;
        sessionStorage.setItem(getActiveConversationStorageKey(emailId), currEmailID);
        const draft = sessionStorage.getItem(getMessageDraftStorageKey(emailId, currEmailID)) || '';
        setMessageDraft(draft, currEmailID, false);
    }, [currEmailID, emailId, setMessageDraft]);

    useEffect(() => {
        // If emailFromUrl exists, add it to the members list when the component mounts
        if (emailId && !groupFormData.members.includes(emailId)) {
          setGroupFormData((prevData) => ({
            ...prevData,
            members: [...prevData.members, emailId]
          }));
        }
    }, [emailId]);
    
    useEffect(() => {
        if (currEmailID && chats[currEmailID]) {
            // Check if it's a Group and if there are unread messages
            if (chats[currEmailID]?.type === 'Group' && chats[currEmailID]?.unreadMessages > 0) {
                setChats(prevChats => {
                    const updatedMessages = [...prevChats[currEmailID].messages];
                    
                    // Only update if unreadMessages count is greater than 0
                    if (prevChats[currEmailID].unreadMessages > 0) {
                        return {
                            ...prevChats,
                            [currEmailID]: {
                                ...prevChats[currEmailID],
                                unreadMessages: 0,
                                messages: updatedMessages
                            }
                        };
                    }
    
                    return prevChats; // No changes to apply
                });
            } else {
                const allMessages = chats[currEmailID].messages || [];
    
                // Filter unread messages that are received (not sent by 'me')
                const unreadMessages = allMessages.filter(
                    message => message.isSeen === false && message.side !== 'me'
                );
    
                let numOfUnreadMessage = chats[currEmailID].unreadMessages - unreadMessages.length;
                numOfUnreadMessage = Math.max(numOfUnreadMessage, 0);
    
                // Only update if there are unread messages
                if (unreadMessages.length > 0) {
                    unreadMessages.forEach(message => {
                        const messageId = message.messageId;
    
                        // Emit seen update for unread received messages
                        socket.emit('seenUpdate', { messageId, receiver: currEmailID, sender: emailId });
    
                        // Update `isSeen` locally after emitting to prevent re-emitting
                        setChats(prevChats => {
                            const updatedMessages = [...prevChats[currEmailID].messages];
                            const messageIndex = updatedMessages.findIndex(msg => msg.messageId === messageId);
    
                            if (messageIndex !== -1) {
                                updatedMessages[messageIndex] = {
                                    ...updatedMessages[messageIndex],
                                    isSeen: true
                                };
                            }
    
                            // Only update if the messages are actually changed
                            if (prevChats[currEmailID].unreadMessages !== numOfUnreadMessage) {
                                return {
                                    ...prevChats,
                                    [currEmailID]: {
                                        ...prevChats[currEmailID],
                                        unreadMessages: numOfUnreadMessage,
                                        messages: updatedMessages
                                    }
                                };
                            }
    
                            return prevChats; // No changes to apply
                        });
                    });
                }
            }
        }
    }, [currEmailID, chats, emailId, socket]);
    
    const toggleChatList = () => {
        setCurrEmailID();
        setShowChatList(true);
    };

    const handleGroupNameChange = (event) => {
        // setIsGroupNameVerified(false);
        setGroupFormData({ ...groupFormData, groupName: event.target.value });
    };

    const handleEmailInputChange = (event) => {
        setEmailInput(event.target.value);
    };

    const handleAddMember = async () => {
        if(!groupFormData.members.includes(emailInput)){
            try {
                // Call the backend API to check if the email exists
                const response = await authenticatedFetch(`${BackendUrl}/api/v1/checkUser`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ emailId: emailInput })
                });
          
                const result = await response.json();
                
                if (result.success) {
                  // If user exists, add to the members list
                  setGroupFormData((prevData) => ({
                    ...prevData,
                    members: [...prevData.members, emailInput]
                  }));
                  setEmailInput('');
                  setError('');
                } else {
                  setError('User does not exist');
                }
            } catch (error) {
                logClient('error', 'chat.user_check.failed', { error });
                setError('Error checking user');
            }
        }
        else{
            setError('User already added');
        }
        
    }; 

    const handleRemoveMember = (emailToRemove) => {
        if(emailToRemove!==emailId){
            setGroupFormData((prevData) => ({
                ...prevData,
                members: prevData.members.filter((email) => email !== emailToRemove)
            }));
            setError('');
        }
        else{
            setError("You have to join..")
        }
        
        
    };
    
    const handleCreateGroup = async () => {
        setLoading(true);

        if(groupFormData.groupName.trim() && groupFormData.members.length>2){

            // join all members in same group
            const groupName = groupFormData.groupName.trim();
            const members = groupFormData.members;
            const admins = groupFormData.admins;

            // db call for store group data
            try {
                const response = await authenticatedFetch(`${BackendUrl}/api/v1/createGroup`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(
                        { 
                            groupName: groupName,
                            members:members,
                            groupProfilePic:`https://api.dicebear.com/9.x/initials/svg?seed=${groupName}`,
                            admins: admins
                        })
                });
            
                const result = await response.json();
                if(result.success){
                    setChats((prevChats) => {
                        const updatedChats = { ...prevChats };
                        if (!updatedChats[result.group._id]) {
                            updatedChats[result.group._id] = {type:'Group',messages: [], lastMessage: {}, fullName:result.group.groupName,profilePhoto:result.group.
                            groupProfilePic,groupId:result.group._id,
                            members:result.group.members,
                            unreadMessages:0 ,
                            in:true, 
                            messageIds: new Set([]) };
                        }
                        return updatedChats;
                    });
        
                    setallRooms((prevRooms) => {
                        const updatedRooms = { ...prevRooms };
        
                        // Get the next index (numeric key)
                        const nextIndex = Object.keys(updatedRooms).length;
        
                        // Add the new email/groupName at the next index
                        updatedRooms[nextIndex] = result.group._id;
        
                        return updatedRooms;
                    });

                    Object.entries(members).map(([key,emailid])=>{
                        if(emailid!==emailId){
                            socket.emit('notify', {
                                emailId:emailid,
                                groupId:result.group._id,
                                groupName:groupName
                            });
                        }
                    });

                    toast.success(`${result.message}`)

                }

                else{
                    toast.error(`${result.message}`);
                }

            } catch (error) {
                toast.error('Something Went Wrong');
            }

            setEmailInput('');
            setError('');
            setGroupFormData({
                groupName: '',
                members: [emailId]
            });

            setLoading(false);
            handleCloseGroupForm();
        }
        else {
            setError('Add more members...')
            setLoading(false);
        }
       
    };

    const handleFetchUserInfo = async (email) =>{
        setprofileSkeleton(true);

        try {
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/checkUser`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ emailId: email })
            });

            const data = await response.json();

            if(data.success){
                setuserDetails({
                    fullName:data.response.fullName,
                    userName:data.response.userName,
                    emailID:data.response.emailId,
                    profilePic:data.response.profilePhoto,
                })
                setprofileDetails(true);
            }
            else{
                toast.error(`${data.message}`);
            }

        } catch (error) {
            toast.error(`${error}`);
        }

        setprofileSkeleton(false);
    }

    const handleFetchGroupInfo = async (groupId) =>{
        setprofileSkeleton(true);

        try {
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/fetchGroupInfo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: groupId })
            });

            const data = await response.json();

            if(data.success){
                const adminSet = new Set(data.response.admins);
                setuserDetails({
                    fullName:data.response.groupName,
                    profilePic:data.response.groupProfilePic,
                    members:data.response.members,
                    created:data.response.createdAt,
                    updated:data.response.updatedAt,
                    adminSet:adminSet
                })
                setprofileDetails(true);
            }
            else{
                toast.error(`${data.message}`);
            }

        } catch (error) {
            toast.error(`${error}`);
        }

        setprofileSkeleton(false);
    }

    const addMemberHandler = async () => {
        // first find new member is in db or not
        try {
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/checkUser`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ emailId: newMember })
            });

            const data = await response.json();

            // check group id and is the user is already in group
            const response2 = await authenticatedFetch(`${BackendUrl}/api/v1/fetchGroupInfo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: currEmailID })
            });

            const data2 = await response2.json();
            if(!data2.success){
                toast.error(`${data2.message}`);
                setnewMember('');
                return;
            }
            else{
                // check user is already added or not
                if(data2.response.members.includes(newMember)){
                    toast.success("User added already");
                    setnewMember('');
                    return;
                }
            }
            if(data.success){
                try {
                    const response = await authenticatedFetch(`${BackendUrl}/api/v1/addMember`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ groupId: currEmailID, newMember: newMember })
                    });
        
                    const data = await response.json();
                    
                    if(data.success){
                        const timestamp = new Date().toISOString();

                        await deliverGroupMessage({
                            messageId: createMessageId(),
                            groupName: currEmailID,
                            message: `${newMember} added by ${emailId}`,
                            time: timestamp,
                            type: 'AlertMessage'
                        });
                        toast.success(`${data.message}`);
                    }
                    else{
                        toast.error(`${data.message}`);
                    }
        
                } catch (error) {
                    toast.error(`${error}`);
                }
            }
            else{
                toast.error("User not exists");
            }
            setnewMember('');
        } catch (error) {
            setnewMember();
            toast.error(`${error}`);
        }
    }

    const removeMemberHandler = async () => {
        // first find member is in db or not
        try {
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/checkUser`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ emailId: newMember })
            });

            const data = await response.json();

            // check group id and is the user is in group or not
            const response2 = await authenticatedFetch(`${BackendUrl}/api/v1/fetchGroupInfo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: currEmailID })
            });

            const data2 = await response2.json();
            if(!data2.success){
                toast.error(`${data2.message}`);
                setnewMember('');
                return;
            }
            else{
                // check user is already added or not
                if(!data2.response.members.includes(newMember)){
                    toast.success("User removed already");
                    setnewMember('');
                    return;
                }
            }
            if(data.success){
                try {
                    const response = await authenticatedFetch(`${BackendUrl}/api/v1/removeMember`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ groupId: currEmailID, member: newMember })
                    });
        
                    const data = await response.json();
                    
                    if(data.success){
                        toast.success(`${data.message}`);
                    }
                    else{
                        toast.error(`${data.message}`);
                    }
        
                } catch (error) {
                    toast.error(`${error}`);
                }
            }
            else{
                toast.error("User is not exist");
            }
            setnewMember('');
        } catch (error) {
            setnewMember();
            toast.error(`${error}`);
        } 
    }

    const leftGroupHandler = async () => {
        // first find member is in db or not
        try {
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/checkUser`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ emailId: emailId })
            });

            const data = await response.json();

            // check group id and is the user is in group or not
            const response2 = await authenticatedFetch(`${BackendUrl}/api/v1/fetchGroupInfo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: currEmailID })
            });

            const data2 = await response2.json();
            if(!data2.success){
                toast.error(`${data2.message}`);
                return;
            }
            else{
                // check user is already added or not
                if(!data2.response.members.includes(emailId)){
                    toast.success("User removed already");
                    return;
                }
            }
            if(data.success){
                try {
                    const response = await authenticatedFetch(`${BackendUrl}/api/v1/removeMember`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ groupId: currEmailID, member: emailId })
                    });
        
                    const data = await response.json();
                    
                    if(data.success){
                        toast.success(`${data.message}`);
                    }
                    else{
                        toast.error(`${data.message}`);
                    }
        
                } catch (error) {
                    toast.error(`${error}`);
                }
            }
            else{
                toast.error("User is not exist");
            }
            setnewMember('');
        } catch (error) {
            setnewMember();
            toast.error(`${error}`);
        } 
    }

    const makeAdminHandler = async () => {
        try {
            // check user is in group or not
            const response1 = await authenticatedFetch(`${BackendUrl}/api/v1/fetchGroupInfo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: currEmailID })
            });

            const data1 = await response1.json();
            if(!data1.success){
                toast.error(`${data1.message}`);
                setnewMember('');
                return;
            }
            else{
                // check user is already added or not
                if(data1.response.members.includes(newMember) && !data1.response.admins.includes(newMember)){
                   try {
                        const response = await authenticatedFetch(`${BackendUrl}/api/v1/makeAdmin`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ groupId:currEmailID,userId: newMember })
                        });
            
                        const data = await response.json();
            
                        if(!data.success){
                            toast.error("Can't make admin");
                        }
                        else{
                            toast.success("Done");
                        }
                   } catch (error) {
                        logClient('error', 'chat.group_action.failed', { error });
                   }
                   
                }else{
                    toast.error("Can't make admin");
                }
            }
            setnewMember('');
 
        } catch (error) {
            logClient('error', 'chat.group_action.failed', { error });
        }
    }

    const removeAdminHandler = async () => {
        try {
            // check user is in group or not
            const response1 = await authenticatedFetch(`${BackendUrl}/api/v1/fetchGroupInfo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: currEmailID })
            });

            const data1 = await response1.json();
            if(!data1.success){
                toast.error(`${data1.message}`);
                setnewMember('');
                return;
            }
            else{
                // check user is already added or not
                if(data1.response.admins.includes(newMember)){
                   try {
                        const response = await authenticatedFetch(`${BackendUrl}/api/v1/removeAdmin`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ groupId:currEmailID,userId: newMember })
                        });
            
                        const data = await response.json();
            
                        if(!data.success){
                            toast.error("Can't remove from admin");
                        }
                        else{
                            toast.success("Done");
                        }
                   } catch (error) {
                        logClient('error', 'chat.group_action.failed', { error });
                   }
                   
                }
                else{
                    toast.error("Can't make admin");
                }
            }
            setnewMember('');
 
        } catch (error) {
            logClient('error', 'chat.group_action.failed', { error });
        }
    }

    const fileUploadHandler = async(event) => {
        setIsUploading(true);
        const file = event.target.files?.[0];
        if (!file || !currEmailID) {
            setIsUploading(false);
            return;
        }
        if (file.size > 5 * 1024 * 1024) {
            toast.error('File size exceeds 5MB!');
            setIsUploading(false);
            return;
        }
        if (file) {
            
            const formData = new FormData();
            formData.append('file', file);

            // make backend call and recieve url will set on profilePic
            try {
                const response = await authenticatedFetch(`${BackendUrl}/api/v1/fileUpload`, {
                    method: 'POST',
                    body: formData,
                });
        
                const data = await response.json();
                if (!response.ok || !data.success || !data.url) {
                    toast.error(data.message || 'File upload failed');
                    return;
                }

                const messageId = createMessageId();
                const timestamp = new Date().toISOString();
        
                if (!sentMessageIds.current.has(messageId)) {
                    sentMessageIds.current.add(messageId);
                    try {
                        await deliverDirectMessage({
                            messageId,
                            receiver: currEmailID,
                            message: data.url,
                            time: timestamp,
                            type: 'file'
                        });
                    } catch (error) {
                        toast.error(error.message || 'File could not be sent');
                        sentMessageIds.current.delete(messageId);
                        return;
                    }
        
                    // Update chats state
                    setChats((prevChats) => {
                        const updatedChats = { ...prevChats };
                        if (!updatedChats[currEmailID]) {
                            updatedChats[currEmailID] = { messages: [], lastMessage: {},unreadMessages:0, status:'' };
                        }
        
                        const messageExists = updatedChats[currEmailID].messages.some(
                            (msg) => String(msg.messageId) === messageId
                        );
        
                        if(!messageExists){
                            updatedChats[currEmailID].messages.push({
                                side: 'me',
                                type: 'file',
                                messageId: messageId,
                                createdAt: timestamp,
                                message:  data.url,
                                time: timestamp,
                                isSeen: false
                            });
            
                            updatedChats[currEmailID].lastMessage = {
                                side: 'me',
                                message: message,
                                time: timestamp,
                                createdAt: timestamp
                            };
                        }
                        
                        // Clear message input immediately after sending
                        setMessageDraft('', currEmailID);
                        return updatedChats;
                    });
                }


            } catch (error) {
                logClient('error', 'chat.file_send.failed', { error });
                toast.error('File could not be uploaded or sent. Please try again.');
            }  finally {
                setIsUploading(false);
            }

        }
    }

    const groupFileUploadHandler = async(event) => {
        setIsUploading(true);
        const file = event.target.files?.[0];
        if (!file || !currEmailID) {
            setIsUploading(false);
            return;
        }
        if (file.size > 5 * 1024 * 1024) {
            toast.error('File size exceeds 5MB!');
            setIsUploading(false);
            return;
        }
        if (file) {
            
            const formData = new FormData();
            formData.append('file', file);

            // make backend call and recieve url will set on profilePic
            try {
                const response = await authenticatedFetch(`${BackendUrl}/api/v1/fileUpload`, {
                    method: 'POST',
                    body: formData,
                });
        
                const data = await response.json();
                if (!response.ok || !data.success || !data.url) {
                    toast.error(data.message || 'File upload failed');
                    return;
                }

                const messageId = createMessageId();
                const timestamp = new Date().toISOString();

                if (!sentMessageIds.current.has(messageId)) {
                    sentMessageIds.current.add(messageId);
                    try {
                        await deliverGroupMessage({
                            messageId,
                            groupName: currEmailID,
                            message: data.url,
                            time: timestamp,
                            type: 'file'
                        });
                    } catch (error) {
                        toast.error(error.message || 'File could not be sent');
                        sentMessageIds.current.delete(messageId);
                        return;
                    }

                    setChats((prevChats) => {
                        const updatedChats = { ...prevChats };
                        if (!updatedChats[currEmailID]) {
                            updatedChats[currEmailID] = { messages: [], lastMessage: {}, messageIds: new Set([]) };
                        }
                        updatedChats[currEmailID].messages ||= [];
                        updatedChats[currEmailID].messageIds ||= new Set();
                        const messageExists = updatedChats[currEmailID].messages.some(
                            (item) => String(item.messageId) === messageId
                        );
    
                        if(!messageExists){
                            updatedChats[currEmailID].messageIds.add(messageId);
                            updatedChats[currEmailID].messages.push({
                                side: 'me',
                                message: data.url,
                                time: timestamp,
                                type:'file',
                                messageId: messageId,
                                createdAt: timestamp,
                            });
        
                            updatedChats[currEmailID].lastMessage = {
                                side: 'me',
                                message: data.url,
                                time: timestamp,
                                createdAt: timestamp
                            };
                        }
                        
                        return updatedChats;
                    });

                }

            } catch (error) {
                logClient('error', 'chat.file_send.failed', { error });
            }  finally {
                setIsUploading(false);
            }

        }
    }

    const deleteGroupHandler = async () => {
        try {
            const response = await authenticatedFetch(`${BackendUrl}/api/v1/deleteGroup`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ groupId: currEmailID, userId: emailId })
            });
    
            const data = await response.json();

            if(data.success){
                toast.success(`${data.message}`);
            }
            else{
                toast.error(`${data.message}`);
            }
        } catch (error) {
            toast.error('Try again ...');
        }
    }

    const handleImageChange = async (event) => {
        setloadDp(true);
        const file = event.target.files?.[0];
        if (file) {

            const formData = new FormData();
            formData.append('file', file);
            formData.append('emailId', currEmailID);
            formData.append('type', 'Group');
            formData.append('prevURL', userDetails.profilePic);

            // make backend call and recieve url will set on profilePic
            try {
                const response = await authenticatedFetch(`${BackendUrl}/api/v1/imageUpload`, {
                    method: 'POST',
                    body: formData,
                });
        
                const data = await response.json();
                if (!response.ok || !data.success || !data.response) {
                    throw new Error(data.message || 'Image upload failed');
                }

                setuserData((prevData) => ({
                    ...prevData,
                    profilePic:data.response
                }));

                enqueueSnackbar('Profile picture updated!', { variant: 'success' });

            } catch (error) {
                enqueueSnackbar(error.message || 'Image upload failed', { variant: 'error' });
            }
        } else {
            setloadDp(false);
            return;
        }
            setloadDp(false);
    };

    const finishLogoutHandler = () => {
        if (logoutHandledRef.current) return;
        logoutHandledRef.current = true;
        logOutHandler();
    };

    const requestLogout = async () => {
        try {
            if (!chatSummariesReady) {
                toast.error('Your chat list is still loading. Please try again.');
                return;
            }
            if (!await flushChatSummarySync(true)) return;

            const response = await authenticatedFetch(`${BackendUrl}/api/v1/logout`, {
                method: 'POST'
            });
            const result = await response.json();
            if (response.ok && result.success) {
                clearStoredChatDrafts(emailId);
                finishLogoutHandler();
                return;
            }
            if (response.status === 401) {
                notifySessionExpired();
                return;
            }
            toast.error(result.message || 'Unable to log out. Please try again.');
        } catch (error) {
            logClient('error', 'auth.logout.failed', { error });
            toast.error('Unable to log out. Please try again.');
        }
    }

    const logOutHandlerFunction = () => {
        setLogoutDialogOpen(true);
    };

    const confirmLogoutHandler = async () => {
        if (logoutInProgress) return;
        logoutInProgressRef.current = true;
        setLogoutInProgress(true);
        try {
            await requestLogout();
        } finally {
            logoutInProgressRef.current = false;
            setLogoutInProgress(false);
        }
    };
    useEffect(() => {
        if (socket) {
            socket.on('receiveMessage', (data) => {
                const messageId = String(data.messageId);
                const isDuplicate = receiveMessageIds.current.has(messageId);
                receiveMessageIds.current.add(messageId);
                if (!isDuplicate) {
                    showBrowserNotification(
                        data.fullName || data.sender,
                        data.message,
                        messageId
                    );
                }

                setChats((prevChats) => {
                    const updatedChats = { ...prevChats };
                    if (!updatedChats[data.sender]) {
                        updatedChats[data.sender] = { messages: [], lastMessage: {}, profilePhoto:'', unreadMessages:0, in:true };
                    }
                    updatedChats[data.sender].messages ||= [];

                    const messageExists = updatedChats[data.sender].messages.some(
                        (existingMessage) => String(existingMessage.messageId) === messageId
                    );
                    if (messageExists) return updatedChats;

                    updatedChats[data.sender].fullName = data.fullName;
                    updatedChats[data.sender].unreadMessages = (updatedChats[data.sender].unreadMessages || 0) + 1;
                    updatedChats[data.sender].messages.push({
                        messageId,
                        sender: data.fullName,
                        senderEmail: data.senderEmail || data.sender,
                        message: data.message,
                        time: data.time,
                        type: data.type,
                        isSeen: data.isSeen,
                        createdAt: data.createdAt,
                        editedAt: data.editedAt,
                        replyTo: data.replyTo,
                        reactions: data.reactions || [],
                        isDeleted: data.isDeleted || false
                    });
                    updatedChats[data.sender].lastMessage = {
                        message: data.message,
                        time: data.time,
                        createdAt: data.createdAt
                    };
                    return updatedChats;
                });
                getUserInfo(data.sender);

                if (data.deliveryId) {
                    authenticatedFetch(`${BackendUrl}/api/v1/ackUndeliveredMessages`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ messageIds: [data.deliveryId] }),
                    }).then(async (response) => {
                        const acknowledgement = await response.json();
                        if (!response.ok || !acknowledgement.success) {
                            throw new Error(acknowledgement.message || 'Unable to acknowledge message');
                        }
                    }).catch((error) => {
                        logClient('error', 'message.delivery_ack.failed', { error });
                    });
                }
            });

            socket.on('addGroup',(data)=>{
                const groupName=data.groupName;
                const groupId=data.groupId;

                // add group name in room
                setallRooms((prevRooms) => {
                    const updatedRooms = { ...prevRooms };
    
                    // Get the next index (numeric key)
                    const nextIndex = Object.keys(updatedRooms).length;
    
                    // Add the new email/groupName at the next index
                    updatedRooms[nextIndex] = data.groupId;
    
                    return updatedRooms;
                });

                // add in chats
                setChats((prevChats) => {
                    // later dp will fetched from db
                    const updatedChats = { ...prevChats };
                    if (!updatedChats[groupId]) {
                        updatedChats[groupId] = {type:'Group',messages: [], lastMessage: {}, fullName:groupName,groupId:groupId,profilePhoto:`https://api.dicebear.com/9.x/initials/svg?seed=${groupName}`,unreadMessages:0,
                        members:'',in:true, messageIds: new Set([])  };
                    }
                    return updatedChats;
                });

            })

            socket.on('receiveGroupMessage',(data) => {
                const messageId = String(data.messageId);
                const isDuplicate = receiveMessageIds.current.has(messageId);
                receiveMessageIds.current.add(messageId);
                if (!isDuplicate && data.sender !== emailId) {
                    showBrowserNotification(
                        data.fullName || 'Group message',
                        data.message,
                        messageId
                    );
                }
                setChats((prevChats) => {
                    const updatedChats = { ...prevChats };
                    if (!updatedChats[data.groupName]) return updatedChats;
                    const groupChat = updatedChats[data.groupName];
                    groupChat.messages ||= [];
                    const messageExists = groupChat.messages.some(
                        (existingMessage) => String(existingMessage.messageId) === messageId
                    );
                    if (messageExists) return updatedChats;

                    groupChat.unreadMessages = (groupChat.unreadMessages || 0) + 1;
                    groupChat.messages.push({
                        messageId,
                        side: data.sender === emailId ? 'me' : undefined,
                        sender: data.sender === emailId ? undefined : data.fullName,
                        senderEmail: data.senderEmail || data.sender,
                        message: data.message,
                        time: data.time,
                        type: data.type,
                        createdAt: data.createdAt,
                        editedAt: data.editedAt,
                        replyTo: data.replyTo,
                        reactions: data.reactions || [],
                        isDeleted: data.isDeleted || false
                    });
                    groupChat.lastMessage = {
                        message: data.message,
                        time: data.time,
                        createdAt: data.createdAt
                    };
                    return updatedChats;
                });
                
            })

            socket.on('messageReactionsUpdated', (data) => {
                setChats((previous) => ({
                    ...previous,
                    [data.conversationId]: {
                        ...previous[data.conversationId],
                        messages: (previous[data.conversationId]?.messages || []).map((item) =>
                            String(item.messageId) === String(data.messageId)
                                ? { ...item, reactions: data.reactions || [] }
                                : item
                        )
                    }
                }));
            });

            socket.on('messageModerated', (data) => {
                setChats((previous) => ({
                    ...previous,
                    [data.conversationId]: {
                        ...previous[data.conversationId],
                        messages: (previous[data.conversationId]?.messages || []).map((item) =>
                            String(item.messageId) === String(data.messageId)
                                ? {
                                    ...item,
                                    message: data.message,
                                    isDeleted: data.isDeleted,
                                    reactions: data.reactions || []
                                }
                                : item
                        )
                    }
                }));
            });

            socket.on('messageEdited', (data) => {
                setChats((previous) => applyEditedMessage(previous, data));
            });

            socket.on('messageReplyRedacted', (data) => {
                setChats((previous) => ({
                    ...previous,
                    [data.conversationId]: {
                        ...previous[data.conversationId],
                        messages: (previous[data.conversationId]?.messages || []).map((item) =>
                            String(item.replyTo?.messageId) === String(data.repliedToMessageId)
                                ? {
                                    ...item,
                                    replyTo: { ...item.replyTo, message: 'This message was deleted' }
                                }
                                : item
                        )
                    }
                }));
            });

            socket.on('currStatus',(data) => {
                setChats((prevChats) => {
                    const updatedChats = { ...prevChats };
                    if (updatedChats[data.userId]) {
                        updatedChats[data.userId].status = data.status;
                    }
                    return updatedChats;
                });
            })

            socket.on('disableGroup', (data) => {
                setallRooms((prevRooms)=> {
                    const updatedRooms = {...prevRooms};
                    const indexToRemove = Object.keys(updatedRooms).find(
                        (key) => updatedRooms[key] === data.groupName
                    );
                
                    // Remove the groupId if it exists in updatedRooms
                    if (indexToRemove !== undefined) {
                        delete updatedRooms[indexToRemove];
                    }
                
                    return updatedRooms;
                })

                setChats((prevChats) => {
                    const updatedChats = {...prevChats};
                    if(updatedChats[data.groupName]){
                        updatedChats[data.groupName].in=false;
                    }
                    return updatedChats;
                })
            })

            return () => {
                socket.off('receiveMessage');
                socket.off('addGroup');
                socket.off('receiveGroupMessage');
                socket.off('messageReactionsUpdated');
                socket.off('messageModerated');
                socket.off('messageReplyRedacted');
                socket.off('currStatus');
                socket.off('disableGroup');
            };
        }
    }, [socket, emailId]);

    useEffect( () => {     
        if (currEmailID && chats[currEmailID]) {
            if(chats[currEmailID].type===undefined || chats[currEmailID]?.type!=='Group'){
                // socket.emit('status',{
                //     sender: currEmailID,
                //     receiver: emailId
                // });
                const userStatusUpadte = async (currEmailID) => {
                    try {
                        const response = await authenticatedFetch(`${BackendUrl}/api/v1/checkUser`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ emailId: currEmailID }),
                        });
                        const data = await response.json();
                        
                        // update it
                        setChats((prevChats) => {
                            const updatedChats = { ...prevChats };
                            if(updatedChats[currEmailID]){
                                updatedChats[currEmailID].status=data.response.currStatus;
                                updatedChats[currEmailID].profilePhoto=data.response.profilePhoto;
                            }
                            return updatedChats;
                        })
                    } catch (error) {
                        logClient('error', 'chat.read_receipt.failed', { error });
                    }
                }

                userStatusUpadte(currEmailID);
                
            }
            
        }
    }, [currEmailID])
    
    useEffect(() => {
        if (!socket) return undefined;

        const updateMessageStatus = (conversationId, messageId, status) => {
            if (!conversationId || messageId === undefined || messageId === null) return;
            setChats((previousChats) => {
                const chat = previousChats[conversationId];
                if (!chat) return previousChats;
                let matched = false;
                const messages = (chat.messages || []).map((item) => {
                    if (String(item.messageId) !== String(messageId)) return item;
                    matched = true;
                    return { ...item, ...status };
                });
                if (!matched) return previousChats;
                return {
                    ...previousChats,
                    [conversationId]: { ...chat, messages }
                };
            });
        };
        const handleMessageRead = (data) => {
            updateMessageStatus(data.conversationId || data.sender, data.messageId, { isSeen: true });
        };
        const handleMessageDelivered = (data) => {
            updateMessageStatus(data.conversationId, data.messageId, {
                ...(data.deliveredAt ? { deliveredAt: data.deliveredAt } : {}),
                delivered: true
            });
        };

        socket.on('updateMessage', handleMessageRead);
        socket.on('messageDelivered', handleMessageDelivered);
        return () => {
            socket.off('updateMessage', handleMessageRead);
            socket.off('messageDelivered', handleMessageDelivered);
        };
    }, [socket]);

    useEffect(() => {
      if(socket){
    
        localStorage.setItem(`${emailId}Rooms`, JSON.stringify(allRooms));

        // add user to all room in allRooms
        Object.values(allRooms).forEach((roomId) => {
            socket.emit('joinRoom', { roomId });
        });
      }   
    }, [socket, allRooms, emailId])
    
    if(mainPageLoad){
        return (
            <Box
                className="connekt-chat-loading"
                role="status"
                aria-label="Loading your conversations"
            >
                <div className={`connekt-loading-frame ${isSmallScreen ? 'is-mobile' : ''}`}>
                    <aside className="connekt-loading-sidebar">
                        <div className="connekt-loading-brand">
                            <div className="connekt-loading-brand-mark">C</div>
                            <div>
                                <p>Connekt</p>
                                <span>Good conversations start here</span>
                            </div>
                        </div>

                        <Skeleton className="connekt-loading-search" variant="rounded" animation="wave" />

                        <div className="connekt-loading-section-title">
                            <span>Your conversations</span>
                            <Skeleton variant="rounded" animation="wave" width={28} height={18} />
                        </div>

                        {Array.from({ length: 5 }, (_, index) => (
                            <div
                                className={`connekt-loading-chat-row ${index === 0 ? 'is-active' : ''}`}
                                key={index}
                            >
                                <Skeleton variant="circular" animation="wave" width={42} height={42} />
                                <div className="connekt-loading-chat-copy">
                                    <Skeleton variant="text" animation="wave" width={`${42 + (index % 3) * 12}%`} />
                                    <Skeleton variant="text" animation="wave" width={`${58 + (index % 2) * 12}%`} />
                                </div>
                                {index === 1 && <span className="connekt-loading-unread" />}
                            </div>
                        ))}

                        <div className="connekt-loading-sidebar-note">
                            <span className="connekt-loading-live-dot" />
                            <span>Syncing your conversations</span>
                        </div>
                    </aside>

                    {!isSmallScreen && (
                    <main className="connekt-loading-main">
                        <header className="connekt-loading-header">
                            <Skeleton variant="circular" animation="wave" width={44} height={44} />
                            <div className="connekt-loading-header-copy">
                                <Skeleton variant="text" animation="wave" width={150} />
                                <Skeleton variant="text" animation="wave" width={92} />
                            </div>
                            <div className="connekt-loading-connection">
                                <span className="connekt-loading-live-dot" />
                                Securely connecting
                            </div>
                        </header>

                        <div className="connekt-loading-messages" aria-hidden="true">
                            <div className="connekt-loading-day"><span>Today</span></div>
                            <div className="connekt-loading-message is-incoming">
                                <Skeleton variant="rounded" animation="wave" width={210} height={52} />
                            </div>
                            <div className="connekt-loading-message is-outgoing">
                                <Skeleton variant="rounded" animation="wave" width={260} height={66} />
                            </div>
                            <div className="connekt-loading-message is-incoming">
                                <Skeleton variant="rounded" animation="wave" width={168} height={48} />
                            </div>
                            <div className="connekt-loading-message is-outgoing">
                                <Skeleton variant="rounded" animation="wave" width={196} height={52} />
                            </div>
                        </div>

                        <div className="connekt-loading-composer">
                            <Skeleton variant="circular" animation="wave" width={34} height={34} />
                            <Skeleton variant="rounded" animation="wave" height={46} />
                            <Skeleton variant="circular" animation="wave" width={38} height={38} />
                        </div>
                        <p className="connekt-loading-caption">Making space for a good conversation.</p>
                    </main>
                    )}
                </div>
            </Box>
        )
    }

return (
    <Container maxWidth={false} className="connekt-chat h-screen flex flex-col p-4">

        <div className="connekt-chat-layout flex h-full">

            {/* Left Side Chat List */}
            {(showChatList || !isSmallScreen) && (
                <div className="connekt-chat-sidebar">
                    <div className="connekt-chat-sidebar-tools">
                        <div className="connekt-sidebar-brand">
                            <span className="connekt-sidebar-brand-mark" aria-hidden="true">
                                <ForumOutlinedIcon />
                            </span>
                            <span className="connekt-sidebar-brand-copy">
                                <span className="connekt-sidebar-brand-name">Connekt</span>
                                <span className="connekt-sidebar-brand-tagline">Your space to connect</span>
                            </span>
                        </div>
                    </div>
                    
                    <form className="connekt-chat-search" onSubmit={startChatHandler}>
                        <TextField
                            id="standard-basic"
                            placeholder="Find someone by email"
                            margin='dense'
                            slotProps={{
                                input: {
                                    startAdornment: (
                                        <InputAdornment position="start">
                                            <SearchOutlinedIcon />
                                        </InputAdornment>
                                    ),
                                },
                                
                            }}
                            variant="outlined"
                            className="flex-grow"
                            type="email"
                            inputRef={searchUserInputRef}
                            value={receiverEmailID}
                            onChange={roomChangeHandler}
                            
                        />
                    </form>
                    <div className="connekt-sidebar-section-heading">
                        <div>
                            <p className="connekt-sidebar-heading">Messages</p>
                            <span>{Object.keys(chats || {}).length} conversations</span>
                        </div>
                        <Tooltip title="Create Group" placement="right">
                            <Button
                                className="connekt-new-group-button"
                                aria-label="Create a group"
                                onClick={() => setopenGroupForm(true)}
                            >
                                <GroupAddIcon />
                                <span>New group</span>
                            </Button>
                        </Tooltip>

                        <Dialog
                            open={openGroupForm}
                            onClose={handleCloseGroupForm}
                            PaperProps={{
                                component: 'form',
                                onSubmit: (event) => {
                                  event.preventDefault();
                                  handleCreateGroup();
                                }
                            }}
                        >
                            
                            <DialogTitle>Create New Group</DialogTitle>
                            <DialogContent>
                            {/* <DialogContentText>
                                *Press ENTER after group name input for verification
                            </DialogContentText> */}
                            
                            <TextField
                                autoFocus
                                required
                                margin="normal"
                                id="groupName"
                                name="groupName"
                                label="Group Name"
                                type="text"
                                fullWidth
                                variant="outlined"
                                value={groupFormData.groupName}
                                onChange={handleGroupNameChange}
                            />

                            <TextField
                                margin="normal"
                                id="email"
                                name="email"
                                label="Enter User Email"
                                type="email"
                                fullWidth
                                variant="outlined"
                                value={emailInput}
                                onChange={handleEmailInputChange}
                                // disabled={!isGroupNameVerified}
                                inputRef={emailInputRef}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                    e.preventDefault();
                                    handleAddMember();
                                    }
                                }}
                            />

                            {error && <p style={{ color: 'red' }}>{error}</p>}
                            <List>
                                {groupFormData.members.map((email, index) => (
                                    <ListItem key={index}>
                                    <ListItemText primary={email} />
                                        <IconButton
                                        edge="end"
                                        aria-label="remove"
                                        onClick={() => handleRemoveMember(email)}
                                        >
                                        <CloseIcon />
                                        </IconButton>
                                    </ListItem>
                                ))}
                            </List>
                            </DialogContent>
                            <DialogActions>
                            <Button onClick={handleCloseGroupForm}>Cancel</Button>
                            
                            <Button type="submit" disabled={loading}>
                              {loading ? <CircularProgress size={24} color="inherit" /> : "Create Group"}
                            </Button>
                            </DialogActions>
                        </Dialog>

                    </div>   
                    
                    {chats && Object.keys(chats).length === 0 ? (
                        <div className="connekt-empty-list">
                            <span className="connekt-empty-list-icon">
                                <ForumOutlinedIcon />
                            </span>
                            <p className="connekt-empty-list-title">No conversations yet</p>
                            <p className="connekt-empty-list-copy">
                                Search for someone above or create a group to start chatting.
                            </p>
                        </div>
                    ) : chats &&
                        Object.entries(chats)
                            .sort(([, chatA], [, chatB]) =>
                                conversationTimestamp(chatB) - conversationTimestamp(chatA)
                            )
                            .map(([email, chat]) => (
                            <button
                                type="button"
                                key={email}
                                onClick={() => currentEmailHandler(email)}
                                className={`connekt-chat-item ${currEmailID === email ? 'connekt-chat-item-active' : ''}`}
                                aria-current={currEmailID === email ? 'true' : undefined}
                            >
                                <Avatar className="connekt-chat-item-avatar" src={chat?.profilePhoto}>
                                    {chat?.fullName?.[0]?.toUpperCase()}
                                </Avatar>
                                <span className="connekt-chat-item-content">
                                    <span className="connekt-chat-item-heading">
                                        <span className="connekt-chat-item-name">{chat?.fullName || 'Conversation'}</span>
                                        <span className="connekt-chat-item-time">
                                            {formatConversationTime(chat.lastMessage?.time)}
                                        </span>
                                    </span>
                                    <span className="connekt-chat-item-preview-row">
                                        <span className="connekt-chat-item-preview">
                                            {chat.lastMessage?.message || 'Start a conversation'}
                                        </span>
                                        {chat.unreadMessages > 0 && (
                                            <span className="connekt-chat-item-unread">
                                                {chat.unreadMessages > 99 ? '99+' : chat.unreadMessages}
                                            </span>
                                        )}
                                    </span>
                                </span>
                            </button>
                            ))}

                    <div className="connekt-sidebar-account">
                        <button
                            type="button"
                            className="connekt-sidebar-account-profile"
                            aria-label="Manage your profile"
                            onClick={() => navigate(`/${emailId}/updateDetails`)}
                        >
                            <Avatar
                                src={myProfilePic.current}
                                alt={myFullName.current || 'Your profile'}
                            >
                                {myFullName.current?.[0]?.toUpperCase() || emailId?.[0]?.toUpperCase()}
                            </Avatar>
                            <span className="connekt-sidebar-account-copy">
                                <strong>{myFullName.current || 'Your profile'}</strong>
                                <span>{emailId}</span>
                            </span>
                            <span className="connekt-sidebar-account-edit">Edit</span>
                        </button>
                        <div className="connekt-sidebar-account-actions">
                            <button
                                type="button"
                                className="connekt-sidebar-account-action is-logout"
                                onClick={logOutHandlerFunction}
                            >
                                <LogoutIcon />
                                <span>Log out</span>
                            </button>
                        </div>
                    </div>

                    <Dialog
                        open={logoutDialogOpen}
                        onClose={() => {
                            if (!logoutInProgress) setLogoutDialogOpen(false);
                        }}
                        aria-labelledby="logout-dialog-title"
                        aria-describedby="logout-dialog-description"
                        PaperProps={{ className: 'connekt-logout-dialog' }}
                    >
                        <DialogTitle id="logout-dialog-title">Log out?</DialogTitle>
                        <DialogContent>
                            <DialogContentText
                                id="logout-dialog-description"
                                className="connekt-logout-dialog-copy"
                            >
                                Your conversation list syncs automatically to your account. Your messages are saved separately.
                            </DialogContentText>
                        </DialogContent>
                        <DialogActions className="connekt-logout-dialog-actions">
                            <Button
                                onClick={() => setLogoutDialogOpen(false)}
                                disabled={logoutInProgress}
                            >
                                Cancel
                            </Button>
                            <Button
                                variant="contained"
                                onClick={confirmLogoutHandler}
                                disabled={logoutInProgress}
                                startIcon={logoutInProgress ? (
                                    <CircularProgress size={16} color="inherit" />
                                ) : <LogoutIcon />}
                            >
                                Log out
                            </Button>
                        </DialogActions>
                    </Dialog>
                </div>
            )}

            {/* Right Side Chat Area */}
            {!showChatList || !isSmallScreen ? (
                <div className="connekt-chat-main w-full sm:w-3/4 p-2 rounded-lg relative">
                         {profileDetails && (
                            <div className="fixed inset-0 flex items-center justify-center z-50 backdrop-blur-sm bg-black bg-opacity-50 text-center">
                                <div className="p-4 bg-white rounded-lg shadow-lg text-center">
                                    <div className='flex justify-center items-center gap-5'>
                                        {
                                            loadDp &&
                                            <CircularProgress/>
                                        }
                                        <div className='flex items-center gap-2 justify-center'>
                                            <Avatar
                                                src={userDetails?.profilePic}
                                                sx={{ width: 80, height: 80 }}
                                                className="mx-auto mb-4 border-2 border-blue-500 cursor-pointer"
                                                onClick={() => setShowImageFullscreen(true)}
                                            />
                                            
                                            { chats[currEmailID].type==='Group' && userDetails?.adminSet.has(emailId) && 
                                                <h3 className='cursor-pointer' onClick={() => document.getElementById('imageUpload').click()} >Upload</h3>
                                            }

                                        </div>
                                        

                                        <input
                                            type="file"
                                            id="imageUpload"
                                            accept="image/*"
                                            style={{ display: 'none' }}
                                            onChange={handleImageChange}
                                        />
                                    </div>
                                    
                                    <Typography variant="h6">{userDetails?.fullName}</Typography>
                                    <Typography variant="body1" className='text-gray-500'>{userDetails?.userName}</Typography>
                                    <Typography variant="body2" color="textSecondary">{userDetails?.emailID}</Typography>
                                    {
                                        userDetails?.members &&
                                        <>  
                                            <Typography variant='h5'>Members</Typography>
                                            <ul>
                                                {Object.values(userDetails?.members).map((member, index) => (
                                                    <div className='flex justify-center items-center gap-2 mt-2'>
                                                        <li key={index}>{member}</li>
                                                    
                                                        { userDetails?.adminSet.has(member) &&
                                                        <div className='bg-green-200 text-green-500 p-1 rounded-md'>Admin</div>}
                                                    </div> 
                                                ))}
                                            </ul>
                                            {
                                                userDetails?.adminSet.has(emailId) && 
                                                <div className='flex flex-col justify-center items-center gap-2'>
                                                    <TextField id="standard-basic" label="User Email ID" variant="standard" onChange={newMemberChangeHandler} value={newMember} className='w-full' />
                                                    
                                                    <div className='gap-1 flex'>
                                                        <Button variant="contained" onClick={addMemberHandler}>Add</Button>
                                                        <Button variant='outlined' onClick={removeMemberHandler}>Remove</Button>
                                                        <Button variant='contained' onClick={makeAdminHandler} >Make Admin</Button>
                                                        <Button variant='outlined' onClick={removeAdminHandler} >Remove Admin</Button>
                                                    </div>

                                                    <div>
                                                        <Button variant='contained' color='warning' onClick={deleteGroupHandler}>Delete Group</Button>
                                                    </div>
    
                                                </div>
                                            }
                                            
                                        </>
                                    }
                                    {
                                        chats[currEmailID].type==='Group' && !userDetails?.adminSet.has(emailId) && 
                                        <Button variant='contained' color='warning' 
                                        onClick={leftGroupHandler} >Left Group</Button>
                                    }

                                    <button
                                        onClick={() => setprofileDetails(false)}
                                        className="mt-4 px-4 py-2 bg-blue-500 text-white rounded-lg block self-center w-full"
                                    >
                                        Close
                                    </button>
                                </div>
                            </div>
                        )}

                        {showImageFullscreen && (
                            <div className="fixed inset-0 flex items-center justify-center z-50 bg-black bg-opacity-80">
                                <img
                                    src={userDetails?.profilePic}
                                    alt="Profile Fullscreen"
                                    className="max-w-full max-h-full rounded-lg shadow-lg"
                                />
                                <button
                                    onClick={() => setShowImageFullscreen(false)}
                                    className="absolute top-5 right-5 text-white text-2xl bg-gray-800 rounded-full p-2"
                                >
                                    ✕
                                </button>
                            </div>
                        )}

                    {!currEmailID && (
                        <div className="connekt-welcome">
                            <div className="connekt-welcome-content">
                                <div className="connekt-welcome-icon">
                                    <ForumOutlinedIcon />
                                </div>
                                <p className="connekt-welcome-eyebrow">YOUR SPACE TO CONNECT</p>
                                <Typography component="h1" className="connekt-welcome-title">
                                    {chats && Object.keys(chats).length > 0
                                        ? 'Choose a conversation'
                                        : 'Start a conversation'}
                                </Typography>
                                <p className="connekt-welcome-copy">
                                    {chats && Object.keys(chats).length > 0
                                        ? 'Select someone from your messages to pick up where you left off, or start a new chat.'
                                        : 'Find someone by email or create a group. Your conversations will stay together here.'}
                                </p>
                                <div className="connekt-welcome-actions">
                                    <Button
                                        variant="contained"
                                        startIcon={<SearchOutlinedIcon />}
                                        onClick={() => searchUserInputRef.current?.focus()}
                                    >
                                        Find someone
                                    </Button>
                                    <Button
                                        variant="outlined"
                                        startIcon={<GroupAddIcon />}
                                        onClick={() => setopenGroupForm(true)}
                                    >
                                        Create a group
                                    </Button>
                                </div>
                                <div className="connekt-welcome-note">
                                    <span className="connekt-welcome-note-dot" />
                                    Private, real-time conversations in one place
                                </div>
                            </div>
                        </div>
                    )}

                    {currEmailID && (
                        <div className="flex flex-col h-full">
                            {/* Chat header with Close Icon for small screens */}
                            <div className="connekt-chat-header flex items-center p-4 rounded-lg absolute top-0 w-full left-0">
                                {
                                    chats[currEmailID]?.type==='Group' ? (
                                        <Avatar src={chats[currEmailID]?.profilePhoto} onClick={()=>{handleFetchGroupInfo(currEmailID)}} className='cursor-pointer'/>
                                    ):(
                                        
                                            (chats[currEmailID]?.status === 'online' || chats[currEmailID]?.status === 'Online' ) ? (
                                                <StyledBadge
                                                    overlap="circular"
                                                    anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                                                    variant="dot"
                                                    >
                                                        <Avatar src={chats[currEmailID]?.profilePhoto} onClick={()=>{handleFetchUserInfo(currEmailID)}} className='cursor-pointer'/>
                                                </StyledBadge>
                                            ):(
                                                <GreyStyledBadge
                                                overlap="circular"
                                                anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                                                variant="dot"
                                                >
                                                <Avatar src={chats[currEmailID]?.profilePhoto} onClick={()=>{handleFetchUserInfo(currEmailID)}} className='cursor-pointer'/>
                                                </GreyStyledBadge>
                                                
                                            )
                                        
                                    )
                                }
                                
                                <div className="connekt-chat-header-identity">
                                    <Typography className="connekt-chat-title">{chats[currEmailID]?.fullName}</Typography>
                                    <Typography className="connekt-chat-subtitle">
                                        {chats[currEmailID]?.type === 'Group'
                                            ? 'Group conversation'
                                            : (chats[currEmailID]?.status === 'online' ||
                                                chats[currEmailID]?.status === 'Online'
                                                ? 'Online'
                                                : 'Direct message')}
                                    </Typography>
                                </div>
                                <div className="ml-auto flex items-center gap-1">
                                    <Tooltip title="Search this conversation">
                                        <IconButton
                                            aria-label="Search messages"
                                            onClick={() => {
                                                setSearchOpen((open) => !open);
                                                setSearchResults([]);
                                            }}
                                        >
                                            <SearchOutlinedIcon />
                                        </IconButton>
                                    </Tooltip>
                                    <Tooltip title={notificationsEnabled ? 'Disable browser notifications' : 'Enable browser notifications'}>
                                        <IconButton
                                            aria-label="Enable browser notifications"
                                            onClick={enableBrowserNotifications}
                                        >
                                            <NotificationsActiveOutlinedIcon color={notificationsEnabled ? 'primary' : 'inherit'} />
                                        </IconButton>
                                    </Tooltip>
                                    {chats[currEmailID]?.type === 'Group' &&
                                        chats[currEmailID]?.admins?.includes(emailId) && (
                                            <Button size="small" onClick={loadGroupReports}>
                                                Reports
                                            </Button>
                                        )}
                                </div>
                                
                                {isSmallScreen && (
                                    <IconButton onClick={toggleChatList} className="ml-auto">
                                        <CloseIcon />
                                    </IconButton>
                                )}
                            </div>

                            {searchOpen && (
                                <Box className="absolute top-16 left-2 right-2 z-20 rounded-lg bg-white p-3 shadow-lg">
                                    <form onSubmit={searchMessages} className="flex gap-2">
                                        <TextField
                                            size="small"
                                            fullWidth
                                            label="Search messages"
                                            value={searchQuery}
                                            onChange={(event) => setSearchQuery(event.target.value)}
                                            inputProps={{ maxLength: 100 }}
                                        />
                                        <Button type="submit" variant="contained">Search</Button>
                                        <Button type="button" onClick={() => {
                                            setSearchOpen(false);
                                            setSearchResults([]);
                                        }}>Close</Button>
                                    </form>
                                    <div className="max-h-60 overflow-y-auto">
                                        {searchResults.map((result) => (
                                            <button
                                                type="button"
                                                key={result.messageId}
                                                onClick={() => jumpToSearchResult(result)}
                                                className="block w-full border-b p-2 text-left hover:bg-gray-100"
                                            >
                                                <span className="block text-xs text-gray-500">
                                                    {result.senderName} · {formatMessageTime(result.createdAt || result.time)}
                                                </span>
                                                <span>{result.message}</span>
                                            </button>
                                        ))}
                                        {searchQuery && searchResults.length === 0 && (
                                            <Typography className="p-2 text-sm text-gray-500">
                                                No matching messages
                                            </Typography>
                                        )}
                                    </div>
                                </Box>
                            )}

                            {reportsOpen && (
                                <Box className="absolute top-16 left-2 right-2 z-20 max-h-80 overflow-y-auto rounded-lg bg-white p-3 shadow-lg">
                                    <div className="mb-2 flex items-center justify-between">
                                        <Typography variant="subtitle1">Open message reports</Typography>
                                        <Button onClick={() => setReportsOpen(false)}>Close</Button>
                                    </div>
                                    {groupReports.length === 0 ? (
                                        <Typography className="p-2 text-sm text-gray-500">No open reports.</Typography>
                                    ) : groupReports.map((report) => (
                                        <div key={report._id} className="border-b p-2">
                                            <Typography variant="caption" className="block text-gray-500">
                                                {report.reason} · reported by {report.reportedBy}
                                            </Typography>
                                            <Typography className="break-words">
                                                {report.message?.message || 'Message no longer available'}
                                            </Typography>
                                            <div className="flex gap-2">
                                                <Button size="small" onClick={() => resolveGroupReport(report._id, 'dismissed')}>
                                                    Dismiss
                                                </Button>
                                                <Button
                                                    size="small"
                                                    color="error"
                                                    onClick={async () => {
                                                        if (!report.message || report.message.isDeleted) {
                                                            await resolveGroupReport(report._id, 'actioned');
                                                            return;
                                                        }
                                                        const deleted = await moderateMessage(report.message, 'delete');
                                                        if (deleted) await resolveGroupReport(report._id, 'actioned');
                                                    }}
                                                >
                                                    Delete message
                                                </Button>
                                            </div>
                                        </div>
                                    ))}
                                </Box>
                            )}

                            {/* messages display */}
                            <div
                                ref={messageListRef}
                                onScroll={(event) => {
                                    handleMessageListScroll(event);
                                    setMessageActionsAnchor(null);
                                }}
                                className="connekt-chat-messages flex-1 overflow-y-auto p-4 mt-14 rounded-md"
                            >
                                {historyLoading[currEmailID] && currentMessages.length > 0 && (
                                    <Typography className="py-2 text-center" role="status">
                                        Loading older messages…
                                    </Typography>
                                )}
                                {historyLoading[currEmailID] && currentMessages.length === 0 && (
                                    <Typography className="py-4 text-center">Loading messages…</Typography>
                                )}
                                {currentMessages.length > 0 ? (
                                    currentMessages.map((msg, index, messages) => {
                                        const isUserMessage = msg.side === 'me';
                                        const messageDate = parseDisplayDate(msg.createdAt || msg.time);
                                        const previousMessageDate = index > 0
                                            ? parseDisplayDate(
                                                messages[index - 1].createdAt || messages[index - 1].time
                                            )
                                            : null;
                                        const startsNewDay = messageDate && (
                                            !previousMessageDate ||
                                            messageDate.getFullYear() !== previousMessageDate.getFullYear() ||
                                            messageDate.getMonth() !== previousMessageDate.getMonth() ||
                                            messageDate.getDate() !== previousMessageDate.getDate()
                                        );

                                        return (
                                            <React.Fragment key={`${msg.messageId}`}>
                                                {startsNewDay && (
                                                    <div className="my-4 flex justify-center">
                                                        <span className="rounded-full bg-slate-700/80 px-3 py-1 text-xs text-slate-200 shadow-sm">
                                                            {formatMessageDateHeader(messageDate)}
                                                        </span>
                                                    </div>
                                                )}
                                                <Box
                                                    id={`message-${encodeURIComponent(String(msg.messageId))}`}
                                                    data-message-id={msg.messageId}
                                                    className={`connekt-message-row flex ${msg.type === 'AlertMessage' ? 'justify-center' : isUserMessage ? 'justify-end' : 'justify-start'} mb-2`}
                                                >
                                                <Box
                                                    className="connekt-message-stack"
                                                    onMouseEnter={(event) => showMessageActions(msg.messageId, event.currentTarget)}
                                                    onMouseLeave={hideMessageActionsSoon}
                                                    onFocus={(event) => showMessageActions(msg.messageId, event.currentTarget)}
                                                    onBlur={hideMessageActionsSoon}
                                                    onTouchStart={(event) => showMessageActions(msg.messageId, event.currentTarget)}
                                                >
                                                    <Box
                                                        className={`connekt-message-bubble max-w-full p-2 rounded-lg ${isUserMessage ? 'connekt-message-own bg-indigo-500 text-white' : 'connekt-message-incoming bg-indigo-50 text-black'}`}
                                                    >
                                                    {
                                                        msg?.sender &&

                                                        <Typography className="connekt-message-sender">
                                                            <span>{msg.sender}</span>
                                                            {msg.senderEmail && <span className="connekt-message-sender-email">{msg.senderEmail}</span>}
                                                        </Typography>
                                                    }

                                                    {msg.replyTo && (
                                                        <Box className="connekt-message-quote mb-2 border-l-2 px-2 py-1.5 text-xs">
                                                            <strong>{msg.replyTo.senderName || 'Reply'}</strong>
                                                            <div className="max-w-64 truncate">{msg.replyTo.message}</div>
                                                        </Box>
                                                    )}
                                                    
                                                    {msg.isDeleted ? (
                                                        <Typography className="connekt-message-text connekt-message-deleted">
                                                            {msg.message || 'This message was deleted'}
                                                        </Typography>
                                                    ) : (!msg.type || msg.type !== 'file') && (
                                                        <Typography className="connekt-message-text">{msg.message}</Typography>
                                                    )}

                                                    {
                                                    !msg.isDeleted && msg.type === 'file' && typeof msg.message === 'string' && (
                                                        (() => {
                                                        const fileType = msg.message.split('.').pop().toLowerCase();

                                                        if (fileType === 'pdf') {
                                                            // Handle PDF files
                                                            return <PdfPreview pdfUrl={msg.message} />;
                                                        } else if (['mp3', 'wav', 'ogg'].includes(fileType)) {
                                                            // Handle Audio files
                                                            return (
                                                            <audio controls className="w-full max-w-sm rounded-md">
                                                                <source src={msg.message} type={`audio/${fileType}`} />
                                                                Your browser does not support the audio element.
                                                            </audio>
                                                            );
                                                        } else if (['mp4', 'webm', 'ogg'].includes(fileType)) {
                                                            // Handle Video files
                                                            return (
                                                            <video controls className="w-full max-w-sm rounded-md">
                                                                <source src={msg.message} type={`video/${fileType}`} />
                                                                Your browser does not support the video element.
                                                            </video>
                                                            );
                                                        } else {
                                                            // Handle Image files
                                                            return (
                                                            <img
                                                                onClick={() => toggleFullscreen(msg.message)}
                                                                src={msg.message}
                                                                alt="Uploaded file"
                                                                className="w-fit h-fit max-h-[200px] rounded-md cursor-pointer"
                                                            />
                                                            );
                                                        }
                                                        })()
                                                    )
                                                    }


                                                    {isFullscreen && (
                                                            <div
                                                            onClick={() => setIsFullscreen(false)} // Close modal when clicking outside
                                                            className="fixed inset-0 bg-black bg-opacity-75 flex justify-center items-center z-50"
                                                            >
                                                            <div className="relative w-full h-full max-w-4xl max-h-full">
                                                                <div className="absolute top-0 right-0 p-2 cursor-pointer">
                                                                <span
                                                                    className="text-white text-xl"
                                                                    onClick={() => setIsFullscreen(false)} // Close button
                                                                >
                                                                    X
                                                                </span>
                                                                </div>
                                                                <div className="w-full h-full">
                                                                <img
                                                                    src={fullscreenFileUrl}
                                                                    alt="Fullscreen view"
                                                                    className="w-full h-full object-contain"  // Ensure the image scales properly
                                                                />
                                                                </div>
                                                            </div>
                                                            </div>
                                                        )}

                                                        <Box className='flex gap-1'>
                                                        <Typography className="connekt-message-meta">
                                                            {formatMessageTime(msg.createdAt || msg.time)}
                                                            {msg.editedAt && (
                                                                <span className="connekt-message-edited">Edited</span>
                                                            )}
                                                        </Typography>

                                                        {isUserMessage && (msg.sending ? (
                                                            <AccessTimeIcon
                                                                fontSize="small"
                                                                titleAccess="Sending"
                                                                sx={{ color: '#cdd1d4' }}
                                                            />
                                                        ) : msg.isSeen ? (
                                                            <DoneAllOutlinedIcon
                                                                fontSize="small"
                                                                titleAccess="Read"
                                                                sx={{ color: '#7abcfa' }}
                                                            />
                                                        ) : msg.deliveredAt || msg.delivered ? (
                                                            <DoneAllOutlinedIcon
                                                                fontSize="small"
                                                                titleAccess="Delivered"
                                                                sx={{ color: '#cdd1d4' }}
                                                            />
                                                        ) : (
                                                            <DoneIcon
                                                                fontSize="small"
                                                                titleAccess="Sent"
                                                                sx={{ color: '#cdd1d4' }}
                                                            />
                                                        ))}
                                                    </Box>
                                                    </Box>
                                                    {Object.entries((msg.reactions || []).reduce((counts, reaction) => {
                                                        counts[reaction.emoji] = (counts[reaction.emoji] || 0) + 1;
                                                        return counts;
                                                    }, {})).length > 0 && (
                                                        <div className={`connekt-reaction-list ${isUserMessage ? 'justify-end' : 'justify-start'}`}>
                                                            {Object.entries((msg.reactions || []).reduce((counts, reaction) => {
                                                                counts[reaction.emoji] = (counts[reaction.emoji] || 0) + 1;
                                                                return counts;
                                                            }, {})).map(([emoji, count]) => (
                                                                <button
                                                                    type="button"
                                                                    key={emoji}
                                                                    onClick={() => toggleReaction(msg, emoji)}
                                                                    className="connekt-reaction-count"
                                                                    aria-label={`${emoji} reaction, ${count}`}
                                                                    title={`${emoji} reaction, ${count}`}
                                                                >
                                                                    {emoji} {count}
                                                                </button>
                                                            ))}
                                                        </div>
                                                    )}
                                                </Box>
                                                <Popper
                                                    open={messageActionsAnchor?.messageId === String(msg.messageId) &&
                                                        msg.type !== 'AlertMessage' && !msg.isDeleted}
                                                    anchorEl={messageActionsAnchor?.anchorEl}
                                                    placement="top-end"
                                                    modifiers={[
                                                        {
                                                            name: 'flip',
                                                            options: {
                                                                boundary: messageListRef.current || 'clippingParents',
                                                                rootBoundary: 'viewport',
                                                                padding: 8,
                                                                fallbackPlacements: ['bottom-end', 'top-start', 'bottom-start']
                                                            }
                                                        },
                                                        {
                                                            name: 'preventOverflow',
                                                            options: {
                                                                boundary: messageListRef.current || 'clippingParents',
                                                                rootBoundary: 'viewport',
                                                                padding: 8
                                                            }
                                                        }
                                                    ]}
                                                    onMouseEnter={() => window.clearTimeout(messageActionsTimeoutRef.current)}
                                                    onMouseLeave={hideMessageActionsSoon}
                                                >
                                                    <div className="connekt-message-toolbar" role="toolbar" aria-label="Message actions">
                                                        {['👍', '❤️', '😂', '😮', '😢', '🙏'].map((emoji) => (
                                                            <button
                                                                type="button"
                                                                key={emoji}
                                                                onClick={() => toggleReaction(msg, emoji)}
                                                                className="connekt-toolbar-button connekt-toolbar-emoji"
                                                                aria-label={`React with ${emoji}`}
                                                                title={`React with ${emoji}`}
                                                            >
                                                                {emoji}
                                                            </button>
                                                        ))}
                                                        {isUserMessage &&
                                                            ['text', 'Normal Message'].includes(msg.type) &&
                                                            !msg.isDeleted && !msg.sending && (
                                                                <button
                                                                    type="button"
                                                                    className="connekt-toolbar-button"
                                                                    aria-label="Edit message"
                                                                    title="Edit"
                                                                    onClick={() => {
                                                                        setEditingMessage({
                                                                            messageId: msg.messageId,
                                                                            text: msg.message
                                                                        });
                                                                        setReplyTarget(null);
                                                                        setMessageActionsAnchor(null);
                                                                    }}
                                                                >
                                                                    <EditOutlinedIcon fontSize="small" />
                                                                </button>
                                                            )}
                                                        <button
                                                            type="button"
                                                            className="connekt-toolbar-button"
                                                            aria-label="Reply to message"
                                                            title="Reply"
                                                            onClick={() => {
                                                                setReplyTarget({
                                                                    messageId: msg.messageId,
                                                                    senderName: isUserMessage ? 'You' : (msg.sender || msg.senderEmail),
                                                                    message: msg.message
                                                                });
                                                                setMessageActionsAnchor(null);
                                                            }}
                                                        >
                                                            <ReplyRoundedIcon fontSize="small" />
                                                        </button>
                                                        {!isUserMessage && (
                                                            <button
                                                                type="button"
                                                                className="connekt-toolbar-button"
                                                                aria-label="Report message"
                                                                title="Report"
                                                                onClick={() => {
                                                                    setReportTarget(msg);
                                                                    setReportReason('spam');
                                                                    setMessageActionsAnchor(null);
                                                                }}
                                                            >
                                                                <FlagOutlinedIcon fontSize="small" />
                                                            </button>
                                                        )}
                                                        {(isUserMessage ||
                                                            (chats[currEmailID]?.type === 'Group' &&
                                                                chats[currEmailID]?.admins?.includes(emailId))) && (
                                                            <button
                                                                type="button"
                                                                className="connekt-toolbar-button connekt-toolbar-delete"
                                                                aria-label="Delete message"
                                                                title="Delete"
                                                                onClick={() => {
                                                                    setDeleteTarget(msg);
                                                                    setMessageActionsAnchor(null);
                                                                }}
                                                            >
                                                                <DeleteOutlineRoundedIcon fontSize="small" />
                                                            </button>
                                                        )}
                                                    </div>
                                                </Popper>
                                                </Box>
                                            </React.Fragment>
                                        );
                                    })
                                ) : (
                                    <Typography variant="body2 font-AfacadFlux" className="text-gray-500 text-center mt-4 flex justify-center">No messages yet. Start the conversation!</Typography>
                                )}

                                {/* Ref to scroll to the bottom */}
                                <div ref={messagesEndRef} />

                            </div>

                            <form onSubmit={editingMessage ? editMessageHandler :
                                chats[currEmailID]?.type === 'Group' ? sendGroupMessage : sendHandler}
                                className="connekt-chat-composer flex p-2 relative rounded-md">

                                {editingMessage && (
                                    <div className="connekt-reply-composer connekt-edit-composer absolute bottom-full left-0 right-0 mb-2 flex items-center justify-between gap-3 rounded-xl p-3 text-sm shadow-lg">
                                        <div className="min-w-0">
                                            <div className="mb-0.5 text-xs font-semibold">Editing message</div>
                                            <div className="truncate">{editingMessage.text}</div>
                                        </div>
                                        <button
                                            type="button"
                                            className="connekt-reply-dismiss"
                                            aria-label="Cancel edit"
                                            disabled={isSavingMessageEdit}
                                            onClick={() => setEditingMessage(null)}
                                        >
                                            <CloseIcon fontSize="small" />
                                        </button>
                                    </div>
                                )}

                                {replyTarget && (
                                    <div className="connekt-reply-composer absolute bottom-full left-0 right-0 mb-2 flex items-center justify-between gap-3 rounded-xl p-3 text-sm shadow-lg">
                                        <div className="min-w-0">
                                            <div className="mb-0.5 text-xs font-semibold">Replying to {replyTarget.senderName}</div>
                                            <div className="truncate">{replyTarget.message}</div>
                                        </div>
                                        <button
                                            type="button"
                                            className="connekt-reply-dismiss"
                                            aria-label="Cancel reply"
                                            onClick={() => setReplyTarget(null)}
                                        >
                                            <CloseIcon fontSize="small" />
                                        </button>
                                    </div>
                                )}

                                {/* Emoji Picker Trigger Icon */}
                                <button
                                    type="button" 
                                    onClick={() => setIsEmojiPickerVisible(!isEmojiPickerVisible)} 
                                    className="connekt-composer-action connekt-composer-emoji"
                                    aria-label="Open emoji picker"
                                    title="Add emoji">
                                    😊 
                                </button>

                                {
                                    isUploading ? (
                                        <div
                                        className="flex items-center justify-center w-full p-2 text-sm text-gray-600 bg-gray-100 border border-gray-300 rounded-md"
                                    >
                                        Processing your file...
                                        </div>
                                    )
                                    :
                                    (
                                        <textarea
                                    className="connekt-message-input"
                                        placeholder={editingMessage ? 'Edit your message' : 'Your message'}
                                        value={editingMessage ? editingMessage.text : message}
                                        maxLength={editingMessage ? 10000 : undefined}
                                        onChange={(event) => {
                                            if (editingMessage) {
                                                setEditingMessage((previous) => previous
                                                    ? { ...previous, text: event.target.value }
                                                    : previous);
                                            } else {
                                                changeHandler(event);
                                            }
                                        }}
                                    disabled={chats[currEmailID]?.type === 'Group' &&
                                        !chats[currEmailID]?.in}
                                    rows={1}
                                    style={{
                                        width: '100%',
                                        resize: 'none',
                                        overflowY: 'hidden',
                                        padding: '10px',
                                        fontSize: '16px',
                                        lineHeight: '1.5',
                                        border: '1px solid #ccc',
                                        borderRadius: '8px',
                                        boxSizing: 'border-box',
                                        whiteSpace: 'pre-wrap',
                                        minHeight: '40px',
                                        maxHeight: '100px',
                                    }}
                                    onInput={(e) => {
                                    e.target.style.height = 'auto';
                                    e.target.style.height = `${e.target.scrollHeight}px`;
                                    }}
                                />
                                    )
                                }
                                

                                <input type='file' hidden id='file' onChange={ chats[currEmailID]?.type==='Group' ? groupFileUploadHandler : fileUploadHandler }></input>
                                {!editingMessage && <div
                                    className="connekt-composer-action cursor-pointer"
                                    onClick={() => document.getElementById('file').click()}
                                    role="button"
                                    tabIndex={0}
                                    aria-label="Attach a file"
                                    title="Attach a file"
                                    onKeyDown={(event) => {
                                        if (event.key === 'Enter' || event.key === ' ') {
                                            event.preventDefault();
                                            document.getElementById('file').click();
                                        }
                                    }}
                                >
                                    <AttachFileOutlinedIcon className="text-xl" />
                                </div>}
                                
                                {/* Conditionally render the Emoji Picker */}
                                {isEmojiPickerVisible && (
                                    <div className="absolute bottom-12 left-0 z-10">
                                        <EmojiPicker onEmojiClick={onEmojiClick} />
                                    </div>
                                )}
                                <button
                                    type="submit"
                                    className="connekt-send-button"
                                    aria-label={editingMessage ? 'Save edited message' : 'Send message'}
                                    disabled={editingMessage
                                        ? !editingMessage.text.trim() || isSavingMessageEdit
                                        : !message.trim() ||
                                            (chats[currEmailID]?.type === 'Group' && !chats[currEmailID]?.in)}
                                >
                                    {editingMessage
                                        ? <CheckCircleIcon sx={{ color: 'primary.main' }} />
                                        : <SendRoundedIcon sx={{ color: 'primary.main' }} className='-rotate-45 ml-2 '/>}
                                </button>
                                
                            </form>

                            <Dialog
                                open={Boolean(deleteTarget)}
                                onClose={() => {
                                    if (!isDeletingMessage) setDeleteTarget(null);
                                }}
                                aria-labelledby="delete-message-title"
                                aria-describedby="delete-message-description"
                                PaperProps={{ className: 'connekt-delete-dialog' }}
                            >
                                <DialogTitle id="delete-message-title">Delete message?</DialogTitle>
                                <DialogContent>
                                    <DialogContentText
                                        id="delete-message-description"
                                        className="connekt-delete-dialog-copy"
                                    >
                                        This message will be deleted for everyone. This action cannot be undone.
                                    </DialogContentText>
                                </DialogContent>
                                <DialogActions className="connekt-delete-dialog-actions">
                                    <Button
                                        onClick={() => setDeleteTarget(null)}
                                        disabled={isDeletingMessage}
                                    >
                                        Cancel
                                    </Button>
                                    <Button
                                        color="error"
                                        variant="contained"
                                        onClick={confirmDeleteMessage}
                                        disabled={isDeletingMessage || !deleteTarget}
                                        startIcon={isDeletingMessage
                                            ? <CircularProgress size={16} color="inherit" />
                                            : <DeleteOutlineRoundedIcon />}
                                    >
                                        Delete for everyone
                                    </Button>
                                </DialogActions>
                            </Dialog>

                            <Dialog
                                open={Boolean(reportTarget)}
                                onClose={() => setReportTarget(null)}
                                aria-labelledby="report-message-title"
                                PaperProps={{ className: 'connekt-report-dialog' }}
                            >
                                <DialogTitle id="report-message-title">Report message</DialogTitle>
                                <DialogContent>
                                    <DialogContentText className="connekt-report-description">
                                        Choose the reason that best describes the issue. Your report will be submitted for review.
                                    </DialogContentText>
                                    <div className="connekt-report-reasons">
                                        {[
                                            ['spam', 'Spam', 'Unwanted or repetitive content'],
                                            ['harassment', 'Harassment', 'Bullying or targeted abuse'],
                                            ['inappropriate', 'Inappropriate', 'Content that does not belong here'],
                                            ['other', 'Something else', 'Another concern']
                                        ].map(([value, label, description]) => (
                                            <button
                                                key={value}
                                                type="button"
                                                className={`connekt-report-reason ${reportReason === value ? 'selected' : ''}`}
                                                aria-pressed={reportReason === value}
                                                onClick={() => setReportReason(value)}
                                            >
                                                <span>{label}</span>
                                                <small>{description}</small>
                                            </button>
                                        ))}
                                    </div>
                                </DialogContent>
                                <DialogActions>
                                    <Button onClick={() => setReportTarget(null)}>Cancel</Button>
                                    <Button
                                        variant="contained"
                                        disabled={!reportTarget}
                                        onClick={async () => {
                                            const submitted = await moderateMessage(reportTarget, 'report', reportReason);
                                            if (submitted) setReportTarget(null);
                                        }}
                                    >
                                        Submit report
                                    </Button>
                                </DialogActions>
                            </Dialog>
                        </div>
                    )}
                </div>
            ) : (null)}

        </div>
    </Container>
);
};

export default ChatPage;