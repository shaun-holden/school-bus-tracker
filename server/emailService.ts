import { Resend } from 'resend';

// Masks an address for logs: "jane.doe@example.com" -> "j***@example.com".
// Never log a full recipient address.
function maskEmail(email: string | null | undefined): string {
  if (!email) return '(none)';
  const at = email.indexOf('@');
  if (at <= 0) return '***';
  return `${email[0]}***${email.slice(at)}`;
}

// Q254: the most a log line carries of an error: its name and message (the
// Q212 shape). Never the whole object (it can hold the recipient address).
function errorParts(e: unknown): { name?: unknown; message?: unknown } {
  return { name: (e as any)?.name, message: (e as any)?.message };
}

function getResendClient() {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    throw new Error('RESEND_API_KEY environment variable is not set');
  }
  const fromEmail = process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev';
  return {
    client: new Resend(apiKey),
    fromEmail,
  };
}

export async function sendPasswordResetEmail(toEmail: string, resetToken: string, resetUrl: string) {
  try {
    console.log('Attempting to send password reset email to:', maskEmail(toEmail));
    const { client, fromEmail } = getResendClient();

    const result = await client.emails.send({
      from: fromEmail,
      to: toEmail,
      subject: 'Reset Your Password - SchoolBus Tracker',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #f97316;">SchoolBus Tracker</h2>
          <p>You requested to reset your password. Click the link below to set a new password:</p>
          <p style="margin: 24px 0;">
            <a href="${escapeHtml(resetUrl)}" style="background-color: #f97316; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">
              Reset Password
            </a>
          </p>
          <p style="color: #666; font-size: 14px;">
            This link will expire in 1 hour. If you didn't request this, you can safely ignore this email.
          </p>
          <hr style="border: none; border-top: 1px solid #eee; margin: 24px 0;" />
          <p style="color: #999; font-size: 12px;">
            SchoolBus Tracker - Safe transportation for your children
          </p>
        </div>
      `
    });

    // Q254: the id on success; only the error's name and message on failure.
    if (result.error) {
      console.error('Resend API error', errorParts(result.error));
      return { success: false, error: result.error };
    }
    console.log('Password reset email sent', { id: result.data?.id });

    return { success: true, data: result };
  } catch (error) {
    console.error('Failed to send password reset email', errorParts(error));
    return { success: false, error };
  }
}

// Q212: everything the signer typed is escaped before it goes into HTML.
function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Q212: a subject is plain text on one line (no header injection).
function oneLine(value: unknown): string {
  return String(value ?? '').replace(/[\r\n]+/g, ' ');
}

export async function sendNewBusinessSignupNotification(
  businessName: string,
  contactEmail: string,
  contactName: string,
  selectedPlan: string,
  phone?: string
) {
  const notifyEmail = process.env.SIGNUP_NOTIFY_EMAIL?.trim();
  if (!notifyEmail) {
    console.warn('SIGNUP_NOTIFY_EMAIL not set; skipping new business signup notification');
    return { success: false, error: 'SIGNUP_NOTIFY_EMAIL not set' };
  }

  const planNames: Record<string, string> = {
    'starter': 'Starter ($49/month)',
    'professional': 'Professional ($99/month)',
    'enterprise': 'Enterprise ($249/month)',
    'pending_selection': 'Plan Not Yet Selected',
  };

  try {
    console.log('Sending new business signup notification');
    const { client, fromEmail } = getResendClient();

    const result = await client.emails.send({
      from: fromEmail,
      to: notifyEmail,
      subject: oneLine(`New Business Signup: ${businessName} - ${planNames[selectedPlan] || selectedPlan}`),
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #3b82f6;">New Business Registration</h2>
          <p style="font-size: 16px; color: #333;">A new business has registered and is awaiting your approval.</p>

          <div style="background-color: #f3f4f6; padding: 20px; border-radius: 8px; margin: 20px 0;">
            <h3 style="margin-top: 0; color: #1f2937;">Business Details</h3>
            <table style="width: 100%; border-collapse: collapse;">
              <tr>
                <td style="padding: 8px 0; color: #6b7280; width: 140px;">Company Name:</td>
                <td style="padding: 8px 0; color: #111827; font-weight: 600;">${escapeHtml(businessName)}</td>
              </tr>
              <tr>
                <td style="padding: 8px 0; color: #6b7280;">Contact Name:</td>
                <td style="padding: 8px 0; color: #111827;">${escapeHtml(contactName)}</td>
              </tr>
              <tr>
                <td style="padding: 8px 0; color: #6b7280;">Email:</td>
                <td style="padding: 8px 0; color: #111827;">${escapeHtml(contactEmail)}</td>
              </tr>
              ${phone ? `
              <tr>
                <td style="padding: 8px 0; color: #6b7280;">Phone:</td>
                <td style="padding: 8px 0; color: #111827;">${escapeHtml(phone)}</td>
              </tr>
              ` : ''}
              <tr>
                <td style="padding: 8px 0; color: #6b7280;">Selected Plan:</td>
                <td style="padding: 8px 0; color: #3b82f6; font-weight: 600;">${escapeHtml(planNames[selectedPlan] || selectedPlan)}</td>
              </tr>
            </table>
          </div>

          <p style="color: #666;">Log in to the Master Admin Dashboard to review and approve this application.</p>

          <hr style="border: none; border-top: 1px solid #eee; margin: 24px 0;" />
          <p style="color: #999; font-size: 12px;">
            SchoolBus Tracker - Platform Admin Notification
          </p>
        </div>
      `
    });

    // Q212: the id on success; only the error's name and message on failure.
    if (result.error) {
      console.error('Resend API error', { name: (result.error as any)?.name, message: (result.error as any)?.message });
      return { success: false, error: result.error };
    }
    console.log('Notification email sent', { id: result.data?.id });

    return { success: true, data: result };
  } catch (error) {
    console.error('Failed to send new business notification email', { name: (error as any)?.name, message: (error as any)?.message });
    return { success: false, error };
  }
}

export async function sendDriverInvitationEmail(
  toEmail: string,
  driverName: string,
  companyName: string,
  setupUrl: string
) {
  try {
    console.log('Attempting to send driver invitation email to:', maskEmail(toEmail));
    const { client, fromEmail } = getResendClient();

    const result = await client.emails.send({
      from: fromEmail,
      to: toEmail,
      // Q473: the subject is one line; every name and the link are escaped in the HTML.
      subject: oneLine(`Welcome to ${companyName} - Set Up Your Driver Account`),
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #f97316;">Welcome to SchoolBus Tracker!</h2>
          <p>Hello ${escapeHtml(driverName)},</p>
          <p>You have been added as a driver for <strong>${escapeHtml(companyName)}</strong>. To access your driver dashboard, please set up your password by clicking the button below:</p>
          <p style="margin: 24px 0;">
            <a href="${escapeHtml(setupUrl)}" style="background-color: #f97316; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">
              Set Up Your Password
            </a>
          </p>
          <p style="color: #666; font-size: 14px;">
            This link will expire in 24 hours. If you didn't expect this invitation, you can safely ignore this email.
          </p>
          <hr style="border: none; border-top: 1px solid #eee; margin: 24px 0;" />
          <p style="color: #999; font-size: 12px;">
            SchoolBus Tracker - Safe transportation for your children
          </p>
        </div>
      `
    });

    // Q254: the id on success; only the error's name and message on failure.
    if (result.error) {
      console.error('Resend API error', errorParts(result.error));
      return { success: false, error: result.error };
    }
    console.log('Driver invitation email sent', { id: result.data?.id });

    return { success: true, data: result };
  } catch (error) {
    console.error('Failed to send driver invitation email', errorParts(error));
    return { success: false, error };
  }
}

// Q584: sent once, on a school's first approval, to the sign-up address.
export async function sendSchoolApprovedEmail(
  toEmail: string,
  companyName: string,
  signInUrl: string
) {
  try {
    console.log('Attempting to send school approved email to:', maskEmail(toEmail));
    const { client, fromEmail } = getResendClient();

    const result = await client.emails.send({
      from: fromEmail,
      to: toEmail,
      // The subject is one line; the name and the link are escaped in the HTML.
      subject: oneLine(`${companyName} is approved - SchoolBus Tracker`),
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #f97316;">Your account is approved</h2>
          <p>Good news: <strong>${escapeHtml(companyName)}</strong> has been approved. You can now sign in and set up your buses, routes and drivers.</p>
          <p style="margin: 24px 0;">
            <a href="${escapeHtml(signInUrl)}" style="background-color: #f97316; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">
              Sign In
            </a>
          </p>
          <hr style="border: none; border-top: 1px solid #eee; margin: 24px 0;" />
          <p style="color: #999; font-size: 12px;">
            SchoolBus Tracker - Safe transportation for your children
          </p>
        </div>
      `
    });

    // Only the error's name and message on failure.
    if (result.error) {
      console.error('Resend API error', errorParts(result.error));
      return { success: false, error: result.error };
    }
    console.log('School approved email sent', { id: result.data?.id });

    return { success: true, data: result };
  } catch (error) {
    console.error('Failed to send school approved email', errorParts(error));
    return { success: false, error };
  }
}

export async function sendEmployeeInvitationEmail(
  toEmail: string,
  employeeName: string,
  role: string,
  companyName: string,
  setupUrl: string
) {
  try {
    const { client, fromEmail } = getResendClient();
    const roleLabel = role === 'admin' ? 'Administrator' : 'Driver';

    const result = await client.emails.send({
      from: fromEmail,
      to: toEmail,
      // Q473: the subject is one line; every name, the role label and the link are escaped in the HTML.
      subject: oneLine(`Welcome to ${companyName} - Set Up Your ${roleLabel} Account`),
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #f97316;">Welcome to SchoolBus Tracker!</h2>
          <p>Hello ${escapeHtml(employeeName)},</p>
          <p>You have been invited to join <strong>${escapeHtml(companyName)}</strong> as a <strong>${escapeHtml(roleLabel)}</strong>. Please set up your password to access your dashboard:</p>
          <p style="margin: 24px 0;">
            <a href="${escapeHtml(setupUrl)}" style="background-color: #f97316; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">
              Set Up Your Password
            </a>
          </p>
          <p style="color: #666; font-size: 14px;">
            This link will expire in 24 hours. If you did not expect this invitation, you can safely ignore this email.
          </p>
          <hr style="border: none; border-top: 1px solid #eee; margin: 24px 0;" />
          <p style="color: #999; font-size: 12px;">
            SchoolBus Tracker - Safe transportation for your children
          </p>
        </div>
      `
    });

    // Q254: only the error's name and message on failure.
    if (result.error) {
      console.error('Resend API error', errorParts(result.error));
      return { success: false, error: result.error };
    }

    return { success: true, data: result };
  } catch (error) {
    console.error('Failed to send employee invitation email', errorParts(error));
    return { success: false, error };
  }
}
