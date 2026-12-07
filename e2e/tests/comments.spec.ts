import { shareDocument } from '../support/api';
import {
  createThread,
  openCommentsSidebar,
  replyToFirstThread,
  resolveFirstThread,
} from '../support/comments';
import { MEMBER } from '../support/config';
import { clearMailpit, waitForMessage } from '../support/mailpit';
import { expect, test } from '../support/fixtures';
import { openDocument, openSignedIn } from '../support/session';

const MENTION_EMAIL_TIMEOUT_MS = 30_000;

test.describe('comments', () => {
  test('anchors a thread on the selection and shows it to a second client', async ({
    browser,
    auth,
    docId,
  }) => {
    await shareDocument(auth.accessToken, docId, MEMBER.email, 'COMMENT');

    const owner = await openSignedIn(browser);
    const member = await openSignedIn(browser, MEMBER);
    try {
      const ownerEditor = await openDocument(owner.page, docId);
      await ownerEditor.click();
      await owner.page.keyboard.type('Comment target text');
      await createThread(owner.page, 'Please review this paragraph');

      await openDocument(member.page, docId, { editable: false });
      await openCommentsSidebar(member.page);

      await expect(member.page.getByText('Please review this paragraph')).toBeVisible();
    } finally {
      await owner.context.close();
      await member.context.close();
    }
  });

  test('emails the member mentioned in a comment', async ({ browser, auth, docId }) => {
    await clearMailpit();
    await shareDocument(auth.accessToken, docId, MEMBER.email, 'COMMENT');

    const owner = await openSignedIn(browser);
    const member = await openSignedIn(browser, MEMBER);
    try {
      const ownerEditor = await openDocument(owner.page, docId);
      await ownerEditor.click();
      await owner.page.keyboard.type('Mention target');
      await createThread(owner.page, 'Please review this', 'e2e');

      const message = await waitForMessage(
        MEMBER.email,
        (candidate) => candidate.Subject.includes('mentioned you'),
        MENTION_EMAIL_TIMEOUT_MS
      );
      expect(message.Subject).toContain('E2E Owner mentioned you in');
      expect(message.Text).toContain('Please review this');
      expect(message.Text).toContain(`/doc/${docId}`);

      const link = message.Text?.match(/https?:\/\/\S+\/doc\/\S+/)?.[0];
      expect(link).toBeTruthy();
      await member.page.goto(link!);
      const sidebar = member.page.getByRole('complementary', { name: 'Document comments' });
      await expect(sidebar).toBeVisible();
      await expect(
        sidebar.locator('.bn-thread').filter({ hasText: 'Please review this' })
      ).toBeVisible();
    } finally {
      await owner.context.close();
      await member.context.close();
    }
  });

  test('emails the member mentioned in the document body', async ({ browser, auth, docId }) => {
    await clearMailpit();
    await shareDocument(auth.accessToken, docId, MEMBER.email, 'COMMENT');

    const owner = await openSignedIn(browser);
    try {
      const ownerEditor = await openDocument(owner.page, docId);
      await ownerEditor.click();
      await owner.page.keyboard.type('Body mention target @e2e');
      const option = owner.page
        .locator('[role="option"]')
        .filter({ hasText: 'E2E Member' })
        .first();
      await expect(option).toBeVisible();
      await option.click();

      const message = await waitForMessage(
        MEMBER.email,
        (candidate) => candidate.Subject.startsWith('You were mentioned'),
        MENTION_EMAIL_TIMEOUT_MS
      );
      expect(message.Subject).toContain('You were mentioned in');
      expect(message.Text).toContain(`/doc/${docId}`);
    } finally {
      await owner.context.close();
    }
  });

  test('a COMMENT collaborator can reply and the owner sees it', async ({
    browser,
    auth,
    docId,
  }) => {
    await shareDocument(auth.accessToken, docId, MEMBER.email, 'COMMENT');

    const owner = await openSignedIn(browser);
    const member = await openSignedIn(browser, MEMBER);
    try {
      const ownerEditor = await openDocument(owner.page, docId);
      await ownerEditor.click();
      await owner.page.keyboard.type('Discussion target');
      await createThread(owner.page, 'Owner question');

      await openDocument(member.page, docId, { editable: false });
      await openCommentsSidebar(member.page);
      await replyToFirstThread(member.page, 'Reply from the reviewer');

      await openCommentsSidebar(owner.page);
      await expect(owner.page.getByText('Reply from the reviewer')).toBeVisible();
    } finally {
      await owner.context.close();
      await member.context.close();
    }
  });

  test('resolving a thread removes it from the open list for the other client', async ({
    browser,
    auth,
    docId,
  }) => {
    await shareDocument(auth.accessToken, docId, MEMBER.email, 'COMMENT');

    const owner = await openSignedIn(browser);
    const member = await openSignedIn(browser, MEMBER);
    try {
      const ownerEditor = await openDocument(owner.page, docId);
      await ownerEditor.click();
      await owner.page.keyboard.type('Resolve target');
      await createThread(owner.page, 'Resolve this');
      await openCommentsSidebar(owner.page);

      await openDocument(member.page, docId, { editable: false });
      await openCommentsSidebar(member.page);
      await expect(member.page.getByText('Resolve this')).toBeVisible();

      await resolveFirstThread(owner.page);

      await expect(member.page.locator('.bn-thread')).toHaveCount(0);
      await member.page.getByRole('tab', { name: /Resolved/ }).click();
      await expect(member.page.getByText('Resolve this')).toBeVisible();
    } finally {
      await owner.context.close();
      await member.context.close();
    }
  });
});
