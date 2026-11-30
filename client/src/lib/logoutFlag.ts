// Q210: the one name for the "sign-out didn't finish" note in sessionStorage
// (Q207). pushToken.ts writes it, use-auth.ts reads and clears it. No imports,
// so both can use it without a circular import.
export const LOGOUT_FAILED_KEY = "logoutFailed";
