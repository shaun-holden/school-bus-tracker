// Q264: typed access to the useAuth() mutation options that a test captured
// from a mocked useMutation. Each mutation's variables type is read from the
// hook's own mutateAsync, so a wrong field name in a test's variables fails
// `npm run check:tests`.
import type { MutationOptions } from '@tanstack/react-query';
import type { useAuth } from '../../client/src/hooks/use-auth';

type Auth = ReturnType<typeof useAuth>;

export type AuthVars = {
  '/api/auth/login': Parameters<Auth['loginAsync']>[0];
  '/api/auth/register': Parameters<Auth['registerAsync']>[0];
  '/api/auth/logout': Parameters<Auth['logoutAsync']>[0];
  '/api/auth/delete-account': Parameters<Auth['deleteAccountAsync']>[0];
};
export type AuthPath = keyof AuthVars;

export type AuthMutationOpts<P extends AuthPath> = MutationOptions<unknown, Error, AuthVars[P], unknown>;

/** The captured options of the `path` mutation, typed with that mutation's variables. */
export function authMutationOpts<P extends AuthPath>(
  captured: Record<string, unknown> | undefined,
  path: P,
): AuthMutationOpts<P> {
  if (!captured || !String(captured.mutationFn).includes(path)) {
    throw new Error(`no captured mutation options for ${path}`);
  }
  // The mocked useMutation records the options untyped; the mutationFn check
  // above shows they are the real options of the `path` mutation.
  return captured as unknown as AuthMutationOpts<P>;
}
