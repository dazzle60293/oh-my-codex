import type { ViewState } from './protocol';

const descriptions = {
  model: 'Choose a model',
  reasoning: 'Choose reasoning effort',
  plan: 'Toggle Plan mode',
  fast: 'Toggle fast mode',
  ide: 'Toggle IDE context',
  skills: 'Insert a skill',
  attach: 'Insert a file reference',
  status: 'Show session and usage',
  review: 'Review changes',
  compact: 'Compact this chat’s context',
  fork: 'Branch this chat',
  goal: 'Set, pause or clear a goal',
  init: 'Draft a prompt to create AGENTS.md',
  mcp: 'Show MCP server status',
  new: 'Start a new chat',
  history: 'Open session history',
  rename: 'Rename this chat',
  stop: 'Stop the current turn',
  unqueue: 'Move the last queued message to the prompt',
  help: 'Show keyboard shortcuts',
};

export type Command = keyof typeof descriptions;
const names = Object.keys(descriptions) as Command[];

export function slashMenu(text: string, state: ViewState) {
  const prefix = /^\/([a-z-]+)\s+([\s\S]*)$/i.exec(text);
  const match = prefix ?? /(?:^|\s)\/([a-z-]*)$/i.exec(text);
  if (!match) return;
  const query = match[1].toLowerCase();
  if (prefix && query !== 'resume' && !Object.hasOwn(descriptions, query)) return;
  const rows = [];
  for (const command of names) {
    const name = command === 'history' && query && 'resume'.startsWith(query) ? 'resume' : command;
    if (!name.startsWith(query)) continue;
    if (command === 'stop' && state.phase !== 'running') continue;
    if (command === 'unqueue' && state.queued?.at(-1)?.type !== 'queue') continue;
    if (['compact', 'fork', 'rename'].includes(command) && !state.threadId) continue;
    rows.push({ command, name, description: descriptions[command] });
  }
  return { rows, remaining: prefix ? prefix[2] : text.slice(0, -query.length - 1) };
}
