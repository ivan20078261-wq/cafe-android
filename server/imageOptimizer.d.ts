import type { IncomingMessage, ServerResponse } from "node:http";

export function handleImageRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void>;
