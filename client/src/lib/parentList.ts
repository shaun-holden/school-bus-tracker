// Q318: one row of the admin Parents list (GET /api/admin/parents).
export interface ParentAccount {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  linkedChildren: number;
  otherSchool: boolean;
}

// Q328: the default query function turns a 401/403 into `null` (a master
// admin who has not opened a school gets 403), and a `= []` default only
// covers `undefined`. Anything that is not an array means "no list here":
// the tab shows a note instead of crashing on `.length`.
export function toParentList(data: unknown): ParentAccount[] | null {
  return Array.isArray(data) ? (data as ParentAccount[]) : null;
}
