import assert from 'node:assert/strict';
import test from 'node:test';

import {
  extractSessionPlan,
  isPlanToolName,
  shouldDisplayPlan,
  type PlanMessageLike,
} from './planState.ts';

test('isPlanToolName matches plan tool aliases case-insensitively', () => {
  for (const name of [
    'TodoWrite',
    'todowrite',
    'todo_write',
    'update_steps',
    'Run update_steps',
    'update_plan',
    'set_plan',
    'TaskCreate',
    'TaskUpdate',
    'TaskList',
    'TaskGet',
    'todo_list',
  ]) {
    assert.equal(isPlanToolName(name), true, `expected ${name} to match`);
  }
  assert.equal(isPlanToolName('Bash'), false);
  assert.equal(isPlanToolName('Read'), false);
  assert.equal(isPlanToolName(null), false);
});

test('extractSessionPlan handles TodoWrite and raw Antigravity update_steps', () => {
  const messages: PlanMessageLike[] = [
    { kind: 'text', role: 'user', content: 'Refactor module' },
    {
      kind: 'tool_use',
      toolName: 'update_steps',
      timestamp: '2026-12-31T10:00:00.000Z',
      toolInput: {
        steps: [
          { title: 'Inspect files', status: 'done' },
          { title: 'Edit code', status: 'in_progress' },
          { title: 'Optional check', status: 'skipped' },
          { title: 'Verify tests', status: 'pending' },
          { title: 'Lint check', status: 'failed' },
        ],
      },
    },
  ];

  const plan = extractSessionPlan(messages);
  assert.ok(plan);
  assert.equal(plan.totalCount, 5);
  assert.equal(plan.completedCount, 2);
  assert.equal(plan.activeIndex, 1);
  assert.equal(plan.activeStepText, 'Edit code');
  assert.equal(plan.allCompleted, false);
  assert.equal(plan.hasFailed, true);
  assert.equal(plan.ownTurn, true);
  assert.equal(shouldDisplayPlan(plan, false), true);
  assert.deepEqual(
    plan.items.map((i) => i.status),
    ['completed', 'in_progress', 'skipped', 'pending', 'failed'],
  );
});

test('extractSessionPlan handles Codex update_plan JSON string and todo_list', () => {
  const fromUpdatePlan = extractSessionPlan([
    {
      kind: 'tool_use',
      toolName: 'update_plan',
      toolInput: JSON.stringify({
        plan: [
          { step: 'Read repo', status: 'completed' },
          { step: 'Write patch', status: 'inProgress' },
        ],
      }),
    },
  ]);
  assert.ok(fromUpdatePlan);
  assert.equal(fromUpdatePlan.completedCount, 1);
  assert.equal(fromUpdatePlan.activeStepText, 'Write patch');
  assert.equal(fromUpdatePlan.items[1].status, 'in_progress');

  const fromTodoList = extractSessionPlan([
    {
      kind: 'tool_use',
      toolName: 'todo_list',
      toolInput: {
        items: [
          { text: 'First', completed: true },
          { text: 'Second', completed: false },
        ],
      },
    },
  ]);
  assert.ok(fromTodoList);
  assert.deepEqual(
    fromTodoList.items.map((i) => `${i.status}:${i.content}`),
    ['completed:First', 'pending:Second'],
  );
});

test('extractSessionPlan replays live incremental Claude TaskCreate/Update/List', () => {
  const messages: PlanMessageLike[] = [
    { kind: 'text', role: 'user', content: 'Ship it' },
    {
      kind: 'tool_use',
      toolId: 'tc-1',
      toolName: 'TaskCreate',
      toolInput: { subject: 'Audit code', activeForm: 'Auditing code' },
    },
    {
      kind: 'tool_result',
      toolId: 'tc-1',
      content: 'Task #1 created successfully.',
    },
    {
      kind: 'tool_use',
      toolId: 'tc-2',
      toolName: 'TaskCreate',
      toolInput: { subject: 'Delete me' },
      toolResult: { content: 'ok', toolUseResult: { task: { id: '2' } } },
    },
    {
      kind: 'tool_use',
      toolId: 'tc-3',
      toolName: 'TaskCreate',
      toolInput: { subject: 'Run checks' },
      toolResult: { content: 'ok', toolUseResult: { task: { id: '3' } } },
    },
    {
      kind: 'tool_use',
      toolId: 'tu-1',
      toolName: 'TaskUpdate',
      toolInput: { taskId: '1', status: 'in_progress' },
    },
    {
      kind: 'tool_use',
      toolId: 'tu-2',
      toolName: 'TaskUpdate',
      toolInput: { taskId: '2', status: 'deleted' },
    },
  ];

  const plan = extractSessionPlan(messages);
  assert.ok(plan);
  assert.deepEqual(
    plan.items.map((i) => `${i.id}:${i.status}:${i.content}`),
    ['1:in_progress:Audit code', '3:pending:Run checks'],
  );
  assert.equal(plan.activeStepText, 'Auditing code');

  const listed = extractSessionPlan([
    ...messages,
    {
      kind: 'tool_use',
      toolId: 'tl-1',
      toolName: 'TaskList',
      toolInput: {},
      toolResult: {
        content: 'ok',
        toolUseResult: {
          tasks: [
            { id: '1', subject: 'Audit code', status: 'completed' },
            { id: '3', subject: 'Run checks', status: 'completed' },
          ],
        },
      },
    },
  ]);
  assert.ok(listed);
  assert.equal(listed.allCompleted, true);
  assert.equal(listed.items[0].activeForm, 'Auditing code');
});

test('shouldDisplayPlan keeps completed plan on ownTurn and hides on next user turn', () => {
  const doneSameTurn = extractSessionPlan([
    { kind: 'text', role: 'user', content: 'Do task' },
    {
      kind: 'tool_use',
      toolName: 'TodoWrite',
      toolInput: { todos: [{ content: 'Done step', status: 'completed' }] },
    },
  ]);
  assert.ok(doneSameTurn);
  assert.equal(doneSameTurn.ownTurn, true);
  assert.equal(shouldDisplayPlan(doneSameTurn, false), true);

  const donePrevTurn = extractSessionPlan([
    { kind: 'text', role: 'user', content: 'Do task' },
    {
      kind: 'tool_use',
      toolName: 'TodoWrite',
      toolInput: { todos: [{ content: 'Done step', status: 'completed' }] },
    },
    { kind: 'text', role: 'user', content: 'Thanks, next question' },
  ]);
  assert.ok(donePrevTurn);
  assert.equal(donePrevTurn.ownTurn, false);
  assert.equal(shouldDisplayPlan(donePrevTurn, false), false);
  assert.equal(shouldDisplayPlan(donePrevTurn, true), true);

  const unfinishedPrevTurn = extractSessionPlan([
    { kind: 'text', role: 'user', content: 'Do task' },
    {
      kind: 'tool_use',
      toolName: 'TodoWrite',
      toolInput: {
        todos: [
          { content: 'Step 1', status: 'completed' },
          { content: 'Step 2', status: 'pending' },
        ],
      },
    },
    { kind: 'text', role: 'user', content: 'Continue' },
  ]);
  assert.ok(unfinishedPrevTurn);
  assert.equal(shouldDisplayPlan(unfinishedPrevTurn, false), true);
});
