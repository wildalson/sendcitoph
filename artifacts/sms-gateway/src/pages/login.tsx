import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { ArrowRight, Eye, EyeOff, Send, Languages } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useLang } from "@/hooks/useLang";
export function useText() {
  const { lang } = useLang();
  return (text: string) => text.split("|")[lang === "zh" ? 1 : 0] ?? text;
}
export async function api(path: string, token?: string | null, data?: unknown) {
  const response = await fetch("/api/" + path, {
    method: data ? "POST" : "GET",
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      "Content-Type": "application/json",
    },
    body: data ? JSON.stringify(data) : undefined,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result)
    throw Object.assign(
      new Error(result?.error ?? "Request failed (" + response.status + ")"),
      { mfa: result?.mfa },
    );
  return result;
}
export function Google({
  client,
  nonce,
  onToken,
}: {
  client: string;
  nonce?: string;
  onToken: (token: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const callback = useRef(onToken);
  callback.current = onToken;
  useEffect(() => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.onload = () => {
      if (!ref.current) return;
      const google = (window as any).google.accounts.id;
      google.initialize({
        client_id: client,
        ...(nonce ? { nonce } : {}),
        callback: (data: { credential: string }) =>
          callback.current(data.credential),
      });
      google.renderButton(ref.current, { theme: "outline", size: "large" });
    };
    script.onerror = () => {
      if (ref.current) ref.current.textContent = "Google sign-in unavailable";
    };
    document.head.append(script);
    return () => script.remove();
  }, [client, nonce]);
  return <div className="flex justify-center" ref={ref} />;
}
export default function Login() {
  const t = useText(),
    { lang, setLang } = useLang(),
    { login } = useAuth();
  const [, navigate] = useLocation();
  const [options, setOptions] = useState<{
    google?: string;
    register?: boolean;
    googleNonce?: string;
  }>({});
  const [mode, setMode] = useState("login");
  const [show, setShow] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [mfa, setMfa] = useState(false);
  const [google, setGoogle] = useState("");
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    api("auth/options")
      .then(setOptions)
      .catch(() => setNotice("SendcitoPH API unavailable"));
  }, []);
  function change(next: string) {
    setMode(next);
    setNotice("");
    setMfa(false);
    setGoogle("");
    setShow(false);
  }
  async function submit(credential = google) {
    if (busy) return;
    const data = Object.fromEntries(new FormData(form.current!));
    setBusy(true);
    try {
      const result = await api("auth/" + (credential ? "google" : mode), null, {
        ...data,
        credential,
      });
      if (mode === "reset") {
        change("login");
        setNotice(
          t("Password updated. Sign in again.|密码已更新，请重新登录。"),
        );
        return;
      }
      login(result.token, result.user, !!data.remember);
      navigate(result.user.role === "admin" ? "/admin" : "/");
    } catch (e: any) {
      setNotice(e.message);
      if (e.mfa) {
        setGoogle(credential);
        setMfa(true);
      }
    } finally {
      setBusy(false);
    }
  }
  async function requestOtp() {
    const email = new FormData(form.current!).get("email");
    setBusy(true);
    try {
      const r = await api("auth/register/send-otp", null, { email });
      setNotice(r.message);
    } catch (e: any) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  }
  const signing = mode === "login";
  const label = t(
    signing
      ? "Sign in|登录"
      : mode === "reset"
        ? "Reset password|重置密码"
        : "Create account|创建账户",
  );
  return (
    <main className="access">
      <section>
        <header>
          <strong>
            <Send />
            Sendcito<span>PH</span>
          </strong>
          <button onClick={() => setLang(lang === "en" ? "zh" : "en")}>
            <Languages size={17} /> {lang === "en" ? "中文" : "English"}
          </button>
        </header>
        <form
          key={mode}
          ref={form}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div>
            <h1>{signing ? t("Welcome back|欢迎回来") : label}</h1>
            <p>
              {t(
                mode === "reset"
                  ? "Use your one-time recovery key or contact your administrator.|使用一次性恢复密钥，或联系管理员。"
                  : signing
                    ? "Sign in to your messaging workspace.|登录短信工作区。"
                    : "Set up your SendcitoPH account.|设置 SendcitoPH 账户。",
              )}
            </p>
          </div>
          {!google && (
            <>
              <label>
                {t(
                  mode === "register"
                    ? "Username|用户名"
                    : "Username or email|用户名或邮箱",
                )}
                <input name="username" autoComplete="username" required />
              </label>
              {mode === "register" && (
                <>
                  <label>
                    {t("Email|邮箱")}
                    <input type="email" name="email" required />
                  </label>
                  <button type="button" disabled={busy} onClick={requestOtp}>
                    {t("Send email OTP|发送邮箱验证码")}
                  </button>
                  <label>
                    {t("Email OTP|邮箱验证码")}
                    <input
                      name="otp"
                      pattern="[0-9]{6}"
                      autoComplete="one-time-code"
                      required
                    />
                  </label>
                  <label>
                    {t("Mobile (optional)|手机（可选）")}
                    <input type="tel" name="phone" />
                  </label>
                </>
              )}
              {mode === "reset" && (
                <label>
                  {t("Recovery key|恢复密钥")}
                  <input name="recovery" required />
                </label>
              )}
              <div>
                <label htmlFor="password">
                  {t(
                    mode === "reset"
                      ? "New password (10+ characters)|新密码（至少10位）"
                      : "Password|密码",
                  )}
                </label>
                <div className="relative">
                  <input
                    id="password"
                    type={show ? "text" : "password"}
                    name="password"
                    style={{ paddingRight: 48 }}
                    autoComplete={signing ? "current-password" : "new-password"}
                    minLength={signing ? 1 : 10}
                    required
                  />
                  <button
                    type="button"
                    className="absolute right-4 top-5"
                    aria-label={show ? "Hide password" : "Show password"}
                    onClick={() => setShow(!show)}
                  >
                    {show ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>
            </>
          )}
          {mfa && (
            <label>
              {t("Authenticator code|验证器代码")}
              <input
                name="code"
                autoFocus
                required
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
              />
            </label>
          )}
          {signing && (
            <div className="flex justify-between items-center">
              <label>
                <input type="checkbox" name="remember" />{" "}
                {t("Remember me|记住我")}
              </label>
              <button type="button" onClick={() => change("reset")}>
                {t("Forgot password?|忘记密码？")}
              </button>
            </div>
          )}
          {notice && <p role="alert">{notice}</p>}
          <button className="enter" disabled={busy}>
            {busy ? "…" : label}
            <ArrowRight size={19} />
          </button>
          {signing && options.google && !google && (
            <Google
              client={options.google}
              nonce={options.googleNonce}
              onToken={submit}
            />
          )}
          {(!signing || google || options.register) && (
            <button
              type="button"
              onClick={() => change(signing && !google ? "register" : "login")}
            >
              {t(
                signing && !google
                  ? "Create account|创建账户"
                  : "Back to sign in|返回登录",
              )}
            </button>
          )}
        </form>
      </section>
      <aside aria-hidden="true">
        <div className="stars" />
        <div className="planet" />
        <i />
        <i />
        <i />
      </aside>
    </main>
  );
}
