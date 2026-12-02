import "dotenv/config";
import fs from "fs";
import path from "path";
import { createApp } from "./app";
import { setupVite, serveStatic, log } from "./vite";
import { seedMasterAdmin } from '../scripts/seed-master-admin';
import { pgError } from './dbErrors';
import { clientMode } from './clientMode';

// Re-exported for compatibility; the list lives in ./origins.
export { ALLOWED_ORIGINS } from './origins';

(async () => {
  await seedMasterAdmin().catch(err => console.error('Master admin seed error:', pgError(err)?.code, err instanceof Error ? err.name : typeof err));

  // Middleware, routes, the /api 404 and the error handler, in production order.
  const { app, server } = await createApp();

  // Outside development the Vite dev server must never run, so a missing build refuses to start.
  const builtClientPath = path.resolve(process.cwd(), "dist", "public", "index.html");
  const builtFilesExist = fs.existsSync(builtClientPath);
  const mode = clientMode(process.env.NODE_ENV, builtFilesExist);

  if (mode === 'refuse') {
    console.error('Built client missing (dist/public/index.html); refusing to start. Run npm run build.');
    process.exit(1);
  }
  if (mode === 'vite') {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = parseInt(process.env.PORT || '5000', 10);
  server.listen(port, "0.0.0.0", () => {
    log(`serving on port ${port}`);
  });
})();
