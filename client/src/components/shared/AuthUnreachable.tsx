import { Button } from "@/components/ui/button";
import { queryClient } from "@/lib/queryClient";

/**
 * Q417: a parent link opened while the sign-in check couldn't reach the server
 * (offline cold start). Not "signed out": offer a retry instead of sending them away.
 */
export function AuthUnreachable() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-6 text-center text-foreground" data-testid="auth-unreachable">
      <p className="text-lg">Can't reach SchoolBus Tracker. Check your connection.</p>
      <Button
        className="h-12 px-6"
        onClick={() => void queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] })}
        data-testid="button-auth-retry"
      >
        Retry
      </Button>
    </div>
  );
}
