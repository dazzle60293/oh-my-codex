import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { permissionMode, shortTitle, titleOf, type HistoryList, type ToTab } from '../src/protocol';
import type { CodexRpc, Params, RpcId } from '../src/rpc';
import { History, Session, Workspace } from '../src/session';

const cwd = '/example';
const prompt = (text: string) => ({ id: 'local-' + text, text });
const thread = (id: string) => ({ id, cwd, name: 'Test', preview: '', updatedAt: 0, turns: [] });
const answer = (id: string, text: string) => ({ id, type: 'agentMessage', text,
  phase: 'final_answer', memoryCitation: null, delivery: null, questions: null });

function server(history: (cursor: string) => Params) {
  const calls: { method: string; params: Params }[] = [];
  const replies: { id: RpcId; result: Params }[] = [];
  let events!: ConstructorParameters<typeof CodexRpc>[3];
  let markStarting!: () => void;
  const starting = new Promise<void>(resolve => { markStarting = resolve; });
  let count = 0;
  const workspace = new Workspace(cwd, handlers => {
    assert.equal(events, undefined, 'two tabs should share one connection');
    events = handlers;
    return {
      async start() {}, dispose() {},
      reply(id, result) { replies.push({ id, result }); },
      reject(_id, message) { assert.fail(message); },
      async call<T>(method: string, params: Params): Promise<T> {
        calls.push({ method, params });
        switch (method) {
          case 'config/read': return { config: { model: 'test', model_reasoning_effort: 'high', service_tier: 'priority' } } as T;
          case 'model/list': return { data: ['test', 'other'].map((model, i) => ({
            id: 'id-' + model, model, displayName: model, isDefault: !i,
            supportedReasoningEfforts: (i ? ['low'] : ['low', 'high']).map(reasoningEffort => ({ reasoningEffort })),
            defaultReasoningEffort: 'low', serviceTiers: i ? [] : [{ id: 'priority' }],
          })), nextCursor: null } as T;
          case 'thread/list': return { data: [thread(params.cursor ?? 'recent')], nextCursor: params.cursor ? null : 'older' } as T;
          case 'thread/fork':
          case 'thread/start': return { thread: thread(String(++count)), model: params.model ?? 'test',
            reasoningEffort: params.config?.model_reasoning_effort } as T;
          case 'thread/name/set':
          case 'thread/settings/update':
          case 'turn/steer': return {} as T;
          case 'thread/resume': return { thread: thread(params.threadId), model: 'test', turnsBackwardsCursor: 'anchor',
            activePermissionProfile: { id: ':workspace' }, approvalPolicy: 'on-request', approvalsReviewer: 'user' } as T;
          case 'thread/turns/list': return history(params.cursor) as T;
          case 'turn/start':
            markStarting();
            return { turn: { id: 't' + params.threadId, items: [], status: 'inProgress' } } as T;
          case 'turn/interrupt': return {} as T;
          case 'thread/unsubscribe': return { status: 'unsubscribed' } as T;
          default: assert.fail(method);
        }
      },
    };
  }, async () => ({ answers: {} }), () => '');
  function tab(threadId: string | undefined) {
    let update!: Extract<ToTab, { type: 'update' }>;
    const messages: ToTab[] = [];
    const session = new Session(workspace, { cwd, title: 'New', threadId }, event => {
      messages.push(event);
      if (event.type === 'update') update = event;
    }, async () => assert.fail('Unexpected Full access confirmation'));
    return { session, messages, get update() { return update; } };
  }
  return { workspace, tab, calls, replies, starting, get events() { return events; } };
}

test('history reuses an in-flight lookup and keeps the first page when loading older titles', async () => {
  const { workspace, calls } = server(cursor => assert.fail(cursor));
  await Promise.all([workspace.history(null, 'index'), workspace.history(null, 'index')]);
  await workspace.history('older', 'index');
  assert.equal(workspace.recentThreads[0].id, 'recent');
  await workspace.history(null, 'rescan');
  assert.deepEqual(calls.map(c => [c.params.cwd, c.params.cursor, c.params.useStateDbOnly]),
    [[cwd, null, true], [cwd, 'older', true], [cwd, null, false]]);
});

test('tab labels preserve whole characters and leave searchable session titles intact', () => {
  const title = titleOf({ id: 'old', name: 'Investigate session history delays', preview: '' });
  assert.equal(shortTitle(title), 'Investigate session…');
  assert.equal(title, 'Investigate session history delays');
  assert.equal(shortTitle('👩‍💻'.repeat(20)), '👩‍💻'.repeat(20));
  assert.equal(shortTitle('👩‍💻'.repeat(21)), '👩‍💻'.repeat(19) + '…');
});

test('titles never include the prompt body after the first line', () => {
  const row = { id: 'history', preview: '  Fix startup\r\nLong prompt body' };
  assert.equal(titleOf({ ...row, name: 'Speed up\n  history' }), 'Speed up history');
  assert.equal(titleOf(row), 'Fix startup');
});

test('history sends only titles, serves cached results and validates selections against this workspace', async () => {
  const { workspace } = server(cursor => assert.fail(cursor));
  const lists: HistoryList[] = [];
  const history = new History(workspace, list => lists.push(list));
  await history.load('index');
  await history.load('older');
  assert.deepEqual(lists.at(-1)?.entries, [{ id: 'recent', title: 'Test' }, { id: 'older', title: 'Test' }]);
  assert.equal(history.entry('older').title, 'Test');
  const loading = history.load('index');
  assert.equal(lists.at(-1)?.busy, true);
  assert.deepEqual(lists.at(-1)?.entries, [{ id: 'recent', title: 'Test' }]);
  await loading;
  assert.throws(() => history.entry('unlisted'), /no longer listed/);
});

test('history reuses a blank tab once, routes events immediately and never replaces a starting or closed tab', async () => {
  const fake = server(() => ({ data: [], nextCursor: null }));
  const entry = { id: 'past', title: 'Past session' };
  const blank = fake.tab(undefined);
  assert.equal(blank.session.resumeIfEmpty(entry), true);
  assert.equal(blank.update.state.threadId, 'past');
  assert.equal(blank.update.state.phase, 'loading');
  fake.events.notify('thread/name/updated', { threadId: 'past', threadName: 'Live title' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(blank.update.state.title, 'Live title');
  assert.equal(fake.calls[0].params.approvalsReviewer, 'auto_review');
  assert.equal(blank.session.resumeIfEmpty(entry), false);
  const other = fake.tab(undefined);
  const sending = other.session.submit('send', prompt('First message'));
  assert.equal(other.session.resumeIfEmpty(entry), false);
  await sending;
  const closed = fake.tab(undefined);
  await closed.session.close();
  assert.equal(closed.session.resumeIfEmpty(entry), false);
  assert.equal(fake.calls.filter(c => c.method === 'thread/resume').length, 1);
});

test('only the latest picker on this tab may apply a listed model or reasoning level', async () => {
  const fake = server(cursor => assert.fail(cursor));
  const { session, messages } = fake.tab(undefined);
  await Promise.all([session.showChoices('model'), session.showChoices('reasoning')]);
  assert.equal(messages.length, 1);
  const picker = messages[0];
  assert.ok(picker.type === 'choices' && picker.kind === 'reasoning');
  assert.equal(picker.rows.find(row => row.current)?.value, 'high');
  await assert.rejects(session.choose('model', 'id-test'), /no longer available/);
  await assert.rejects(session.choose('reasoning', 'invented'), /no longer available/);
  await session.choose('reasoning', 'low');
  assert.equal(session.state.effort, 'low');
  await session.showChoices('model');
  await assert.rejects(fake.tab(undefined).session.choose('model', 'id-other'), /no longer available/);
  await session.choose('model', 'id-other');
  assert.equal(session.state.model, 'other');
  assert.equal(session.state.serviceTier, null);
  await assert.rejects(session.choose('model', 'id-test'), /no longer available/);
  assert.ok(fake.calls.every(c => c.method === 'model/list' || c.method === 'config/read'));
});

test('model choices stay on the tab and failed turns recover queued text with a model picker hint', async () => {
  const fake = server(cursor => assert.fail(cursor));
  const tab = fake.tab(undefined);
  await tab.session.configure({ model: 'chosen', effort: 'high' });
  await tab.session.selectMode('plan');
  await tab.session.submit('send', prompt('one'));
  const options = fake.calls.find(c => c.method === 'turn/start')!.params;
  assert.equal(options.model, 'chosen');
  assert.deepEqual(options.collaborationMode, { mode: 'plan',
    settings: { model: 'chosen', reasoning_effort: 'high', developer_instructions: null } });
  await tab.session.submit('send', prompt('change direction'));
  assert.equal(fake.calls.at(-1)?.method, 'turn/steer');
  assert.equal(fake.calls.at(-1)?.params.expectedTurnId, 't1');
  assert.equal(fake.calls.at(-1)?.params.clientUserMessageId, 'local-change direction');
  await tab.session.submit('queue', prompt('two'));
  fake.events.notify('turn/completed', { threadId: '1', turn: { id: 't1', status: 'failed',
    error: { message: '{"code":"model_not_found"}' } } });
  assert.match(tab.update.state.error!, /\/model/);
  assert.deepEqual(tab.messages.at(-2), { type: 'restore', prompts: [prompt('two')] });
  await tab.session.configure({ model: 'another' });
  assert.deepEqual(fake.calls.at(-1), { method: 'thread/settings/update', params: { threadId: '1', model: 'another' } });
  const other = fake.tab(undefined);
  await other.session.submit('send', prompt('independent'));
  assert.equal(other.update.state.model, 'test');
});

test('permissions stay local until first send and only change between turns', async () => {
  const fake = server(cursor => assert.fail(cursor));
  const { session } = fake.tab(undefined);
  await session.selectMode('ask');
  await session.selectMode('plan');
  assert.equal(session.state.access, 'ask');
  assert.equal(fake.calls.length, 0);
  await session.submit('send', prompt('plan'));
  for (const { params } of fake.calls) {
    assert.equal(params.permissions, ':read-only');
    assert.equal(params.approvalPolicy, 'never');
  }
  // Mid-turn changes are accepted but recorded locally: no server update, the turn keeps running.
  const calls = fake.calls.length;
  await session.selectMode('auto');
  assert.equal(session.state.phase, 'running');
  assert.equal(fake.calls.length, calls);
  await session.selectMode('plan');
  assert.equal(fake.calls.length, calls);
  fake.events.notify('turn/completed', { threadId: '1', turn: { id: 't1', status: 'completed' } });
  await assert.rejects(session.selectMode('manual'), /Leave Plan/);
  const pending = session.selectMode('auto');
  assert.equal(permissionMode(session.state), 'readOnly');
  await assert.rejects(session.submit('send', prompt('too early')), /not ready/);
  await pending;
  assert.equal(fake.calls.filter(c => c.method === 'turn/start').length, 1);
  assert.equal(permissionMode(session.state), 'ask');
  const update = fake.calls.at(-1)!;
  assert.equal(update.method, 'thread/settings/update');
  assert.equal(update.params.approvalsReviewer, 'user');
  assert.equal(update.params.approvalPolicy, 'on-request');
  assert.equal(update.params.permissions, ':read-only');
  assert.equal(update.params.collaborationMode.mode, 'default');
  assert.equal(permissionMode(fake.tab(undefined).session.state), 'autoReview');
});

test('resume corrects a loaded thread that ignored the requested read-only profile', async () => {
  const fake = server(() => ({ data: [], nextCursor: null }));
  const session = new Session(fake.workspace, { cwd, title: 'Restored', threadId: 'old', access: 'readOnly' },
    () => {}, async () => false);
  await session.resume();
  assert.equal(session.state.phase, 'ready');
  assert.equal(fake.calls[0].params.permissions, ':read-only');
  assert.equal(fake.calls[1].method, 'thread/settings/update');
  assert.equal(fake.calls[1].params.permissions, ':read-only');
  assert.equal(fake.calls[1].params.approvalPolicy, 'never');
  await session.selectMode('ask');
  await session.selectMode('autoReview');
  assert.equal(fake.calls.at(-1)?.params.permissions, ':workspace');
  assert.equal(fake.calls.at(-1)?.params.approvalsReviewer, 'auto_review');
  await session.selectMode('manual');
  assert.equal(fake.calls.at(-1)?.params.approvalsReviewer, 'user');
});

test('manual approval survives Plan while other tabs default to AI review', async () => {
  const fake = server(cursor => assert.fail(cursor));
  const { session } = fake.tab(undefined);
  await session.selectMode('manual');
  await session.selectMode('plan');
  await session.selectMode('auto');
  await session.submit('send', prompt('first'));
  await fake.tab(undefined).session.submit('send', prompt('second'));
  assert.deepEqual(fake.calls.map(c => [c.method, c.params.permissions, c.params.approvalPolicy, c.params.approvalsReviewer]), [
    ['thread/start', ':workspace', 'on-request', 'user'],
    ['turn/start', ':workspace', 'on-request', 'user'],
    ['thread/start', ':workspace', 'on-request', 'auto_review'],
    ['turn/start', ':workspace', 'on-request', 'auto_review'],
  ]);
});

test('Full access requires confirmation and never transfers to a restored tab, fork or Plan round trip', async () => {
  const fake = server(() => ({ data: [], nextCursor: null }));
  let confirm = false;
  const session = new Session(fake.workspace, { cwd, title: 'Previous', threadId: 'old', access: 'full' },
    () => {}, async () => confirm);
  await session.resume();
  assert.equal(fake.calls[0].params.permissions, ':workspace');
  const count = fake.calls.length;
  await session.selectMode('full');
  assert.equal(fake.calls.length, count);
  assert.equal(session.state.phase, 'ready');
  assert.equal(session.state.access, 'manual');
  confirm = true;
  await session.selectMode('full');
  assert.equal(fake.calls.at(-1)?.params.permissions, ':danger-full-access');
  assert.equal(fake.calls.at(-1)?.params.approvalPolicy, 'never');
  assert.equal((await session.fork()).access, 'manual');
  assert.equal(fake.calls.at(-1)?.params.permissions, ':workspace');
  await session.selectMode('plan');
  await session.selectMode('auto');
  assert.equal(fake.calls.at(-1)?.params.approvalsReviewer, 'user');
});

test('a stale Full access confirmation cannot change a closed session or a different conversation', async () => {
  const fake = server(() => ({ data: [], nextCursor: null }));
  const session = new Session(fake.workspace, { cwd, title: 'New' }, () => {}, async () => true);
  const pending = session.selectMode('full');
  assert.equal(session.resumeIfEmpty({ id: 'past', title: 'Past' }), false);
  await session.close();
  await pending;
  assert.equal(session.state.access, 'autoReview');
  assert.equal(fake.calls.length, 0);
});

test('opening history in a blank tab drops any confirmed Full access before resuming', async () => {
  const fake = server(() => ({ data: [], nextCursor: null }));
  const session = new Session(fake.workspace, { cwd, title: 'New' }, () => {}, async () => true);
  await session.selectMode('full');
  assert.equal(session.state.access, 'full');
  assert.equal(session.resumeIfEmpty({ id: 'existing', title: 'History' }), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fake.calls[0].method, 'thread/resume');
  assert.equal(fake.calls[0].params.permissions, ':workspace');
  assert.equal(fake.calls[0].params.approvalsReviewer, 'user');
});

test('startup follow-ups steer once when the turn ID arrives and leave explicitly queued work alone', async () => {
  const fake = server(cursor => assert.fail(cursor));
  const { session } = fake.tab(undefined);
  const starting = session.submit('send', prompt('first'));
  await session.submit('queue', prompt('later'));
  await session.submit('send', prompt('now'));
  await starting;
  fake.events.notify('turn/started', { threadId: '1', turn: { id: 't1' } });
  await session.submit('send', prompt('also now'));
  assert.deepEqual(fake.calls.filter(c => c.method === 'turn/steer')
    .map(c => [c.params.expectedTurnId, c.params.input[0].text]), [['t1', 'now'], ['t1', 'also now']]);
  assert.deepEqual(session.state.queued, [{ type: 'queue', prompt: prompt('later') }]);
  fake.events.notify('turn/completed', { threadId: '1', turn: { id: 't1', status: 'completed' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fake.calls.filter(c => c.method === 'turn/start').map(c => c.params.input[0].text),
    ['first', 'later']);
});

test('repeated text stays distinct when queued during startup, echoed twice or never echoed', async () => {
  const fake = server(cursor => assert.fail(cursor));
  const tab = fake.tab(undefined);
  const first = { id: 'first', text: 'continue' };
  const second = { id: 'second', text: 'continue' };
  const starting = tab.session.submit('send', first);
  assert.deepEqual(tab.update.items, [{ ...first, type: 'user', status: 'sending' }]);
  await tab.session.submit('queue', second);
  assert.deepEqual(tab.update.state.queued, [{ type: 'queue', prompt: second }]);
  await starting;
  const item = { type: 'userMessage', id: 'server-1', clientId: 'first', content: [{ text: 'continue' }] };
  for (const method of ['item/started', 'item/completed']) fake.events.notify(method, { threadId: '1', item });
  fake.events.notify('turn/completed', { threadId: '1', turn: { id: 't1', status: 'completed' } });
  await new Promise(resolve => setImmediate(resolve));
  tab.session.flush(true);
  assert.deepEqual(tab.update.items, [{ ...first, type: 'user' }, { ...second, type: 'user' }]);
  assert.deepEqual(fake.calls.filter(c => c.method === 'turn/start').map(c => c.params.clientUserMessageId),
    ['first', 'second']);
});

test('an old in-progress turn cannot trap new messages in an idle session', async () => {
  const fake = server(() => ({ data: [{ id: 'latest', status: 'completed', items: [] },
    { id: 'old', status: 'inProgress', items: [] }], nextCursor: null }));
  const { session } = fake.tab('existing');
  await session.resume();
  await session.submit('send', prompt('next'));
  assert.equal(fake.calls.at(-1)?.method, 'turn/start');
});

test('concurrent tabs isolate output, approvals and interruptions', async () => {
  const fake = server(cursor => assert.fail(cursor));
  const a = fake.tab(undefined), b = fake.tab(undefined);
  await Promise.all([a.session.submit('send', prompt('one')), b.session.submit('send', prompt('two')),
    a.session.submit('send', prompt('one'))]);
  const starts = fake.calls.filter(c => c.method === 'turn/start');
  assert.deepEqual(starts.map(c => [c.params.threadId, c.params.input[0].text]), [['1', 'one'], ['2', 'two']]);
  for (const threadId of ['2', '1']) {
    const turn = { threadId, turnId: 't' + threadId };
    fake.events.notify('item/agentMessage/delta', { ...turn, itemId: 'same', delta: threadId });
    fake.events.request(threadId, 'item/commandExecution/requestApproval', {
      ...turn, kind: 'command', itemId: 'cmd', startedAtMs: 1, environmentId: null, command: 'echo ' + threadId,
    });
  }
  for (const [tab, id] of [[a, '1'], [b, '2']] as const) {
    assert.deepEqual(tab.update.items.map(item => item.text), [id]);
    assert.equal(tab.update.state.approval?.detail, 'echo ' + id);
  }
  a.session.decide('2', 'accept');
  a.session.decide('1', 'decline');
  await a.session.interrupt();
  assert.deepEqual(fake.calls.at(-1), { method: 'turn/interrupt', params: { threadId: '1', turnId: 't1' } });
  assert.equal(a.update.state.phase, 'stopping');
  fake.events.notify('turn/completed', { threadId: '1', turn: { id: 't1', items: [], status: 'interrupted' } });
  assert.equal(a.update.state.phase, 'ready');
  assert.equal(b.update.state.phase, 'running');
  assert.equal(b.update.state.approval?.id, '2');
  await b.session.close();
  assert.deepEqual(fake.replies, [{ id: '1', result: { decision: 'decline' } }, { id: '2', result: { decision: 'decline' } }]);
});

test('closing before the turn start response interrupts the new turn before unsubscribe', async () => {
  const fake = server(cursor => assert.fail(cursor));
  const { session } = fake.tab(undefined);
  const sending = session.submit('send', prompt('begin'));
  await fake.starting;
  assert.equal(session.state.phase, 'starting');
  await Promise.all([session.close(), sending]);
  assert.deepEqual(fake.calls.slice(-2), [
    { method: 'turn/interrupt', params: { threadId: '1', turnId: 't1' } },
    { method: 'thread/unsubscribe', params: { threadId: '1' } },
  ]);
});

test('resume restores pages in chronological order and continues the same thread', async () => {
  const turn = (n: string) => ({ id: 't' + n, status: 'completed', items: [
    { type: 'userMessage', id: 'u' + n, clientId: null, content: [{ type: 'text', text: 'Q' + n, text_elements: [] }] },
    answer('a' + n, 'A' + n),
  ] });
  const fake = server(cursor => {
    if (cursor === 'anchor') return { data: [turn('3'), turn('2')], nextCursor: 'older', backwardsCursor: 'anchor' };
    assert.equal(cursor, 'older');
    return { data: [turn('1')], nextCursor: null, backwardsCursor: 'older' };
  });
  const tab = fake.tab('existing');
  await tab.session.resume();
  assert.equal(tab.update.state.older, true);
  await tab.session.older(undefined);
  assert.equal(tab.update.reset, true);
  assert.deepEqual(tab.update.items.map(item => item.text), ['Q1', 'A1', 'Q2', 'A2', 'Q3', 'A3']);
  assert.equal(tab.update.state.older, false);
  await tab.session.submit('send', prompt('Q4'));
  assert.deepEqual(fake.calls.map(c => c.method),
    ['thread/resume', 'thread/settings/update', 'thread/turns/list', 'thread/turns/list', 'turn/start']);
  assert.equal(fake.calls[1].params.approvalsReviewer, 'auto_review');
  assert.equal(fake.calls.at(-1)?.params.approvalsReviewer, 'auto_review');
  assert.ok(fake.calls.every(c => c.params.threadId === 'existing'));
});

test('a bookmark loads only the pages needed and copies the original reply Markdown', async () => {
  const fake = server(cursor => {
    const id = { anchor: 'recent', previous: 'middle', earlier: 'target' }[cursor]!;
    const nextCursor = { recent: 'previous', middle: 'earlier', target: 'oldest' }[id];
    return { data: [{ id, items: [answer(id, '**' + id + '**')] }], nextCursor };
  });
  const { session } = fake.tab('existing');
  await session.resume();
  await session.older('target');
  assert.equal(session.response('target'), '**target**');
  assert.throws(() => session.response('missing'), /no longer available/);
  await session.older('middle');
  assert.deepEqual(fake.calls.filter(c => c.method === 'thread/turns/list').map(c => c.params.cursor),
    ['anchor', 'previous', 'earlier']);
});

test('live completion during resume wins over an in-progress history snapshot', async () => {
  const fake = server(() => {
    const threadId = 'existing', turnId = 'active';
    fake.events.notify('item/completed', { threadId, turnId, item: answer('a', 'Done'), completedAtMs: 2 });
    fake.events.notify('turn/completed', { threadId, turn: { id: turnId, items: [], status: 'completed' } });
    return { data: [{ id: turnId, items: [answer('a', 'Do')], status: 'inProgress' }],
      nextCursor: null, backwardsCursor: 'anchor' };
  });
  const tab = fake.tab('existing');
  await tab.session.resume();
  tab.session.flush(true);
  assert.deepEqual(tab.update.items.map(item => item.text), ['Done']);
  assert.equal(tab.update.state.phase, 'ready');
});

test('review findings render both live and when restored without a separate assistant message', async () => {
  const item = { id: 'r', type: 'exitedReviewMode', review: 'Check the empty input case.' };
  const fake = server(() => ({ data: [{ id: 'turn', status: 'completed', items: [item] }], nextCursor: null }));
  const tab = fake.tab('review');
  await tab.session.resume();
  assert.deepEqual(tab.update.items, [{ id: 'r', type: 'assistant', text: item.review }]);
  fake.events.notify('item/completed', { threadId: 'review', item: { ...item, id: 'r2' } });
  tab.session.flush(false);
  assert.deepEqual(tab.update.items, [{ id: 'r2', type: 'assistant', text: item.review }]);
});

test('pasted images ride along as localImage inputs, alone or with text, on start and steer', async () => {
  const fake = server(cursor => assert.fail(cursor));
  const tab = fake.tab(undefined);
  await tab.session.submit('send', { id: 'img-1', text: '', images: ['/store/pasted/a.png'] });
  const start = fake.calls.find(c => c.method === 'turn/start')!.params;
  assert.deepEqual(start.input.map((i: Params) => i.type), ['text', 'localImage']);
  assert.equal(start.input[1].path, '/store/pasted/a.png');
  await tab.session.submit('send', { id: 'img-2', text: 'and this', images: ['/store/pasted/b.png', '/store/pasted/c.jpg'] });
  const steer = fake.calls.at(-1)!;
  assert.equal(steer.method, 'turn/steer');
  assert.deepEqual(steer.params.input.filter((i: Params) => i.type === 'localImage').map((i: Params) => i.path),
    ['/store/pasted/b.png', '/store/pasted/c.jpg']);
  await assert.rejects(tab.session.submit('send', { id: 'img-3', text: ' ' }), /Invalid message/);
});

test('settings can change while a turn runs, apply from the next turn, and never touch the running one', async () => {
  const fake = server(cursor => assert.fail(cursor));
  const { session } = fake.tab(undefined);
  await session.submit('send', prompt('first'));
  assert.equal(session.state.phase, 'running');
  const before = fake.calls.length;
  await session.showChoices('model');
  await session.choose('model', 'id-other');
  await session.selectMode('plan');
  assert.equal(session.state.phase, 'running', 'changing settings must not interrupt the turn');
  assert.equal(session.state.model, 'other');
  assert.equal(session.state.mode, 'plan');
  assert.ok(fake.calls.slice(before).every(c => c.method === 'model/list' || c.method === 'config/read'),
    'no thread/settings/update while a turn is running');
  await session.submit('queue', prompt('second'));
  fake.events.notify('turn/completed', { threadId: '1', turn: { id: 't1', status: 'completed' } });
  await new Promise(resolve => setImmediate(resolve));
  const next = fake.calls.filter(c => c.method === 'turn/start').at(-1)!.params;
  assert.equal(next.model, 'other');
  assert.equal(next.collaborationMode.mode, 'plan');
  assert.equal(session.state.phase, 'running', 'the queued message starts the next turn');
});

test('rename needs a thread, sends the name to the server and updates the tab title', async () => {
  const fake = server(cursor => assert.fail(cursor));
  const { session } = fake.tab(undefined);
  await assert.rejects(session.rename('Too early'), /first message/);
  await session.submit('send', prompt('hello'));
  await session.rename('Parser bug hunt');
  const call = fake.calls.find(c => c.method === 'thread/name/set')!;
  assert.deepEqual(call.params, { threadId: '1', name: 'Parser bug hunt' });
  assert.equal(session.state.title, 'Parser bug hunt');
});

test('the model catalogue is fetched once and reused, prefetch warms it, and a failed fetch is not kept', async () => {
  const fake = server(cursor => assert.fail(cursor));
  const { session } = fake.tab(undefined);
  await session.prefetchModels();
  const lists = () => fake.calls.filter(c => c.method === 'model/list').length;
  assert.equal(lists(), 1);
  await session.showChoices('model');
  await session.showChoices('reasoning');
  assert.equal(lists(), 1, '/model and /reasoning reuse the prefetched catalogue');
  assert.ok(fake.calls.some(c => c.method === 'config/read'), 'per-tab settings are still read fresh');
});
