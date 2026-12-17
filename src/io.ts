import { createReadStream, statSync, openSync, readSync, closeSync } from "node:fs";
import { createInterface } from "node:readline";

/**
 * Yields complete lines from a file. A trailing line with no newline terminator
 * is assumed to belong to a session still being written and is dropped, unless
 * the file ends with a newline byte.
 */
export async function* streamLines(filePath: string): AsyncGenerator<string> {
  const stream = createReadStream(filePath, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let pending: string | null = null;
  for await (const line of rl) {
    if (pending !== null) {
      yield pending;
    }
    pending = line;
  }
  if (pending !== null && endsWithNewline(filePath)) {
    yield pending;
  }
}

function endsWithNewline(filePath: string): boolean {
  try {
    const { size } = statSync(filePath);
    if (size === 0) return true;
    const fd = openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(1);
      readSync(fd, buf, 0, 1, size - 1);
      return buf[0] === 0x0a || buf[0] === 0x0d;
    } finally {
      closeSync(fd);
    }
  } catch {
    return true;
  }
}
