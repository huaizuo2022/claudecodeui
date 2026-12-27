import assert from 'node:assert/strict';

import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { test, vi } from 'vitest';

import '@/modules/i18n';
import {
  classifyToolPhase,
  deriveTurnPhase,
  estimateThinkingTokens,
  extractThoughtTitle,
} from '@/modules/chat/utils/reasoningPresentation';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/modules/chat/transcript/Reasoning';
import { SmartJumpButton } from '@/modules/chat/transcript/SmartJumpButton';
import ActivityIndicator from '@/modules/chat/composer/ActivityIndicator';
import type { ChatMessage, TurnPhaseSnapshot } from '@/shared/types';

test('extractThoughtTitle extracts clean first-line heading from markdown reasoning', () => {
  assert.equal(extractThoughtTitle(''), null);
  assert.equal(extractThoughtTitle('   \n  \n'), null);
  assert.equal(
    extractThoughtTitle('\n### **Inspecting `Reasoning.tsx`**\nSecond line details'),
    'Inspecting Reasoning.tsx',
  );
  assert.equal(
    extractThoughtTitle('- Checking [scroll behavior](https://example.com) on iOS'),
    'Checking scroll behavior on iOS',
  );
  const longLine = 'A'.repeat(140);
  const extracted = extractThoughtTitle(longLine);
  assert.ok(extracted && extracted.length <= 96 && extracted.endsWith('…'));
});

test('estimateThinkingTokens estimates CJK and Latin reasoning volume', () => {
  assert.equal(estimateThinkingTokens(''), 0);
  assert.ok(estimateThinkingTokens('分析手机端推理过程的滚动锚点问题') >= 10);
  assert.ok(estimateThinkingTokens('Checking sticky header offset calculation') >= 8);
});

test('classifyToolPhase and deriveTurnPhase identify Kettu turn phases accurately', () => {
  assert.equal(classifyToolPhase('Read'), 'read');
  assert.equal(classifyToolPhase('Grep'), 'search');
  assert.equal(classifyToolPhase('Edit'), 'edit');
  assert.equal(classifyToolPhase('Bash'), 'execute');
  assert.equal(classifyToolPhase('WebFetch'), 'fetch');

  const user: ChatMessage = { type: 'user', content: 'fix it', timestamp: '2026-01-01T00:00:00Z' };
  const thinking: ChatMessage = {
    type: 'assistant',
    content: '**排查滚动跳屏**\n检查收起锚点逻辑',
    timestamp: '2026-01-01T00:00:01Z',
    isThinking: true,
    isStreaming: true,
  };
  const runningRead: ChatMessage = {
    type: 'tool',
    content: '',
    timestamp: '2026-01-01T00:00:02Z',
    isToolUse: true,
    toolName: 'Read',
    toolStatus: 'running',
  };

  const thinkingSnap = deriveTurnPhase([user, thinking], {
    isProcessing: true,
    hasPendingApproval: false,
  });
  assert.equal(thinkingSnap.phase, 'thinking');
  assert.equal(thinkingSnap.activeThoughtTitle, '排查滚动跳屏');
  assert.ok(thinkingSnap.thinkingTokens > 0);

  const readSnap = deriveTurnPhase([user, thinking, runningRead], {
    isProcessing: true,
    hasPendingApproval: false,
  });
  assert.equal(readSnap.phase, 'read');
  assert.equal(readSnap.count, 1);

  const approvalSnap = deriveTurnPhase([user, runningRead], {
    isProcessing: true,
    hasPendingApproval: true,
  });
  assert.equal(approvalSnap.phase, 'approval');

  const idleSnap = deriveTurnPhase([user], {
    isProcessing: false,
    hasPendingApproval: false,
    isBackground: true,
  });
  assert.equal(idleSnap.phase, 'waiting_background');
});

test('Reasoning shows live heading, avoids nested overflow scroll, lazy-mounts, and respects manual toggle', () => {
  vi.useFakeTimers();
  try {
    const { container, rerender } = render(
      <Reasoning isStreaming content={'**分析移动端键盘高度**\n正文细节'}>
        <ReasoningTrigger />
        <ReasoningContent>
          <p>正文细节</p>
        </ReasoningContent>
      </Reasoning>,
    );

    assert.match(container.textContent ?? '', /分析移动端键盘高度/);
    // Must not use nested scroll box (`overflow-y-auto`) that traps mobile touch scrolling.
    assert.equal(container.querySelector('.overflow-y-auto'), null);

    // User manually closes then re-opens; streaming completion must NOT auto-close it.
    const trigger = screen.getByRole('button');
    fireEvent.click(trigger);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    fireEvent.click(trigger);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');

    rerender(
      <Reasoning isStreaming={false} content={'**分析移动端键盘高度**\n正文细节'}>
        <ReasoningTrigger />
        <ReasoningContent>
          <p>正文细节</p>
        </ReasoningContent>
      </Reasoning>,
    );

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  } finally {
    vi.useRealTimers();
  }
});

test('Reasoning lazy-mounts collapsed history body until opened', () => {
  const { container } = render(
    <Reasoning isStreaming={false} defaultOpen={false} content={'历史思考标题\n很长的历史正文'}>
      <ReasoningTrigger />
      <ReasoningContent>
        <p data-testid="lazy-body">很长的历史正文</p>
      </ReasoningContent>
    </Reasoning>,
  );

  assert.equal(screen.queryByTestId('lazy-body'), null);
  fireEvent.click(screen.getByRole('button'));
  assert.ok(screen.getByTestId('lazy-body'));
  assert.match(container.textContent ?? '', /历史思考标题/);
});

test('SmartJumpButton transitions marks across running, waiting, ended, and failed', () => {
  const onJump = vi.fn();
  const runningPhase: TurnPhaseSnapshot = {
    phase: 'thinking',
    count: 1,
    thinkingTokens: 120,
    activeThoughtTitle: '分析',
  };
  const idlePhase: TurnPhaseSnapshot = {
    phase: 'idle',
    count: 0,
    thinkingTokens: 0,
    activeThoughtTitle: null,
  };

  const { container, rerender } = render(
    <SmartJumpButton
      visible
      isProcessing
      hasFailedTail={false}
      turnPhase={runningPhase}
      hasActivityIndicator={false}
      onJump={onJump}
    />,
  );

  assert.equal(container.querySelector('[data-jump]')?.getAttribute('data-mark'), 'running');
  assert.ok(container.querySelector('[data-turn-dots="think"]'));

  // Turn finishes while user is still scrolled up -> mark becomes 'ended'.
  rerender(
    <SmartJumpButton
      visible
      isProcessing={false}
      hasFailedTail={false}
      turnPhase={idlePhase}
      hasActivityIndicator={false}
      onJump={onJump}
    />,
  );
  assert.equal(container.querySelector('[data-jump]')?.getAttribute('data-mark'), 'ended');

  // Waiting for approval takes priority.
  rerender(
    <SmartJumpButton
      visible
      isProcessing
      hasFailedTail={false}
      turnPhase={{ phase: 'approval', count: 1, thinkingTokens: 0, activeThoughtTitle: null }}
      hasActivityIndicator={false}
      onJump={onJump}
    />,
  );
  assert.equal(container.querySelector('[data-jump]')?.getAttribute('data-mark'), 'waiting');

  // Fails while user is scrolled up -> mark becomes 'failed'.
  rerender(
    <SmartJumpButton
      visible
      isProcessing={false}
      hasFailedTail
      turnPhase={idlePhase}
      hasActivityIndicator={false}
      onJump={onJump}
    />,
  );
  assert.equal(container.querySelector('[data-jump]')?.getAttribute('data-mark'), 'failed');

  fireEvent.click(screen.getByRole('button'));
  assert.equal(onJump.mock.calls.length, 1);
});

test('ActivityIndicator renders TurnDots and thinkingTokens when turnPhase is supplied', () => {
  const { container } = render(
    <ActivityIndicator
      activity={{ statusText: null, canInterrupt: true, startedAt: Date.now() }}
      turnPhase={{
        phase: 'thinking',
        count: 1,
        thinkingTokens: 420,
        activeThoughtTitle: '梳理渲染链路',
      }}
      onAbort={() => {}}
    />,
  );

  assert.ok(container.querySelector('[data-turn-dots="think"]'));
  assert.match(container.textContent ?? '', /正在思考…/);
  assert.match(container.textContent ?? '', /梳理渲染链路/);
  assert.match(container.textContent ?? '', /~420 tok/);
});
