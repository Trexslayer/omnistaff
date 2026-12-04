import { Resend } from "resend";
import { LeaveNoticeEmail } from "@/emails/leave-notice";
import { EmployeeInvitationEmail } from "@/emails/employee-invitation";

function getResendClient() {
  return process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
}

export async function sendLeaveNotification(input: { to: string; subject: string; message: string }) {
  const resend = getResendClient();
  const from = process.env.EMAIL_FROM;
  if (!resend || !from || !input.to) {
    // Local development should remain usable without email credentials.
    console.info("Email not sent (configure RESEND_API_KEY, EMAIL_FROM, and recipient):", input.subject);
    return { skipped: true };
  }
  const result = await resend.emails.send({
    from,
    to: input.to,
    subject: input.subject,
    react: LeaveNoticeEmail({ message: input.message }),
  });
  if (result.error) {
    throw new Error(`Resend error: ${result.error.message}`);
  }
  return result;
}

export async function sendEmployeeInvitation(input: {
  to: string;
  companyName: string;
  firstName: string;
  inviteUrl: string;
}): Promise<{ sent: boolean }> {
  const resend = getResendClient();
  const from = process.env.EMAIL_FROM;
  if (!resend || !from) {
    console.info("Invitation email not sent (configure RESEND_API_KEY and EMAIL_FROM):", input.to, input.inviteUrl);
    return { sent: false };
  }
  const result = await resend.emails.send({
    from,
    to: input.to,
    subject: `Invitation to join ${input.companyName} on OmniStaff`,
    react: EmployeeInvitationEmail({
      companyName: input.companyName,
      firstName: input.firstName,
      inviteUrl: input.inviteUrl,
    }),
  });
  if (result.error) {
    console.error("Failed to send invitation email via Resend:", result.error);
    return { sent: false };
  }
  return { sent: true };
}
