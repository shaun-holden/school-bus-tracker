import passport from "passport";
import { Strategy as LocalStrategy } from "passport-local";
import { Express, RequestHandler } from "express";
import session from "express-session";
import bcrypt from "bcryptjs";
import connectPg from "connect-pg-simple";
import crypto from "crypto";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { storage } from "./storage";
import { db } from "./db";
import { User, users, companies } from "@shared/schema";
import { sessionDecision, isCompanyGateAllowed } from "./authGate";
import { hashToken } from "./tokenHash";
import { sendPasswordResetEmail, sendDriverInvitationEmail, sendEmployeeInvitationEmail } from "./emailService";
import { errorCode, pgError } from "./dbErrors";
import { appBaseUrl, buildPasswordSetupUrl } from "./appUrl";
import { safeIssues } from "./zodIssues";

// Rate limiters for auth endpoints

// Login, per IP + email: 10 FAILED logins per 15 min. Successful logins are
// not counted (skipSuccessfulRequests: status < 400), so staff sharing one
// school Wi-Fi don't lock each other out, and one person's typos only block
// that email from that IP. express.json runs app-wide before routes, so
// req.body is parsed here.
export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // 10 failed attempts per IP + email per window
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const rawEmail = req.body?.email;
    const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
    return `${ipKeyGenerator(req.ip ?? "")}|${email}`;
  },
  message: { message: "Too many attempts, please try again in 15 minutes" },
  standardHeaders: true,
  legacyHeaders: false,
});

// Login, per IP backstop: 100 FAILED logins per 15 min across all emails,
// against password spraying from one address. Runs before loginLimiter.
export const loginIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // 100 failed attempts per IP per window
  skipSuccessfulRequests: true,
  message: { message: "Too many attempts, please try again in 15 minutes" },
  standardHeaders: true,
  legacyHeaders: false,
});

// Sensitive non-login auth routes (forgot-password, reset-password, driver
// invitation verify/complete): 10 requests per 15 min per IP, ALL requests
// counted. One shared instance; no longer shared with login.
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // 10 attempts per window
  message: { message: "Too many attempts, please try again in 15 minutes" },
  standardHeaders: true,
  legacyHeaders: false,
});

export const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5, // 5 registrations per hour
  message: { message: "Too many accounts created, please try again later" },
  standardHeaders: true,
  legacyHeaders: false,
});

// Q484: staff a forgot-password request answers with a fresh invite (while
// they have no password row yet): driver, admin or driver_admin with a company.
function isInvitableStaff(user: User): user is User & { companyId: string } {
  return (user.role === 'driver' || user.role === 'admin' || user.role === 'driver_admin') && !!user.companyId;
}

// Q493: hashToken lives in ./tokenHash (one copy for every token hash).

// Q540: forgot-password sends at most one email per account every 2 minutes,
// read from what is stored: a reset token or a pending invite made less than
// 2 minutes ago (its expiry is still more than its lifetime minus 2 minutes
// away) means one was just sent, so nothing is sent and it stays valid.
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const FORGOT_INVITE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const FORGOT_RESEND_GAP_MS = 2 * 60 * 1000; // 2 minutes
function sentInLastGap(expiresAt: Date | null | undefined, ttlMs: number): boolean {
  if (!expiresAt) return false;
  return expiresAt.getTime() - Date.now() > ttlMs - FORGOT_RESEND_GAP_MS;
}

declare global {
  namespace Express {
    interface User {
      id: string;
      email: string | null;
      firstName: string | null;
      lastName: string | null;
      role: string;
      companyId: string | null;
      companyRoleId: string | null;
      assignedRouteId?: string | null;
      isOnDuty?: boolean | null;
      // HF3: the user's company status, loaded at login and on every request.
      // Null when the user has no company or the company row is missing.
      companyStatus?: string | null;
      companyIsActive?: boolean | null;
    }
  }
}

const DEACTIVATED_MESSAGE = "This account has been deactivated. Contact your administrator.";
// Q497: a suspended or rejected school's people are told why sign-in stops.
// The school's admins (admin, Driver + Admin) are sent to support; everyone
// else to their school.
const SCHOOL_CLOSED_ADMIN_MESSAGE = "Your school's account isn't active. Please contact support@schoolbustracker.org.";
const SCHOOL_CLOSED_MESSAGE = "Your school's account isn't active. Please contact your school.";

/** The sign-in answer after sessionDecision said 'reject' (correct password only). */
function rejectMessage(user: { role?: string | null; isActive?: boolean | null }, company: { status?: string | null } | null | undefined): string {
  // The user's own archived account wins over the school's status.
  if (user.isActive === false) return DEACTIVATED_MESSAGE;
  if (company && (company.status === 'suspended' || company.status === 'rejected')) {
    return user.role === 'admin' || user.role === 'driver_admin' ? SCHOOL_CLOSED_ADMIN_MESSAGE : SCHOOL_CLOSED_MESSAGE;
  }
  return DEACTIVATED_MESSAGE;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = await bcrypt.genSalt(12);
  return bcrypt.hash(password, salt);
}

export async function comparePasswords(supplied: string, stored: string): Promise<boolean> {
  return bcrypt.compare(supplied, stored);
}

// Q469/Q500: an unknown email and an account with no password row still run one
// comparison, against this dummy hash of the same cost as real ones, so every
// failed sign-in takes about as long. Made at start-up from a random value: no
// real hash and no secret in the source.
const DUMMY_PASSWORD_HASH: Promise<string> = hashPassword(crypto.randomBytes(32).toString("hex"));
DUMMY_PASSWORD_HASH.catch(() => {});

export function getSession() {
  const sessionTtl = 7 * 24 * 60 * 60 * 1000; // 1 week
  const PgStore = connectPg(session);
  const sessionStore = new PgStore({
    conString: process.env.DATABASE_URL,
    createTableIfMissing: false,
    ttl: sessionTtl,
    tableName: "sessions",
  });
  
  return session({
    secret: (() => {
      if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
      const env = process.env.NODE_ENV;
      // Only explicit dev/test environments get an ephemeral fallback.
      // Anything else (prod, staging, or unset) must provide SESSION_SECRET.
      if (env !== 'development' && env !== 'test') {
        throw new Error('SESSION_SECRET must be set (NODE_ENV=' + env + ')');
      }
      console.warn('SESSION_SECRET not set — generating ephemeral random secret for dev/test only');
      return crypto.randomBytes(32).toString('hex');
    })(),
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
      maxAge: sessionTtl,
    },
  });
}

export async function setupCustomAuth(app: Express) {
  app.set("trust proxy", 1);
  app.use(getSession());
  app.use(passport.initialize());
  app.use(passport.session());

  // HF3 / SEC-7: company gate. Runs right after passport.session(), before the
  // master-admin impersonation overlay in routes.ts, so the real role is seen.
  // Users of a company that is not approved+active may only reach the
  // onboarding/billing allow-list in server/authGate.ts. Path matching there is
  // case-insensitive (Express routes match /API/drivers too).
  app.use((req, res, next) => {
    const user = req.user as Express.User | undefined;
    if (!isCompanyGateAllowed(req.path, user)) {
      return res.status(403).json({
        message: "Your company account is not active yet.",
        code: "COMPANY_NOT_ACTIVE",
      });
    }
    next();
  });

  passport.use(
    new LocalStrategy(
      { usernameField: 'email', passwordField: 'password' },
      async (email, password, done) => {
        try {
          const user = await storage.getUserByEmail(email);
          const credentials = user ? await storage.getPasswordCredentials(user.id) : undefined;
          // Q469/Q500: an unknown email and an account with no password row get
          // the same answer as a wrong password, after the same one comparison.
          if (!user || !credentials) {
            await comparePasswords(password, await DUMMY_PASSWORD_HASH);
            return done(null, false, { message: 'Invalid email or password' });
          }

          const isValid = await comparePasswords(password, credentials.passwordHash);
          if (!isValid) {
            return done(null, false, { message: 'Invalid email or password' });
          }

          // HF3 / SEC-19: only after the password check passes, so a wrong
          // password never reveals that an account is deactivated.
          const company = user.companyId ? await storage.getCompanyById(user.companyId) : undefined;
          if (sessionDecision(user, company) === 'reject') {
            return done(null, false, { message: rejectMessage(user, company) });
          }

          return done(null, {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            role: user.role,
            companyId: user.companyId,
            companyRoleId: user.companyRoleId,
            companyStatus: company?.status ?? null,
            companyIsActive: company?.isActive ?? null,
          });
        } catch (error) {
          return done(error);
        }
      }
    )
  );

  passport.serializeUser((user: Express.User, done) => {
    done(null, user.id);
  });

  passport.deserializeUser(async (id: string, done) => {
    try {
      // HF3 / SEC-19: one users LEFT JOIN companies query per request (instead
      // of getUser + getCompanyById). companyStatus is null when the user has
      // no company or the company row is missing; the company gate blocks the
      // latter. A thrown lookup goes to done(err) and never allows the session.
      const [row] = await db
        .select({
          user: users,
          companyStatus: companies.status,
          companyIsActive: companies.isActive,
          companyRowId: companies.id,
        })
        .from(users)
        .leftJoin(companies, eq(users.companyId, companies.id))
        .where(eq(users.id, id))
        .limit(1);
      const user = row?.user;
      if (!user) {
        return done(null, false);
      }
      const company = row.companyRowId
        ? { status: row.companyStatus, isActive: row.companyIsActive }
        : null;
      // Archived user or suspended/rejected company: end the session.
      if (sessionDecision(user, company) === 'reject') {
        return done(null, false);
      }
      done(null, {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        companyId: user.companyId,
        companyRoleId: user.companyRoleId,
        assignedRouteId: user.assignedRouteId,
        isOnDuty: user.isOnDuty,
        companyStatus: company?.status ?? null,
        companyIsActive: company?.isActive ?? null,
      });
    } catch (error) {
      done(error);
    }
  });

  app.post("/api/auth/register", registerLimiter, async (req, res) => {
    try {
      // HF3 / SEC-8: `companySlug` is deliberately ignored. Nobody joins a
      // company by its slug any more: parents join through a link code
      // (/api/link-child assigns the company), drivers through an invitation.
      const { email, password, firstName, lastName, role } = req.body;

      if (!email || !password) {
        return res.status(400).json({ message: "Email and password are required" });
      }

      if (password.length < 8) {
        return res.status(400).json({ message: "Password must be at least 8 characters" });
      }

      // Drivers are invited by their company admin. Checked BEFORE the
      // email-exists lookup so this response never reveals whether an email
      // is registered.
      if (role === 'driver') {
        return res.status(400).json({ message: "Drivers join by invitation from their company administrator." });
      }

      // Self-registration creates parents only, with no company.
      const userRole = 'parent';
      const companyId: string | null = null;

      const existingUser = await storage.getUserByEmail(email);
      if (existingUser) {
        return res.status(400).json({ message: "Email already registered" });
      }

      const hashedPassword = await hashPassword(password);

      const user = await storage.createUserWithPassword({
        email,
        firstName: firstName || null,
        lastName: lastName || null,
        companyId,
        role: userRole,
      }, hashedPassword);

      req.login({
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        companyId: user.companyId,
        companyRoleId: user.companyRoleId,
        companyStatus: null,
        companyIsActive: null,
      }, (err) => {
        if (err) {
          console.error("Login after register error:", errorCode(err));
          return res.status(500).json({ message: "Registration successful but login failed" });
        }
        res.status(201).json({
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          role: user.role,
          companyId: user.companyId,
        });
      });
    } catch (error) {
      console.error("Registration failed", pgError(error)?.code);
      res.status(500).json({ message: "Registration failed" });
    }
  });

  app.post("/api/auth/login", loginIpLimiter, loginLimiter, (req, res, next) => {
    passport.authenticate('local', (err: any, user: any, info: any) => {
      if (err) {
        return res.status(500).json({ message: "Login failed" });
      }
      if (!user) {
        return res.status(401).json({ message: info?.message || "Invalid credentials" });
      }
      req.login(user, (loginErr) => {
        if (loginErr) {
          return res.status(500).json({ message: "Login failed" });
        }
        res.json({
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          role: user.role,
          companyId: user.companyId,
        });
      });
    })(req, res, next);
  });

  const logoutBodySchema = z.object({ deviceToken: z.string().min(1).max(512).optional() });

  app.post("/api/auth/logout", async (req, res) => {
    // Before destroying the session, logout turns off this phone's push token
    // (sent by the app as `deviceToken`) and the caller's web tokens. It never
    // touches another user's rows and never turns off all of the caller's
    // devices (other phones stay signed up). A bad body is ignored, never a 400.
    const userId = (req.user as Express.User | undefined)?.id;
    if (userId) {
      try {
        const parsed = logoutBodySchema.safeParse(req.body ?? {});
        if (parsed.success && parsed.data.deviceToken) {
          await storage.deactivateDeviceTokenForUser(userId, parsed.data.deviceToken);
        }
        await storage.deactivateWebDeviceTokensForUser(userId);
      } catch (err) {
        console.error("Failed to deactivate device tokens on logout", pgError(err)?.code);
        // Proceed with logout anyway — session destruction is more important
        // than token cleanup, and stale tokens are a lesser evil than a
        // stuck session.
      }
    }
    req.logout((err) => {
      if (err) {
        return res.status(500).json({ message: "Logout failed" });
      }
      res.json({ message: "Logged out successfully" });
    });
  });

  // Account self-deletion for parents and drivers. Staff accounts and an
  // impersonating master admin are refused. The user id and role come from the
  // session only, never from the body. The data change is a scrub + deactivate
  // in storage.deleteOwnAccount (never a hard delete of users).
  const deleteAccountBodySchema = z.object({ password: z.string().min(1).max(200) });

  app.post("/api/auth/delete-account", authLimiter, isAuthenticated, async (req, res) => {
    try {
      const parsed = deleteAccountBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid request", details: safeIssues(parsed.error.issues) });
      }

      const sessionUser = req.user as Express.User;
      const userId = sessionUser.id;
      const role = sessionUser.role;
      if ((role !== 'parent' && role !== 'driver') || (req.session as any).impersonatedCompanyId) {
        return res.status(403).json({
          code: 'CONTACT_SUPPORT',
          message: "Staff accounts are removed by your school's administrator. Please contact support.",
        });
      }

      const creds = await storage.getPasswordCredentials(userId);
      if (!creds || !(await comparePasswords(parsed.data.password, creds.passwordHash))) {
        console.warn('Account deletion refused: bad password', { userId });
        return res.status(400).json({ code: 'BAD_PASSWORD', message: 'Password is incorrect' });
      }

      const companyId = sessionUser.companyId;
      const result = await storage.deleteOwnAccount(userId);
      if (result === 'on_duty') {
        return res.status(409).json({ code: 'ON_DUTY', message: 'Go off duty before deleting your account.' });
      }
      if (result === 'not_found') {
        return res.status(401).json({ message: 'Unauthorized' });
      }

      console.log('Account deleted', { userId, role, companyId });

      // The account is already deleted, so every path below ends in 200 with
      // the session cookie cleared, even if logout or destroy fails.
      const prod = process.env.NODE_ENV === 'production';
      const finish = () => {
        res.clearCookie('connect.sid', {
          path: '/',
          httpOnly: true,
          secure: prod,
          sameSite: prod ? 'none' : 'lax',
        });
        res.json({ message: 'Account deleted' });
      };
      req.logout((logoutErr) => {
        if (logoutErr) {
          console.error('Account deletion: logout failed');
          return finish();
        }
        req.session.destroy((destroyErr) => {
          if (destroyErr) {
            console.error('Account deletion: session destroy failed');
          }
          finish();
        });
      });
    } catch (err) {
      console.error('Account deletion failed', pgError(err)?.code);
      res.status(500).json({ message: 'Failed to delete account' });
    }
  });

  app.get("/api/auth/user", (req, res) => {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const user = req.user as any;
    const impersonatedCompanyId = (req.session as any)?.impersonatedCompanyId;
    if (user.role === 'master_admin' && impersonatedCompanyId) {
      return res.json({
        ...user,
        companyId: impersonatedCompanyId,
        // Keep role as master_admin so frontend allows access to all views
        _masterAdminImpersonating: true,
      });
    }
    res.json(req.user);
  });

  app.post("/api/auth/forgot-password", authLimiter, async (req, res) => {
    try {
      const { email } = req.body;

      if (!email) {
        return res.status(400).json({ message: "Email is required" });
      }

      const user = await storage.getUserByEmail(email);

      // Q248 (S-8): every email that passes validation gets the same 200 and
      // body, answered right after the one lookup, so neither the status nor
      // the timing says whether an account exists. The credentials, token and
      // mail work runs after the reply; a failed send is only in the server log.
      res.json({ message: "If an account exists with that email, a reset link has been sent" });
      if (!user) return;

      void (async () => {
        let tokenSet = false;
        let inviteId: string | null = null;
        try {
          // Q540: an archived person gets nothing: no email, invite, token or
          // password row (sign-in refuses them anyway).
          if (user.isActive === false) return;
          let credentials = await storage.getPasswordCredentials(user.id);
          // Q484 (SC-9): invited staff (driver, admin, driver_admin) with a
          // company and no password yet get a fresh 24-hour invite, the same as
          // the office's invite handlers in routes.ts send, instead of a throwaway
          // password. No password row and no reset token are made, so the invite
          // stays usable and the office can still resend it. A failed send goes
          // through the one mail-failure log line below (Q254 { name, message });
          // there is no reset token to clear.
          let result: { success: boolean; error?: unknown };
          if (!credentials && isInvitableStaff(user)) {
            const pending = await storage.getPendingInvitationByDriverId(user.id);
            if (pending && sentInLastGap(pending.expiresAt, FORGOT_INVITE_TTL_MS)) return;
            const company = await storage.getCompanyById(user.companyId);
            const companyName = company?.name || "School Bus Service";
            const inviteToken = crypto.randomBytes(32).toString('hex');
            const expiresAt = new Date(Date.now() + FORGOT_INVITE_TTL_MS);
            const toEmail = user.email || email;
            const invite = await storage.createDriverInvitation(user.id, toEmail, user.companyId, hashToken(inviteToken), expiresAt);
            inviteId = invite.id;
            const setupUrl = buildPasswordSetupUrl(inviteToken);
            const name = `${user.firstName || ''} ${user.lastName || ''}`.trim();
            result = user.role === 'driver'
              ? await sendDriverInvitationEmail(toEmail, name || 'Driver', companyName, setupUrl)
              : await sendEmployeeInvitationEmail(toEmail, name, user.role, companyName, setupUrl);
          } else {
            if (credentials && sentInLastGap(credentials.passwordResetExpires, RESET_TOKEN_TTL_MS)) return;
            if (!credentials) {
              const tempHash = await hashPassword(crypto.randomBytes(32).toString('hex'));
              await storage.createPasswordCredentials(user.id, tempHash);
              credentials = await storage.getPasswordCredentials(user.id);
            }
            if (!credentials) return;

            const resetToken = crypto.randomBytes(32).toString('hex');
            const hashedToken = hashToken(resetToken);
            const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);

            await storage.setPasswordResetToken(user.id, hashedToken, expiresAt);
            tokenSet = true;

            const baseUrl = appBaseUrl();
            const resetUrl = `${baseUrl}/reset-password?token=${resetToken}`;

            result = await sendPasswordResetEmail(email, resetToken, resetUrl);
          }

          if (!result.success) {
            // Name and message only: never the whole error (it can carry the address) or the email.
            const err = result.error as { name?: unknown; message?: unknown } | undefined;
            console.error("Failed to send reset email", { name: err?.name, message: err?.message });
            if (tokenSet) await storage.clearPasswordResetToken(user.id);
            // Q540: a failed invite email is expired too, so the next ask sends again.
            if (inviteId) await storage.expireDriverInvitation(inviteId);
          }
        } catch (e) {
          console.error("Forgot-password background work failed", pgError(e)?.code ?? (e instanceof Error ? e.name : typeof e));
          if (tokenSet || inviteId) {
            try {
              if (tokenSet) await storage.clearPasswordResetToken(user.id);
              if (inviteId) await storage.expireDriverInvitation(inviteId);
            } catch (clearError) {
              console.error("Forgot-password token clear failed", pgError(clearError)?.code ?? (clearError instanceof Error ? clearError.name : typeof clearError));
            }
          }
        }
      })();
    } catch (error) {
      console.error("Forgot-password failed", pgError(error)?.code);
      res.status(500).json({ message: "Failed to process request" });
    }
  });

  app.post("/api/auth/reset-password", authLimiter, async (req, res) => {
    try {
      const { token, password } = req.body;

      if (!token || !password) {
        return res.status(400).json({ message: "Token and password are required" });
      }

      if (password.length < 8) {
        return res.status(400).json({ message: "Password must be at least 8 characters" });
      }

      const hashedToken = hashToken(token);
      const credentials = await storage.getCredentialsByResetToken(hashedToken);
      if (!credentials) {
        return res.status(400).json({ message: "Invalid or expired reset token" });
      }

      if (!credentials.passwordResetExpires || credentials.passwordResetExpires < new Date()) {
        await storage.clearPasswordResetToken(credentials.userId);
        return res.status(400).json({ message: "Reset token has expired" });
      }

      const hashedPassword = await hashPassword(password);
      // Q84: the new password and the end of every session of this user, in one
      // transaction (a failure throws to the 500 below and changes nothing).
      // Q255: the write consumes the token atomically; false means another
      // request already used it (or it expired in between), so nothing changed.
      const consumed = await storage.resetPasswordAndEndSessions(credentials.userId, hashedPassword, hashedToken);
      if (!consumed) {
        return res.status(400).json({ message: "Invalid or expired reset token" });
      }
      // The password is already changed, so a failure here still returns success.
      try {
        await storage.deactivateDeviceTokensForUser(credentials.userId);
      } catch (err) {
        console.error("Reset-password: could not turn off device tokens", pgError(err)?.code);
      }

      res.json({ message: "Password has been reset successfully" });
    } catch (error) {
      console.error("Reset-password failed", pgError(error)?.code);
      res.status(500).json({ message: "Failed to reset password" });
    }
  });
}

export const isAuthenticated: RequestHandler = (req, res, next) => {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  next();
};
