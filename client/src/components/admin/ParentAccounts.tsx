import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { toParentList, type ParentAccount } from "@/lib/parentList";

// Q318: the school's parent accounts. "Remove account" (the same scrub as
// the parent's own delete-account, but no child is deleted) shows only for a
// full admin (Q318b), and is disabled for a parent linked to another school.
const PARENTS_KEY = ["/api/admin/parents"] as const;

// apiRequest throws "<status>: <body>"; show the server's message when there is one.
function serverMessage(error: Error): string {
  const body = error.message.replace(/^\d{3}: /, "");
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === "object" && "message" in parsed && typeof parsed.message === "string") {
      return parsed.message;
    }
  } catch {
    // not JSON: fall through
  }
  return error.message;
}

export function ParentAccounts() {
  const { toast } = useToast();
  const { user } = useAuth();
  const canRemove = user?.role === "admin";
  const [pending, setPending] = useState<ParentAccount | null>(null);

  // Q328: a 403 (a master admin with no school open) arrives as null.
  const { data, isLoading, error } = useQuery<ParentAccount[] | null>({
    queryKey: PARENTS_KEY,
  });
  const parents = toParentList(data);

  const removeMutation = useMutation({
    mutationFn: async (parentId: string) => {
      return await apiRequest(`/api/admin/parents/${encodeURIComponent(parentId)}/remove`, "POST");
    },
    onSuccess: () => {
      toast({ title: "Account removed", description: "The parent's account has been removed." });
      queryClient.invalidateQueries({ queryKey: PARENTS_KEY });
      queryClient.invalidateQueries({ queryKey: ["/api/students"] });
      setPending(null);
    },
    onError: (err: Error) => {
      toast({ title: "Couldn't remove the account", description: serverMessage(err), variant: "destructive" });
      setPending(null);
    },
  });

  const fullName = (p: ParentAccount) => [p.firstName, p.lastName].filter(Boolean).join(" ") || "—";

  return (
    <Card>
      <CardHeader>
        <CardTitle>Parents</CardTitle>
        <CardDescription>Parent accounts at your school. Removing an account deletes the login and unlinks the parent from every child.</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading parents…</p>
        ) : error ? (
          <p className="text-sm text-destructive">Couldn't load parents.</p>
        ) : parents === null ? (
          <p className="text-sm text-muted-foreground" data-testid="text-open-a-school">Open a school to see its parents.</p>
        ) : parents.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="text-no-parents">No parent accounts.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Linked children</TableHead>
                {canRemove && <TableHead className="text-right">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {parents.map((p) => (
                <TableRow key={p.id} data-testid={`row-parent-${p.id}`}>
                  <TableCell>{fullName(p)}</TableCell>
                  <TableCell>{p.email ?? "—"}</TableCell>
                  <TableCell>{p.linkedChildren}</TableCell>
                  {canRemove && (
                    <TableCell className="text-right">
                      {p.otherSchool ? (
                        <span className="text-sm text-muted-foreground" data-testid={`text-other-school-${p.id}`}>
                          Linked to another school: can't be removed here
                        </span>
                      ) : (
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => setPending(p)}
                          disabled={removeMutation.isPending}
                          data-testid={`button-remove-parent-${p.id}`}
                        >
                          Remove account
                        </Button>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <AlertDialog open={pending !== null} onOpenChange={(open) => { if (!open && !removeMutation.isPending) setPending(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this parent's account?</AlertDialogTitle>
            <AlertDialogDescription>
              Their login and personal details are deleted and they are unlinked from every child. This can't be undone. They can join again with a new link code.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removeMutation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (pending) removeMutation.mutate(pending.id);
              }}
              disabled={removeMutation.isPending}
              data-testid="button-confirm-remove-parent"
            >
              {removeMutation.isPending ? "Removing…" : "Remove account"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
