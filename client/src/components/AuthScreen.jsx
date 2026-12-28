
import { useState } from "react";
import { loginUser, registerUser } from "../services/auth";

function AuthScreen({ onAuthSuccess }) {
    const [isRegister, setIsRegister] = useState(false);

    const [username, setUsername] = useState("");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");

    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);

    const handleSubmit = async (e) => {
        e.preventDefault();

        setError("");
        setLoading(true);

        try {
            let data;

            if (isRegister) {
                data = await registerUser(
                    username,
                    email,
                    password
                );
            } else {
                data = await loginUser(email, password);
            }

if (!data.token || !data.user) {
    throw new Error("Authentication response is incomplete");
}


            // Store authentication information
            sessionStorage.setItem("token", data.token);
            sessionStorage.setItem(
                "user",
                JSON.stringify(data.user)
            );

            // Notify parent component
            onAuthSuccess(data.user);

        } catch (err) {
            setError(err.message || "Something went wrong");
        } finally {
            setLoading(false);
        }
    };

    const switchMode = () => {
        setIsRegister(!isRegister);
        setError("");
        setUsername("");
        setEmail("");
        setPassword("");
    };

    return (
        <div className="auth-container">
            <div className="auth-card">

                <div className="auth-header">
                    <h1>VideoCall</h1>
                    <p>
                        {isRegister
                            ? "Create your account to get started"
                            : "Welcome back! Sign in to continue"}
                    </p>
                </div>

                <form onSubmit={handleSubmit}>

                    {isRegister && (
                        <div className="form-group">
                            <label>Username</label>

                            <input
                                type="text"
                                placeholder="Enter your username"
                                value={username}
                                onChange={(e) =>
                                    setUsername(e.target.value)
                                }
                                minLength={3}
                                required
                            />
                        </div>
                    )}

                    <div className="form-group">
                        <label>Email Address</label>

                        <input
                            type="email"
                            placeholder="Enter your email"
                            value={email}
                            onChange={(e) =>
                                setEmail(e.target.value)
                            }
                            required
                        />
                    </div>

                    <div className="form-group">
                        <label>Password</label>

                        <input
                            type="password"
                            placeholder="Enter your password"
                            value={password}
                            onChange={(e) =>
                                setPassword(e.target.value)
                            }
                            minLength={8}
                            required
                        />
                    </div>

                    {error && (
                        <div className="auth-error" role="alert">
                            {error}
                        </div>
                    )}

                    <button
                        type="submit"
                        className="auth-submit"
                        disabled={loading}
                    >
                        {loading
                            ? "Please wait..."
                            : isRegister
                                ? "Create Account"
                                : "Login"}
                    </button>

                </form>

                <div className="auth-switch">
                    {isRegister
                        ? "Already have an account?"
                        : "Don't have an account?"}

                    <button
                        type="button"
                        onClick={switchMode}
                    >
                        {isRegister ? "Login" : "Register"}
                    </button>
                </div>

            </div>
        </div>
    );
}

export default AuthScreen;
