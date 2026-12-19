import { window } from 'vscode';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { accountStatus, modelSettings, listSkills, mcpStatus, type ReviewTarget } from './commands';
import type { Command } from './composerCommands';
import type { Session } from './session';

async function toggleFast(session: Session) {
  const settings = await modelSettings(await session.workspace.open(), session.state);
  const active = settings.active();
  if (!active.serviceTiers.includes('priority')) throw new Error('Fast mode is unavailable for ' + active.displayName);
  const fast = settings.tier !== 'priority';
  await session.configure({ serviceTier: fast ? 'priority' : null });
  session.post({ type: 'notice', text: fast ? 'Fast mode on' : 'Fast mode off' });
}

async function goal(session: Session) {
  const { threadId } = session.state;
  if (threadId) {
    const client = await session.workspace.open();
    const { goal } = await client.call('thread/goal/get', { threadId });
    if (goal) {
      const choice = await window.showQuickPick([
        goal.status === 'active' ? { label: 'Pause goal', status: 'paused' } : { label: 'Resume goal', status: 'active' },
        { label: 'Clear goal', status: 'clear' },
      ], { title: 'Goal · ' + goal.status, placeHolder: goal.objective });
      if (!choice) return;
      const request = { threadId, origin: 'user' };
      if (choice.status === 'clear') await client.call('thread/goal/clear', request);
      else await client.call('thread/goal/set', { ...request, status: choice.status });
      session.post({ type: 'notice', text: choice.status === 'clear' ? 'Goal cleared' : 'Goal ' + choice.status });
      return;
    }
  }
  const objective = (await window.showInputBox({ title: 'Set a goal for this chat',
    prompt: 'Codex can start more turns until it finishes. Use /goal to pause or clear the goal.' }))?.trim();
  if (objective) await session.start({ type: 'goal', objective });
}

async function reviewTarget(): Promise<ReviewTarget | undefined> {
  const choice = await window.showQuickPick([
    { label: 'Review uncommitted changes', type: 'uncommittedChanges' },
    { label: 'Review against a base branch', type: 'baseBranch' },
    { label: 'Custom review instructions', type: 'custom' },
  ] as const, { title: 'Code review' });
  if (!choice) return;
  if (choice.type === 'uncommittedChanges') return { type: choice.type };
  const value = (await window.showInputBox({ title: choice.type === 'baseBranch' ? 'Base branch' : 'Review instructions' }))?.trim();
  if (!value) return;
  return choice.type === 'baseBranch' ? { type: choice.type, branch: value } : { type: choice.type, instructions: value };
}

type SessionCommand = Exclude<Command, 'history' | 'new' | 'rename' | 'attach' | 'fork'>;

export async function runCommand(session: Session, name: SessionCommand) {
  const { state, workspace, post } = session;
  const { cwd, threadId } = state;
  switch (name) {
    case 'model':
    case 'reasoning': return session.showChoices(name);
    case 'fast': return toggleFast(session);
    case 'plan': return session.selectMode(state.mode === 'plan' ? 'auto' : 'plan');
    case 'ide':
      await session.configure({ ide: !state.ide });
      return post({ type: 'notice', text: state.ide ? 'IDE context on · Include open workspace file paths and selected line numbers.' : 'IDE context off' });
    case 'compact': return session.start({ type: 'compact' });
    case 'review': {
      const target = await reviewTarget();
      if (target) await session.start({ type: 'review', target });
      return;
    }
    case 'goal': return goal(session);
    case 'skills': {
      const skills = await listSkills(await workspace.open(), cwd);
      if (!skills.length) return post({ type: 'notice', text: 'No skills enabled for this workspace.' });
      const choice = await window.showQuickPick(skills.map(skill => ({
        label: skill.name, description: skill.description, skill,
      })), { title: 'Insert a skill', matchOnDescription: true });
      if (choice) session.addSkill(choice.skill);
      return;
    }
    case 'init':
      if (existsSync(join(cwd, 'AGENTS.md'))) return post({ type: 'notice', text: 'This folder already contains AGENTS.md.' });
      return post({ type: 'insert', text: 'Inspect this repository and create a concise AGENTS.md with build, test and coding instructions.' });
    case 'status': {
      const account = await accountStatus(await workspace.open());
      const lines = [account, [state.model ?? 'CLI default', state.effort, state.serviceTier].filter(Boolean).join(' · '),
        threadId && 'Session ' + threadId, state.tokens !== undefined && state.tokens.toLocaleString() + ' tokens'];
      return post({ type: 'notice', text: lines.filter(Boolean).join('\n') });
    }
    case 'mcp': return post({ type: 'notice', text: await mcpStatus(await workspace.open(), threadId) });
    case 'stop': return session.interrupt();
    case 'unqueue': return session.unqueue();
    case 'help': return post({ type: 'notice', text: [
      '/ commands   ·   @ file   ·   $ skill   ·   Ctrl/⌘+N new tab',
      '↑ ↓ recall prompts   ·   Shift+Tab Plan mode   ·   Shift+Enter new line',
      'While working, Enter sends your text into the running task, Ctrl/⌘+Enter queues a follow-up and Esc twice stops.',
    ].join('\n') });
  }
}
