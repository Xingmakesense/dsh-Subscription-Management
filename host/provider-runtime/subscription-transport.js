/**
 * Shared SSE streaming transport for direct subscription adapters
 * (Claude, Codex, Mistral).
 *
 * Tokens are read per request from the plugin's credential store and passed
 * only in the authorization header. Nothing is buffered before forwarding SSE
 * events so long reasoning turns never time out.
 */
import { EventSourceParserStream } from "eventsource-parser/stream";
import { LlmError } from "@deepseek-ai/dsh-llm";

const MAX_SSE_EVENT_BYTES = 8 * 1024 * 1024;

export const NO_RETRY_POLICY = Object.freeze({
    mode: "normal",
    maxRetries: 0,
    initialDelayMs: 500,
    maxDelayMs: 500,
    jitterRatio: 0,
    retryableCodes: []
});

/** Read an SSE response body using the shared EventSourceParserStream. */
export async function* sseData(response) {
    if (response.body === null) throw new LlmError("subscription stream carried no body", "TRANSPORT");
    const events = response.body
        .pipeThrough(new TextDecoderStream())
        .pipeThrough(new EventSourceParserStream({ maxBufferSize: MAX_SSE_EVENT_BYTES }));
    for await (const event of events) {
        if (event.data === "[DONE]") return;
        yield event.data;
    }
}

/** Map upstream HTTP failure statuses to structured LlmError codes. */
function failureFor(label, response, bodyText) {
    const detail = bodyText === undefined || bodyText.length === 0 ? "" : ` ${bodyText.slice(0, 200)}`;
    if (response.status === 401 || response.status === 403) {
        return new LlmError(
            `${label}: subscription login rejected (${response.status}); reconnect the vendor in Subscription Management.${detail}`,
            "AUTH",
            { status: response.status }
        );
    }
    if (response.status === 402 || response.status === 429) {
        return new LlmError(
            `${label}: subscription quota or rate limit reached (${response.status}).${detail}`,
            "RATE_LIMIT",
            { status: response.status }
        );
    }
    return new LlmError(
        `${label}: upstream rejected the request (${response.status}).${detail}`,
        "INVALID_REQUEST",
        { status: response.status }
    );
}

/** POST one subscription request and stream its SSE body as harness chunks. */
export async function* postSubscriptionStream(input) {
    let response;
    try {
        response = await fetch(input.url, {
            method: "POST",
            headers: input.headers,
            body: JSON.stringify(input.body),
            redirect: "error",
            ...(input.signal === undefined ? {} : { signal: input.signal })
        });
    } catch (error) {
        throw new LlmError(`${input.label}: network request failed`, "TRANSPORT", { cause: error });
    }
    if (!response.ok) {
        let detail;
        try {
            detail = (await response.text()).slice(0, 400);
        } catch {
            detail = undefined;
        }
        throw failureFor(input.label, response, detail);
    }
    yield* input.translate(sseData(response));
}
