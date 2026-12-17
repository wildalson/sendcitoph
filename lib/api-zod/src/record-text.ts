const states: Record<string, [string, string]> = {
  processing: ["Submitting", "提交中"],
  accepted: ["Accepted", "提交成功"],
  submitted: ["Awaiting receipt", "待回执"],
  delivered: ["Delivered", "已送达"],
  failed: ["Failed", "失败"],
  unknown: ["Outcome uncertain", "结果未知"],
  simulated: ["Simulated", "模拟发送"],
};
export function statusText(status: string, zh: boolean) {
  return states[status]?.[zh ? 1 : 0] ?? status;
}

const messages: Record<string, string> = {
  "The gateway connection timed out before the SMS was sent.":
    "连接短信网关超时，短信未提交。",
  "The gateway login (SMPP bind) timed out.": "SMPP 绑定超时，短信未提交。",
  "The connection closed during gateway login (SMPP bind).":
    "SMPP 绑定期间连接已断开。",
  "The gateway’s secure connection (TLS) timed out before the SMS was sent.":
    "与网关建立 TLS 连接超时，短信未提交。",
  "The gateway’s secure connection (TLS) failed before the SMS was sent.":
    "与网关建立 TLS 连接失败，短信未提交。",
  "The gateway’s TLS certificate could not be verified.":
    "网关 TLS 证书校验失败。",
  "The gateway address could not be resolved (DNS).": "网关域名解析失败。",
  "The gateway refused the connection.": "网关拒绝连接。",
  "The gateway could not be reached.": "无法连接到短信网关。",
  "Could not connect to the SMS gateway.": "无法连接到短信网关。",
  "The gateway did not accept the SMS.": "网关未受理该短信。",
  "No gateway is available for this SMS.": "没有可用的短信通道。",
  "Account or workspace unavailable": "账户或工作区不可用。",
  "No eligible recipients": "没有符合发送条件的号码，请检查号码及退订状态。",
  "This gateway is no longer available. Choose another gateway.":
    "所选网关已停用，请选择其他网关。",
  "Check gateway coverage, sender approval and message length":
    "请检查网关覆盖范围、发送方 ID 审批状态和短信长度。",
  "No active gateway. Contact your administrator.":
    "没有可用网关，请联系管理员。",
  "Check invalid phone numbers": "请检查接收号码格式。",
  "Message segment count changed after scheduling":
    "定时任务的短信计费条数已发生变化。",
  "Complete the message and missing contact fields":
    "请补全短信内容和联系人字段。",
  "SMS content must be 160 characters or fewer after personalization.":
    "替换变量后的短信内容不能超过 160 个字符。",
  "Delivery failed": "短信未送达。",
  "Confirm outcome with provider before retrying":
    "提交结果未知，请先向短信服务商核实，避免重复发送。",
  "SMPP submission outcome is unknown. Check with the provider before retrying.":
    "SMPP 提交结果未知，请先向短信服务商核实，避免重复发送。",
  "SMPP session closed before submission": "提交前 SMPP 连接已断开。",
  "SMPP requires a nonempty single-segment message":
    "该 SMPP 通道仅支持单条短信，内容不能为空。",
  "Route changed before submission": "提交前通道配置已变更。",
  "Unable to prepare provider submission": "提交前校验失败。",
  "Dispatch interrupted. Check supplier records before retrying.":
    "发送中断，请先向短信服务商核实，避免重复发送。",
  "The gateway rate limit was reached (HTTP 429).":
    "超过网关提交速率限制（HTTP 429）。",
};
export function reasonText(reason: string | null | undefined, zh: boolean) {
  if (!reason) return "";
  const smpp = reason.match(
    /^The gateway rejected the (login|message) \(SMPP status (\d+)\)\./,
  );
  if (smpp?.[1] === "login" && smpp[2] === "5")
    return zh
      ? "网关返回会话已绑定（SMPP 状态码 5），短信未提交。"
      : "The gateway reported an already bound session (SMPP status 5).";
  if (!zh) return reason;
  if (smpp)
    return (
      (smpp[1] === "login" ? "网关拒绝绑定" : "网关拒绝提交短信") +
      "（SMPP 状态码 " +
      smpp[2] +
      "）。"
    );
  const old = reason.match(/^No gateway accepted this SMS(?: after (\d+)s)?\./);
  if (old)
    return (
      (old[1] ? old[1] + " 秒内" : "") +
      "没有网关受理该短信，系统未记录具体原因。"
    );
  if (messages[reason]) return messages[reason];
  const http = reason.match(/\(HTTP (\d+)\)/);
  if (http) return "网关拒绝请求（HTTP " + http[1] + "）。";
  if (/[\u4e00-\u9fff]/.test(reason)) return reason;
  return "请联系管理员核实网关返回的错误。";
}
