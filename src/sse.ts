const maxFrameLength = 256 * 1024;

export async function readSse(
  body: ReadableStream<Uint8Array>,
  onFrame: (event: string, data: string) => void,
  onRetry: (milliseconds: number) => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  let event = "";
  let data: string[] = [];
  let frameLength = 0;

  function line(value: string) {
    if (value === "") {
      if (data.length) onFrame(event || "message", data.join("\n"));
      event = "";
      data = [];
      frameLength = 0;
      return;
    }
    if (value.startsWith(":")) return;
    const colon = value.indexOf(":");
    const key = colon === -1 ? value : value.slice(0, colon);
    const text = colon === -1 ? "" : value.slice(colon + 1).replace(/^ /, "");
    if (key === "event") event = text;
    if (key === "retry" && /^\d+$/.test(text)) onRetry(Number(text));
    if (key === "data") {
      frameLength += text.length + 1;
      if (frameLength > maxFrameLength) throw new Error("SSE event exceeds frame limit");
      data.push(text);
    }
  }

  function feed(text: string, end = false) {
    buffered += text;
    const newline = /\r\n|\r|\n/g;
    let cursor = 0;
    for (const match of buffered.matchAll(newline)) {
      const index = match.index!;
      if (!end && match[0] === "\r" && index === buffered.length - 1) break;
      if (index - cursor > maxFrameLength) throw new Error("SSE line exceeds frame limit");
      line(buffered.slice(cursor, index));
      cursor = index + match[0].length;
    }
    buffered = buffered.slice(cursor);
    if (buffered.length > maxFrameLength) throw new Error("SSE line exceeds frame limit");
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        feed(decoder.decode(), true);
        return;
      }
      feed(decoder.decode(value, { stream: true }));
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
