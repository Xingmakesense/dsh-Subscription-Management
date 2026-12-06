import {
    SubscriptionUsageError,
    assertResponse,
    fail,
    isObject,
    nowMs,
    parseFail,
    requestVendor,
    requireKinds,
    result,
    text,
    titlePlan,
    vendorName
} from "./common.js";
import { oauthRequest } from "./oauth.js";
import {
    claudeProfilePlan,
    geminiPlan,
    parseAntigravityUsage,
    parseClaudeUsage,
    parseCodexUsage,
    parseDevinUsage,
    parseGeminiUsage,
    parseGlmUsage,
    parseKiloUsage,
    parseKimiUsage,
    parseKiroUsage,
    parseMiniMaxUsage,
    parseMistralUsage,
    parseQwenUsage,
    parseTraeUsage
} from "./parsers.js";
import { recordMistralBudget } from "../../provider-runtime/mistral-gating.js";

// Google Antigravity (agy) consumer endpoints, Daily primary + sandbox disaster
// recovery. Reverse-engineered from the agy CLI; see README.
const ANTIGRAVITY_ENDPOINTS = Object.freeze([
    "https://daily-cloudcode-pa.googleapis.com",
    "https://daily-cloudcode-pa.sandbox.googleapis.com"
]);
const ANTIGRAVITY_UA_FALLBACK_VERSION = "1.5.10";

function antigravityUserAgent() {
    const configured = text(process.env?.ANTIGRAVITY_AGY_VERSION);
    const version = configured !== undefined && /^\d+\.\d+\.\d+$/u.test(configured)
        ? configured
        : ANTIGRAVITY_UA_FALLBACK_VERSION;
    const platform = process.platform === "win32" ? "windows" : process.platform;
    const arch = process.arch === "x64" ? "amd64" : process.arch;
    return `antigravity/cli/${version} (aidev_client; os_type=${platform}; arch=${arch}; auth_method=consumer)`;
}

async function fetchKimi(vendor, credential, context) {
    requireKinds(vendor, credential, ["api-key", "oauth"]);
    const usageUrl = "https://api.kimi.com/coding/v1/usages";
    const call = (token) => requestVendor(vendor, usageUrl, {
        headers: { authorization: `Bearer ${token}`, accept: "application/json" }
    });
    const response = credential.kind === "oauth"
        ? await oauthRequest(vendor, credential, context, (secret) => call(secret.access))
        : await call(credential.secret);
    const payload = assertResponse(vendor, response, credential);
    return parseKimiUsage(payload, context);
}

async function fetchCodex(vendor, credential, context) {
    requireKinds(vendor, credential, ["oauth"]);
    const { response, payload } = await oauthRequest(vendor, credential, context, (secret) =>
        requestVendor(vendor, "https://chatgpt.com/backend-api/wham/usage", {
            headers: {
                authorization: `Bearer ${secret.access}`, accept: "application/json",
                ...(text(secret.accountId) ? { "ChatGPT-Account-Id": text(secret.accountId) } : {})
            }
        }));
    return parseCodexUsage(payload, { ...context, headers: response.headers });
}

async function fetchClaude(vendor, credential, context) {
    requireKinds(vendor, credential, ["oauth"]);
    if (Array.isArray(credential.secret.scopes) && !credential.secret.scopes.includes("user:profile")) {
        throw fail(vendor, "AUTH", "Claude 用量接口需要 user:profile；claude setup-token 不能替代，请运行 claude login");
    }
    let profilePlan;
    const { payload } = await oauthRequest(vendor, credential, context, async (secret) => {
        const headers = {
            authorization: `Bearer ${secret.access}`, accept: "application/json",
            "content-type": "application/json", "anthropic-beta": "oauth-2025-04-20",
            "user-agent": "claude-cli/2.1.280 (external, cli)"
        };
        const usage = await requestVendor(vendor, "https://api.anthropic.com/api/oauth/usage?cedar_ember=1", { headers });
        if (usage.response.ok) {
            try {
                const profile = await requestVendor(vendor, "https://api.anthropic.com/api/oauth/profile", { headers });
                if (profile.response.ok) profilePlan = claudeProfilePlan(profile.payload);
            } catch {
                // Usage already proves authentication; plan enrichment is optional.
            }
        }
        return usage;
    });
    const parsed = parseClaudeUsage(payload, context);
    const plan = profilePlan ?? titlePlan(credential.secret.subscriptionType);
    return plan ? { ...parsed, plan } : parsed;
}

async function fetchGlm(vendor, credential, context) {
    requireKinds(vendor, credential, ["api-key"]);
    const selected = text(credential.region)?.toUpperCase();
    const bases = selected === "CN" ? ["https://open.bigmodel.cn"]
        : selected === "INTL" || selected === "GLOBAL" ? ["https://api.z.ai"]
            : ["https://api.z.ai", "https://open.bigmodel.cn"];
    let lastError;
    for (const base of bases) {
        try {
            const headers = { authorization: `Bearer ${credential.secret}`, accept: "application/json" };
            const response = await requestVendor(vendor, `${base}/api/monitor/usage/quota/limit`, { headers });
            const payload = assertResponse(vendor, response, credential);
            const parsed = parseGlmUsage(payload, context);
            if (base === "https://api.z.ai") {
                try {
                    const subscription = await requestVendor(vendor, `${base}/api/biz/subscription/list`, { headers });
                    if (subscription.response.ok) {
                        const plan = Array.isArray(subscription.payload?.data)
                            ? text(subscription.payload.data[0]?.productName) : undefined;
                        if (plan) return { ...parsed, plan };
                    }
                } catch {
                    // Quota remains valid when optional subscription metadata is unavailable.
                }
            }
            return parsed;
        } catch (error) {
            if (lastError?.code !== "AUTH" || error.code === "AUTH") lastError = error;
        }
    }
    throw lastError ?? parseFail(vendor);
}

const QWEN_REGIONS = {
    INTL: {
        base: "https://modelstudio.console.alibabacloud.com",
        regionId: "ap-southeast-1", commodityCode: "sfm_codingplan_public_intl",
        referer: "https://modelstudio.console.alibabacloud.com/ap-southeast-1/?tab=coding-plan#/efm/coding_plan"
    },
    CN: {
        base: "https://bailian.console.aliyun.com",
        regionId: "cn-beijing", commodityCode: "sfm_codingplan_public_cn",
        referer: "https://bailian.console.aliyun.com/cn-beijing/?tab=model#/efm/coding_plan"
    }
};

function qwenUrl(region) {
    const url = new URL("/data/api.json", region.base);
    url.searchParams.set("action", "zeldaEasy.broadscope-bailian.codingPlan.queryCodingPlanInstanceInfoV2");
    url.searchParams.set("product", "broadscope-bailian");
    url.searchParams.set("api", "queryCodingPlanInstanceInfoV2");
    url.searchParams.set("currentRegionId", region.regionId);
    return url.href;
}

async function fetchQwen(vendor, credential, context) {
    requireKinds(vendor, credential, ["api-key"]);
    const selected = text(credential.region)?.toUpperCase();
    const regions = selected === "CN" || selected === "INTL" ? [selected] : ["INTL", "CN"];
    let lastError;
    for (const id of regions) {
        const region = QWEN_REGIONS[id];
        try {
            const response = await requestVendor(vendor, qwenUrl(region), {
                method: "POST",
                headers: {
                    authorization: `Bearer ${credential.secret}`, "x-api-key": credential.secret,
                    "X-DashScope-API-Key": credential.secret,
                    "content-type": "application/json", accept: "application/json",
                    origin: region.base, referer: region.referer
                },
                body: JSON.stringify({ queryCodingPlanInstanceInfoRequest: { commodityCode: region.commodityCode } })
            });
            const payload = assertResponse(vendor, response, credential);
            return parseQwenUsage(payload, { ...context, region: id });
        } catch (error) {
            if (lastError?.code !== "AUTH" || error.code === "AUTH") lastError = error;
        }
    }
    throw lastError ?? parseFail(vendor);
}

async function fetchDevin(vendor, credential, context) {
    requireKinds(vendor, credential, ["session"]);
    if (!credential.secret.startsWith("devin-session-token$")) {
        throw fail(vendor, "UNSUPPORTED",
            "Devin 个人浏览器 Bearer 与 CLI 会话不通用；此适配器仅支持 devin-session-token$ 的 GetUserStatus 路径");
    }
    const response = await requestVendor(vendor,
        "https://server.codeium.com/exa.seat_management_pb.SeatManagementService/GetUserStatus", {
            method: "POST",
            headers: { "content-type": "application/json", "Connect-Protocol-Version": "1", accept: "application/json" },
            body: JSON.stringify({
                metadata: {
                    apiKey: credential.secret, ideName: "devin", ideVersion: "1.108.2",
                    extensionName: "devin", extensionVersion: "1.108.2", locale: "en"
                }
            })
        });
    return parseDevinUsage(assertResponse(vendor, response, credential), context);
}

async function fetchKilo(vendor, credential, context) {
    requireKinds(vendor, credential, ["api-key", "session"]);
    const procedures = ["user.getCreditBlocks", "kiloPass.getState"];
    const url = new URL(`/api/trpc/${procedures.join(",")}`, "https://app.kilo.ai");
    url.searchParams.set("batch", "1");
    url.searchParams.set("input", JSON.stringify({ "0": { json: null }, "1": { json: null } }));
    const headers = { authorization: `Bearer ${credential.secret}`, accept: "application/json" };
    const response = await requestVendor(vendor, url, { headers });
    if (response.response.status === 404) {
        const profile = await requestVendor(vendor, "https://api.kilo.ai/api/profile", { headers });
        const payload = assertResponse(vendor, profile, credential);
        if (!isObject(payload)) throw parseFail(vendor);
        return result(context);
    }
    return parseKiloUsage(assertResponse(vendor, response, credential), context);
}

function kiroRegion(profileArn) {
    const region = String(profileArn).split(":")[3];
    if (!/^[a-z0-9-]+$/i.test(region ?? "")) {
        throw fail({ id: "kiro", name: "Kiro" }, "AUTH", "Kiro profileArn 缺少有效区域，请重新导入 OAuth 凭据");
    }
    return region;
}

async function fetchKiro(vendor, credential, context) {
    if (credential?.kind === "api-key") {
        throw fail(vendor, "UNSUPPORTED", "Kiro 订阅 API Key 用量端点尚未接入；请使用带 profileArn 的 OAuth 凭据");
    }
    requireKinds(vendor, credential, ["oauth"]);
    const initialArn = text(credential.secret.profileArn);
    const { payload } = await oauthRequest(vendor, credential, context, (secret) => {
        const arn = text(secret.profileArn) ?? initialArn;
        if (!arn) throw fail(vendor, "AUTH", "Kiro OAuth 凭据缺少 profileArn，请重新导入");
        const url = new URL(`https://q.${kiroRegion(arn)}.amazonaws.com/getUsageLimits`);
        url.searchParams.set("origin", "AI_EDITOR");
        url.searchParams.set("profileArn", arn);
        url.searchParams.set("resourceType", "AGENTIC_REQUEST");
        return requestVendor(vendor, url, {
            headers: {
                authorization: `Bearer ${secret.access}`, accept: "application/json",
                ...(secret.authMethod === "external_idp" ? { TokenType: "EXTERNAL_IDP" } : {})
            }
        });
    });
    return parseKiroUsage(payload, context);
}

async function fetchCerebras(vendor, credential, context) {
    requireKinds(vendor, credential, ["api-key"]);
    const response = await requestVendor(vendor, "https://api.cerebras.ai/v1/models", {
        headers: { authorization: `Bearer ${credential.secret}`, accept: "application/json" }
    });
    const payload = assertResponse(vendor, response, credential);
    if (!isObject(payload) || !Array.isArray(payload.data)) throw parseFail(vendor);
    return result(context);
}

async function fetchMiniMax(vendor, credential, context) {
    requireKinds(vendor, credential, ["api-key"]);
    const selected = text(credential.region)?.toUpperCase();
    const regions = selected === "CN" || selected === "GLOBAL" ? [selected] : ["GLOBAL", "CN"];
    let lastError;
    for (const region of regions) {
        const base = region === "CN" ? "https://api.minimaxi.com" : "https://www.minimax.io";
        try {
            const response = await requestVendor(vendor, `${base}/v1/token_plan/remains`, {
                headers: {
                    authorization: `Bearer ${credential.secret}`, accept: "application/json",
                    "content-type": "application/json"
                }
            });
            const payload = assertResponse(vendor, response, credential);
            return parseMiniMaxUsage(payload, { ...context, region });
        } catch (error) {
            if (lastError?.code !== "AUTH" || error.code === "AUTH") lastError = error;
        }
    }
    throw lastError ?? parseFail(vendor);
}

async function fetchTrae(vendor, credential, context) {
    requireKinds(vendor, credential, ["cookie"]);
    const cookie = credential.secret.replace(/^Cookie:\s*/i, "");
    if (!cookie) throw fail(vendor, "AUTH", "Trae Cookie 为空，请重新粘贴");
    const headers = {
        cookie, origin: "https://www.trae.cn", referer: "https://www.trae.cn/",
        "content-type": "application/json", accept: "application/json"
    };
    const exchanged = await requestVendor(vendor, "https://api.trae.cn/cloudide/api/v3/common/GetUserToken", {
        method: "POST", headers, body: "{}"
    });
    const tokenPayload = assertResponse(vendor, exchanged, credential);
    if (tokenPayload?.code === 1001) throw fail(vendor, "AUTH", "Trae 会话已过期，请重新登录 trae.cn");
    const token = text(tokenPayload?.Result?.Token);
    if (!token) throw parseFail(vendor);
    const response = await requestVendor(vendor, "https://api.trae.cn/trae/api/v2/pay/user_current_entitlement_list", {
        method: "POST",
        headers: { ...headers, authorization: `Cloud-IDE-JWT ${token}` },
        body: JSON.stringify({ require_usage: true, full_data: true })
    });
    return parseTraeUsage(assertResponse(vendor, response, credential), context);
}

async function antigravityCall(vendor, operation, headers) {
    let lastError;
    for (const base of ANTIGRAVITY_ENDPOINTS) {
        try {
            return await requestVendor(vendor, `${base}/${operation}`, { method: "POST", headers, body: "{}" });
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError ?? parseFail(vendor);
}

async function fetchMistral(vendor, credential, context) {
    requireKinds(vendor, credential, ["api-key"]);
    const headers = { authorization: `Bearer ${credential.secret}`, accept: "application/json" };
    const budget = await requestVendor(vendor, "https://api.mistral.ai/v1/billing/budget", { headers });
    if (budget.response.status === 403) {
        throw fail(vendor, "AUTH",
            "Mistral 接受了 API Key，但账号没有 see_org_inference_usage 权限，无法读取月度账单额度；请联系组织管理员授权");
    }
    const payload = assertResponse(vendor, budget, credential);
    // Share the fresh budget reading with MistralSubscriptionAdapter so chat calls avoid a duplicate probe.
    recordMistralBudget(credential.secret, payload, budget.response.status, context.now);
    let plan;
    try {
        const subscription = await requestVendor(vendor, "https://api.mistral.ai/v1/billing/subscription", { headers });
        if (subscription.response.ok) plan = text(subscription.payload?.plan_name);
    } catch {
        // The plan label is optional; the budget is the reading.
    }
    return parseMistralUsage(payload, { ...context, plan });
}

async function fetchAntigravity(vendor, credential, context) {
    requireKinds(vendor, credential, ["oauth"]);
    let usedFallback = false;
    const { payload } = await oauthRequest(vendor, credential, context, async (secret) => {
        const headers = {
            authorization: `Bearer ${secret.access}`,
            "content-type": "application/json",
            "user-agent": antigravityUserAgent()
        };
        const summary = await antigravityCall(vendor, "v1internal:retrieveUserQuotaSummary", headers);
        if (summary.response.ok) return summary;
        if (![403, 404].includes(summary.response.status)) return summary;
        const models = await antigravityCall(vendor, "v1internal:fetchAvailableModels", headers);
        if (models.response.ok) {
            usedFallback = true;
            return models;
        }
        return summary;
    });
    return parseAntigravityUsage(payload, { ...context, plan: usedFallback ? undefined : context.plan });
}

async function fetchGemini(vendor, credential, context) {
    requireKinds(vendor, credential, ["oauth"]);
    let metadata = {};
    let metadataTried = false;
    const { payload } = await oauthRequest(vendor, credential, context, async (secret) => {
        const headers = {
            authorization: `Bearer ${secret.access}`, accept: "application/json",
            "content-type": "application/json"
        };
        if (!metadataTried) {
            metadataTried = true;
            try {
                const status = await requestVendor(vendor, "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist", {
                    method: "POST", headers,
                    body: JSON.stringify({ metadata: { ideType: "GEMINI_CLI", pluginType: "GEMINI" } })
                });
                if (status.response.ok) metadata = geminiPlan(status.payload);
            } catch (error) {
                if (error instanceof SubscriptionUsageError && error.code === "UNSUPPORTED") throw error;
            }
        }
        const project = metadata.projectId ?? text(secret.projectId);
        return requestVendor(vendor, "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota", {
            method: "POST", headers, body: JSON.stringify(project ? { project } : {})
        });
    });
    return parseGeminiUsage(payload, { ...context, plan: metadata.plan });
}

async function fetchGoogle(vendor, credential, context) {
    requireKinds(vendor, credential, ["oauth"]);
    const primary = credential.secret?.channel === "gemini" ? fetchGemini : fetchAntigravity;
    const secondary = primary === fetchGemini ? fetchAntigravity : fetchGemini;
    try {
        return await primary(vendor, credential, context);
    } catch (error) {
        if (error instanceof SubscriptionUsageError && error.code === "AUTH") throw error;
        return await secondary(vendor, credential, context);
    }
}

async function fetchClinePass(vendor) {
    throw fail(vendor, "UNSUPPORTED", "ClinePass 没有已确认的订阅额度或只读验证端点");
}

const FETCHERS = {
    kimi: fetchKimi,
    chatgpt: fetchCodex,
    claude: fetchClaude,
    glm: fetchGlm,
    qwen: fetchQwen,
    devin: fetchDevin,
    kilo: fetchKilo,
    kiro: fetchKiro,
    cerebras: fetchCerebras,
    minimax: fetchMiniMax,
    trae: fetchTrae,
    google: fetchGoogle,
    mistral: fetchMistral,
    clinepass: fetchClinePass
};

export async function fetchSubscriptionUsage(vendor, credential, { writeCredential, now } = {}) {
    if (!isObject(vendor) || typeof FETCHERS[vendor.id] !== "function") {
        throw new SubscriptionUsageError("UNSUPPORTED", "不支持此订阅厂商或用量适配器", { vendor: text(vendor?.id) });
    }
    const context = { writeCredential, now: nowMs(now) };
    try {
        return await FETCHERS[vendor.id](vendor, credential, context);
    } catch (error) {
        if (error instanceof SubscriptionUsageError) throw error;
        throw fail(vendor, "PARSE", `${vendorName(vendor)} 用量响应解析失败`);
    }
}
