import type { Params, RpcId } from './rpc';
import type { TranscriptItem } from './transcript';
import type { Command } from './composerCommands';

export type Access = 'manual' | 'autoReview' | 'full' | 'ask' | 'readOnly';
export type ModeSelection = Access | 'auto' | 'plan';
const defaultAccess: Access = 'autoReview';

export interface Preferences {
  model?: string;
  effort?: string;
  serviceTier?: string | null;
  mode?: 'plan' | 'default';
  access?: Access;
  ide?: boolean;
}

export function permissionMode({ mode, access }: Preferences): Access {
  return mode === 'plan' ? 'readOnly' : access ?? defaultAccess;
}

export function retainedAccess(access: unknown): Access {
  switch (access) {
    case undefined: return defaultAccess;
    case 'auto': // Earlier versions saved workspace access as Auto.
    case 'full': return 'manual';
    case 'manual':
    case 'autoReview':
    case 'ask':
    case 'readOnly': return access;
    default: throw new Error('Unknown saved permission mode.');
  }
}

export interface TabState extends Preferences {
  cwd: string;
  title: string;
  threadId?: string;
}

export interface Approval {
  id: RpcId;
  title: string;
  detail: string;
  kind: 'command' | 'edit' | 'permissions';
}

export interface Prompt {
  id: string;
  text: string;
  /** Absolute paths of pasted images saved by the host. */
  images?: string[];
}

export interface Submission {
  type: 'send' | 'queue';
  prompt: Prompt;
}

export interface ViewState extends TabState {
  phase: 'ready' | 'loading' | 'configuring' | 'starting' | 'running' | 'stopping' | 'disconnected';
  queued?: Submission[];
  tokens?: number;
  goalActive?: boolean;
  approval?: Approval;
  older: boolean;
  error?: string;
}

export type HistoryAction = 'index' | 'rescan' | 'older';
export interface HistoryEntry {
  id: string;
  title: string;
}

export interface Bookmark {
  id: string;
  label: string;
}

export interface HistoryList {
  type: 'history';
  entries: HistoryEntry[];
  more: boolean;
  busy: boolean;
  error?: string;
}

export type PickerKind = 'model' | 'reasoning';
export interface PickerList {
  type: 'choices';
  kind: PickerKind;
  rows: { value: string; label: string; description: string; current: boolean }[];
  notice?: string;
  error?: string;
}

export type FromTab =
  | { type: 'ready' | 'retry' | 'older' }
  | { type: 'copy' | 'unbookmark' | 'jump'; id: string }
  | { type: 'bookmark'; id: string; label: string }
  | { type: 'history'; action: HistoryAction }
  | { type: 'open'; id: string; target: 'current' | 'new' }
  | { type: 'command'; name: Command }
  | { type: 'choose'; kind: PickerKind; value: string }
  | { type: 'selectMode'; value: ModeSelection }
  | { type: 'rename'; title: string }
  | { type: 'pasteImage'; id: string; mime: string; data: string }
  | Submission
  | { type: 'decide'; id: RpcId; decision: 'accept' | 'decline' };

export type ToTab =
  | HistoryList
  | PickerList
  | { type: 'bookmarks'; entries: Bookmark[] }
  | { type: 'copied' | 'reveal'; id: string }
  | { type: 'showHistory' }
  | { type: 'insert'; text: string }
  | { type: 'notice'; text: string }
  | { type: 'update'; state: ViewState; items: TranscriptItem[]; reset: boolean }
  | { type: 'restore'; prompts: Prompt[] }
  | { type: 'imageSaved'; id: string; path: string }
  | { type: 'imageFailed'; id: string }
  | { type: 'attach'; path: string };

export interface ThreadInfo {
  id: string;
  name?: string | null;
  preview: string;
}

export function titleOf(thread: ThreadInfo) {
  return thread.name?.trim().replace(/\s+/g, ' ') || preview(thread.preview) || 'Codex session';
}

const graphemes = new Intl.Segmenter();

export function shortTitle(title: string) {
  const limit = 20;
  if (title.length <= limit) return title;
  const prefix: string[] = [];
  for (const { segment } of graphemes.segment(title)) {
    if (prefix.length === limit) {
      const space = prefix.lastIndexOf(' ');
      const end = space >= 12 ? space : limit - 1;
      return prefix.slice(0, end).join('').trimEnd() + '…';
    }
    prefix.push(segment);
  }
  return title;
}

export function preview(text: string) {
  return text.trim().split(/\r?\n/, 1)[0].replace(/\s+/g, ' ').slice(0, 60);
}

function output(text: string | null) {
  if (!text || text.length <= 32000) return text ?? '';
  return '[Earlier output omitted]\n' + text.slice(-32000);
}

export function message(item: Params): TranscriptItem | undefined {
  const { id, status } = item;
  switch (item.type) {
    case 'userMessage':
      return { id: item.clientId ?? id, type: 'user', text: item.content.map((input: Params) =>
        input.text ?? (input.type === 'localImage' || input.type === 'image' ? '[image]' : input.path ?? '[' + input.type + ']')).join('\n') };
    case 'agentMessage':
      return { id, type: 'assistant', text: item.text };
    case 'enteredReviewMode':
      return { id, type: 'notice', text: item.review };
    case 'exitedReviewMode':
      return { id, type: 'assistant', text: item.review };
    case 'plan':
      return { id, type: 'plan', text: item.text };
    case 'commandExecution':
      return { id, type: 'command', text: item.command, detail: output(item.aggregatedOutput), status };
    case 'fileChange':
      return {
        id, type: 'edit', status,
        text: item.changes.map((file: Params) => file.path).join(', '),
        detail: item.changes.map((file: Params) => file.path + '\n' + file.diff).join('\n'),
      };
    case 'mcpToolCall':
    case 'dynamicToolCall':
    case 'collabAgentToolCall':
      return { id, type: 'tool', text: [item.server || item.namespace, item.tool].filter(Boolean).join(' · '),
        detail: item.error?.message, status };
    case 'webSearch':
      return { id, type: 'tool', text: 'Search · ' + item.query };
    case 'contextCompaction':
      return { id, type: 'notice', text: 'Context compacted' };
  }
}

export function approvalFor(id: RpcId, method: string, p: Params, item: TranscriptItem | undefined): Approval | undefined {
  const details = (...values: (string | null | undefined)[]) => values.filter(Boolean).join('\n\n');
  switch (method) {
    case 'item/commandExecution/requestApproval': {
      const network = p.networkApprovalContext;
      const command = p.command || item?.text;
      if (!command && !network) return;
      return {
        id, kind: 'command', title: p.kind === 'writeStdin' ? 'Allow terminal input?' : 'Allow this command?',
        detail: details(p.reason, p.cwd, command, network && network.protocol + ' · ' + network.host),
      };
    }
    case 'item/fileChange/requestApproval':
      if (!item?.detail && !p.grantRoot) return;
      return { id, kind: 'edit', title: 'Allow file changes?',
        detail: details(p.reason, p.grantRoot && 'Allow writes for this session under ' + p.grantRoot, item?.detail) };
    case 'item/permissions/requestApproval':
      if (!p.permissions) return;
      return { id, kind: 'permissions', title: 'Allow these permissions for this turn?',
        detail: details(p.reason, p.cwd, JSON.stringify(p.permissions, null, 2)) };
  }
}
