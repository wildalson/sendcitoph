export const clientPermissions = {
  sendSms: true,
  sendBulkSms: true,
  uploadContacts: false,
  viewDeliveryReports: true,
  accessApiCredentials: false,
  useSenderId: true,
  exportReports: true,
  manageAutomation: true,
} as const;
export type Permission = keyof typeof clientPermissions;

export type PermissionMap = Record<Permission, boolean>;

export function getClientPermissions(
  value: unknown,
): Record<Permission, boolean> {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  const parsed =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  return Object.fromEntries(
    Object.entries(clientPermissions).map(([key, fallback]) => [
      key,
      typeof parsed[key] === "boolean" ? parsed[key] : fallback,
    ]),
  ) as Record<Permission, boolean>;
}

export function can(
  account: { role: string; permissions?: unknown },
  permission: Permission,
) {
  return (
    account.role === "admin" ||
    getClientPermissions(account.permissions)[permission]
  );
}
