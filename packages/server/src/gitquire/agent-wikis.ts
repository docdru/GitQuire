import { escapeHtml } from './http-util.ts';

export type WikiChoice = readonly string[] | undefined;

export interface ChoosableWiki {
  key: string;
  name: string;
}

export interface AgentWikis {
  openTo: (person: { id: number; login: string }) => Promise<ChoosableWiki[]>;
  exists: (key: string) => boolean;
}

const MODE_FIELD = 'wikis';
const WIKI_FIELD = 'wiki';
const SHOWN_FIELD = 'shown';

export const WIKI_CHOICE_FIELDS = [MODE_FIELD, WIKI_FIELD, SHOWN_FIELD] as const;
export const NO_WIKI_CHOSEN = 'Choose at least one wiki, or allow all of them.';

export function choiceAllows(choice: WikiChoice, key: string): boolean {
  return choice === undefined || choice.includes(key);
}

export function chooseWikis(
  form: { ticked: readonly string[]; shown: readonly string[] },
  previous: WikiChoice,
  exists: AgentWikis['exists'],
): { choice: readonly string[] } | 'none-chosen' {
  const shown = new Set(form.shown);
  const ticked = form.ticked.filter((key) => shown.has(key) && exists(key));
  const unseen = (previous ?? []).filter((key) => !shown.has(key));
  const keys = [...new Set([...ticked, ...unseen])];
  return keys.length === 0 ? 'none-chosen' : { choice: keys };
}

export function readWikiChoice(
  form: URLSearchParams,
  previous: WikiChoice,
  exists: AgentWikis['exists'],
): { choice: WikiChoice } | 'none-chosen' {
  const mode = form.get(MODE_FIELD);
  if (mode === 'all') return { choice: undefined };
  if (mode !== 'only') return 'none-chosen';
  const shown = (form.get(SHOWN_FIELD) ?? '').split(',');
  return chooseWikis({ ticked: form.getAll(WIKI_FIELD), shown }, previous, exists);
}

function unavailableCount(wikis: readonly ChoosableWiki[], choice: readonly string[]): number {
  return choice.filter((key) => !wikis.some((wiki) => wiki.key === key)).length;
}

export function wikiChoiceSummary(wikis: readonly ChoosableWiki[], choice: WikiChoice): string {
  if (choice === undefined) return 'All wikis';
  const names = wikis.filter((wiki) => choice.includes(wiki.key)).map((wiki) => wiki.name);
  const missing = unavailableCount(wikis, choice);
  return [...names, ...(missing === 0 ? [] : [`${missing} not available now`])].join(', ');
}

export function wikiChoiceFields(
  wikis: readonly ChoosableWiki[],
  choice: WikiChoice,
  showOnly = choice !== undefined,
): string {
  const boxes = wikis
    .map((wiki) => {
      const ticked = choice?.includes(wiki.key) === true ? ' checked' : '';
      return `<label><input type="checkbox" name="${WIKI_FIELD}" value="${escapeHtml(wiki.key)}"${ticked}> ${escapeHtml(wiki.name)}</label>`;
    })
    .join('');
  const missing = choice === undefined ? 0 : unavailableCount(wikis, choice);
  const missingNote =
    missing === 0
      ? ''
      : `<p class="muted">${missing} more chosen, not available now. ${missing === 1 ? 'It stays' : 'They stay'} chosen.</p>`;
  const emptyNote = wikis.length === 0 ? '<p class="muted">No wiki is available now.</p>' : '';
  return `<fieldset class="wikis"><legend>Which wikis can it use?</legend>
<input type="hidden" name="${SHOWN_FIELD}" value="${escapeHtml(wikis.map((wiki) => wiki.key).join(','))}">
<input type="radio" id="wikis-all" name="${MODE_FIELD}" value="all"${showOnly ? '' : ' checked'}> <label for="wikis-all">All wikis I can open, including future ones</label><br>
<input type="radio" id="wikis-only" name="${MODE_FIELD}" value="only"${showOnly ? ' checked' : ''}> <label for="wikis-only">Only these</label>
<div class="wiki-list">${boxes}${emptyNote}${missingNote}</div></fieldset>`;
}
