/**
 * Chunk-Buffered SSE Stream Parser
 * Supports both `data: [DONE]` terminated streams (/api/chat, /api/agent)
 * and EOF-terminated JSON event streams (/api/agent/lot-code).
 */

export interface ParsedSseResult {
  events: Array<Record<string, any> | string>;
  rawText: string;
  headers: Headers;
  doneReceived: boolean;
}

export function parseSseFrame(
  rawFrame: string,
  events: Array<Record<string, any> | string>
): boolean {
  const trimmed = rawFrame.trim();
  if (!trimmed) return false;

  const dataLines: string[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) return false;

  const payload = dataLines.join("\n").trim();
  if (payload === "[DONE]") {
    return true;
  }

  try {
    events.push(JSON.parse(payload));
  } catch {
    events.push(payload);
  }
  return false;
}

export function parseSseText(rawText: string): {
  events: Array<Record<string, any> | string>;
  doneReceived: boolean;
} {
  const events: Array<Record<string, any> | string> = [];
  let doneReceived = false;
  const frames = rawText.split(/\r?\n\r?\n/);
  for (const frame of frames) {
    if (parseSseFrame(frame, events)) {
      doneReceived = true;
    }
  }
  return { events, doneReceived };
}

export async function parseSseStream(
  response: Response,
  options: { stopOnFirstEventTypes?: string[]; timeoutMs?: number } = {}
): Promise<ParsedSseResult> {
  const events: Array<Record<string, any> | string> = [];
  let rawText = "";
  let doneReceived = false;

  if (!response.body) {
    const text = await response.text();
    const parsed = parseSseText(text);
    return {
      events: parsed.events,
      rawText: text,
      headers: response.headers,
      doneReceived: parsed.doneReceived,
    };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = options.timeoutMs ? Date.now() + options.timeoutMs : Infinity;

  try {
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        break;
      }

      const readPromise = reader.read();
      const chunk =
        Number.isFinite(remaining)
          ? await Promise.race([
              readPromise,
              new Promise<{ value?: Uint8Array; done: boolean }>((resolve) =>
                setTimeout(() => resolve({ done: true }), remaining)
              ),
            ])
          : await readPromise;

      if (chunk.done) {
        break;
      }

      const decoded = decoder.decode(chunk.value, { stream: true });
      rawText += decoded;
      buffer += decoded;

      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() || "";

      for (const frame of parts) {
        if (parseSseFrame(frame, events)) {
          doneReceived = true;
        }
      }

      if (options.stopOnFirstEventTypes && options.stopOnFirstEventTypes.length > 0) {
        const hit = events.some(
          (ev) =>
            typeof ev === "object" &&
            ev !== null &&
            typeof ev.type === "string" &&
            options.stopOnFirstEventTypes!.includes(ev.type)
        );
        if (hit) {
          break;
        }
      }
    }

    const finalFlush = decoder.decode();
    if (finalFlush) {
      rawText += finalFlush;
      buffer += finalFlush;
    }
    if (buffer.trim()) {
      if (parseSseFrame(buffer, events)) {
        doneReceived = true;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  return {
    events,
    rawText,
    headers: response.headers,
    doneReceived,
  };
}
