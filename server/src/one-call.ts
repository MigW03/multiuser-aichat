import type { ProviderId } from "@mc/shared";
import { streamText } from "ai";
import { chatgptProviderOptions } from "./chatgpt.ts";
import { languageModel } from "./providers.ts";

/** Who pays for a call beside the chat's answers, and with which model. */
export type Payer = { userId: string; provider: ProviderId; model: string };

/** One question to a model, without tools: the whole text comes back. Throws what the provider answered when it fails. */
export async function oneCall(payer: Payer, apiKey: string, instructions: string, content: string, signal: AbortSignal): Promise<string> {
  let streamError: unknown = null;
  const result = streamText({
    model: languageModel(payer.provider, apiKey, payer.model),
    instructions,
    messages: [{ role: "user", content }],
    ...(payer.provider === "chatgpt" ? { providerOptions: chatgptProviderOptions } : {}),
    abortSignal: signal,
    onError: ({ error }) => {
      streamError = error;
    },
  });
  let text = "";
  for await (const part of result.fullStream) if (part.type === "text-delta") text += part.text;
  if (streamError) throw streamError;
  return text;
}
