// Native date and time inputs have no offset. Keep all scheduling in Manila,
// including when the computer is on a different calendar day.
export type SendTime = { date: string; time: string };

export function manilaFields(instant: Date): SendTime {
  const timeZone = "Asia/Manila";
  return {
    date: instant.toLocaleDateString("sv-SE", { timeZone }),
    time: instant.toLocaleTimeString("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }),
  };
}

export function futureSendTime({ date, time }: SendTime, now = Date.now()) {
  if (!date || !time) return null;
  const due = new Date(`${date}T${time}:00+08:00`);
  if (!(due.getTime() > now)) return null;
  // Reject invalid dates instead of rolling them over into the next month.
  const local = manilaFields(due);
  return local.date === date && local.time === time ? due : null;
}

export function displaySendTime(instant: Date) {
  return (
    instant.toLocaleString("en-PH", {
      timeZone: "Asia/Manila",
      dateStyle: "medium",
      timeStyle: "short",
      hour12: true,
    }) + " PHT"
  );
}
