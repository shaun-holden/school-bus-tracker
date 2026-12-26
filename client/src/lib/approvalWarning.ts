// Q442: a school whose billing is missing, empty or 'none' has not picked a
// plan or set up payment. Approving or reactivating it lets it use the app
// without paying (once approved, the app no longer sends it to the plans
// page), so the master admin is warned first. Matches the server's
// "No Payment" count (!billingStatus || billingStatus === 'none').
export function needsNoPlanWarning(billingStatus: string | null | undefined): boolean {
  return !billingStatus || billingStatus === "none";
}
