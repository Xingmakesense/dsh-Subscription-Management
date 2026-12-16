/**
 * Mistral Vibe billing entitlement gating & bounded cache.
 *
 * Mistral routes billing according to `metadata.call_source` in the JSON body:
 * - Accounts with `vibe_budget.initial_budget > 0` receive `metadata.call_source = "vibe_code"`
 *   so usage draws from the Vibe subscription pool without changing any prompt prefix or
 *   system/input blocks (preserving prompt KV cache hits).
 * - Pure Studio / API-only accounts (`vibe_budget` missing or `initial_budget <= 0`)
 *   never receive `metadata.call_source`, so their API billing pool is left untouched.
 */
import { createHash } from "node:crypto";

export const ENTITLEMENT = Object.freeze({
    VIBE: "vibe",
    API_ONLY: "api-only",
    UNKNOWN: "unknown"
});

export const MISTRAL_CALL_SOURCE = "vibe_code";
const DEFAULT_MISTRAL_BASE_URL = "https://api.mistral.ai";
const MISTRAL_ENTITLEMENT_TTL_MS = 10 * 60 * 1000;
const MISTRAL_NEGATIVE_TTL_MS = 60 * 1000;
const MAX_CACHE_ENTRIES = 16;
const BUDGET_PROBE_TIMEOUT_MS = 8_000;

const entitlementCache = new Map();
const entitlementInFlight = new Map();

function normalizeRoot(baseURL) {
    const raw = typeof baseURL === "string" && baseURL.trim().length > 0
        ? baseURL.trim()
        : DEFAULT_MISTRAL_BASE_URL;
    return raw.replace(/\/+$/u, "").replace(/\/v1$/u, "");
}

function apiKeyDigest(apiKey) {
    return createHash("sha256").update(String(apiKey)).digest("hex");
}

function cacheKey(apiKey, baseURL) {
    return `${normalizeRoot(baseURL)}\0${apiKeyDigest(apiKey)}`;
}

function nonNegativeNumber(value) {
    if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
    if (typeof value !== "string" || value.trim().length === 0) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function budgetLimit(bucket) {
    if (bucket === null || typeof bucket !== "object") return null;
    return nonNegativeNumber(bucket.initial_budget);
}

function budgetUsed(bucket) {
    if (bucket === null || typeof bucket !== "object") return null;
    const limit = nonNegativeNumber(bucket.initial_budget);
    const pct = nonNegativeNumber(bucket.usage_percentage);
    if (limit === null || pct === null) return null;
    return (limit * Math.min(100, pct)) / 100;
}

/**
 * Derive Vibe entitlement from a `GET /v1/billing/budget` response.
 *
 * Only HTTP 2xx payloads with at least one parsed budget pool classify into
 * `VIBE` or `API_ONLY`; any non-2xx status (401/403/429/5xx) or empty/unparseable
 * response degrades to `UNKNOWN` so transient failures never poison the pool gate.
 *
 * @param {unknown} payload
 * @param {number} status
 * @returns {{ state: string, vibeLimit: number | null, vibeUsed: number | null, apiLimit: number | null, currency: string | undefined }}
 */
export function entitlementOf(payload, status = 200) {
    if (!Number.isInteger(status) || status < 200 || status >= 300
        || payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        return { state: ENTITLEMENT.UNKNOWN, vibeLimit: null, vibeUsed: null, apiLimit: null, currency: undefined };
    }
    const vibeLimit = budgetLimit(payload.vibe_budget);
    const apiLimit = budgetLimit(payload.api_budget);
    if (vibeLimit === null && apiLimit === null) {
        return { state: ENTITLEMENT.UNKNOWN, vibeLimit: null, vibeUsed: null, apiLimit: null, currency: undefined };
    }
    const currencyRaw = payload.vibe_budget?.currency ?? payload.api_budget?.currency;
    const currency = typeof currencyRaw === "string" && currencyRaw.trim().length > 0
        ? currencyRaw.trim().toUpperCase()
        : undefined;
    if (vibeLimit !== null && vibeLimit > 0) {
        return {
            state: ENTITLEMENT.VIBE,
            vibeLimit,
            vibeUsed: budgetUsed(payload.vibe_budget),
            apiLimit,
            currency
        };
    }
    return {
        state: ENTITLEMENT.API_ONLY,
        vibeLimit,
        vibeUsed: null,
        apiLimit,
        currency
    };
}

/**
 * Whether `metadata.call_source` should be injected for a resolved entitlement state.
 *
 * Defaults to fail-closed `"passthrough"` when state is `unknown` so pure Studio /
 * API keys are never misrouted into the Vibe pool on probe failure or HTTP 403.
 *
 * @param {string} state
 * @param {"passthrough"|"inject"} onUnknown
 */
export function shouldInjectCallSource(state, onUnknown = "passthrough") {
    if (state === ENTITLEMENT.VIBE) return true;
    if (state === ENTITLEMENT.API_ONLY) return false;
    return onUnknown === "inject";
}

/** Remaining Vibe allowance in currency units, or `null` when unknown. */
export function vibeRemaining(entitlement) {
    if (entitlement?.vibeLimit === null || entitlement?.vibeUsed === null) return null;
    if (!Number.isFinite(entitlement?.vibeLimit) || !Number.isFinite(entitlement?.vibeUsed)) return null;
    return Math.max(0, entitlement.vibeLimit - entitlement.vibeUsed);
}

function setCachedEntitlement(key, value, now, ttlMs, keyDigest) {
    for (const [entryKey, entry] of entitlementCache) {
        if (now - entry.at >= entry.ttlMs) entitlementCache.delete(entryKey);
    }
    if (entitlementCache.has(key)) entitlementCache.delete(key);
    entitlementCache.set(key, { value, at: now, ttlMs, keyDigest });
    while (entitlementCache.size > MAX_CACHE_ENTRIES) {
        const oldest = entitlementCache.keys().next().value;
        if (oldest === undefined) break;
        entitlementCache.delete(oldest);
    }
}

/**
 * Record an already-fetched `/v1/billing/budget` reading so provider requests
 * reuse it without making a second network round trip.
 */
export function recordMistralBudget(apiKey, payload, status = 200, now = Date.now(), baseURL = DEFAULT_MISTRAL_BASE_URL) {
    const entitlement = entitlementOf(payload, status);
    if (typeof apiKey === "string" && apiKey.length > 0 && entitlement.state !== ENTITLEMENT.UNKNOWN) {
        setCachedEntitlement(cacheKey(apiKey, baseURL), entitlement, now, MISTRAL_ENTITLEMENT_TTL_MS, apiKeyDigest(apiKey));
    }
    return entitlement;
}

function hasValidUnexpiredEntry(entry, now) {
    return entry !== undefined
        && entry.value?.state !== ENTITLEMENT.UNKNOWN
        && now - entry.at < entry.ttlMs;
}

/**
 * Resolve Mistral Vibe entitlement for one API key with bounded LRU caching,
 * short 60s negative caching on transient/network failures, and single-flight deduplication.
 */
export async function resolveMistralEntitlement(
    apiKey,
    { baseURL = DEFAULT_MISTRAL_BASE_URL, force = false, timeoutMs = BUDGET_PROBE_TIMEOUT_MS, now = Date.now() } = {}
) {
    if (typeof apiKey !== "string" || apiKey.length === 0) {
        return entitlementOf(null, 0);
    }
    const root = normalizeRoot(baseURL);
    const digest = apiKeyDigest(apiKey);
    const key = `${root}\0${digest}`;
    const existingCache = entitlementCache.get(key);
    if (!force && existingCache !== undefined) {
        if (now - existingCache.at < existingCache.ttlMs) {
            // Refresh LRU position on read hit.
            entitlementCache.delete(key);
            entitlementCache.set(key, existingCache);
            return existingCache.value;
        }
        entitlementCache.delete(key);
    }
    const existing = entitlementInFlight.get(key);
    if (existing !== undefined) return existing;

    const pending = (async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        timer.unref?.();
        try {
            const response = await fetch(`${root}/v1/billing/budget`, {
                method: "GET",
                headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
                redirect: "error",
                signal: controller.signal
            });
            let payload = null;
            try {
                payload = await response.json();
            } catch {
                payload = null;
            }
            const parsed = entitlementOf(payload, response.status);
            if ((response.ok && parsed.state !== ENTITLEMENT.UNKNOWN) || response.status === 403) {
                setCachedEntitlement(key, parsed, now, MISTRAL_ENTITLEMENT_TTL_MS, digest);
            } else if (!hasValidUnexpiredEntry(entitlementCache.get(key), now)) {
                setCachedEntitlement(key, parsed, now, MISTRAL_NEGATIVE_TTL_MS, digest);
            }
            return parsed;
        } catch {
            const unknown = entitlementOf(null, 0);
            if (!hasValidUnexpiredEntry(entitlementCache.get(key), now)) {
                setCachedEntitlement(key, unknown, now, MISTRAL_NEGATIVE_TTL_MS, digest);
            }
            return unknown;
        } finally {
            clearTimeout(timer);
        }
    })().finally(() => {
        if (entitlementInFlight.get(key) === pending) entitlementInFlight.delete(key);
    });

    entitlementInFlight.set(key, pending);
    return pending;
}

export function clearMistralEntitlementCache(apiKey) {
    if (typeof apiKey === "string" && apiKey.length > 0) {
        const digest = apiKeyDigest(apiKey);
        for (const [key, entry] of entitlementCache.entries()) {
            if (entry.keyDigest === digest) entitlementCache.delete(key);
        }
        return;
    }
    entitlementCache.clear();
}
