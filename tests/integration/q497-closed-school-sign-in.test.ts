// Q497 (backlog Q15): when a school is suspended or rejected, signing in with
// the right password says why, instead of "This account has been deactivated.
// Contact your administrator.":
//  - the user's own archived account: that old text (it wins over the school);
//  - the school's admin or Driver + Admin: contact support;
//  - anyone else: contact your school.
// A wrong password still gets the plain wrong-password answer (the text comes
// only after the password check). An active school's user signs in.
// Real HTTP + real Postgres. Logins: 8 (cap 8). Every changed row is put back.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies } from '@shared/schema';
import { EMAILS } from './seed';
import { useIntegrationHarness } from './harness';

const h = useIntegrationHarness();

const DEACTIVATED = 'This account has been deactivated. Contact your administrator.';
const ADMIN_TEXT = "Your school's account isn't active. Please contact support@schoolbustracker.org.";
const OTHERS_TEXT = "Your school's account isn't active. Please contact your school.";

async function setStatus(companyId: string, status: 'approved' | 'suspended' | 'rejected', isActive: boolean) {
  await h.db.update(companies).set({ status, isActive }).where(eq(companies.id, companyId));
}

describe('Q497: a suspended school', () => {
  beforeAll(async () => { await setStatus(h.ids.companyB, 'suspended', false); });
  afterAll(async () => { await setStatus(h.ids.companyB, 'approved', true); });

  it('its admin reads "contact support" (red if one text is used for all)', async () => {
    const res = await h.loginAttempt(EMAILS.adminB);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: ADMIN_TEXT });
  });

  it('its driver reads "contact your school"', async () => {
    const res = await h.loginAttempt(EMAILS.driverB);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: OTHERS_TEXT });
  });

  it('a wrong password still gets the plain wrong-password answer (red if the text comes before the password check)', async () => {
    const res = await h.loginAttempt(EMAILS.adminB, 'not-the-password-Q497');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: 'Invalid email or password' });
  });
});

describe('Q497: a rejected school', () => {
  beforeAll(async () => { await setStatus(h.ids.companyB, 'rejected', false); });
  afterAll(async () => { await setStatus(h.ids.companyB, 'approved', true); });

  it('its admin reads "contact support"', async () => {
    const res = await h.loginAttempt(EMAILS.adminB);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: ADMIN_TEXT });
  });

  it('its parent reads "contact your school"', async () => {
    const res = await h.loginAttempt(EMAILS.parentB);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: OTHERS_TEXT });
  });
});

describe('Q497: Driver + Admin, and an archived account at a closed school', () => {
  beforeAll(async () => { await setStatus(h.ids.companyA, 'suspended', false); });
  afterAll(async () => { await setStatus(h.ids.companyA, 'approved', true); });

  it('a Driver + Admin of a suspended school reads "contact support"', async () => {
    const res = await h.loginAttempt(EMAILS.driverAdminA);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: ADMIN_TEXT });
  });

  it("an archived driver at a suspended school still reads the deactivated text (the user's own account wins)", async () => {
    const res = await h.loginAttempt(EMAILS.driverA_archived);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: DEACTIVATED });
  });
});

describe('Q497: an active school', () => {
  it('its user signs in, and the schools changed above are back to approved', async () => {
    const rows = await h.db.select().from(companies).where(eq(companies.id, h.ids.companyB));
    expect(rows[0]).toMatchObject({ status: 'approved', isActive: true });
    const res = await h.loginAttempt(EMAILS.adminA2);
    expect(res.status).toBe(200);
  });
});
