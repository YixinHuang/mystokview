/** SSE 事件流读取：/api/chat 与 /api/analyze 的响应是 `data: {...}` 帧（空行分帧），CLI 逐帧消费后边收边打印 */
export interface SseEvent {
  event?: string;
  data: string;
}

export async function readSseStream(res: Response, onEvent: (ev: SseEvent) => void): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  let event: string | undefined;

  const dispatch = (): void => {
    if (data.length > 0) onEvent({ event, data: data.join("\n") });
    data = [];
    event = undefined;
  };
  const handleLine = (line: string): void => {
    if (line === "") {
      dispatch();
      return;
    }
    // 冒号开头是注释行（保活），忽略
    if (line.startsWith(":")) return;
    const i = line.indexOf(":");
    const field = i === -1 ? line : line.slice(0, i);
    let value = i === -1 ? "" : line.slice(i + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") data.push(value);
    else if (field === "event") event = value;
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    for (let idx = buffer.indexOf("\n"); idx !== -1; idx = buffer.indexOf("\n")) {
      handleLine(buffer.slice(0, idx).replace(/\r$/, ""));
      buffer = buffer.slice(idx + 1);
    }
  }
  // 末帧之后可能没有换行
  if (buffer) handleLine(buffer.replace(/\r$/, ""));
  dispatch();
}
