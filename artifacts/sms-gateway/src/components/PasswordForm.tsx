import { useState, type FormEvent } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useText } from "@/pages/login";

export default function PasswordForm() {
  const { token, login } = useAuth();
  const t = useText();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [hasFactor, setHasFactor] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const { currentPassword, newPassword, confirmation, code } =
      Object.fromEntries(new FormData(form));
    setError("");
    setNotice("");
    if (newPassword !== confirmation) {
      setError(t("New passwords must match.|两次输入的新密码不一致。"));
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/profile", {
        method: "PUT",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ currentPassword, newPassword, code }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (data.mfa) setHasFactor(true);
        setError(data.error || t("Could not update password.|无法更改密码。"));
        return;
      }
      const { token: refreshed, ...user } = data;
      login(refreshed, user);
      form.reset();
      setNotice(
        t(
          "Password changed. Other sessions have been signed out.|密码已更改，其他会话已退出。",
        ),
      );
    } catch {
      setError(
        t(
          "Could not confirm the change. Please sign in again.|无法确认更改。请重新登录。",
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      {[
        ["currentPassword", t("Current password|当前密码")],
        ["newPassword", t("New password|新密码")],
        ["confirmation", t("Confirm new password|确认新密码")],
      ].map(([name, label]) => (
        <label
          key={name}
          className="block text-xs font-medium text-muted-foreground"
        >
          {label}
          <input
            name={name}
            required
            type="password"
            minLength={name === "currentPassword" ? 1 : 10}
            autoComplete={
              name === "currentPassword" ? "current-password" : "new-password"
            }
            className="block w-full rounded border border-input bg-background px-3 py-2 mt-1 text-sm text-foreground"
          />
        </label>
      ))}
      {hasFactor && (
        <label className="block text-xs font-medium">
          {t("Authenticator code|验证器代码")}
          <input
            required
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            className="block w-full border rounded px-3 py-2"
          />
        </label>
      )}
      <small className="text-xs text-muted-foreground">
        {t(
          "Use at least 10 characters. Changing your password signs out other sessions.|请使用至少 10 个字符。修改密码后，其他会话将退出。",
        )}
      </small>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-green-700">
          {notice}
        </p>
      )}
      <button
        className="solid rounded bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
        disabled={busy}
      >
        {busy ? t("Saving…|保存中…") : t("Change password|更改密码")}
      </button>
    </form>
  );
}
