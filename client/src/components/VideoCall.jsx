
import { useEffect, useRef, useState } from "react";
import socket from "../services/socket";

const ICE_RESTART_DELAY = 1500;
const RECONNECT_TIMEOUT = 17000;
const MAX_ICE_RESTART_ATTEMPTS = 3;

function VideoCall() {
    const localVideoRef = useRef(null);
    const remoteVideoRef = useRef(null);

    const pcRef = useRef(null);
    const localStreamRef = useRef(null);
    const remoteSocketRef = useRef(null);

    // Call session
    const callIdRef = useRef(null);
    const callGenerationRef = useRef(0);
    const activeCallRef = useRef(false);
    const callRoleRef = useRef(null);

    // ICE candidate management
    const pendingCandidatesRef = useRef([]);
    const processingPeerConnectionRef = useRef(null);
    const receivedCandidatesRef = useRef(new Set());

    // Reconnection management
    const restartTimerRef = useRef(null);
    const reconnectTimeoutRef = useRef(null);
    const restartAttemptsRef = useRef(0);
    const isRestartingRef = useRef(false);

    const [targetUserId, setTargetUserId] = useState("");
    const [callStatus, setCallStatus] = useState("Idle");
    const [isMuted, setIsMuted] = useState(false);
    const [isCameraOff, setIsCameraOff] = useState(false);
    const [incomingCaller, setIncomingCaller] = useState(null);

    // Check current call
    const isCurrentCall = (generation, pc = null) => {
        return (
            activeCallRef.current &&
            generation === callGenerationRef.current &&
            (!pc || pc === pcRef.current)
        );
    };

    // Validate call ID
    const isMatchingCall = (callId) => {
        return (
            activeCallRef.current &&
            callId &&
            callId === callIdRef.current
        );
    };

    // Clear reconnection timers
    const clearReconnectTimers = () => {
        clearTimeout(restartTimerRef.current);
        clearTimeout(reconnectTimeoutRef.current);

        restartTimerRef.current = null;
        reconnectTimeoutRef.current = null;
    };

    // Candidate key
    const getCandidateKey = (candidate) => {
        return [
            candidate.candidate,
            candidate.sdpMid,
            candidate.sdpMLineIndex,
            candidate.usernameFragment
        ].join("|");
    };

    // Process queued ICE candidates
    const processPendingCandidates = async (pc) => {
        if (
            !pc ||
            pc !== pcRef.current ||
            !pc.remoteDescription ||
            processingPeerConnectionRef.current === pc
        ) {
            return;
        }

        processingPeerConnectionRef.current = pc;

        try {
            while (
                pendingCandidatesRef.current.length > 0 &&
                pc === pcRef.current &&
                pc.connectionState !== "closed" &&
                pc.remoteDescription
            ) {
                const candidate =
                    pendingCandidatesRef.current.shift();

                try {
                    if (!candidate.candidate.trim()) {
                        await pc.addIceCandidate(null);
                    } else {
                        await pc.addIceCandidate(
                            new RTCIceCandidate(candidate)
                        );
                    }

                    console.log("ICE candidate processed");

                } catch (error) {
                    console.error(
                        "ICE candidate processing failed:",
                        error.message
                    );
                }
            }
        } finally {
            if (processingPeerConnectionRef.current === pc) {
                processingPeerConnectionRef.current = null;
            }

            if (
                pc === pcRef.current &&
                pc.remoteDescription &&
                pc.connectionState !== "closed" &&
                pendingCandidatesRef.current.length > 0
            ) {
                void processPendingCandidates(pc);
            }
        }
    };

    // Start camera and microphone
    const startCamera = async (generation) => {
        const stream =
            await navigator.mediaDevices.getUserMedia({
                video: true,
                audio: true
            });

        if (!isCurrentCall(generation)) {
            stream.getTracks().forEach(track => track.stop());
            throw new Error("Call session expired");
        }

        localStreamRef.current = stream;

        if (localVideoRef.current) {
            localVideoRef.current.srcObject = stream;
        }

        return stream;
    };

    // Microphone toggle
    const toggleMicrophone = () => {
        const stream = localStreamRef.current;

        if (!stream) {
            alert("Start or accept a call first.");
            return;
        }

        const tracks = stream.getAudioTracks();

        if (!tracks.length) {
            alert("No microphone track available.");
            return;
        }

        const newState = !isMuted;

        tracks.forEach(track => {
            track.enabled = !newState;
        });

        setIsMuted(newState);
    };

    // Camera toggle
    const toggleCamera = () => {
        const stream = localStreamRef.current;

        if (!stream) {
            alert("Start or accept a call first.");
            return;
        }

        const tracks = stream.getVideoTracks();

        if (!tracks.length) {
            alert("No camera track available.");
            return;
        }

        const newState = !isCameraOff;

        tracks.forEach(track => {
            track.enabled = !newState;
        });

        setIsCameraOff(newState);
    };

    // Cleanup call
    const cleanupCall = () => {
        callGenerationRef.current += 1;

        activeCallRef.current = false;
        callRoleRef.current = null;
        callIdRef.current = null;

        clearReconnectTimers();

        const pc = pcRef.current;

        if (pc) {
            pc.onconnectionstatechange = null;
            pc.oniceconnectionstatechange = null;
            pc.onicecandidate = null;
            pc.ontrack = null;

            pc.close();
            pcRef.current = null;
        }

        if (localStreamRef.current) {
            localStreamRef.current
                .getTracks()
                .forEach(track => track.stop());

            localStreamRef.current = null;
        }

        if (localVideoRef.current) {
            localVideoRef.current.srcObject = null;
        }

        if (remoteVideoRef.current) {
            remoteVideoRef.current.srcObject = null;
        }

        remoteSocketRef.current = null;

        pendingCandidatesRef.current = [];
        receivedCandidatesRef.current.clear();
        processingPeerConnectionRef.current = null;

        restartAttemptsRef.current = 0;
        isRestartingRef.current = false;

        setIsMuted(false);
        setIsCameraOff(false);
        setIncomingCaller(null);
    };

    // Connection lost permanently
    const failReconnection = (pc = null) => {
        if (!activeCallRef.current) return;

        if (pc && pc !== pcRef.current) return;

        console.error("Call reconnection failed");

        const currentCallId = callIdRef.current;

        // Ask backend to release the call reservation.
        if (socket.connected && currentCallId) {
            socket.emit("end-call", {
                callId: currentCallId
            });
        }

        cleanupCall();

        setCallStatus(
            "Connection lost. Please call again."
        );
    };

    // Start connection-loss timeout
    const startReconnectTimeout = () => {
        if (reconnectTimeoutRef.current) return;

        reconnectTimeoutRef.current = setTimeout(() => {
            reconnectTimeoutRef.current = null;

            if (!activeCallRef.current) return;

            const pc = pcRef.current;

            const isConnected =
                pc &&
                (
                    pc.connectionState === "connected" ||
                    pc.iceConnectionState === "connected" ||
                    pc.iceConnectionState === "completed"
                );

            if (socket.connected && isConnected) {
                return;
            }

            failReconnection(pc);

        }, RECONNECT_TIMEOUT);
    };

    // Restart ICE connection
    const restartICEConnection = async (
        pc,
        generation
    ) => {
        if (
            !isCurrentCall(generation, pc) ||
            !socket.connected ||
            !callIdRef.current ||
            !remoteSocketRef.current ||
            isRestartingRef.current
        ) {
            return;
        }

        if (
            pc.connectionState === "connected" &&
            (
                pc.iceConnectionState === "connected" ||
                pc.iceConnectionState === "completed"
            )
        ) {
            return;
        }

        // Caller is responsible for initiating ICE restart.
        if (callRoleRef.current !== "caller") {
            console.log("Waiting for caller ICE restart");
            return;
        }

        if (
            restartAttemptsRef.current >=
            MAX_ICE_RESTART_ATTEMPTS
        ) {
            console.warn("Maximum ICE restart attempts reached");
            return;
        }

        if (pc.signalingState !== "stable") {
            console.log(
                "ICE restart waiting for stable signaling state"
            );

            scheduleICERestart(pc, generation, 1000);
            return;
        }

        isRestartingRef.current = true;
        restartAttemptsRef.current += 1;

        setCallStatus(
            `Reconnecting... (${restartAttemptsRef.current}/${MAX_ICE_RESTART_ATTEMPTS})`
        );

        console.log(
            "Starting ICE restart:",
            restartAttemptsRef.current
        );

        try {
            const offer = await pc.createOffer({
                iceRestart: true
            });

            if (!isCurrentCall(generation, pc)) return;

            await pc.setLocalDescription(offer);

            if (!isCurrentCall(generation, pc)) return;

            if (!socket.connected) {
                throw new Error("Socket disconnected during ICE restart");
            }

            socket.emit("webrtc-offer", {
                callId: callIdRef.current,
                offer: pc.localDescription
            });

            console.log("ICE restart offer sent");

        } catch (error) {
            console.error("ICE restart failed:", error);

        } finally {
            if (isCurrentCall(generation, pc)) {
                isRestartingRef.current = false;
            }
        }
    };

    // Schedule ICE restart
    const scheduleICERestart = (
        pc,
        generation,
        delay = ICE_RESTART_DELAY
    ) => {
        if (
            !isCurrentCall(generation, pc) ||
            restartTimerRef.current
        ) {
            return;
        }

        restartTimerRef.current = setTimeout(() => {
            restartTimerRef.current = null;

            if (!isCurrentCall(generation, pc)) return;

            void restartICEConnection(pc, generation);

        }, delay);
    };

    // Create peer connection
    const createPeerConnection = () => {
        const generation = callGenerationRef.current;

        const pc = new RTCPeerConnection({
            iceServers: [
                {
                    urls: "stun:stun.l.google.com:19302"
                }
            ]
        });

        pcRef.current = pc;

        if (localStreamRef.current) {
            localStreamRef.current.getTracks().forEach(track => {
                pc.addTrack(track, localStreamRef.current);
            });
        }

        // Receive remote media
        pc.ontrack = (event) => {
            if (
                !isCurrentCall(generation, pc) ||
                !remoteVideoRef.current ||
                !event.streams[0]
            ) {
                return;
            }

            remoteVideoRef.current.srcObject =
                event.streams[0];
        };

        // Send ICE candidates
        pc.onicecandidate = (event) => {
            if (
                !isCurrentCall(generation, pc) ||
                !socket.connected ||
                !remoteSocketRef.current
            ) {
                return;
            }

            if (event.candidate) {
                socket.emit("ice-candidate", {
                    callId: callIdRef.current,
                    candidate: event.candidate
                });
            }
        };

        // ICE connection monitoring
        pc.oniceconnectionstatechange = () => {
            if (!isCurrentCall(generation, pc)) return;

            const state = pc.iceConnectionState;

            console.log("ICE state:", state);

            if (
                state === "connected" ||
                state === "completed"
            ) {
                clearReconnectTimers();

                restartAttemptsRef.current = 0;
                isRestartingRef.current = false;

                setCallStatus("Connected");
            }

            if (state === "disconnected") {
                setCallStatus("Reconnecting...");

                startReconnectTimeout();

                scheduleICERestart(pc, generation);
            }

            if (state === "failed") {
                setCallStatus("Connection interrupted");

                startReconnectTimeout();

                scheduleICERestart(pc, generation, 500);
            }
        };

        // Overall peer connection monitoring
        pc.onconnectionstatechange = () => {
            if (!isCurrentCall(generation, pc)) return;

            const state = pc.connectionState;

            console.log("Peer connection state:", state);

            if (state === "connected") {
                clearReconnectTimers();

                restartAttemptsRef.current = 0;
                isRestartingRef.current = false;

                setCallStatus("Connected");
            }

            if (state === "disconnected") {
                setCallStatus("Reconnecting...");

                startReconnectTimeout();

                scheduleICERestart(pc, generation);
            }

            if (state === "failed") {
                setCallStatus("Connection interrupted");

                startReconnectTimeout();

                scheduleICERestart(pc, generation, 500);
            }

            if (state === "connecting") {
                setCallStatus("Connecting...");
            }
        };

        return pc;
    };

    // Start outgoing call
    const startCall = () => {
        if (!targetUserId.trim()) {
            alert("Enter receiver user ID");
            return;
        }

        if (!socket.connected) {
            setCallStatus("Socket not connected");
            return;
        }

        if (activeCallRef.current) {
            cleanupCall();
        }

        callGenerationRef.current += 1;

        activeCallRef.current = true;
        callRoleRef.current = "caller";

        setCallStatus("Calling...");

        socket.emit("call-user", {
            targetUserId: targetUserId.trim()
        });
    };

    // Accept incoming call
    const acceptCall = async () => {
        const generation = callGenerationRef.current;
        const callId = callIdRef.current;

        if (!callId || !activeCallRef.current) return;

        try {
            if (!localStreamRef.current) {
                await startCamera(generation);
            }

            if (!isCurrentCall(generation)) return;

            createPeerConnection();

            socket.emit("accept-call", {
                callId
            });

            setIncomingCaller(null);
            setCallStatus("Waiting for offer...");

        } catch (error) {
            console.error("Accept call failed:", error);

            if (isCurrentCall(generation)) {
                if (socket.connected) {
                    socket.emit("reject-call", {
                        callId
                    });
                }

                cleanupCall();

                setCallStatus(
                    "Unable to access camera or microphone"
                );
            }
        }
    };

    // Reject incoming call
    const rejectCall = () => {
        const callId = callIdRef.current;

        if (!activeCallRef.current) return;

        if (socket.connected && callId) {
            socket.emit("reject-call", {
                callId
            });
        }

        cleanupCall();

        setCallStatus("Call rejected");
    };

    // End call
    const endCall = () => {
        const callId = callIdRef.current;

        if (activeCallRef.current && socket.connected && callId) {
            socket.emit("end-call", {
                callId
            });
        }

        cleanupCall();

        setCallStatus("Call ended");
    };

    // Socket event listeners
    useEffect(() => {

        // Server confirms outgoing call reservation
        const onCallRinging = ({ callId }) => {
            if (
                !activeCallRef.current ||
                callRoleRef.current !== "caller"
            ) {
                return;
            }

            callIdRef.current = callId;

            console.log("Call ID:", callId);
        };

        // Incoming call
        const onIncomingCall = ({
            callId,
            callerId,
            callerSocketId,
            callerName
        }) => {
            if (activeCallRef.current) {
                console.warn("Already handling a call");
                return;
            }

            callGenerationRef.current += 1;

            callIdRef.current = callId;
            activeCallRef.current = true;
            callRoleRef.current = "receiver";

            remoteSocketRef.current = callerSocketId;

            setIncomingCaller(callerName || callerId);
            setCallStatus("Incoming Call");
        };

        // Call accepted
        const onCallAccepted = async ({
            callId,
            receiverSocketId
        }) => {
            if (
                !activeCallRef.current ||
                callRoleRef.current !== "caller" ||
                !isMatchingCall(callId)
            ) {
                return;
            }

            const generation = callGenerationRef.current;

            try {
                remoteSocketRef.current = receiverSocketId;

                if (!localStreamRef.current) {
                    await startCamera(generation);
                }

                if (!isCurrentCall(generation)) return;

                const pc = createPeerConnection();

                const offer = await pc.createOffer();

                if (!isCurrentCall(generation, pc)) return;

                await pc.setLocalDescription(offer);

                if (!isCurrentCall(generation, pc)) return;

                socket.emit("webrtc-offer", {
                    callId,
                    offer: pc.localDescription
                });

                setCallStatus("Connecting...");

            } catch (error) {
                console.error("Offer creation failed:", error);

                if (isCurrentCall(generation)) {
                    if (socket.connected) {
                        socket.emit("end-call", { callId });
                    }

                    cleanupCall();

                    setCallStatus(
                        "Unable to start video call"
                    );
                }
            }
        };

        // Call rejected
        const onCallRejected = ({ callId }) => {
            if (!isMatchingCall(callId)) return;

            cleanupCall();

            setCallStatus("Call rejected");
        };

        // Call timeout
        const onCallTimeout = ({ callId }) => {
            if (!isMatchingCall(callId)) return;

            cleanupCall();

            setCallStatus("No answer");
        };

        // User busy
        const onUserBusy = () => {
            if (!activeCallRef.current) return;

            cleanupCall();

            setCallStatus("User is busy");
        };

        // User not found
        const onUserNotFound = () => {
            if (!activeCallRef.current) return;

            cleanupCall();

            setCallStatus("User is not online");
        };

        // Receive WebRTC offer, including ICE restart offer
        const onOffer = async ({
            callId,
            offer,
            senderId
        }) => {
            if (!isMatchingCall(callId)) return;

            const generation = callGenerationRef.current;

            try {
                remoteSocketRef.current = senderId;

                const pc =
                    pcRef.current || createPeerConnection();

                if (pc.signalingState !== "stable") {
                    console.warn(
                        "Cannot process offer:",
                        pc.signalingState
                    );

                    return;
                }

                await pc.setRemoteDescription(
                    new RTCSessionDescription(offer)
                );

                if (!isCurrentCall(generation, pc)) return;

                await processPendingCandidates(pc);

                const answer = await pc.createAnswer();

                if (!isCurrentCall(generation, pc)) return;

                await pc.setLocalDescription(answer);

                if (!isCurrentCall(generation, pc)) return;

                if (!socket.connected) return;

                socket.emit("webrtc-answer", {
                    callId,
                    answer: pc.localDescription
                });

                console.log("WebRTC answer sent");

            } catch (error) {
                console.error(
                    "Offer handling failed:",
                    error
                );

                if (isCurrentCall(generation)) {
                    setCallStatus(
                        "Unable to establish connection"
                    );
                }
            }
        };

        // Receive WebRTC answer
        const onAnswer = async ({
            callId,
            answer,
            senderId
        }) => {
            if (
                !isMatchingCall(callId) ||
                (
                    remoteSocketRef.current &&
                    senderId &&
                    senderId !== remoteSocketRef.current
                )
            ) {
                return;
            }

            const generation = callGenerationRef.current;
            const pc = pcRef.current;

            if (!pc) return;

            try {
                if (pc.signalingState !== "have-local-offer") {
                    console.warn(
                        "Unexpected answer:",
                        pc.signalingState
                    );

                    return;
                }

                await pc.setRemoteDescription(
                    new RTCSessionDescription(answer)
                );

                if (!isCurrentCall(generation, pc)) return;

                await processPendingCandidates(pc);

                console.log("WebRTC answer processed");

            } catch (error) {
                console.error(
                    "Answer handling failed:",
                    error
                );

                if (isCurrentCall(generation, pc)) {
                    setCallStatus(
                        "Unable to process call answer"
                    );
                }
            }
        };

        // Receive ICE candidate
        const onIceCandidate = async ({
            callId,
            candidate,
            senderId
        }) => {
            if (
                !isMatchingCall(callId) ||
                !candidate ||
                (
                    remoteSocketRef.current &&
                    senderId &&
                    senderId !== remoteSocketRef.current
                )
            ) {
                return;
            }

            const pc = pcRef.current;

            if (!pc || pc.connectionState === "closed") {
                return;
            }

            if (
                typeof candidate !== "object" ||
                typeof candidate.candidate !== "string"
            ) {
                console.warn("Invalid ICE candidate");
                return;
            }

            const key = getCandidateKey(candidate);

            if (receivedCandidatesRef.current.has(key)) {
                return;
            }

            receivedCandidatesRef.current.add(key);

            pendingCandidatesRef.current.push(candidate);

            if (pc.remoteDescription) {
                await processPendingCandidates(pc);
            }
        };

        // Peer disconnected
        const onCallPeerDisconnected = ({ callId }) => {
            if (!isMatchingCall(callId)) return;

            console.warn("Other participant disconnected");

            setCallStatus("Other participant reconnecting...");

            startReconnectTimeout();
        };

        // Peer reconnected with a new socket ID
        const onCallPeerReconnected = ({
            callId,
            peerSocketId
        }) => {
            if (!isMatchingCall(callId)) return;

            console.log(
                "Peer reconnected:",
                peerSocketId
            );

            remoteSocketRef.current = peerSocketId;

            // Only caller initiates ICE restart.
            if (callRoleRef.current === "caller") {
                const pc = pcRef.current;

                if (pc) {
                    scheduleICERestart(
                        pc,
                        callGenerationRef.current,
                        1000
                    );
                }
            }

            setCallStatus("Reconnecting...");
            startReconnectTimeout();
        };

        // Our socket has reconnected and backend restored call
        const onCallSessionResumed = ({
            callId,
            peerSocketId,
            role,
            status
        }) => {
            if (!isMatchingCall(callId)) return;

            console.log("Call session resumed:", {
                callId,
                peerSocketId,
                role,
                status
            });

            remoteSocketRef.current = peerSocketId || null;

            if (!peerSocketId) {
                setCallStatus(
                    "Waiting for other participant to reconnect..."
                );

                startReconnectTimeout();

                return;
            }

            setCallStatus("Reconnecting...");

            startReconnectTimeout();

            // If we are the caller, renegotiate with the new peer socket.
            if (role === "caller" && status === "active") {
                const pc = pcRef.current;

                if (pc) {
                    scheduleICERestart(
                        pc,
                        callGenerationRef.current,
                        1000
                    );
                }
            }
        };

        // Call ended by server
        const onCallEnded = ({ callId, reason }) => {
            if (!isMatchingCall(callId)) return;

            cleanupCall();

            if (reason === "connection-lost") {
                setCallStatus(
                    "Connection lost. Please call again."
                );
            } else if (reason === "no-answer") {
                setCallStatus("No answer");
            } else {
                setCallStatus("Call ended");
            }
        };

        // Socket disconnected
        const onSocketDisconnect = (reason) => {
            if (!activeCallRef.current) return;

            console.warn(
                "Socket disconnected during call:",
                reason
            );

            setCallStatus("Network interrupted. Reconnecting...");

            startReconnectTimeout();
        };

        // Register listeners
        socket.on("call-ringing", onCallRinging);
        socket.on("incoming-call", onIncomingCall);
        socket.on("call-accepted", onCallAccepted);
        socket.on("call-rejected", onCallRejected);
        socket.on("call-timeout", onCallTimeout);
        socket.on("user-busy", onUserBusy);
        socket.on("user-not-found", onUserNotFound);

        socket.on("webrtc-offer", onOffer);
        socket.on("webrtc-answer", onAnswer);
        socket.on("ice-candidate", onIceCandidate);

        socket.on(
            "call-peer-disconnected",
            onCallPeerDisconnected
        );

        socket.on(
            "call-peer-reconnected",
            onCallPeerReconnected
        );

        socket.on(
            "call-session-resumed",
            onCallSessionResumed
        );

        socket.on("call-ended", onCallEnded);

        socket.on("disconnect", onSocketDisconnect);

        return () => {
            socket.off("call-ringing", onCallRinging);
            socket.off("incoming-call", onIncomingCall);
            socket.off("call-accepted", onCallAccepted);
            socket.off("call-rejected", onCallRejected);
            socket.off("call-timeout", onCallTimeout);
            socket.off("user-busy", onUserBusy);
            socket.off("user-not-found", onUserNotFound);

            socket.off("webrtc-offer", onOffer);
            socket.off("webrtc-answer", onAnswer);
            socket.off("ice-candidate", onIceCandidate);

            socket.off(
                "call-peer-disconnected",
                onCallPeerDisconnected
            );

            socket.off(
                "call-peer-reconnected",
                onCallPeerReconnected
            );

            socket.off(
                "call-session-resumed",
                onCallSessionResumed
            );

            socket.off("call-ended", onCallEnded);

            socket.off("disconnect", onSocketDisconnect);

            cleanupCall();
        };
    }, []);

    return (
        <div>
            <h1>Video Calling Application</h1>

            <p>
                Status: <strong>{callStatus}</strong>
            </p>

            <input
                placeholder="Enter receiver user ID"
                value={targetUserId}
                onChange={e => setTargetUserId(e.target.value)}
            />

            <button
                onClick={startCall}
                disabled={activeCallRef.current}
            >
                Start Video Call
            </button>

            {incomingCaller && (
                <div>
                    <h2>Incoming Video Call</h2>

                    <p>
                        {incomingCaller} is calling you...
                    </p>

                    <button onClick={acceptCall}>
                        Accept Call
                    </button>

                    <button onClick={rejectCall}>
                        Reject Call
                    </button>
                </div>
            )}

            <br />
            <br />

            <button onClick={endCall}>
                End Call
            </button>

            <button onClick={toggleMicrophone}>
                {isMuted
                    ? "Unmute Microphone"
                    : "Mute Microphone"}
            </button>

            <button onClick={toggleCamera}>
                {isCameraOff
                    ? "Turn Camera On"
                    : "Turn Camera Off"}
            </button>

            <div>
                <h3>Local Video</h3>

                <video
                    ref={localVideoRef}
                    autoPlay
                    muted
                    playsInline
                    width="400"
                />
            </div>

            <div>
                <h3>Remote Video</h3>

                <video
                    ref={remoteVideoRef}
                    autoPlay
                    playsInline
                    width="400"
                />
            </div>
        </div>
    );
}

export default VideoCall;
