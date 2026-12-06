/**
 * Native direct Mistral Vibe provider (`mistral-subscription`).
 *
 * Connects DSH directly to `https://api.mistral.ai` without any local proxy or
 * background daemon:
 * - Vibe-entitled keys receive `metadata: { call_source: "vibe_code" }` in the
 *   JSON request body so usage draws from the Vibe subscription pool.
 * - Pure Studio / API keys never receive `metadata.call_source`.
 * - System/instructions, tools, and messages are never modified, and stable
 *   `x-affinity` headers are sent per session to preserve prompt KV-cache hits.
 */
import { LlmError } from "@deepseek-ai/dsh-llm";
import {
    ProtocomAdapter,
    acceptsImages,
    displayNameWithContext,
    endpointOrigin,
    matchRegistry,
    resolveBaseURL,
    serializeChatRequest,
    serializeResponsesRequest,
    translateChatCompletions,
    translateResponses
} from "./protocom-api.js";
import { NO_RETRY_POLICY, postSubscriptionStream } from "./subscription-transport.js";
import {
    MISTRAL_CALL_SOURCE,
    resolveMistralEntitlement,
    shouldInjectCallSource
} from "./mistral-gating.js";

const MISTRAL_PROVIDER = "mistral-subscription";
const MISTRAL_LISTING_TTL_MS = 10 * 60 * 1000;
const MISTRAL_MAX_MODEL_BYTES = 4 * 1024 * 1024;
const MISTRAL_DEFAULT_CONTEXT = 262_144;

const LARGE_EFFORTS = Object.freeze({ efforts: ["low", "medium", "high"], defaultEffort: "high" });
const GLM_EFFORTS = Object.freeze({ efforts: ["low", "high", "max"], defaultEffort: "high" });
const MEDIUM_EFFORTS = Object.freeze({ efforts: ["off", "high"], defaultEffort: "high" });
const FULL_EFFORTS = Object.freeze({ efforts: ["off", "low", "high", "max"], defaultEffort: "high" });

/**
 * Curated fallback & reasoning metadata for Mistral models.
 * Live `/v1/models` determines membership, context windows, and vision support
 * when reachable; this registry enriches reasoning effort ladders and serves
 * as a clean fallback when offline.
 */
const MISTRAL_REGISTRY = Object.freeze([
    { id: "mistral-large-4", displayName: "Mistral Large 4", contextWindow: 1_048_576, vision: true, groups: ["mistral"], rank: 1, reasoning: LARGE_EFFORTS },
    { id: "mistral-large-latest", displayName: "Mistral Large (latest)", contextWindow: 1_048_576, vision: true, groups: ["mistral"], rank: 2, reasoning: LARGE_EFFORTS },
    { id: "deepseek-v4-1-flash-1017", displayName: "DeepSeek V4.1 Flash 1017", contextWindow: 1_048_576, vision: true, groups: ["mistral"], rank: 3, reasoning: FULL_EFFORTS },
    { id: "zai-glm-5-3", displayName: "GLM-5.3", contextWindow: 1_048_576, vision: false, groups: ["mistral"], rank: 4, reasoning: GLM_EFFORTS },
    { id: "zai-glm-5-3-flash", displayName: "GLM-5.3-Flash", contextWindow: 1_048_576, vision: true, groups: ["mistral"], rank: 5, reasoning: GLM_EFFORTS },
    { id: "mistral-medium-latest", displayName: "Mistral Medium (latest)", contextWindow: 262_144, vision: true, groups: ["mistral"], rank: 6, reasoning: MEDIUM_EFFORTS },
    { id: "mistral-medium-2604", displayName: "Mistral Medium 3.5", contextWindow: 262_144, vision: true, groups: ["mistral"], rank: 7, reasoning: MEDIUM_EFFORTS },
    { id: "magistral-medium-latest", displayName: "Magistral Medium (latest)", contextWindow: 262_144, vision: true, groups: ["mistral"], rank: 8, reasoning: MEDIUM_EFFORTS },
    { id: "mistral-small-latest", displayName: "Mistral Small (latest)", contextWindow: 262_144, vision: true, groups: ["mistral"], rank: 9, reasoning: MEDIUM_EFFORTS },
    { id: "mistral-small-2603", displayName: "Mistral Small 4", contextWindow: 262_144, vision: true, groups: ["mistral"], rank: 10, reasoning: MEDIUM_EFFORTS },
    { id: "magistral-small-latest", displayName: "Magistral Small (latest)", contextWindow: 262_144, vision: true, groups: ["mistral"], rank: 11 },
    { id: "codestral-latest", displayName: "Codestral (latest)", contextWindow: 262_144, vision: false, groups: ["mistral"], rank: 12, reasoning: false },
    { id: "codestral-2508", displayName: "Codestral 25.08", contextWindow: 262_144, vision: false, groups: ["mistral"], rank: 13, reasoning: false },
    { id: "mistral-vibe-cli-latest", displayName: "Mistral Vibe CLI (latest)", contextWindow: 262_144, vision: true, groups: ["mistral"], rank: 14 },
    { id: "mistral-vibe-cli-with-tools", displayName: "Mistral Vibe CLI (with tools)", contextWindow: 262_144, vision: true, groups: ["mistral"], rank: 15 },
    { id: "mistral-vibe-cli-fast", displayName: "Mistral Vibe CLI Fast", contextWindow: 262_144, vision: true, groups: ["mistral"], rank: 16 },
    { id: "mistral-large-2512", displayName: "Mistral Large 3", contextWindow: 262_144, vision: true, groups: ["mistral"], rank: 17, reasoning: false },
    { id: "ministral-14b-latest", displayName: "Ministral 3 14B (latest)", contextWindow: 262_144, vision: true, groups: ["mistral"], rank: 18, reasoning: false },
    { id: "ministral-8b-latest", displayName: "Ministral 3 8B (latest)", contextWindow: 262_144, vision: true, groups: ["mistral"], rank: 19, reasoning: false },
    { id: "ministral-3b-latest", displayName: "Ministral 3 3B (latest)", contextWindow: 131_072, vision: true, groups: ["mistral"], rank: 20, reasoning: false }
]);

export const MISTRAL_SUBSCRIPTION = Object.freeze({
    ns: "mistral-subscription",
    label: "Mistral Vibe",
    sectionKey: "mistralSubscription",
    baseURL: "https://api.mistral.ai",
    origin: "https://api.mistral.ai",
    protocol: "responses",
    credentialRef: /^[A-Z][A-Z0-9_]*$/u,
    keys: ["mistral"],
    defaults: {
        mistral: {
            displayName: "Mistral Vibe",
            protocol: "responses",
            contextLengths: [1_048_576]
        }
    },
    providerOf: () => MISTRAL_PROVIDER,
    groupOf: (provider) => provider === MISTRAL_PROVIDER ? "mistral" : undefined,
    keyRef: () => "MISTRAL_SUBSCRIPTION_API_KEY",
    recommended: [
        "mistral-large-4",
        "mistral-large-latest",
        "deepseek-v4-1-flash-1017",
        "zai-glm-5-3",
        "mistral-medium-latest",
        "magistral-medium-latest"
    ],
    registry: MISTRAL_REGISTRY,
    refused: []
});

/** Parse Mistral's `/v1/models` response into clean chat-capable entries. */
function parseMistralModels(body) {
    const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : undefined;
    if (rows === undefined) {
        throw new LlmError("mistral-subscription: /v1/models response has no data array", "DISCOVERY_FAILED");
    }
    const seen = new Set();
    const out = [];
    for (const raw of rows) {
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
        const id = typeof raw.id === "string" && raw.id.trim().length > 0 ? raw.id.trim() : undefined;
        if (id === undefined || seen.has(id)) continue;
        if (raw.deprecation !== undefined && raw.deprecation !== null && raw.deprecation !== "") continue;
        const caps = raw.capabilities;
        if (caps !== null && typeof caps === "object" && caps.completion_chat === false) continue;
        seen.add(id);

        const registryHit = matchRegistry(id, MISTRAL_REGISTRY);
        const rawContext = Number(raw.max_context_length ?? raw.context_window ?? raw.contextWindow);
        const contextWindow = Number.isSafeInteger(rawContext) && rawContext > 0
            ? rawContext
            : (registryHit?.contextWindow ?? MISTRAL_DEFAULT_CONTEXT);
        const displayName = typeof raw.name === "string" && raw.name.trim().length > 0
            ? raw.name.trim()
            : (typeof raw.display_name === "string" && raw.display_name.trim().length > 0
                ? raw.display_name.trim()
                : (registryHit?.displayName ?? id));
        const vision = typeof caps?.vision === "boolean"
            ? caps.vision
            : (registryHit?.vision ?? false);
        const reasoning = caps?.reasoning === false
            ? false
            : (registryHit?.reasoning === false ? false : undefined);
        out.push({
            id,
            displayName,
            contextWindow,
            contextWindowDisclosed: true,
            vision,
            ...(reasoning === false ? { reasoning: false } : {})
        });
    }
    return out;
}

async function fetchMistralModels(baseURL, apiKey, signal) {
    const root = String(baseURL).replace(/\/+$/u, "").replace(/\/v1$/u, "");
    const url = `${root}/v1/models`;
    let response;
    try {
        response = await fetch(url, {
            method: "GET",
            headers: {
                accept: "application/json",
                ...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` })
            },
            redirect: "error",
            ...(signal === undefined ? {} : { signal })
        });
    } catch (error) {
        if (signal?.aborted) throw new LlmError("mistral-subscription: model discovery aborted", "ABORTED", { cause: error });
        throw new LlmError(`mistral-subscription: could not reach ${url}`, "DISCOVERY_FAILED", { cause: error });
    }
    if (!response.ok) {
        throw new LlmError(`mistral-subscription: ${url} answered ${response.status}`, "DISCOVERY_FAILED");
    }
    const text = await response.text();
    if (text.length > MISTRAL_MAX_MODEL_BYTES) {
        throw new LlmError(`mistral-subscription: ${url} response exceeded limit`, "DISCOVERY_FAILED");
    }
    let body;
    try {
        body = JSON.parse(text);
    } catch (error) {
        throw new LlmError(`mistral-subscription: ${url} did not answer with JSON`, "DISCOVERY_FAILED", { cause: error });
    }
    return parseMistralModels(body);
}

/** Model discovery aligned with Protocom's `discoverModels` security & return contract. */
export async function discoverMistralModels(request, signal, hooks) {
    const configured = hooks.baseURL();
    try {
        resolveBaseURL(configured);
    } catch (error) {
        throw new LlmError(`mistral-subscription: the configured baseURL is not usable (${error instanceof Error ? error.message : String(error)})`, "DISCOVERY_FAILED", { cause: error });
    }
    const configuredOrigin = endpointOrigin(configured);
    if (configuredOrigin === undefined) {
        throw new LlmError("mistral-subscription: the configured baseURL is not a usable http(s) origin", "DISCOVERY_FAILED");
    }
    const askedRaw = request?.baseURL !== undefined && request.baseURL.length > 0 ? request.baseURL : undefined;
    const asked = askedRaw === undefined ? undefined : askedRaw.replace(/\/+$/u, "").replace(/\/v1$/u, "");
    if (asked !== undefined) {
        try {
            resolveBaseURL(asked);
        } catch (error) {
            throw new LlmError(`mistral-subscription: the probe endpoint is not usable (${error instanceof Error ? error.message : String(error)})`, "DISCOVERY_FAILED", { cause: error });
        }
    }
    const baseURL = asked ?? configured;
    const explicit = request?.apiKey !== undefined && request.apiKey.length > 0 ? request.apiKey : undefined;
    if (explicit === undefined && request?.provider !== undefined && asked !== undefined && endpointOrigin(baseURL) !== configuredOrigin) {
        throw new LlmError("mistral-subscription: this endpoint differs from the configured baseURL, so the stored credential is not sent; supply an apiKey for this probe", "DISCOVERY_FAILED");
    }
    const apiKey = explicit ?? (request?.provider === undefined ? undefined : await hooks.resolveApiKey(request.provider));
    const rows = await fetchMistralModels(baseURL, apiKey, signal);
    return rows.map((model) => ({
        id: model.id,
        ...(model.displayName === undefined ? {} : { name: model.displayName }),
        ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
        ...(model.vision === true ? { inputModalities: ["text", "image"] } : {})
    }));
}

function hasImageBlock(messages) {
    return Array.isArray(messages) && messages.some((message) =>
        Array.isArray(message?.content) && message.content.some((block) => block?.type === "image"));
}

/**
 * Direct Mistral Vibe adapter:
 * - Zero local gateway; talks directly to `https://api.mistral.ai`
 * - Injects `metadata.call_source = "vibe_code"` ONLY when Vibe entitlement is eligible
 * - Sends `x-affinity` per session without mutating prompt blocks or system prefix
 */
export class MistralSubscriptionAdapter extends ProtocomAdapter {
    #cachedListing = undefined;
    #listingInFlight = undefined;
    #visionByModel = new Map();

    providerRetryPolicy() {
        return NO_RETRY_POLICY;
    }

    async resolveRequestImages(options, model) {
        if (hasImageBlock(options?.messages) && !this.inputModalitiesFor(model).includes("image")) {
            throw new LlmError(`${this.family().label} model "${model}" does not accept image input.`, "UNSUPPORTED_CONTENT");
        }
        return super.resolveRequestImages(options, model);
    }

    invalidateListings() {
        this.#cachedListing = undefined;
        this.#listingInFlight = undefined;
        this.#visionByModel.clear();
        super.invalidateListings();
    }

    async upstreamModels(group, signal) {
        const hit = this.#cachedListing;
        if (hit !== undefined && Date.now() - hit.at < MISTRAL_LISTING_TTL_MS) {
            return hit.rows;
        }
        if (this.#listingInFlight !== undefined) {
            return this.#listingInFlight;
        }
        const { baseURL } = this.config.options();
        const pending = this.config.resolveApiKey(group)
            .then((apiKey) => fetchMistralModels(baseURL, apiKey, signal))
            .then((rows) => {
                this.#visionByModel.clear();
                for (const row of rows) {
                    if (typeof row.vision === "boolean") this.#visionByModel.set(row.id, row.vision);
                }
                this.#cachedListing = { at: Date.now(), rows };
                return rows;
            })
            .finally(() => {
                if (this.#listingInFlight === pending) this.#listingInFlight = undefined;
            });
        this.#listingInFlight = pending;
        return pending;
    }

    inputModalitiesFor(upstreamId) {
        const declared = this.config.options().visionModels;
        if (declared?.has(upstreamId)) {
            return declared.get(upstreamId) ? ["text", "image"] : ["text"];
        }
        if (this.#visionByModel.has(upstreamId)) {
            return this.#visionByModel.get(upstreamId) ? ["text", "image"] : ["text"];
        }
        return acceptsImages(upstreamId, declared, this.family().registry) ? ["text", "image"] : ["text"];
    }

    contextLengthsFor(group, model) {
        const explicit = this.config.options().modelContexts.get(model.upstreamId);
        if (Array.isArray(explicit) && explicit.length > 0) {
            return [...new Set(explicit)].sort((a, b) => a - b);
        }
        return undefined;
    }

    modelEntries(provider, group, model) {
        const inputModalities = this.inputModalitiesFor(model.upstreamId);
        const lengths = this.contextLengthsFor(group, model);
        if (lengths === undefined) {
            return [{
                provider,
                id: model.upstreamId,
                name: displayNameWithContext(model.displayName, model.contextWindow),
                inputModalities
            }];
        }
        return super.modelEntries(provider, group, model);
    }

    async protocolCall(connection, options, group, model) {
        const { images, messages } = await this.resolveRequestImages(options, model);
        const projected = messages === options.messages ? options : { ...options, messages: [...messages] };
        const section = this.config.rawSection?.() ?? {};
        const injectEnabled = section.injectCallSource !== false;
        const onUnknown = section.onUnknownEntitlement === "passthrough" ? "passthrough" : "inject";

        let injectCallSource = false;
        if (injectEnabled) {
            const entitlement = await resolveMistralEntitlement(connection.apiKey, {
                baseURL: connection.baseURL
            });
            injectCallSource = shouldInjectCallSource(entitlement.state, onUnknown);
        }

        const protocol = group.protocol === "chat-completions" ? "chat-completions" : "responses";
        const body = protocol === "chat-completions"
            ? {
                ...serializeChatRequest(
                    projected.reasoningEffort === "off" ? { ...projected, reasoningEffort: undefined } : projected,
                    model,
                    images,
                    group.replayReasoning,
                    group.assistantTextReplay,
                    "effort-only"
                ),
                stream_options: { include_usage: true }
            }
            : serializeResponsesRequest(projected, model, images);

        if (injectCallSource) {
            const metadata = body.metadata !== null && typeof body.metadata === "object" && !Array.isArray(body.metadata)
                ? { ...body.metadata, call_source: MISTRAL_CALL_SOURCE }
                : { call_source: MISTRAL_CALL_SOURCE };
            body.metadata = metadata;
        }

        const session = options.sessionId === undefined ? undefined : String(options.sessionId);
        const headers = {
            ...(connection.headers ?? {}),
            authorization: `Bearer ${connection.apiKey}`,
            "content-type": "application/json",
            accept: "text/event-stream",
            // Keep KV cache hits warm across turns by pinning replica affinity to the session.
            ...(session === undefined ? {} : { "x-affinity": session })
        };
        const root = String(connection.baseURL).replace(/\/+$/u, "").replace(/\/v1$/u, "");
        const endpoint = protocol === "chat-completions" ? "/v1/chat/completions" : "/v1/responses";
        const translate = protocol === "chat-completions" ? translateChatCompletions : translateResponses;

        return postSubscriptionStream({
            label: this.family().label,
            url: `${root}${endpoint}`,
            headers,
            body,
            signal: options.signal,
            translate
        });
    }
}
