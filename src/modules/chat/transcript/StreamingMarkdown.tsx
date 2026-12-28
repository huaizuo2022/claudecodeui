import { useMemo, useState } from 'react';

import { MarkdownBody } from '@/modules/chat/transcript/Markdown';
import {
  splitSettledMarkdownBlocks,
  splitStreamingMarkdown,
} from '@/modules/chat/utils/streamingMarkdown';

type StreamingMarkdownProps = {
  content: string;
  /** False once the reply is complete, which stops the splitting. */
  isStreaming: boolean;
  className?: string;
};

/**
 * Used by chat's MessageComponent for an assistant reply, streaming or not.
 *
 * Splits streaming replies into append-only block chunks rendered as direct
 * siblings inside ONE prose container so Tailwind Typography spacing matches
 * the unsplit document while earlier blocks (including images and code blocks)
 * never re-parse as new blocks finish. Once a reply has streamed, it keeps the
 * same block-keyed slot layout after `isStreaming` turns false so every block
 * retains its DOM nodes, images, and active text selection.
 */
export default function StreamingMarkdown({
  content,
  isStreaming,
  className,
}: StreamingMarkdownProps) {
  // Latches true once this instance has rendered in streaming mode so stopping
  // the stream keeps the exact block-indexed slots without remounting DOM nodes.
  const [hasStreamed, setHasStreamed] = useState(isStreaming);
  if (isStreaming && !hasStreamed) {
    setHasStreamed(true);
  }

  const { settled, pending } = useMemo(
    () => (isStreaming ? splitStreamingMarkdown(content) : { settled: content, pending: '' }),
    [content, isStreaming],
  );

  const chunks = useMemo(() => {
    if (!hasStreamed) {
      return content ? [{ text: content, live: false }] : [];
    }
    const items: Array<{ text: string; live: boolean }> = [];
    if (settled) {
      for (const block of splitSettledMarkdownBlocks(settled)) {
        items.push({ text: block, live: false });
      }
    }
    if (pending) {
      items.push({ text: pending, live: isStreaming });
    }
    return items;
  }, [content, hasStreamed, isStreaming, pending, settled]);

  return (
    <div className={className}>
      {chunks.map((chunk, index) => (
        <MarkdownBody key={index} streaming={chunk.live}>
          {chunk.text}
        </MarkdownBody>
      ))}
    </div>
  );
}
