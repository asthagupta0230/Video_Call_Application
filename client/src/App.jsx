
import { useEffect, useState } from "react";
import AuthScreen from "./components/AuthScreen";
import VideoCall from "./components/VideoCall";
import socket from "./services/socket";

function App() {
    const [user, setUser] = useState(null);
    const [isRestoring, setIsRestoring] = useState(true);

    // Restore and validate saved login session
    useEffect(() => {
        const restoreSession = async () => {
            const token = sessionStorage.getItem("token");

            if (!token) {
                sessionStorage.removeItem("user");
                setIsRestoring(false);
                return;
            }

            try {
                const response = await fetch(
                    "http://localhost:5000/api/auth/me",
                    {
                        method: "GET",
                        headers: {
                            Authorization: `Bearer ${token}`
                        }
                    }
                );

                if (!response.ok) {
                    throw new Error("Session expired or invalid");
                }

                const data = await response.json();

                setUser(data.user);

                sessionStorage.setItem(
                    "user",
                    JSON.stringify(data.user)
                );

            } catch (error) {
                console.error("Session restoration failed:", error);

                sessionStorage.removeItem("token");
                sessionStorage.removeItem("user");

                setUser(null);
            } finally {
                setIsRestoring(false);
            }
        };

        restoreSession();
    }, []);

    // Connect authenticated user to Socket.IO
    useEffect(() => {
        if (isRestoring || !user) {
            return;
        }

        const token = sessionStorage.getItem("token");

        if (!token) {
            setUser(null);
            return;
        }

        socket.auth = { token  };

        const handleConnectError = (error) => {
            console.error(
                "Socket authentication/connection error:",
                error.message
            );

            if (
                error.message === "Invalid or expired authentication token" ||
                error.message === "Authentication token required"
            ) {
                socket.disconnect();

                sessionStorage.removeItem("token");
                sessionStorage.removeItem("user");

                setUser(null);
            }
        };

        socket.on("connect_error", handleConnectError);

        if (!socket.connected && !socket.active) {
            socket.connect();
        }

        return () => {
            socket.off("connect_error", handleConnectError);
        };
    }, [user, isRestoring]);

    // Called after successful login or registration
    const handleAuthSuccess = (authenticatedUser) => {
        setUser(authenticatedUser);
    };

    // Logout
    const handleLogout = () => {
        socket.disconnect();

        sessionStorage.removeItem("token");
        sessionStorage.removeItem("user");

        setUser(null);
    };

    if (isRestoring) {
        return <div>Checking authentication...</div>;
    }

    if (!user) {
        return (
            <AuthScreen onAuthSuccess={handleAuthSuccess} />
        );
    }

    return (
        <div>
            <header>
                <span>Welcome, {user.username}</span>

                <button onClick={handleLogout}>
                    Logout
                </button>
            </header>

            <VideoCall />
        </div>
    );
}

export default App;
