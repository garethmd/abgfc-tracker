"use client";

import { useState } from "react";
import { toast } from "sonner";
import { $api, errorMessage } from "@/lib/api/client";
import { useMe } from "@/lib/me-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/features/fixtures/fixture-form";

/** Asks a parent who joined before passwords existed to choose one, once per visit.
 *  Without it they sit inside a 30-day session that ends at a password box they have no
 *  password for - which is exactly what happened to the first parents in Nov 2026. */
export function SetPasswordPrompt() {
  const { me } = useMe();
  const [open, setOpen] = useState(!me.has_password);
  if (me.has_password) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Choose a password</DialogTitle>
          <DialogDescription>
            You joined before the app had passwords. Choose one now so you can sign in
            next time with {me.email ?? me.username} and this password.
          </DialogDescription>
        </DialogHeader>
        <SetPasswordForm onDone={() => setOpen(false)} />
        <Button type="button" variant="ghost" className="h-11 w-full" onClick={() => setOpen(false)}>
          Not now
        </Button>
      </DialogContent>
    </Dialog>
  );
}

/** A first password for an account without one. Shared by the prompt above and
 *  Settings -> Account, so the rule and the wording live in one place. */
export function SetPasswordForm({ onDone }: { onDone: () => void }) {
  const { refetch } = useMe();
  const [password, setPassword] = useState("");
  const setFirst = $api.useMutation("post", "/api/v1/auth/set-password");

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    try {
      // Being signed in is the proof; there is no current password to give.
      await setFirst.mutateAsync({ body: { new_password: password } });
      refetch();
      toast.success("Password set");
      onDone();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <Field label="Password">
        <Input
          type="password"
          autoComplete="new-password"
          className="h-11"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          minLength={8}
          autoFocus
          required
        />
      </Field>
      <p className="text-xs text-muted-foreground">At least 8 characters.</p>
      <Button type="submit" className="h-11 w-full" disabled={setFirst.isPending || password.length < 8}>
        {setFirst.isPending ? "Saving…" : "Save password"}
      </Button>
    </form>
  );
}
