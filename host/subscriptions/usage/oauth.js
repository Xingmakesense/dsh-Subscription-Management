import { formBody } from "../http.js";
import {
    assertResponse,
    fail,
    isObject,
    jwtExpiry,
    nonNegative,
    number,
    parseFail,
    requestVendor,
    requireKinds,
    text,
    vendorName
} from "./common.js";

const REFRESH_LEEWAY_MS = 5 * 60 * 1000;
const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const CLAUDE_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const CLAUDE_SCOPES = "user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload";
const KIMI_CLIENT_ID = "17e5f671-d194-4dfb-9706-5516cb48c098";
const KIRO_REFRESH_URL = "https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken";

/**
 * Antigravity's Google consumer-OAuth client pair is NOT bundled here.
 *
 * Refresh only ever applies to a credential the user pasted manually; the user
 * supplies the client pair through the environment instead of this repository
 * carrying a third party's OAuth secret.
 */
function googleClientCredentials() {
    const clientId = text(process.env?.AGY_CLIENT_ID ?? process.env?.GOOGLE_OAUTH_CLIENT_ID);
    const clientSecret = text(process.env?.AGY_CLIENT_SECRET ?? process.env?.GOOGLE_OAUTH_CLIENT_SECRET);
    return clientId === undefined || clientSecret === undefined ? undefined : { clientId, clientSecret };
}

function cliRelogin(vendor) {
    const command = text(vendor.cli?.command) ?? "官方登录";
    return fail(vendor, "AUTH", `${vendorName(vendor)} CLI OAuth 凭据已过期，请重新运行 ${command}；不会刷新或改写 CLI 凭据文件`);
}

async function refreshOAuth(vendor, credential, context) {
    if (credential.source === "cli") throw cliRelogin(vendor);
    if (credential.source !== "manual") {
        throw fail(vendor, "AUTH", `${vendorName(vendor)} OAuth 凭据不归本模块所有，请重新连接`);
    }
    if (!["chatgpt", "claude", "kiro", "kimi", "google"].includes(vendor.id)) {
        throw fail(vendor, "AUTH", `${vendorName(vendor)} 不支持安全刷新此 OAuth 记录，请重新登录后更新凭据`);
    }
    const refresh = text(credential.secret.refresh);
    if (!refresh) throw fail(vendor, "AUTH", `${vendorName(vendor)} OAuth refresh token 缺失，请重新连接`);
    if (typeof context.writeCredential !== "function") {
        throw fail(vendor, "AUTH", `${vendorName(vendor)} OAuth 需要刷新，但未提供自有记录写入器，请重新连接`);
    }

    let url;
    let init;
    if (vendor.id === "chatgpt") {
        url = "https://auth.openai.com/oauth/token";
        init = {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
            body: formBody({ grant_type: "refresh_token", client_id: CODEX_CLIENT_ID, refresh_token: refresh })
        };
    } else if (vendor.id === "claude") {
        url = "https://platform.claude.com/v1/oauth/token";
        init = {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({
                grant_type: "refresh_token",
                refresh_token: refresh,
                client_id: CLAUDE_CLIENT_ID,
                scope: CLAUDE_SCOPES
            })
        };
    } else if (vendor.id === "kiro") {
        url = KIRO_REFRESH_URL;
        init = {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({ refreshToken: refresh })
        };
    } else if (vendor.id === "google") {
        const credentials = googleClientCredentials();
        if (credentials === undefined) {
            throw fail(vendor, "AUTH",
                "Google / Antigravity OAuth 刷新需要先设置环境变量 AGY_CLIENT_ID / AGY_CLIENT_SECRET；也可以重新运行 agy / gemini 登录后导入凭据文件");
        }
        url = "https://oauth2.googleapis.com/token";
        init = {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
            body: formBody({
                grant_type: "refresh_token",
                client_id: credentials.clientId,
                client_secret: credentials.clientSecret,
                refresh_token: refresh
            })
        };
    } else {
        url = "https://auth.kimi.com/api/oauth/token";
        init = {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
            body: formBody({ grant_type: "refresh_token", client_id: KIMI_CLIENT_ID, refresh_token: refresh })
        };
    }
    const response = await requestVendor(vendor, url, init);
    if ([400, 401, 403].includes(response.response.status)) {
        throw fail(vendor, "AUTH", `${vendorName(vendor)} OAuth 刷新被拒绝，请重新登录后更新凭据`, response.response.status);
    }
    assertResponse(vendor, response, credential);
    const payload = response.payload;
    const access = text(payload?.access_token ?? payload?.accessToken);
    if (!access || !isObject(payload)) throw parseFail(vendor);
    const expiresIn = nonNegative(payload.expires_in ?? payload.expiresIn);
    if (vendor.id !== "chatgpt" && (expiresIn === undefined || expiresIn <= 0)) throw parseFail(vendor);
    const expires = expiresIn !== undefined && expiresIn > 0
        ? context.now + expiresIn * 1000 : jwtExpiry(access);
    const secret = {
        ...credential.secret,
        access,
        refresh: text(payload.refresh_token ?? payload.refreshToken) ?? refresh,
        ...(expires !== undefined ? { expires } : { expires: undefined }),
        ...(text(payload.profileArn) ? { profileArn: text(payload.profileArn) } : {})
    };
    const next = { ...credential, kind: "oauth", source: "manual", secret };
    for (const key of ["fingerprint", "verifiedFingerprint", "verifiedAt", "lastError", "path"]) delete next[key];
    try {
        await context.writeCredential(next);
    } catch {
        throw fail(vendor, "AUTH", `${vendorName(vendor)} OAuth 刷新后保存失败，请重新连接`);
    }
    return next;
}

async function prepareOAuth(vendor, credential, context, force) {
    requireKinds(vendor, credential, ["oauth"]);
    const expires = number(credential.secret.expires);
    if (force || (expires !== undefined && expires <= context.now + REFRESH_LEEWAY_MS)) {
        return refreshOAuth(vendor, credential, context);
    }
    return credential;
}

/**
 * A usable OAuth access token for outbound provider traffic.
 *
 * This plugin only refreshes records it owns; a CLI-linked credential is
 * re-read from the official file by `resolveVendorCredential` and is never
 * rewritten here.
 */
export async function ensureFreshOAuth(vendor, credential, { now = Date.now(), writeCredential } = {}) {
    requireKinds(vendor, credential, ["oauth"]);
    const expires = number(credential.secret.expires);
    const stale = expires !== undefined && expires <= now + REFRESH_LEEWAY_MS;
    const current = stale ? await refreshOAuth(vendor, credential, { now, writeCredential }) : credential;
    const access = text(current.secret.access);
    if (access === undefined) throw fail(vendor, "AUTH", `${vendorName(vendor)} OAuth access token 缺失，请重新连接`);
    return { credential: current, access };
}

export async function oauthRequest(vendor, credential, context, operation) {
    let current = await prepareOAuth(vendor, credential, context, false);
    let response = await operation(current.secret);
    if (response.response.status === 401 && current === credential) {
        current = await prepareOAuth(vendor, credential, context, true);
        response = await operation(current.secret);
    }
    assertResponse(vendor, response, credential);
    return { ...response, credential: current };
}
