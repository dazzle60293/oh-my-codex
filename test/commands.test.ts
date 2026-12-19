import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { accountStatus, compactThread, listModels, listSkills, mcpStatus, startReview } from '../src/commands';
import type { Params } from '../src/rpc';

function server(reply: (method: string, params: Params) => Params) {
  return { async call<T>(method: string, params: Params) { return reply(method, params) as T; } };
}

test('the model picker follows the cursor and keeps the server model separate from the catalog ID', async () => {
  const client = server((method, params) => {
    assert.equal(method, 'model/list');
    assert.equal(params.includeHidden, false);
    const id = params.cursor ?? 'first';
    return {
      nextCursor: id === 'first' ? 'second' : null,
      data: [{ id, model: 'model-' + id, displayName: id, isDefault: id === 'second',
        supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low',
        serviceTiers: [{ id: 'priority' }] }],
    };
  });
  const models = await listModels(client);
  assert.equal(models.length, 2);
  assert.deepEqual(models[1], { id: 'second', model: 'model-second', displayName: 'second', isDefault: true,
    efforts: ['low'], defaultEffort: 'low', serviceTiers: ['priority'] });
});

test('status omits account identifiers and interprets resets as Unix seconds', async () => {
  const client = server(method => {
    if (method === 'account/read') return { account: { type: 'chatgpt', planType: 'team', email: 'private' } };
    assert.equal(method, 'account/rateLimits/read');
    return { accountId: 'private', rateLimits: {
      primary: { usedPercent: 9, windowDurationMins: 300, resetsAt: 3600 },
      secondary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: null },
    } };
  });
  assert.equal(await accountStatus(client), 'ChatGPT · team\n5h · 9% used · resets Thu, 01 Jan 1970 01:00:00 GMT\n7d · 3% used');
});

test('MCP status uses thread connections without exposing tools or raw discovery errors', async () => {
  const client = server((method, params) => {
    assert.equal(method, 'mcpServerStatus/list');
    assert.equal(params.threadId, 'thread');
    if (params.cursor) return { data: [{ name: 'B', authStatus: 'notLoggedIn', tools: {}, toolsError: 'secret' }],
      nextCursor: null };
    return { data: [{ name: 'A', runtimeStatus: 'connected', tools: { test: { description: 'private' } } }],
      nextCursor: 'next' };
  });
  assert.equal(await mcpStatus(client, 'thread'), 'A · connected · 1 tool\nB · Sign-in required · Tool discovery failed');
});

test('skill lookup only returns enabled skills from the requested folder and reports discovery failures', async () => {
  const skill = { name: 'demo', path: '/demo/SKILL.md', description: 'Example' };
  const client = server((method, { cwds }) => {
    assert.equal(method, 'skills/list');
    return { data: [{ cwd: '/other', skills: [], errors: [] }, { cwd: cwds[0],
      skills: [{ ...skill, enabled: true }, { ...skill, enabled: false }],
      errors: cwds[0] === '/test' ? [] : [{ path: '/demo', message: 'Invalid skill' }] }] };
  });
  assert.deepEqual(await listSkills(client, '/test'), [skill]);
  await assert.rejects(listSkills(client, '/broken'), /Invalid skill/);
});

test('reviews stay inline and compaction targets the same thread', async () => {
  const client = server((method, params) => {
    assert.equal(params.threadId, 'thread');
    if (method === 'thread/compact/start') return {};
    assert.equal(method, 'review/start');
    assert.equal(params.delivery, 'inline');
    assert.deepEqual(params.target, { type: 'baseBranch', branch: 'main' });
    return { turn: { id: 'turn' }, reviewThreadId: 'thread' };
  });
  const { turn } = await startReview(client, 'thread', { type: 'baseBranch', branch: 'main' });
  assert.equal(turn.id, 'turn');
  await compactThread(client, 'thread');
});
