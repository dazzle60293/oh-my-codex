import type { CodexRpc, Params } from './rpc';
import type { TabState } from './protocol';

type Client = Pick<CodexRpc, 'call'>;

async function listAll<T>(client: Client, method: 'model/list' | 'mcpServerStatus/list', params: Params) {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const page: { data: T[]; nextCursor: string | null } = await client.call(method, { ...params, cursor });
    items.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

export interface Model {
  id: string;
  model: string;
  displayName: string;
  isDefault: boolean;
  efforts: string[];
  defaultEffort: string;
  serviceTiers: string[];
}

interface CatalogModel extends Pick<Model, 'id' | 'model' | 'displayName' | 'isDefault'> {
  supportedReasoningEfforts: { reasoningEffort: string }[];
  defaultReasoningEffort: string;
  serviceTiers: { id: string }[];
}

export async function listModels(client: Client): Promise<Model[]> {
  const models = await listAll<CatalogModel>(client, 'model/list', { includeHidden: false });
  if (!models.length) throw new Error('Codex returned no available models. Check your account with /status.');
  return models.map(model => ({
    id: model.id, model: model.model, displayName: model.displayName, isDefault: model.isDefault,
    efforts: model.supportedReasoningEfforts.map(e => e.reasoningEffort),
    defaultEffort: model.defaultReasoningEffort, serviceTiers: model.serviceTiers.map(t => t.id),
  }));
}

type ModelConfig = { model: string | null; model_reasoning_effort: string | null; service_tier: string | null };

export async function modelSettings(client: Client, { cwd, model, effort, serviceTier }: TabState,
    preloaded?: Awaited<ReturnType<typeof listModels>>) {
  const models = preloaded ?? await listModels(client);
  const config = model ? undefined : (await client.call<{ config: ModelConfig }>('config/read', { cwd })).config;
  const current = model ?? config?.model ?? models.find(m => m.isDefault)?.model;
  return {
    models, current, effort: effort ?? config?.model_reasoning_effort,
    tier: serviceTier === undefined ? config?.service_tier : serviceTier,
    active() {
      const active = models.find(m => m.model === current);
      if (!active) throw new Error((current ?? 'The default model') + ' is unavailable. Choose a model with /model first.');
      return active;
    },
  };
}

interface McpServer {
  name: string;
  runtimeStatus: string | null;
  authStatus: string;
  tools: Record<string, unknown>;
  toolsError: string | null;
}

export async function mcpStatus(client: Client, threadId: string | undefined): Promise<string> {
  const servers = await listAll<McpServer>(client, 'mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly' });
  if (!servers.length) return 'No MCP servers configured.';
  return servers.map(server => {
    const count = Object.keys(server.tools).length;
    const tools = server.toolsError ? 'Tool discovery failed' : count + (count === 1 ? ' tool' : ' tools');
    const status = server.authStatus === 'notLoggedIn' ? 'Sign-in required' : server.runtimeStatus;
    return [server.name, status, tools].filter(Boolean).join(' · ');
  }).join('\n');
}

export interface Skill {
  name: string;
  path: string;
  description: string;
}

interface SkillList {
  cwd: string;
  skills: (Skill & { enabled: boolean })[];
  errors: { path: string; message: string }[];
}

export async function listSkills(client: Client, cwd: string): Promise<Skill[]> {
  const { data } = await client.call<{ data: SkillList[] }>('skills/list', { cwds: [cwd] });
  const entry = data.find(item => item.cwd === cwd);
  if (!entry) throw new Error('Codex returned no skill list for ' + cwd);
  if (entry.errors.length) throw new Error(entry.errors.map(e => e.path + ' — ' + e.message).join('\n'));
  return entry.skills.filter(skill => skill.enabled).map(({ name, path, description }) => ({ name, path, description }));
}

type Account = { type: 'chatgpt'; planType: string } | { type: 'apiKey' } | { type: 'amazonBedrock' };
type Limit = { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null };

function windowLabel(minutes: number | null) {
  if (!minutes) return 'Usage';
  if (minutes % 1440 === 0) return minutes / 1440 + 'd';
  if (minutes % 60 === 0) return minutes / 60 + 'h';
  return minutes + 'm';
}

export async function accountStatus(client: Client): Promise<string> {
  const { account } = await client.call<{ account: Account | null }>('account/read', { refreshToken: false });
  if (!account) return 'Signed out. Run codex login on the workspace host.';
  if (account.type === 'apiKey') return 'Signed in with an API key';
  if (account.type === 'amazonBedrock') return 'Signed in with Amazon Bedrock';
  const { rateLimits } = await client.call<{ rateLimits: { primary: Limit | null; secondary: Limit | null } }>(
    'account/rateLimits/read', { excludeResetCreditDetails: true });
  const lines = ['ChatGPT · ' + account.planType];
  for (const limit of [rateLimits.primary, rateLimits.secondary]) {
    if (!limit) continue;
    const reset = limit.resetsAt === null ? '' : ' · resets ' + new Date(limit.resetsAt * 1000).toUTCString();
    lines.push(windowLabel(limit.windowDurationMins) + ' · ' + limit.usedPercent + '% used' + reset);
  }
  return lines.join('\n');
}

export type ReviewTarget =
  | { type: 'uncommittedChanges' }
  | { type: 'baseBranch'; branch: string }
  | { type: 'custom'; instructions: string };

export async function startReview(client: Client, threadId: string, target: ReviewTarget) {
  const { turn, reviewThreadId } = await client.call<{ turn: { id: string }; reviewThreadId: string }>(
    'review/start', { threadId, target, delivery: 'inline' });
  if (reviewThreadId !== threadId || !turn?.id) throw new Error('Codex did not start a review in this session.');
  return { turn };
}

export async function compactThread(client: Client, threadId: string) {
  await client.call('thread/compact/start', { threadId });
}
