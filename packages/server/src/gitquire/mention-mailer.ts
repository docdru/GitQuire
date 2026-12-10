import type { MailConfig, MailMessage } from './mail.ts';
import type { Mention, ReviewNotice } from './mentions.ts';

const MAX_NAME_CHARS = 80;

export function pageLink(externalUrl: string | undefined, docName: string): string | undefined {
  if (externalUrl === undefined) return undefined;
  const route = docName.split('/').map(encodeURIComponent).join('/');
  return `${externalUrl}/#/${route}`;
}

function clipName(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= MAX_NAME_CHARS ? flat : `${flat.slice(0, MAX_NAME_CHARS - 1)}…`;
}

export function draftLink(externalUrl: string | undefined, slug: string): string | undefined {
  if (externalUrl === undefined) return undefined;
  return `${externalUrl}/?draft=${encodeURIComponent(slug)}`;
}

export function reviewLink(
  externalUrl: string | undefined,
  notice: Pick<ReviewNotice, 'slug' | 'thread'>,
): string | undefined {
  if (externalUrl === undefined) return undefined;
  const thread = notice.thread === undefined ? '' : `&thread=${encodeURIComponent(notice.thread)}`;
  return `${externalUrl}/?review=${encodeURIComponent(notice.slug)}${thread}`;
}

export function reviewAuthorName(mention: Mention): string {
  const who = clipName(mention.author.name ?? mention.author.login ?? '') || 'Someone';
  return mention.review?.agent === true ? `The assistant for ${who}` : who;
}

export function reviewAction(notice: ReviewNotice, recipient: string | undefined): string {
  const mentioned = recipient !== undefined && notice.mentioned.includes(recipient.toLowerCase());
  if (mentioned) return 'mentioned you in a review comment on';
  if (notice.event === 'thread') return 'commented on';
  if (notice.event === 'reply') return 'replied in a review thread on';
  if (notice.verdict === 'approved') return 'approved';
  if (notice.verdict === 'changes') return 'asked for changes on';
  return 'finished reviewing';
}

function inWiki(config: Pick<MailConfig, 'wiki'>): string {
  return config.wiki === undefined ? '' : ` in the wiki ${config.wiki}`;
}

function reviewMail(
  config: Pick<MailConfig, 'externalUrl' | 'wiki'>,
  to: string,
  mention: Mention,
  draft: NonNullable<Mention['draft']>,
): MailMessage {
  const who = clipName(mention.author.name ?? mention.author.login ?? '') || 'Someone';
  const title = clipName(draft.title);
  const link = draftLink(config.externalUrl, draft.slug);
  const ask = draft.again === true ? 'asked you to look again at' : 'asked you to review';
  const lines = [`${who} ${ask} the draft "${title}"${inWiki(config)}.`];
  if (mention.body.trim() !== '') lines.push('', mention.body);
  if (link !== undefined) lines.push('', `Open the draft: ${link}`);
  lines.push(
    '',
    'You get this mail because you turned on email for mentions in GitQuire.',
    'To stop, open Settings → Notifications in GitQuire and turn it off.',
  );
  const subject = `${who} ${ask} ${title}${config.wiki === undefined ? '' : ` in ${config.wiki}`}`;
  return { to, subject, text: `${lines.join('\n')}\n` };
}

function reviewActivityMail(
  config: Pick<MailConfig, 'externalUrl' | 'wiki'>,
  to: string,
  mention: Mention,
  notice: ReviewNotice,
  recipient: string | undefined,
): MailMessage {
  const who = reviewAuthorName(mention);
  const title = clipName(notice.title);
  const action = reviewAction(notice, recipient);
  const link = reviewLink(config.externalUrl, notice);
  const lines = [`${who} ${action} the draft "${title}"${inWiki(config)}.`];
  if (notice.event !== 'verdict' && mention.quote !== '') {
    lines.push('', `On the text: "${mention.quote}"`);
  }
  if (mention.body.trim() !== '') lines.push('', mention.body);
  if (link !== undefined) lines.push('', `Open the review: ${link}`);
  lines.push(
    '',
    'You get this mail because you turned on email for mentions in GitQuire.',
    'To stop, open Settings → Notifications in GitQuire and turn it off.',
  );
  const subject = `${who} ${action} ${title}${config.wiki === undefined ? '' : ` in ${config.wiki}`}`;
  return { to, subject, text: `${lines.join('\n')}\n` };
}

export function mentionMail(
  config: Pick<MailConfig, 'externalUrl' | 'wiki'>,
  to: string,
  mention: Mention,
  recipient?: string,
): MailMessage {
  if (mention.review !== undefined) {
    return reviewActivityMail(config, to, mention, mention.review, recipient);
  }
  if (mention.draft !== undefined) return reviewMail(config, to, mention, mention.draft);
  const who = clipName(mention.author.name ?? mention.author.login ?? '') || 'Someone';
  const page = clipName(mention.docName.slice(mention.docName.lastIndexOf('/') + 1));
  const link = pageLink(config.externalUrl, mention.docName);
  const task = mention.kind === 'task';
  const lines = task
    ? [
        `${who} mentioned you in an action item in "${page}"${inWiki(config)}:`,
        '',
        `- [ ] ${mention.body}`,
      ]
    : [
        `${who} mentioned you in "${page}"${inWiki(config)}.`,
        '',
        `On the text: "${mention.quote}"`,
        '',
        mention.body,
      ];
  if (link !== undefined) lines.push('', `Open the page: ${link}`);
  lines.push(
    '',
    'You get this mail because you turned on email for mentions in GitQuire.',
    'To stop, open Settings → Notifications in GitQuire and turn it off.',
  );
  const where = config.wiki === undefined ? page : `${page} (${config.wiki})`;
  const subject = task
    ? `${who} mentioned you in an action item in ${where}`
    : `${who} mentioned you in ${where}`;
  return { to, subject, text: `${lines.join('\n')}\n` };
}
