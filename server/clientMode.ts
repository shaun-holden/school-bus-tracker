// Q85 (SC-7): how the server serves the client. No imports, so tests can read
// it without loading the server.
// - 'vite': only when NODE_ENV is exactly 'development'.
// - 'static': otherwise, when the built client exists.
// - 'refuse': otherwise. Never fall back to the Vite dev server outside development.
export function clientMode(nodeEnv: string | undefined, builtFilesExist: boolean): 'vite' | 'static' | 'refuse' {
  if (nodeEnv === 'development') return 'vite';
  return builtFilesExist ? 'static' : 'refuse';
}
