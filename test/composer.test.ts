import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { slashMenu } from '../src/composerCommands';
import type { ViewState } from '../src/protocol';

const blank: ViewState = { cwd: '/example', title: 'New', phase: 'ready', older: false };

test('slash completion consumes only the command and leaves paths intact', () => {
  const inline = slashMenu('Check this /mod', blank);
  assert.equal(inline?.rows[0].command, 'model');
  assert.equal(inline?.remaining, 'Check this ');
  assert.equal(slashMenu('/plan fix\nthis', blank)?.remaining, 'fix\nthis');
  assert.equal(slashMenu('/resume', blank)?.rows[0].command, 'history');
  for (const path of ['/usr/bin/env', 'see src/plan', '/tmp and /home/user', 'https://example.org/model']) {
    assert.equal(slashMenu(path, blank), undefined);
  }
});

test('unavailable commands never resolve to a different command or ordinary text', () => {
  assert.deepEqual(slashMenu('/compact', blank)?.rows, []);
  assert.deepEqual(slashMenu('/stop', blank)?.rows, []);
  assert.equal(slashMenu('/stop', { ...blank, phase: 'running' })?.rows[0].command, 'stop');
});
