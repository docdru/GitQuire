import { describe, expect, it } from 'vitest';
import { chatMessage, chatPayload } from '../chat-notifier.ts';
import type { DraftRecord } from '../drafts/model.ts';
import { reviewMentionsOf } from '../drafts/review-mentions.ts';
import { mentionMail } from '../mention-mailer.ts';
import { buildInbox, type Mention } from '../mentions.ts';
import type { StoredReviewThread } from './model.ts';
import { reviewActivityMentions } from './notifications.ts';

const CONFIG = { externalUrl: 'https://wiki.example.com' };

const draft: DraftRecord = {
  slug: 'plan',
  branch: 'draft/plan',
  title: 'Q4 plan',
  base: 'main',
  baseSha: 'a'.repeat(40),
  author: { id: 42, login: 'alice', name: 'Alice A' },
  createdAt: '2026-12-01T09:00:00Z',
  updatedAt: '2026-12-01T09:00:00Z',
  status: 'review',
  reviews: [
    {
      login: 'bob',
      name: 'Bob B',
      verdict: 'approved',
      note: 'Fine by me',
      at: '2026-12-02T12:00:00Z',
      atSha: 'b'.repeat(40),
    },
  ],
  requests: [],
};

const thread: StoredReviewThread = {
  id: 'r-aaaaaa',
  draft: 'plan',
  path: 'travel/policy.md',
  anchor: { quote: 'Book trains', prefix: '', suffix: '', side: 'new', atSha: 'b'.repeat(40) },
  comments: [
    {
      id: 'rc-000001',
      login: 'bob',
      name: 'Bob B',
      at: '2026-12-02T10:00:00Z',
      body: 'Why trains? @carol knows the rules.',
      origin: 'gitquire',
    },
    {
      id: 'rc-000002',
      login: 'alice',
      at: '2026-12-02T11:00:00Z',
      body: 'Because of the climate goal.',
      origin: 'gitquire',
    },
    {
      id: 'rc-000003',
      login: 'dan',
      at: '2026-12-02T11:30:00Z',
      body: 'Agreed.',
      origin: 'host',
    },
    {
      id: 'rc-000004',
      login: 'bob',
      name: 'Bob B',
      at: '2026-12-02T11:45:00Z',
      body: 'Summary of the thread so far.',
      origin: 'gitquire',
      agent: true,
    },
  ],
};

const AUTHORS: Record<string, number> = { 'rc-000001': 43, 'rc-000002': 42, 'rc-000004': 43 };

function all() {
  return reviewActivityMentions({
    drafts: [draft],
    threads: [thread],
    authorOf: (id) => AUTHORS[id],
    idPrefix: 'github-',
  });
}

function pick(test: (item: Mention) => boolean): Mention {
  const found = all().find(test);
  if (found === undefined) throw new Error('No such notification.');
  return found;
}

function inboxOf(id: number, login: string) {
  return buildInbox({ id, login }, all(), new Set(), `github-${id}`).mentions;
}

describe('review activity notifications', () => {
  it('tells the draft author about a new thread, replies and verdicts, never about their own', () => {
    const ids = inboxOf(42, 'alice').map((item) => item.id);
    expect(ids).toEqual([
      'verdict:plan:bob:2026-12-02T12:00:00Z',
      'review:plan:r-aaaaaa:rc-000004',
      'review:plan:r-aaaaaa:rc-000003',
      'review:plan:r-aaaaaa:rc-000001',
    ]);
    const first = inboxOf(42, 'alice').at(-1);
    expect(first).toMatchObject({
      threadId: 'r-aaaaaa',
      quote: 'Book trains',
      author: { id: 'github-43', login: 'bob' },
      review: { slug: 'plan', thread: 'r-aaaaaa', event: 'thread', mentioned: ['carol'] },
    });
  });

  it('tells people already in the thread about later replies, and mentioned people once', () => {
    expect(inboxOf(43, 'bob').map((item) => item.id)).toEqual([
      'review:plan:r-aaaaaa:rc-000003',
      'review:plan:r-aaaaaa:rc-000002',
    ]);
    expect(inboxOf(44, 'carol').map((item) => item.id)).toEqual(['review:plan:r-aaaaaa:rc-000001']);
    expect(inboxOf(45, 'dan').map((item) => item.id)).toEqual(['review:plan:r-aaaaaa:rc-000004']);
  });

  it('marks comments an assistant wrote', () => {
    const agent = pick((item) => item.commentId === 'rc-000004');
    expect(agent.review?.agent).toBe(true);
    const mail = mentionMail(CONFIG, 'dan@example.com', agent, 'dan');
    expect(mail.subject).toBe('The assistant for Bob B replied in a review thread on Q4 plan');
  });

  it('mails with a link that opens the review at the thread', () => {
    const comment = pick((item) => item.commentId === 'rc-000001');
    const toCarol = mentionMail(CONFIG, 'carol@example.com', comment, 'carol');
    expect(toCarol.subject).toBe('Bob B mentioned you in a review comment on Q4 plan');
    expect(toCarol.text).toContain('On the text: "Book trains"');
    expect(toCarol.text).toContain(
      'Open the review: https://wiki.example.com/?review=plan&thread=r-aaaaaa',
    );
    const toAlice = mentionMail(CONFIG, 'alice@example.com', comment, 'alice');
    expect(toAlice.subject).toBe('Bob B commented on Q4 plan');
    const verdict = pick((item) => item.review?.event === 'verdict');
    const mail = mentionMail(CONFIG, 'alice@example.com', verdict, 'alice');
    expect(mail.subject).toBe('Bob B approved Q4 plan');
    expect(mail.text).toContain('Fine by me');
    expect(mail.text).toContain('Open the review: https://wiki.example.com/?review=plan\n');
  });

  it('posts review activity to chat', () => {
    const comment = pick((item) => item.commentId === 'rc-000002');
    const message = chatMessage(CONFIG, comment);
    expect(chatPayload('slack', message)).toEqual({
      text: 'alice replied in a review thread on <https://wiki.example.com/?review=plan&thread=r-aaaaaa|Q4 plan>\n> Because of the climate goal.',
    });
    expect(chatPayload('generic', message)).toMatchObject({ event: 'review-activity' });
    const verdict = pick((item) => item.review?.event === 'verdict');
    expect(chatPayload('discord', chatMessage(CONFIG, verdict))).toMatchObject({
      content: 'Bob B approved Q4 plan (https://wiki.example.com/?review=plan): "Fine by me"',
    });
  });

  it('says when the author asks a reviewer to look again', () => {
    const again = reviewMentionsOf(
      [
        {
          ...draft,
          requests: [
            {
              id: 'q1',
              by: draft.author,
              logins: ['bob'],
              note: '',
              at: '2026-12-03T09:00:00Z',
              again: true,
            },
          ],
        },
      ],
      'github-',
    );
    const [mention] = again;
    if (mention === undefined) throw new Error('No review request.');
    expect(mention.draft).toEqual({ slug: 'plan', title: 'Q4 plan', again: true });
    expect(mentionMail(CONFIG, 'bob@example.com', mention).subject).toBe(
      'Alice A asked you to look again at Q4 plan',
    );
    expect(chatPayload('slack', chatMessage(CONFIG, mention))).toEqual({
      text: 'Alice A asked @bob to look again at <https://wiki.example.com/?draft=plan|Q4 plan>',
    });
  });
});
