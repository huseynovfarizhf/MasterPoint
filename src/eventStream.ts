export type ServerEvent = { name: string; data: Record<string, unknown> };

export function eventStreamParser(onEvent: (event: ServerEvent) => void) {
  let buffer = '';

  return (text: string) => {
    buffer += text;
    for (;;) {
      const end = /\r?\n\r?\n/.exec(buffer);
      if (!end) break;
      const frame = buffer.slice(0, end.index);
      buffer = buffer.slice(end.index + end[0].length);

      let name = 'message';
      const lines: string[] = [];
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith('event:')) name = line.slice(6).trim();
        else if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''));
      }
      if (!lines.length) continue;

      let data: unknown;
      try {
        data = JSON.parse(lines.join('\n'));
      } catch {
        continue;
      }
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        onEvent({ name, data: data as Record<string, unknown> });
      }
    }
    if (buffer.length > 65_536) throw new Error('Event stream frame is too large');
  };
}
