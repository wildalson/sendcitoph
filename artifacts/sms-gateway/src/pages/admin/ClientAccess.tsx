import { useEffect, useId, useState, type FormEvent } from "react";
import { Eye, EyeOff, KeyRound } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "@/hooks/useAuth";
import { useText } from "@/pages/login";

export type NewLogin = { username: string; password: string };

const action =
  "rounded bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50";

export function passwordValid(value: string) {
  return value.length >= 10 && new TextEncoder().encode(value).length <= 72;
}

export function ClientPasswordField({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const t = useText();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!visible) return;
    const hide = () => setVisible(false);
    const timer = window.setTimeout(hide, 30000);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", hide);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", hide);
    };
  }, [visible]);

  const toggle = visible
    ? t("Hide password|隐藏密码")
    : t("Show password|显示密码");
  return (
    <div className="min-w-0">
      <label
        htmlFor={id}
        className="mb-1 block text-xs font-medium text-muted-foreground"
      >
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={visible || !onChange ? "text" : "password"}
          readOnly={!onChange}
          disabled={disabled}
          required={!!onChange}
          autoComplete={onChange ? "new-password" : "off"}
          spellCheck={false}
          autoCapitalize="none"
          value={!visible && !onChange ? "********" : value}
          onChange={(e) => onChange?.(e.target.value)}
          className="w-full rounded border border-input bg-background py-2 pl-3 pr-11 text-sm text-foreground focus:border-primary focus:outline-none"
        />
        <button
          type="button"
          aria-controls={id}
          aria-label={toggle}
          title={toggle}
          onClick={() => setVisible((v) => !v)}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded text-muted-foreground hover:text-primary focus-visible:ring-2 focus-visible:ring-primary"
        >
          {visible ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
    </div>
  );
}

// Only the password just submitted by this admin is available for review.
export function LoginReview({
  login,
  onClose,
}: {
  login: NewLogin;
  onClose: (login: null) => void;
}) {
  const t = useText();
  useEffect(() => {
    const dismiss = () => onClose(null);
    if (document.hidden) {
      dismiss();
      return;
    }
    const timer = window.setTimeout(dismiss, 60000);
    document.addEventListener("visibilitychange", dismiss);
    window.addEventListener("pagehide", dismiss);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", dismiss);
      window.removeEventListener("pagehide", dismiss);
    };
  }, [onClose]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose(null);
      }}
    >
      <DialogContent className="w-[calc(100%-2rem)] max-w-sm rounded-lg bg-card">
        <DialogTitle>{t("Client login saved|客户登录信息已保存")}</DialogTitle>
        <DialogDescription>
          {t(
            "You can view this password for one minute. Closing this window or switching tabs ends access.|可在一分钟内查看此密码。关闭窗口或切换标签页后将无法再次查看。",
          )}
        </DialogDescription>
        <div>
          <p className="text-xs font-medium text-muted-foreground">
            {t("Username|用户名")}
          </p>
          <p className="break-all text-sm font-semibold">{login.username}</p>
        </div>
        <ClientPasswordField
          label={t("New password|新密码")}
          value={login.password}
        />
        <button className={action} onClick={() => onClose(null)}>
          {t("Done|完成")}
        </button>
      </DialogContent>
    </Dialog>
  );
}

export function ClientAccess({
  id,
  username,
}: {
  id: number;
  username: string;
}) {
  const t = useText();
  const { token } = useAuth();
  const [editing, setEditing] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [review, setReview] = useState<NewLogin | null>(null);
  function close() {
    setEditing(false);
    setPassword("");
    setError("");
  }
  async function reset(event: FormEvent) {
    event.preventDefault();
    if (saving || !token || !passwordValid(password)) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/admin/clients/" + id, {
        method: "PUT",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ password }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error || t("Password reset failed.|密码重置失败。"));
        return;
      }
      if (result.id !== id || !result.username) throw Error();
      close();
      setReview({ username: result.username, password });
    } catch {
      setError(
        t(
          "Could not confirm the password change. Check your connection before trying again.|无法确认密码是否已更改，请检查网络连接后重试。",
        ),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-lg border border-card-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="rounded-lg bg-primary/10 p-2 text-primary">
            <KeyRound size={18} />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">
              {t("Account access|账户登录")}
            </h2>
            <p className="mt-1 break-words text-xs text-muted-foreground">
              {t("Username|用户名")}{" "}
              <strong className="mr-2 break-all text-foreground">
                {username}
              </strong>
              {t("Saved passwords cannot be viewed.|已保存的密码无法查看。")}
            </p>
          </div>
        </div>
        {!editing && (
          <button
            className="rounded border border-primary/40 px-3 py-2 text-xs font-semibold text-primary hover:bg-primary/5"
            onClick={() => setEditing(true)}
          >
            {t("Reset password|重置密码")}
          </button>
        )}
      </div>
      {editing && (
        <form
          onSubmit={reset}
          className="mt-4 space-y-3 border-t border-border pt-4"
        >
          <div className="max-w-sm">
            <ClientPasswordField
              label={t("New password|新密码")}
              value={password}
              disabled={saving}
              onChange={(value) => {
                setPassword(value);
                setError("");
              }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              "Use at least 10 characters, up to 72 UTF-8 bytes. Resetting the password signs the client out on all devices.|密码至少为 10 个字符，最多 72 个 UTF-8 字节。重置密码后，该客户将在所有设备上退出登录。",
            )}
          </p>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <button
              className={action}
              type="submit"
              disabled={saving || !passwordValid(password)}
            >
              {saving ? t("Saving…|正在保存…") : t("Confirm reset|确认重置")}
            </button>
            <button
              type="button"
              className="rounded border border-border px-3 py-2 text-xs hover:bg-muted"
              onClick={close}
              disabled={saving}
            >
              {t("Cancel|取消")}
            </button>
          </div>
        </form>
      )}
      {review && <LoginReview login={review} onClose={setReview} />}
    </section>
  );
}
