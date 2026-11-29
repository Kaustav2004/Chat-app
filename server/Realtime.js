let io;

export const registerSocketServer = (socketServer) => {
    io = socketServer;
};

export const disconnectUserSockets = (emailId) => {
    if (!io) return;
    io.in(emailId).disconnectSockets(true);
    io.emit('currStatus', { userId: emailId, status: 'offline' });
};
