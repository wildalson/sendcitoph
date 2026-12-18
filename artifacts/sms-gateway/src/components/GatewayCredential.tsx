import { useEffect, useState } from "react";
import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { api, useText } from "@/pages/login";

type Props = {
  label: string;
  field: "key" | "password";
  gatewayId?: string;
  client?: string;
  revision: number;
};

export default function GatewayCredential({
  label,
  field,
  gatewayId,
  client,
  revision,
}: Props) {
  const { token } = useAuth();
  const t = useText();
  const [draft, setDraft] = useState("");
  const [visible, setVisible] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState("");
  const viewingSaved = visible && !!gatewayId && !draft;
  const loading = viewingSaved && saved === null;
  const id = "gateway-" + field;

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

  useEffect(() => {
    setSaved(null);
    if (!viewingSaved) return;
    let active = true;
    api("studio/gateway-credential", token, {
      client,
      id: gatewayId,
      revision,
      field,
    })
      .then(({ value }) => {
        if (active) setSaved(value);
      })
      .catch((e) => {
        if (!active) return;
        setVisible(false);
        setError(
          e.message === "Workspace changed. Refresh and retry."
            ? "Gateway settings changed. Reopen the editor.|网关设置已更新，请重新打开编辑窗口。"
            : "Could not show this credential. Try again.|无法显示此凭据，请重试。",
        );
      });
    return () => {
      active = false;
    };
  }, [viewingSaved, token, client, gatewayId, revision, field]);

  const action = t(visible ? "Hide|隐藏" : "Show|显示") + " " + t(label);
  const Icon = loading ? LoaderCircle : visible ? EyeOff : Eye;
  return (
    <div className="gatewayCredential">
      <label htmlFor={id}>{t(label)}</label>
      <div>
        <input
          id={id}
          // A revealed value is for display only. Submit only deliberate edits.
          name={viewingSaved ? undefined : field}
          type={visible && !loading ? "text" : "password"}
          value={viewingSaved ? (saved ?? "") : draft}
          placeholder={gatewayId ? "********" : undefined}
          required={!gatewayId}
          autoComplete="new-password"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => {
            const next = event.target.value;
            setDraft(next);
            if (!next) setVisible(false);
            setError("");
          }}
        />
        <button
          type="button"
          title={action}
          aria-label={action}
          aria-controls={id}
          aria-pressed={visible}
          disabled={!gatewayId && !draft}
          onClick={() => {
            setError("");
            setVisible(!visible);
          }}
        >
          <Icon
            aria-hidden
            size={17}
            className={loading ? "animate-spin" : ""}
          />
        </button>
      </div>
      {error && <p role="alert">{t(error)}</p>}
    </div>
  );
}
