import { HttpRequestError, requestJson } from "../http.js";

export class SubscriptionUsageError extends Error {
    constructor(code, message, options = {}) {
        super(message);
        this.name = "SubscriptionUsageError";
        this.code = ["AUTH", "UPSTREAM", "PARSE", "UNSUPPORTED"].includes(code) ? code : "UPSTREAM";
        if (Number.isInteger(options.status)) this.status = options.status;
        if (typeof options.vendor === "string") this.vendor = options.vendor;
    }
}

export const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const text = (value) => typeof value === "string" && value.trim() ? value.trim() : undefined;

export const number = (value) => {
    if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
    if (typeof value !== "string" || !value.trim()) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
};

export const nonNegative = (value) => {
    const parsed = number(value);
    return parsed !== undefined && parsed >= 0 ? parsed : undefined;
};

export const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
export const vendorName = (vendor) => text(vendor?.name) ?? text(vendor?.id) ?? "Subscription";
export const fail = (vendor, code, message, status) => new SubscriptionUsageError(code, message, {
    vendor: text(vendor?.id), status
});
export const parseFail = (vendor) => fail(vendor, "PARSE", `${vendorName(vendor)} 用量响应格式无效或已改变`);

export function nowMs(value) {
    if (typeof value === "function") return nowMs(value());
    if (value instanceof Date) return value.getTime();
    const parsed = number(value);
    if (parsed !== undefined) return parsed;
    if (typeof value === "string") {
        const parsedDate = Date.parse(value);
        if (Number.isFinite(parsedDate)) return parsedDate;
    }
    return Date.now();
}

export function optionsOf(value) {
    if (isObject(value) && !(value instanceof Date)) {
        const options = { ...value, now: nowMs(value.now) };
        if (text(value.region)) options.region = text(value.region).toUpperCase();
        return options;
    }
    if (typeof value === "string" && /^(CN|GLOBAL|INTL)$/i.test(value)) {
        return { now: Date.now(), region: value.toUpperCase() };
    }
    return { now: nowMs(value) };
}

export function iso(value) {
    if (value === undefined || value === null || value === "") return undefined;
    const numeric = number(value);
    let time;
    if (numeric !== undefined && !Number.isNaN(numeric)) {
        if (numeric <= 0) return undefined;
        time = numeric < 100_000_000_000 ? numeric * 1000 : numeric;
    } else if (typeof value === "string") {
        time = Date.parse(value);
    }
    return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

export function windowSeconds(value) {
    const seconds = nonNegative(value);
    if (seconds === undefined || seconds <= 0) return undefined;
    if (seconds % 604800 === 0) return { duration: seconds / 604800, unit: "week" };
    if (seconds % 86400 === 0) return { duration: seconds / 86400, unit: "day" };
    if (seconds % 3600 === 0) return { duration: seconds / 3600, unit: "hour" };
    if (seconds % 60 === 0) return { duration: seconds / 60, unit: "minute" };
    return { duration: seconds, unit: "second" };
}

export function makeRow({ name, window, used, limit, remainingPercent, resetAt, unit, currency }) {
    const cleanUsed = nonNegative(used);
    const cleanLimit = nonNegative(limit);
    let percent = nonNegative(remainingPercent);
    if (percent !== undefined) percent = clamp(percent, 0, 100);
    if (cleanLimit === 0) percent = undefined;
    if (percent === undefined && cleanUsed !== undefined && cleanLimit !== undefined && cleanLimit > 0) {
        percent = clamp((cleanLimit - cleanUsed) / cleanLimit * 100, 0, 100);
    }
    if (cleanUsed === undefined && cleanLimit === undefined && percent === undefined) return null;
    const cleanUnit = ["amount", "credits", "tokens"].includes(unit) ? unit : undefined;
    return {
        ...(text(name) ? { name: text(name) } : {}),
        ...(isObject(window) ? { window } : {}),
        used: cleanUsed,
        limit: cleanLimit,
        remainingPercent: percent,
        ...(iso(resetAt) ? { resetAt: iso(resetAt) } : {}),
        // A vendor that quotes an equivalent amount instead of a percentage
        // keeps the native unit so the card can show money/credits directly.
        ...(cleanUnit === undefined ? {} : { unit: cleanUnit }),
        ...(cleanUnit !== "amount" || !text(currency) ? {} : { currency: text(currency).toUpperCase() })
    };
}

/** A quota row quoted as an equivalent amount (currency/credits), not a percentage. */
export function amountRow(name, window, { used, limit, currency, resetAt, unit = "amount" } = {}) {
    return makeRow({ name, window, used, limit, resetAt, unit, currency });
}

export function percentRow(name, window, remainingPercent, resetAt) {
    const percent = nonNegative(remainingPercent);
    if (percent === undefined) return null;
    const bounded = clamp(percent, 0, 100);
    return makeRow({ name, window, used: 100 - bounded, limit: 100, remainingPercent: bounded, resetAt });
}

export function result(options, { summary = null, limits = [], extraUsage = null, details = [], plan, accountName } = {}) {
    const cleanDetails = (Array.isArray(details) ? details : [])
        .filter((entry) => isObject(entry) && text(entry.label) !== undefined && text(entry.text) !== undefined)
        .map((entry) => ({ label: text(entry.label), text: text(entry.text) }));
    return {
        summary,
        limits: limits.filter(Boolean),
        extraUsage,
        ...(cleanDetails.length > 0 ? { details: cleanDetails } : {}),
        ...(text(plan) ? { plan: text(plan) } : {}),
        ...(text(accountName) ? { accountName: text(accountName) } : {}),
        fetchedAt: options.now
    };
}

export function titlePlan(value) {
    const raw = text(value);
    if (!raw) return undefined;
    const cleaned = raw.replace(/^LEVEL_/, "").replace(/_/g, " ").trim();
    if (!cleaned) return undefined;
    if (cleaned === cleaned.toLowerCase() || cleaned === cleaned.toUpperCase()) {
        return cleaned.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
    }
    return cleaned;
}

export async function requestVendor(vendor, url, init, timeoutMs) {
    try {
        return await requestJson(url, init, timeoutMs);
    } catch (error) {
        if (error instanceof HttpRequestError) {
            throw fail(vendor, "UPSTREAM", error.kind === "timeout"
                ? `${vendorName(vendor)} 请求超时，请稍后重试`
                : `${vendorName(vendor)} 网络请求失败，请检查连接`);
        }
        throw error;
    }
}

export function assertResponse(vendor, { response, payload }, credential) {
    if (response.ok) return payload;
    const auth = response.status === 401 || response.status === 403;
    if (auth && credential?.source === "cli") {
        const command = text(vendor.cli?.command) ?? "官方登录";
        throw fail(vendor, "AUTH", `${vendorName(vendor)} CLI 凭据已过期或被拒绝，请重新运行 ${command} 后重试`, response.status);
    }
    throw fail(vendor, auth ? "AUTH" : "UPSTREAM", auth
        ? `${vendorName(vendor)} 认证失败，请重新登录或更新凭据`
        : `${vendorName(vendor)} 服务请求失败（HTTP ${response.status}）`, response.status);
}

export function requireKinds(vendor, credential, kinds) {
    if (!isObject(credential) || !kinds.includes(credential.kind)) {
        throw fail(vendor, "UNSUPPORTED", `${vendorName(vendor)} 不支持 ${text(credential?.kind) ?? "未知"} 凭据用于订阅用量`);
    }
    if (credential.kind === "oauth") {
        if (!isObject(credential.secret) || !text(credential.secret.access)) {
            throw fail(vendor, "AUTH", `${vendorName(vendor)} OAuth access token 缺失，请重新连接`);
        }
    } else if (!text(credential.secret)) {
        throw fail(vendor, "AUTH", `${vendorName(vendor)} 凭据为空，请重新连接`);
    }
}

export function jwtExpiry(token) {
    if (typeof token !== "string") return undefined;
    const parts = token.split(".");
    if (parts.length !== 3) return undefined;
    try {
        const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
        const expires = number(payload.exp);
        return expires === undefined ? undefined : expires * 1000;
    } catch {
        return undefined;
    }
}
