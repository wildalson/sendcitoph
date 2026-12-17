import { ReportTime } from "@/components/ReportTime";
import { useParams, Link } from "wouter";
import { useGetTask, useListRecords } from "@workspace/api-client-react";
import { ArrowLeft, CheckCircle, XCircle, Send, TrendingUp } from "lucide-react";
import { DeliveryNote } from "@/components/DeliveryNote";
import { displaySendTime } from "@/lib/schedule";

const RESULT_STYLES: Record<string, string> = {
  delivered: "bg-green-500/10 text-green-700 border-green-500/20",
  failed: "bg-red-500/10 text-red-700 border-red-500/20",
};

const RESULT_LABELS: Record<string, string> = {
  delivered: "Delivered",
  failed: "Failed",
  simulated: "Simulated",
  unknown: "Unknown",
};

export default function TaskDetailPage() {
  const params = useParams<{ id: string }>();
  const id = parseInt(params.id);
  const { data: task, isLoading } = useGetTask(id);
  const { data: records } = useListRecords({ taskId: id, pageSize: 50 });

  if (isLoading) {
    return (
      <div className="p-6 max-w-5xl mx-auto">
        <div className="animate-pulse space-y-4">
          <div className="h-6 bg-muted rounded w-48" />
          <div className="h-32 bg-card rounded-lg" />
        </div>
      </div>
    );
  }

  if (!task) {
    return (
      <div className="p-6 max-w-5xl mx-auto text-center">
        <p className="text-muted-foreground">Task not found.</p>
        <Link href="/tasks"><span className="text-primary text-sm mt-2 cursor-pointer inline-block">Back to tasks</span></Link>
      </div>
    );
  }

  const stats = [
    { label: "Total Recipients", value: task.totalRecipients.toLocaleString(), icon: Send, color: "text-foreground" },
    { label: "Sent Count", value: task.sentCount.toLocaleString(), icon: Send, color: "text-blue-700" },
    { label: "Delivered", value: task.deliveredCount.toLocaleString(), icon: CheckCircle, color: "text-green-700" },
    { label: "Failed", value: task.failedCount.toLocaleString(), icon: XCircle, color: "text-destructive" },
    { label: "Success Rate", value: `${task.successRate}%`, icon: TrendingUp, color: "text-amber-700" },
    { label: "Delivery Rate", value: `${task.deliveryRate}%`, icon: TrendingUp, color: "text-primary" },
  ];

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-5">
      <div className="flex items-center gap-3">
        <Link href="/tasks">
          <span className="p-1.5 rounded hover:bg-muted/60 text-muted-foreground hover:text-foreground transition-colors cursor-pointer inline-block">
            <ArrowLeft className="w-4 h-4" />
          </span>
        </Link>
        <div>
          <h1 className="text-base font-bold text-foreground">{task.name}</h1>
          <p className="text-xs text-muted-foreground">Task #{task.id} · {task.productName} · {new Date(task.createdAt).toLocaleString("en-PH", { timeZone: "Asia/Manila" })}</p>
          {task.status === "pending" && task.scheduledAt && (
            <Link href="/studio/campaigns" className="mt-1 block text-xs font-medium text-primary">
              {displaySendTime(new Date(task.scheduledAt))} · Manage schedule →
            </Link>
          )}
        </div>
        <span className={`ml-auto px-2 py-0.5 rounded border text-xs capitalize ${
          task.status === "completed" ? "bg-green-500/10 text-green-700 border-green-500/20" :
          task.status === "failed" ? "bg-destructive/10 text-destructive border-destructive/20" :
          "bg-amber-500/10 text-amber-700 border-amber-500/20"
        }`}>
          {task.status}
        </span>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {stats.map((s) => {
          return (
            <div key={s.label} className="bg-card border border-card-border rounded-lg p-3">
              <p className="text-xs text-muted-foreground mb-1">{s.label}</p>
              <p className={`text-xl font-bold font-mono ${s.color}`}>{s.value}</p>
            </div>
          );
        })}
      </div>

      {/* Message content */}
      <div className="bg-card border border-card-border rounded-lg p-4">
        <p className="text-xs font-medium text-muted-foreground mb-2">Message Content</p>
        <p className="text-sm text-foreground font-mono bg-background rounded px-3 py-2 border border-border">
          {task.messageContent}
        </p>
        <div className="flex gap-4 mt-2 text-xs text-muted-foreground">
          <span>Sender: <span className="text-foreground">{task.senderId || "Provider default"}</span></span>
          <span>Cost: <span className="text-primary font-mono">₱{task.cost.toFixed(2)}</span></span>
        </div>
      </div>

      {/* Records table */}
      <div className="bg-card border border-card-border rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-border">
          <h3 className="text-xs font-semibold text-foreground">Delivery Records ({records?.total ?? 0} total, showing {records?.data.length ?? 0})</h3>
        </div>
        <div data-report="detail">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/30">
                <th scope="col" style={{ width: 152 }} className="text-left px-4 py-2.5 text-muted-foreground font-medium">Recipient</th>
                <th scope="col" style={{ width: 130 }} className="text-left px-4 py-2.5 text-muted-foreground font-medium">Send Result</th>
                <th scope="col" className="text-left px-4 py-2.5 text-muted-foreground font-medium">Delivery Result</th>
                <th scope="col" style={{ width: 134 }} className="text-left px-4 py-2.5 text-muted-foreground font-medium">Delivery Time</th>
                <th scope="col" style={{ width: 100 }} className="text-center px-4 py-2.5 text-muted-foreground font-medium">Latency</th>
                <th scope="col" style={{ width: 106 }} className="text-right px-4 py-2.5 text-muted-foreground font-medium">Cost</th>
              </tr>
            </thead>
            <tbody>
              {records?.data.map((r) => (
                <tr key={r.id} className="border-b border-border/50 hover:bg-muted/20 transition-colors">
                  <td data-label="Recipient" className="recipient px-4 py-2.5 font-mono text-foreground">{r.recipient}</td>
                  <td data-label="Send Result" className="px-4 py-2.5">
                    <span className={`px-1.5 py-0.5 rounded border text-xs ${RESULT_STYLES[r.sendResult]}`}>
                      {RESULT_LABELS[r.sendResult] ?? r.sendResult}
                    </span>
                  </td>
                  <td data-label="Delivery Result" className="wide px-4 py-2.5">
                    <span className={`px-1.5 py-0.5 rounded border text-xs ${RESULT_STYLES[r.sendResult]}`}>
                      {RESULT_LABELS[r.sendResult] ?? r.sendResult}
                    </span>
                    <DeliveryNote reason={r.failReason} />
                  </td>
                  <td data-label="Delivery Time" className="px-4 py-2.5 text-muted-foreground">
                    <ReportTime value={r.deliveredAt} seconds />
                  </td>
                  <td data-label="Latency" className="px-4 py-2.5 text-center">
                    {r.deliveryLatency != null ? (
                      <span className={`px-2 py-0.5 rounded text-xs font-mono font-bold ${
                        r.deliveryLatency > 100 ? "bg-destructive/10 text-destructive" : "bg-green-500/10 text-green-700"
                      }`}>
                        {r.deliveryLatency}
                      </span>
                    ) : "—"}
                  </td>
                  <td data-label="Cost" className="px-4 py-2.5 text-right font-mono text-foreground">₱{r.cost.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
