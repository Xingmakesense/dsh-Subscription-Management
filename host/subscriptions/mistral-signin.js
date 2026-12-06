import { createHash, randomBytes, randomUUID } from "node:crypto";
import { requestJson } from "./http.js";
import { writeVendorCredential } from "./credentials.js";
import { subscriptionVendor } from "./catalog.js";

const MISTRAL_SIGN_IN_URL = "https://console.mistral.ai/api/vibe/sign-in";
const MISTRAL_DEFAULT_TIMEOUT_MS = 8 * 60 * 1000;
const MISTRAL_POLL_INTERVAL_MS = 3_000;
const MAX_FLOWS = 16;
const flows = new Map();

function nonEmpty(value) {
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function safeMistralUrl(value) {
    const raw = nonEmpty(value);
    if (raw === undefined) return undefined;
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") return undefined;
        const host = parsed.hostname.toLowerCase();
        if (host !== "mistral.ai" && !host.endsWith(".mistral.ai")) return undefined;
        return parsed.href;
    } catch {
        return undefined;
    }
}

function publicFlow(flow) {
    return {
        id: flow.id,
        vendor: "mistral",
        phase: flow.phase,
        signInUrl: flow.signInUrl,
        deviceCode: {
            verificationUri: flow.signInUrl
        },
        intervalSeconds: Math.max(1, Math.round(flow.intervalMs / 1000)),
        expiresAt: flow.expiresAt,
        ...(flow.error ? { error: flow.error } : {})
    };
}

function terminalFlow(id, phase) {
    return { id, vendor: "mistral", phase };
}

function pruneFlows(now = Date.now()) {
    for (const [id, flow] of flows) {
        if (flow.expiresAt <= now || flow.cancelled === true) flows.delete(id);
    }
    while (flows.size >= MAX_FLOWS) {
        const oldest = flows.keys().next().value;
        if (oldest === undefined) break;
        flows.delete(oldest);
    }
}

export async function startMistralLogin() {
    pruneFlows();
    const verifier = randomBytes(48).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const { response, payload } = await requestJson(MISTRAL_SIGN_IN_URL, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ code_challenge: challenge, code_challenge_method: "S256" })
    });
    if (!response.ok || payload === null || typeof payload !== "object") {
        throw new Error("Mistral Vibe 浏览器登录当前不可用");
    }
    const processId = nonEmpty(payload.process_id);
    const signInUrl = safeMistralUrl(payload.sign_in_url);
    const pollUrl = safeMistralUrl(payload.poll_url);
    if (processId === undefined || signInUrl === undefined || pollUrl === undefined) {
        throw new Error("Mistral Vibe 登录初始化响应不完整");
    }
    const parsedExpiry = Date.parse(String(payload.expires_at ?? ""));
    const expiresAt = Number.isFinite(parsedExpiry) && parsedExpiry > Date.now()
        ? parsedExpiry
        : Date.now() + MISTRAL_DEFAULT_TIMEOUT_MS;

    const flow = {
        id: randomUUID(),
        processId,
        verifier,
        signInUrl,
        pollUrl,
        intervalMs: MISTRAL_POLL_INTERVAL_MS,
        expiresAt,
        phase: "waiting_browser",
        failures: 0,
        cancelled: false,
        inFlight: undefined
    };
    flows.set(flow.id, flow);
    return publicFlow(flow);
}

async function pollMistralFlow(scope, flow) {
    if (flow.cancelled || flows.get(flow.id) !== flow) return terminalFlow(flow.id, "cancelled");
    if (Date.now() >= flow.expiresAt) {
        flows.delete(flow.id);
        return terminalFlow(flow.id, "expired");
    }
    try {
        const { response, payload } = await requestJson(flow.pollUrl, {
            headers: { accept: "application/json" }
        });
        if (flow.cancelled || flows.get(flow.id) !== flow) return terminalFlow(flow.id, "cancelled");
        if (!response.ok || payload === null || typeof payload !== "object") {
            throw new Error(`Mistral login poll HTTP ${response.status}`);
        }
        const status = nonEmpty(payload.status)?.toLowerCase();
        if (status === "completed") {
            const exchangeToken = nonEmpty(payload.exchange_token);
            if (exchangeToken === undefined) {
                flows.delete(flow.id);
                return terminalFlow(flow.id, "failed");
            }
            const exchangeUrl = `${MISTRAL_SIGN_IN_URL}/${encodeURIComponent(flow.processId)}/exchange`;
            const exchanged = await requestJson(exchangeUrl, {
                method: "POST",
                headers: { "content-type": "application/json", accept: "application/json" },
                body: JSON.stringify({ exchange_token: exchangeToken, code_verifier: flow.verifier })
            });
            if (flow.cancelled || flows.get(flow.id) !== flow) return terminalFlow(flow.id, "cancelled");
            const apiKey = nonEmpty(exchanged.payload?.api_key);
            if (!exchanged.response.ok || apiKey === undefined) {
                flows.delete(flow.id);
                return terminalFlow(flow.id, "failed");
            }
            await writeVendorCredential(scope, subscriptionVendor("mistral"), {
                kind: "api-key",
                secret: apiKey,
                source: "manual"
            });
            if (flow.cancelled || flows.get(flow.id) !== flow) {
                return terminalFlow(flow.id, "cancelled");
            }
            flows.delete(flow.id);
            return { ...publicFlow(flow), phase: "authenticated" };
        }
        if (status === "expired") {
            flows.delete(flow.id);
            return terminalFlow(flow.id, "expired");
        }
        if (status === "denied" || (status !== undefined && status !== "pending")) {
            flows.delete(flow.id);
            return terminalFlow(flow.id, "failed");
        }
        flow.failures = 0;
        flow.error = undefined;
        return publicFlow(flow);
    } catch {
        if (flow.cancelled || flows.get(flow.id) !== flow) return terminalFlow(flow.id, "cancelled");
        flow.failures += 1;
        if (flow.failures <= 3) {
            flow.error = "网络暂时不可用，正在重试";
            flow.intervalMs = Math.min(15_000, flow.intervalMs * 2);
            return publicFlow(flow);
        }
        flows.delete(flow.id);
        return terminalFlow(flow.id, "failed");
    }
}

export function pollMistralLogin(scope, id) {
    const flow = typeof id === "string" ? flows.get(id) : undefined;
    if (flow === undefined) return Promise.resolve(terminalFlow(id, "expired"));
    if (flow.inFlight !== undefined) return flow.inFlight;
    const pending = pollMistralFlow(scope, flow).finally(() => {
        if (flow.inFlight === pending) flow.inFlight = undefined;
    });
    flow.inFlight = pending;
    return pending;
}

export function cancelMistralLogin(id) {
    const flow = typeof id === "string" ? flows.get(id) : undefined;
    if (flow !== undefined) {
        flow.cancelled = true;
        flows.delete(id);
    }
    return terminalFlow(id, "cancelled");
}

export const mistralSignInTest = Object.freeze({ publicFlow, safeMistralUrl });
