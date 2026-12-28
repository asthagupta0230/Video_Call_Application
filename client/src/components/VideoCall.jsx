
import { useEffect, useRef, useState } from "react";
import socket from "../services/socket";

function VideoCall() {
    const localVideoRef = useRef(null);
    const remoteVideoRef = useRef(null);
    const pcRef = useRef(null);
    const localStreamRef = useRef(null);
    const remoteSocketRef = useRef(null);
    const pendingCandidatesRef = useRef([]);

    const [targetUserId, setTargetUserId] = useState("");
    const [callStatus, setCallStatus] = useState("Idle");
    const [isMuted, setIsMuted] = useState(false);
    const [isCameraOff, setIsCameraOff] = useState(false);
    const [incomingCaller, setIncomingCaller] = useState(null);

    // Start Camera and Microphone
    const startCamera = async () => {
        try {
            const stream =
                await navigator.mediaDevices.getUserMedia({
                    video: true,
                    audio: true
                });

            localStreamRef.current = stream;

            if (localVideoRef.current) {
                localVideoRef.current.srcObject = stream;
            }

            return stream;
        } catch (error) {
            console.error(error);
            setCallStatus("Camera access failed");
            throw error;
        }
    };

    // Microphone Mute / Unmute
    const toggleMicrophone = () => {
        const stream = localStreamRef.current;

        if (!stream) {
            alert("Start or accept a call first.");
            return;
        }

        const audioTracks = stream.getAudioTracks();

        if (audioTracks.length === 0) {
            alert("No microphone track available.");
            return;
        }

        const newMutedState = !isMuted;

        audioTracks.forEach(track => {
            track.enabled = !newMutedState;
        });

        setIsMuted(newMutedState);
    };

    // Camera On / Off
    const toggleCamera = () => {
        const stream = localStreamRef.current;

        if (!stream) {
            alert("Start or accept a call first.");
            return;
        }

        const videoTracks = stream.getVideoTracks();

        if (videoTracks.length === 0) {
            alert("No camera track available.");
            return;
        }

        const newCameraState = !isCameraOff;

        videoTracks.forEach(track => {
            track.enabled = !newCameraState;
        });

        setIsCameraOff(newCameraState);
    };

    // Cleanup Call
    const cleanupCall = () => {
        if (pcRef.current) {
            pcRef.current.onconnectionstatechange = null;
            pcRef.current.close();
            pcRef.current = null;
        }

        if (localStreamRef.current) {
            localStreamRef.current.getTracks().forEach(track => {
                track.stop();
            });

            localStreamRef.current = null;
        }

        if (localVideoRef.current) {
            localVideoRef.current.srcObject = null;
        }

        if (remoteVideoRef.current) {
            remoteVideoRef.current.srcObject = null;
        }

        pendingCandidatesRef.current = [];
        remoteSocketRef.current = null;

        setIsMuted(false);
        setIsCameraOff(false);
        setIncomingCaller(null);
    };

    // Create WebRTC Peer Connection
    const createPeerConnection = () => {
        const pc = new RTCPeerConnection({
            iceServers: [
                { urls: "stun:stun.l.google.com:19302" }
            ]
        });

        pcRef.current = pc;

        localStreamRef.current.getTracks().forEach(track => {
            pc.addTrack(track, localStreamRef.current);
        });

        pc.ontrack = event => {
            if (remoteVideoRef.current) {
                remoteVideoRef.current.srcObject = event.streams[0];
            }
        };

        pc.onicecandidate = event => {
            if (event.candidate && remoteSocketRef.current) {
                socket.emit("ice-candidate", {
                    targetSocketId: remoteSocketRef.current,
                    candidate: event.candidate
                });
            }
        };

        pc.onconnectionstatechange = () => {
            setCallStatus(pc.connectionState);
        };

        return pc;
    };

    // Start Video Call
    const startCall = async () => {
        if (!targetUserId.trim()) {
            alert("Enter receiver user ID");
            return;
        }

        if (!socket.connected) {
            setCallStatus("Socket not connected");
            return;
        }

        try {
            if (!localStreamRef.current) {
                await startCamera();
            }

            setCallStatus("Calling...");

            socket.emit("call-user", {
                targetUserId: targetUserId.trim()
            });

        } catch (error) {
            console.error("Call start failed:", error);
        }
    };

    // Accept Incoming Call
    const acceptCall = async () => {
        try {
            await startCamera();

            createPeerConnection();

            socket.emit("accept-call", {
                callerSocketId: remoteSocketRef.current
            });

            setIncomingCaller(null);
            setCallStatus("Waiting for offer...");
        } catch (error) {
            console.error(error);
        }
    };

    // Reject Incoming Call
    const rejectCall = () => {
        socket.emit("reject-call", {
            callerSocketId: remoteSocketRef.current
        });

        cleanupCall();
        setCallStatus("Call rejected");
    };

    // End Call
    const endCall = () => {
        socket.emit("end-call");

        cleanupCall();
        setCallStatus("Call ended");
    };

    // Socket.IO Event Listeners
    useEffect(() => {

        // Incoming Call
        const onIncomingCall = ({
            callerId,
            callerSocketId,
            callerName
        }) => {
            console.log("Incoming call received:", callerId);

            remoteSocketRef.current = callerSocketId;
            setIncomingCaller(callerName || callerId);
            setCallStatus("Incoming Call");
        };

        // Call Accepted
        const onCallAccepted = async ({ receiverSocketId }) => {
            try {
                remoteSocketRef.current = receiverSocketId;

                const pc = createPeerConnection();

                const offer = await pc.createOffer();

                await pc.setLocalDescription(offer);

                socket.emit("webrtc-offer", {
                    targetSocketId: receiverSocketId,
                    offer: pc.localDescription
                });

            } catch (error) {
                console.error("Offer creation failed:", error);
            }
        };

        // Call Rejected
        const onCallRejected = () => {
            cleanupCall();
            setCallStatus("Call rejected");
        };

        // Call Timeout
        const onCallTimeout = () => {
            console.log("Call timed out");

            cleanupCall();
            setCallStatus("No answer");
        };

        // User Busy
        const onUserBusy = () => {
            console.log("User is busy");

            cleanupCall();
            setCallStatus("User is busy");
        };

        // User Not Found
        const onUserNotFound = () => {
            console.log("User is not online");

            cleanupCall();
            setCallStatus("User is not online");
        };

        // Receive WebRTC Offer
        const onOffer = async ({ offer, senderId }) => {
            try {
                remoteSocketRef.current = senderId;

                const pc =
                    pcRef.current || createPeerConnection();

                await pc.setRemoteDescription(
                    new RTCSessionDescription(offer)
                );

                const answer = await pc.createAnswer();

                await pc.setLocalDescription(answer);

                socket.emit("webrtc-answer", {
                    targetSocketId: senderId,
                    answer: pc.localDescription
                });

                for (const candidate of pendingCandidatesRef.current) {
                    await pc.addIceCandidate(candidate);
                }

                pendingCandidatesRef.current = [];

            } catch (error) {
                console.error("Offer handling failed:", error);
            }
        };

        // Receive WebRTC Answer
        const onAnswer = async ({ answer }) => {
            try {
                const pc = pcRef.current;

                if (pc) {
                    await pc.setRemoteDescription(
                        new RTCSessionDescription(answer)
                    );
                }

            } catch (error) {
                console.error("Answer handling failed:", error);
            }
        };

        // Receive ICE Candidate
        const onIceCandidate = async ({ candidate }) => {
            try {
                const pc = pcRef.current;

                if (!pc || !pc.remoteDescription) {
                    pendingCandidatesRef.current.push(candidate);
                    return;
                }

                await pc.addIceCandidate(
                    new RTCIceCandidate(candidate)
                );

            } catch (error) {
                console.error("ICE candidate error:", error);
            }
        };

        // Call Ended
        const onCallEnded = () => {
            cleanupCall();
            setCallStatus("Call ended");
        };

        // Register Socket Events
        socket.on("incoming-call", onIncomingCall);
        socket.on("call-accepted", onCallAccepted);
        socket.on("call-rejected", onCallRejected);
        socket.on("user-busy", onUserBusy);
        socket.on("user-not-found", onUserNotFound);
        socket.on("webrtc-offer", onOffer);
        socket.on("webrtc-answer", onAnswer);
        socket.on("ice-candidate", onIceCandidate);
        socket.on("call-ended", onCallEnded);
        socket.on("call-timeout", onCallTimeout);

        // Remove Socket Events
        return () => {
            socket.off("incoming-call", onIncomingCall);
            socket.off("call-accepted", onCallAccepted);
            socket.off("call-rejected", onCallRejected);
            socket.off("user-busy", onUserBusy);
            socket.off("user-not-found", onUserNotFound);
            socket.off("webrtc-offer", onOffer);
            socket.off("webrtc-answer", onAnswer);
            socket.off("ice-candidate", onIceCandidate);
            socket.off("call-ended", onCallEnded);
            socket.off("call-timeout", onCallTimeout);

            // Stop camera and microphone when component unmounts
            if (pcRef.current) {
                pcRef.current.close();
                pcRef.current = null;
            }

            if (localStreamRef.current) {
                localStreamRef.current.getTracks().forEach(track => {
                    track.stop();
                });

                localStreamRef.current = null;
            }
        };
    }, []);

    return (
        <div>
            <h1>Video Calling Application</h1>

            <p>Status: {callStatus}</p>

            <input
                placeholder="Enter receiver user ID"
                value={targetUserId}
                onChange={e => setTargetUserId(e.target.value)}
            />

            <button onClick={startCall}>
                Start Video Call
            </button>

            {/* Incoming Call UI */}
            {incomingCaller && (
                <div>
                    <h2>Incoming Video Call</h2>

                    <p>{incomingCaller} is calling you...</p>

                    <button onClick={acceptCall}>
                        Accept Call
                    </button>

                    <button onClick={rejectCall}>
                        Reject Call
                    </button>
                </div>
            )}

            <br /><br />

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
