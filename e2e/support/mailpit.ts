const MAILPIT_URL = process.env.E2E_MAILPIT_URL ?? 'http://localhost:8025';

interface MailpitMessageSummary {
  ID: string;
  Subject: string;
  To: Array<{ Address: string }>;
}

export interface MailpitMessage extends MailpitMessageSummary {
  Text?: string;
  HTML?: string;
}

/** The invite link carries the single-use token in its fragment. */
const INVITE_TOKEN = /join#token=([A-Za-z0-9_-]+)/;

export async function clearMailpit(): Promise<void> {
  await fetch(`${MAILPIT_URL}/api/v1/messages`, { method: 'DELETE' });
}

/**
 * Waits for a message delivered to `email` that satisfies `predicate` and returns
 * its full body. Mailpit is the local SMTP sink the dev stack already runs, so
 * this is the only place a test sees what a user actually received.
 */
export async function waitForMessage(
  email: string,
  predicate: (message: MailpitMessage) => boolean = () => true,
  timeoutMs = 15_000
): Promise<MailpitMessage> {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no matching email';

  while (Date.now() < deadline) {
    const response = await fetch(`${MAILPIT_URL}/api/v1/messages`);
    if (response.ok) {
      const list = (await response.json()) as { messages: MailpitMessageSummary[] };
      const messages = list.messages.filter((entry) =>
        entry.To.some((to) => to.Address.toLowerCase() === email.toLowerCase())
      );
      for (const summary of messages) {
        const detailResponse = await fetch(`${MAILPIT_URL}/api/v1/message/${summary.ID}`);
        const detail = (await detailResponse.json()) as MailpitMessage;
        if (predicate(detail)) {
          return detail;
        }
        lastError = `message "${detail.Subject}" did not match`;
      }
    } else {
      lastError = `Mailpit answered ${response.status}`;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(`Could not read a message for ${email} from ${MAILPIT_URL}: ${lastError}`);
}

/**
 * Waits for the invite email to `email` and returns its token.
 *
 * This is the real signup path: the API intentionally never returns the token,
 * so the only way to accept an invite is the mailbox.
 */
export async function waitForInviteToken(email: string): Promise<string> {
  const message = await waitForMessage(email, (detail) =>
    INVITE_TOKEN.test(`${detail.Text ?? ''}\n${detail.HTML ?? ''}`)
  );
  const match = `${message.Text ?? ''}\n${message.HTML ?? ''}`.match(INVITE_TOKEN);
  if (!match) {
    throw new Error(`Invite email for ${email} has no token link`);
  }
  return match[1];
}
