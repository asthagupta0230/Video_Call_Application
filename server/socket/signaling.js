
const activeCalls = new Map();
const pendingCalls = new Map();
const pendingCallTimers = new Map();

const CALL_TIMEOUT = 30 * 1000;

export const registerSignaling = (io) => {

    io.on("connection", (socket) => {

        // Identity comes from verified JWT middleware
        const userId = socket.data.userId;

        if (!userId) {
            console.error("Unauthenticated socket rejected:", socket.id);
            socket.disconnect(true);
            return;
        }

        // Automatically register authenticated user
        socket.join(`user:${userId}`);

        console.log("Authenticated user connected:", userId);
        console.log("Socket ID:", socket.id);

        // Check whether a socket is busy
        const isBusy = (socketId) => {
            return (
                activeCalls.has(socketId) ||
                pendingCalls.has(socketId)
            );
        };

        // Clear pending call timer
        const clearPendingTimer = (socketId) => {

            const peerId = pendingCalls.get(socketId);

            const timer =
                pendingCallTimers.get(socketId) ||
                (peerId && pendingCallTimers.get(peerId));

            if (timer) {
                clearTimeout(timer);
            }

            pendingCallTimers.delete(socketId);

            if (peerId) {
                pendingCallTimers.delete(peerId);
            }
        };

        // Clear pending call reservation
        const clearPendingCall = (socketId) => {

            const peerId = pendingCalls.get(socketId);

            if (peerId) {
                pendingCalls.delete(socketId);
                pendingCalls.delete(peerId);
            }

            return peerId;
        };

        // Clear active call
        const clearActiveCall = (socketId) => {

            const peerId = activeCalls.get(socketId);

            if (peerId) {

                activeCalls.delete(socketId);
                activeCalls.delete(peerId);

                const peerSocket = io.sockets.sockets.get(peerId);

                if (peerSocket) {
                    peerSocket.data.callPeer = null;
                }
            }

            const currentSocket = io.sockets.sockets.get(socketId);

            if (currentSocket) {
                currentSocket.data.callPeer = null;
            }

            return peerId;
        };

        // Start Call
        socket.on("call-user", async ({ targetUserId }) => {

            try {

                if (!targetUserId || typeof targetUserId !== "string") {
                    socket.emit("user-not-found");
                    return;
                }

                // Prevent calling yourself
                if (targetUserId === userId) {
                    socket.emit("user-not-found");
                    return;
                }

                // Check caller availability
                const callerSockets = await io
                    .in(`user:${userId}`)
                    .fetchSockets();

                if (callerSockets.some(s => isBusy(s.id))) {
                    socket.emit("user-busy");
                    return;
                }

                // Find receiver sessions
                const targetSockets = await io
                    .in(`user:${targetUserId}`)
                    .fetchSockets();

                if (targetSockets.length === 0) {
                    socket.emit("user-not-found");
                    return;
                }

                // Check receiver availability
                if (targetSockets.some(s => isBusy(s.id))) {
                    socket.emit("user-busy");
                    return;
                }

                // Select receiver
                const receiver = targetSockets[0];

                // Reserve both users
                pendingCalls.set(socket.id, receiver.id);
                pendingCalls.set(receiver.id, socket.id);

                console.log("Call ringing:", socket.id, receiver.id);

                // Send incoming call
                io.to(receiver.id).emit("incoming-call", {
                    callerId: userId,
                    callerSocketId: socket.id,
                    callerName: socket.data.email
                });

                // Start timeout
                const timeout = setTimeout(() => {

                    if (pendingCalls.get(socket.id) === receiver.id) {

                        clearPendingTimer(socket.id);
                        clearPendingCall(socket.id);

                        io.to(socket.id).emit("call-timeout");
                        io.to(receiver.id).emit("call-ended");

                        console.log(
                            "Call timed out:",
                            socket.id,
                            receiver.id
                        );
                    }

                }, CALL_TIMEOUT);

                pendingCallTimers.set(socket.id, timeout);
                pendingCallTimers.set(receiver.id, timeout);

            } catch (error) {

                console.error("Call error:", error);
            }
        });

        // Accept Call
        socket.on("accept-call", ({ callerSocketId }) => {

            if (
                pendingCalls.get(socket.id) !== callerSocketId ||
                pendingCalls.get(callerSocketId) !== socket.id
            ) {
                socket.emit("user-busy");
                return;
            }

            clearPendingTimer(socket.id);

            pendingCalls.delete(socket.id);
            pendingCalls.delete(callerSocketId);

            activeCalls.set(socket.id, callerSocketId);
            activeCalls.set(callerSocketId, socket.id);

            socket.data.callPeer = callerSocketId;

            const callerSocket = io.sockets.sockets.get(callerSocketId);

            if (callerSocket) {
                callerSocket.data.callPeer = socket.id;
            }

            io.to(callerSocketId).emit("call-accepted", {
                receiverSocketId: socket.id
            });

            console.log("Call connected:", socket.id, callerSocketId);
        });

        // Reject Call
        socket.on("reject-call", ({ callerSocketId }) => {

            if (
                pendingCalls.get(socket.id) === callerSocketId &&
                pendingCalls.get(callerSocketId) === socket.id
            ) {

                clearPendingTimer(socket.id);

                pendingCalls.delete(socket.id);
                pendingCalls.delete(callerSocketId);

                io.to(callerSocketId).emit("call-rejected");

                console.log("Call rejected:", socket.id);
            }
        });

        // WebRTC Offer
        socket.on("webrtc-offer", ({ targetSocketId, offer }) => {

            if (activeCalls.get(socket.id) !== targetSocketId) return;

            io.to(targetSocketId).emit("webrtc-offer", {
                offer,
                senderId: socket.id
            });
        });

        // WebRTC Answer
        socket.on("webrtc-answer", ({ targetSocketId, answer }) => {

            if (activeCalls.get(socket.id) !== targetSocketId) return;

            io.to(targetSocketId).emit("webrtc-answer", {
                answer,
                senderId: socket.id
            });
        });

        // ICE Candidate
        socket.on("ice-candidate", ({ targetSocketId, candidate }) => {

            if (activeCalls.get(socket.id) !== targetSocketId) return;

            io.to(targetSocketId).emit("ice-candidate", {
                candidate,
                senderId: socket.id
            });
        });

        // End Call
        socket.on("end-call", () => {

            clearPendingTimer(socket.id);

            // Only end the call associated with this socket
            const peerId =
                activeCalls.get(socket.id) ||
                pendingCalls.get(socket.id);

            if (peerId) {
                io.to(peerId).emit("call-ended");
            }

            clearActiveCall(socket.id);
            clearPendingCall(socket.id);

            console.log("Call ended:", socket.id);
        });

        // Disconnect
        socket.on("disconnect", () => {

            console.log("User disconnected:", userId, socket.id);

            clearPendingTimer(socket.id);

            const activePeer = clearActiveCall(socket.id);

            if (activePeer) {
                io.to(activePeer).emit("call-ended");
            }

            const pendingPeer = clearPendingCall(socket.id);

            if (pendingPeer) {
                io.to(pendingPeer).emit("call-ended");
            }
        });

    });
};