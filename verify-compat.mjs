import assert from "node:assert/strict";
import { closeSync, existsSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";

const manifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const client = readFileSync(new URL("./client.js", import.meta.url), "utf8");
const host = readFileSync(new URL("./host.js", import.meta.url), "utf8");
const hostAccounts = readFileSync(new URL("./host/accounts.js", import.meta.url), "utf8");
const hostUsage = [
    readFileSync(new URL("./host/subscriptions/usage.js", import.meta.url), "utf8"),
    readFileSync(new URL("./host/subscriptions/usage/common.js", import.meta.url), "utf8"),
    readFileSync(new URL("./host/subscriptions/usage/oauth.js", import.meta.url), "utf8"),
    readFileSync(new URL("./host/subscriptions/usage/parsers.js", import.meta.url), "utf8"),
    readFileSync(new URL("./host/subscriptions/usage/fetchers.js", import.meta.url), "utf8")
].join("\n");
const hostCredentials = readFileSync(new URL("./host/subscriptions/credentials.js", import.meta.url), "utf8");
const hostSubscriptions = readFileSync(new URL("./host/subscriptions/index.js", import.meta.url), "utf8");
const hostMistralSignIn = readFileSync(new URL("./host/subscriptions/mistral-signin.js", import.meta.url), "utf8");
const hostSource = [hostAccounts, hostUsage, hostCredentials, hostSubscriptions, hostMistralSignIn].join("\n");
const protocom = readFileSync(new URL("./host/provider-runtime/protocom-api.js", import.meta.url), "utf8");
const providerRuntime = readFileSync(new URL("./host/provider-runtime/index.js", import.meta.url), "utf8");
const readme = readFileSync(new URL("./README.md", import.meta.url), "utf8");
const patch = readFileSync(new URL("./cordis.patch.yml", import.meta.url), "utf8");
const icon = readFileSync(new URL("./icon.svg", import.meta.url), "utf8");

{
    assert.equal(manifest.name, "dsh-subscription-management");
    assert.equal(manifest.version, "1.5.7");
    assert.equal(manifest.dsh?.client?.platform, "web");
    assert.equal(manifest.dsh?.bundle?.patch, "./cordis.patch.yml");
    for (const file of [
    "client.js",
    "client/runtime.js",
    "client/options.js",
    "client/subscription-catalog.js",
    "client/vendor-match.js",
    "client/quota.js",
    "client/deepseek-balance.js",
    "client/balance-card.js",
    "client/quota-settings.js",
    "client/model-settings.js",
    "client/styles.js",
    "client/apply.js",
    "host.js",
    "host/options.js",
    "host/status.js",
    "host/accounts.js",
    "host/subscriptions/catalog.js",
    "host/subscriptions/credentials.js",
    "host/subscriptions/http.js",
    "host/subscriptions/index.js",
    "host/subscriptions/kimi-oauth.js",
    "host/subscriptions/mistral-signin.js",
    "host/subscriptions/usage.js",
    "host/subscriptions/usage/common.js",
    "host/subscriptions/usage/oauth.js",
    "host/subscriptions/usage/parsers.js",
    "host/subscriptions/usage/fetchers.js",
    "host/provider-runtime/index.js",
    "host/provider-runtime/custom-models.js",
    "host/provider-runtime/subscription-transport.js",
    "host/provider-runtime/subscription-oauth.js",
    "host/provider-runtime/mistral-gating.js",
    "host/provider-runtime/mistral-subscription.js",
    "host/provider-runtime/telemetry-view.js",
    "host/provider-runtime/protocom-api.js",
    "host/provider-runtime/PROTOCOM-LICENSE",
    "subscriptions.json",
    "cordis.patch.yml",
    "locale/*.json",
    "icon.svg",
    "README.md",
    "MAINTENANCE.md",
    "UPLOAD-TO-GITHUB.md",
    "LICENSE",
    "scripts/build-client.mjs",
    "scripts/build-tgz.ps1",
    "verify-host.cjs",
    "verify-client.mjs",
    "verify-subscriptions.mjs",
    "verify-provider-runtime.mjs",
    "verify-channel.mjs",
    "verify-compat.mjs"
]) {
        assert.equal(manifest.files.includes(file), true, file + " must stay in the packed files");
    }
    assert.equal(Object.hasOwn(manifest.engines ?? {}, "dsh"), false,
        "1.5.7 temporarily removes the DSH version declaration (engines.dsh)");
    assert.deepEqual(Object.keys(manifest.peerDependencies ?? {}), ["@deepseek-ai/cordis"],
        "only the Cordis peer stays; DSH package peers restricted to <0.3.0-0 are removed");
    assert.equal(manifest.peerDependencies["@deepseek-ai/cordis"], ">=4.0.4 <5");
    for (const name of ["dsh-attachment", "dsh-credentials", "dsh-host-webserver", "dsh-llm", "dsh-settings", "dsh-timeout"]) {
        assert.equal(manifest.devDependencies?.["@deepseek-ai/" + name], "0.3.0-rc.2",
            `@deepseek-ai/${name} must be pinned to the tested DSH 0.3.0-rc.2`);
        assert.equal(manifest.dependencies?.["@deepseek-ai/" + name], undefined,
            `@deepseek-ai/${name} must not ship as a runtime dependency`);
    }
    assert.equal(manifest.devDependencies?.react, "^19.3.1", "client React runtime baseline must be React 19.3.1");
    assert.equal(manifest.devDependencies?.["react-dom"], "^19.3.1", "client React DOM baseline must be React 19.3.1");
    assert.equal(manifest.dependencies?.["@deepseek-ai/schemastery"], "^3.20.0",
        "schemastery must align with the 0.3.0-rc.2 peer requirement");
    assert.equal(manifest.dependencies?.["eventsource-parser"], "^3.1.0", "real third-party dependency must remain");
    assert.ok(readme.includes("> 版本 \x60" + manifest.version + "\x60"), "README version must match package.json");
    assert.ok(readme.includes("已在 DSH \x600.3.0-rc.2\x60 上验证"), "README must state the verified DSH version");
    assert.ok(readme.includes("暂时移除 DSH 版本声明"), "README must explain the temporary DSH version-declaration removal");
    assert.equal(readme.includes("0.2.1-rc.2"), false, "README must not retain the old DSH floor");
    assert.match(patch, /id:\s*dsh-subscription-management/);
    assert.match(patch, /name:\s*dsh-subscription-management/);
    assert.ok(icon.includes("aria-label"));
}

{
    assert.equal(client.includes('"sidebar.footer.action"'), true, "subscription card slot missing");
    assert.equal(client.includes('"/dsh-subscription-management"'), true, "independent RPC channel missing");
    assert.equal(client.includes('"dsh-subscription-management:auth"'), true, "independent browser auth event missing");
    assert.equal(client.includes("SubscriptionSettings"), true, "unified subscription settings component missing");
    assert.equal(client.includes("SubscriptionModelSettings"), true, "subscription model settings component missing");
    assert.equal(client.includes("选择模型"), true, "model discovery picker modal missing");
    assert.equal(client.includes("更新列表"), true, "model discovery picker confirm action missing");
    assert.equal(client.includes("discoverModels"), true, "DSH native remote.llm.discoverModels usage missing");
    assert.equal(client.includes("mutate"), true, "DSH native remote.settings.mutate usage missing");
    assert.equal(client.includes(".dsh-dsm-"), true, "clean dsh-dsm CSS prefix missing");
    assert.equal(client.includes("dsh-uak-"), false, "legacy uak CSS prefix must stay removed");
    assert.equal(client.includes("__DSH_UAK_TEST__"), false, "legacy uak test hook must stay removed");
    assert.equal(client.includes("unwrapKimiRpc"), false, "legacy RPC helper name must stay removed");
    assert.equal(hostAccounts.includes('"/dsh-subscription-management"'), true, "Host must own the independent RPC channel");
    assert.equal(hostAccounts.includes('"models/list"'), false, "custom models/list RPC must stay removed");
    assert.equal(hostAccounts.includes('"models/discover"'), false, "custom models/discover RPC must stay removed");
    assert.equal(hostAccounts.includes('"models/save"'), false, "custom models/save RPC must stay removed");
    assert.equal(hostAccounts.includes('"models/reset"'), false, "custom models/reset RPC must stay removed");
    assert.equal(hostCredentials.includes("UTILITY_APPEARANCE_KIT"), false, "legacy credential prefix must stay removed");
    assert.equal(hostCredentials.includes("parseKimiCredential"), false, "legacy credential parser name must stay removed");
    assert.equal(client.includes('"/utility-appearance-kit"'), false, "must not share another plugin RPC channel");
    assert.equal(hostAccounts.includes('"/utility-appearance-kit"'), false, "Host must not claim another plugin RPC channel");
    assert.equal(client.includes("data-dsm-continue-notice"), false, "third-party notice repair must stay out of this plugin");
    assert.equal(client.includes("THEME_VARS"), false, "the rolled-back theme patch must stay removed");
    assert.equal(client.includes('"settings.section"'), true, "subscription settings entry missing");
    assert.equal(client.includes('"conversation.input.right"'), false, "unrelated slider must not load");
    assert.equal(client.includes("SubscriptionAuthSettings"), true, "subscription settings component missing");
    assert.equal(client.includes("useSessions"), true, "turn-end refresh must observe sessions");
    assert.equal(client.includes("autoStart"), true, "initialization must be explicitly controlled");
    assert.equal(client.includes("initialRequested"), true, "initial subscription request must be deduplicated");
    assert.equal(client.includes("QuotaRing"), false, "removed ring renderer must stay deleted");
    assert.equal(client.includes("providerCard"), false, "fake vendor usage must stay removed");
    assert.equal(client.includes("sevenDay"), true, "real weekly windows must remain selectable");
    assert.equal(client.includes("AUTO_REFRESH_INTERVAL_MS"), true, "the five-minute auto refresh must stay wired");
    assert.equal(client.includes("shouldAutoRefresh"), true, "the auto-refresh guard must stay testable");
    assert.equal(client.includes("setInterval("), true, "the card must own a ticker for the auto refresh");
    assert.equal(client.includes("document.hidden"), true, "a hidden page must not poll");
    assert.equal(hostUsage.includes("api.kimi.com/coding/v1/usages"), true, "direct Kimi usage endpoint missing");
    assert.equal(hostAccounts.includes("api.deepseek.com/user/balance"), true, "direct DeepSeek balance endpoint missing");
    assert.equal(hostUsage.includes("backend-api/wham/usage"), true, "Codex usage adapter missing");
    assert.equal(hostUsage.includes("api/oauth/usage"), true, "Claude usage adapter missing");
    assert.equal(hostCredentials.includes("cli-link"), true, "read-only CLI credential linking missing");
    assert.equal(hostSubscriptions.includes("requireSubscriptionVendor(input.vendor)"), true, "vendor allowlist guard missing");
    assert.equal(hostSubscriptions.includes("validationInFlight"), true, "validation single-flight missing");
    assert.equal(hostSource.includes("/kimi-subscription"), false, "must not depend on the Kimi plugin channel");
    assert.equal(hostSource.includes("dsh-whale"), false, "must not depend on the whale-widget route");
    // The channel rides the Host webServer prefix. The removed rewrite of
    // Connection's private fiber store broke against cordis 4.1.0 (HTTP 405).
    assert.equal(hostSource.includes("fiber.store"), false, "must not touch Connection's private fiber store");
    assert.equal(hostSource.includes("rpc.handle"), false, "must not borrow Connection's rpc registry");
    assert.equal(hostSource.includes("requestRejection"), false, "DSH 0.3 removed Connection.requestRejection");
    assert.equal(hostAccounts.includes('kind: "prefix"'), true, "Host must claim a webServer prefix route");
    assert.match(hostAccounts, /webServer\.register\(\{[\s\S]*?auth:\s*"required"/, "Host route must require WebServer admission");
    assert.equal(hostAccounts.includes("recordStatus"), true, "route registration must leave a diagnostic breadcrumb");

    // DSH 0.3 interface adaptation in the vendored provider boundary.
    assert.equal(/import[^\n]*assertUsableApiKey[^\n]*from "@deepseek-ai\/dsh-llm"/.test(protocom), false,
        "DSH 0.3 dsh-llm no longer exports assertUsableApiKey");
    assert.ok(protocom.includes("normalizeApiKey"), "API key validation must use dsh-credentials");
    assert.ok(protocom.includes("LlmError.fromFailure("), "non-builtin failure codes must use LlmError.fromFailure");
    assert.equal(/new LlmError\([^\n]*"(?:NO_PROVIDER|BALANCE_FAILED|USAGE_FAILED)"/.test(protocom), false,
        "non-builtin codes must not be passed to the LlmError constructor");
    assert.ok(protocom.includes("imageRequestTarget(_provider, _model, image)"),
        "adapter must implement the DSH 0.3 imageRequestTarget contract");
    assert.ok(protocom.includes("maxImageBytes: REQUEST_IMAGE_MAX_BYTES"),
        "ImageRequestTarget must provide DSH 0.3 hard maxImageBytes");
    assert.ok(protocom.includes("imageTargetBytes: REQUEST_IMAGE_TARGET_BYTES"),
        "ImageRequestTarget must provide DSH 0.3 preferred imageTargetBytes");
    assert.equal(protocom.includes("maxBytes: REQUEST_IMAGE_TARGET_BYTES"), false,
        "the removed 0.2 maxBytes field must not remain");
    assert.ok(providerRuntime.includes("registerConfigurableProviders(initial)"),
        "provider runtime must register the configurable-provider directory");
    assert.ok(providerRuntime.includes("registerModelDiscovery(SETTINGS_NS"),
        "provider runtime must register native model discovery");
}

function asarPath() {
    const candidates = [process.env.DSH_DESKTOP_ASAR];
    for (const base of [process.env.ProgramFiles, process.env.ProgramW6432, process.env["ProgramFiles(x86)"]]) {
        if (typeof base === "string" && base.length > 0) {
            candidates.push(join(base, "DSH", "resources", "app.asar"));
        }
    }
    if (typeof process.env.LOCALAPPDATA === "string" && process.env.LOCALAPPDATA.length > 0) {
        candidates.push(join(process.env.LOCALAPPDATA, "Programs", "DSH", "resources", "app.asar"));
    }
    // The desktop app may be installed on a non-system drive (F: on this
    // machine). Check the standard per-drive locations as a bounded fallback.
    for (const drive of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
        candidates.push(`${drive}:\\Program Files\\DSH\\resources\\app.asar`);
        candidates.push(`${drive}:\\Program Files (x86)\\DSH\\resources\\app.asar`);
    }
    return candidates.filter((value) => typeof value === "string" && value.length > 0)
        .find((path) => existsSync(path));
}

/** Semver precedence for the subset DSH uses, including rc.N suffixes. */
function atLeast(actual, minimum) {
    const parse = (value) => {
        const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value);
        return match === null ? undefined : {
            core: [Number(match[1]), Number(match[2]), Number(match[3])],
            pre: match[4]?.split(".") ?? []
        };
    };
    const left = parse(actual);
    const right = parse(minimum);
    if (left === undefined || right === undefined) return false;
    for (let index = 0; index < 3; index += 1) {
        if (left.core[index] !== right.core[index]) return left.core[index] > right.core[index];
    }
    if (left.pre.length === 0) return true;
    if (right.pre.length === 0) return false;
    const length = Math.max(left.pre.length, right.pre.length);
    for (let index = 0; index < length; index += 1) {
        const a = left.pre[index];
        const b = right.pre[index];
        if (a === undefined) return false;
        if (b === undefined) return true;
        if (a === b) continue;
        const an = /^\d+$/.test(a) ? Number(a) : undefined;
        const bn = /^\d+$/.test(b) ? Number(b) : undefined;
        if (an !== undefined && bn !== undefined) return an > bn;
        if (an !== undefined) return false;
        if (bn !== undefined) return true;
        return a > b;
    }
    return true;
}

/**
 * Read one entry out of an asar archive.
 *
 * The archive starts with a Chromium Pickle: [u32 size-of-size][u32 header
 * pickle size], then the header pickle itself. Depending on the Electron
 * version the JSON string is preceded by one or two more u32 fields, so the
 * reader locates the opening brace instead of assuming a fixed prefix, and
 * derives the payload area from the pickle size.
 */
function readAsarFile(asar, target) {
    const fd = openSync(asar, "r");
    try {
        const head = Buffer.alloc(16);
        readSync(fd, head, 0, 16, 0);
        const headerPickleSize = head.readUInt32LE(4);
        if (!Number.isFinite(headerPickleSize) || headerPickleSize <= 0 || headerPickleSize > 64 * 1024 * 1024) {
            return undefined;
        }
        const headerBuffer = Buffer.alloc(headerPickleSize);
        readSync(fd, headerBuffer, 0, headerPickleSize, 8);
        const headerText = headerBuffer.toString("utf8");
        const jsonStart = headerText.indexOf("{");
        if (jsonStart < 0) return undefined;
        const header = JSON.parse(headerText.slice(jsonStart).replace(/[\0\s]+$/u, ""));
        const parts = target.split("/");
        let node = header;
        for (const part of parts) {
            node = node.files?.[part];
            if (node === undefined) return undefined;
        }
        if (node.files !== undefined) return undefined;
        const body = Buffer.alloc(Number(node.size));
        readSync(fd, body, 0, body.length, 8 + headerPickleSize + Number(node.offset));
        return body.toString("utf8");
    } finally {
        closeSync(fd);
    }
}

const asar = asarPath();
if (asar === undefined) {
    console.log("compatibility: DSH asar not found in env, Program Files, LocalAppData, or any drive; skipped installed-shell assertions");
    console.log("compatibility: set DSH_DESKTOP_ASAR to the absolute app.asar path to force the check");
} else {
    const dshPackage = readAsarFile(asar, "dsh/package.json");
    const installedVersion = dshPackage === undefined ? undefined : JSON.parse(dshPackage).version;
    assert.ok(installedVersion !== undefined, "the installed DSH version is unreadable");
    assert.equal(atLeast(installedVersion, "0.3.0-rc.2"), true,
        `installed DSH ${installedVersion} is below the tested 0.3.0-rc.2 floor`);

    const llmSource = readAsarFile(asar, "dsh/node_modules/@deepseek-ai/dsh-llm/src/index.ts") ?? "";
    const credentialsApiKeySource = readAsarFile(asar, "dsh/node_modules/@deepseek-ai/dsh-credentials/src/api-key.ts") ?? "";
    const attachmentTypes = readAsarFile(asar, "dsh/node_modules/@deepseek-ai/dsh-attachment/src/types.ts") ?? "";
    const webServerSource = readAsarFile(asar, "dsh/node_modules/@deepseek-ai/dsh-host-webserver/src/index.ts") ?? "";
    assert.ok(llmSource.includes("registerConfigurableProviders("), "installed DSH lacks the configurable-provider directory contract");
    assert.ok(llmSource.includes("registerModelDiscovery("), "installed DSH lacks the model-discovery registration contract");
    assert.ok(llmSource.includes("resolveModel("), "installed dsh-llm lacks the exact-model resolveModel contract");
    assert.ok(llmSource.includes("imageRequestTarget("), "installed dsh-llm lacks the imageRequestTarget adapter contract");
    assert.ok(llmSource.includes("static fromFailure("), "installed dsh-llm lacks LlmError.fromFailure");
    assert.equal(llmSource.includes("assertUsableApiKey"), false, "installed dsh-llm still exports the removed API-key guard");
    assert.ok(credentialsApiKeySource.includes("export function normalizeApiKey("), "installed dsh-credentials lacks normalizeApiKey");
    assert.ok(attachmentTypes.includes("imageTargetBytes: number") && attachmentTypes.includes("maxImageBytes: number"), "installed ImageRequestTarget lacks the 0.3 byte-limit fields");
    assert.ok(webServerSource.includes("?? 'required'"), "installed WebServer does not default route auth to required");
    assert.ok(webServerSource.includes("auth?: WebAuthenticationRule"), "installed WebServer route lacks auth policy");

    const conversation = readAsarFile(asar, "dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js") ?? "";
    const sidebar = readAsarFile(asar, "dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar/lib/client.js") ?? "";
    const preload = readAsarFile(asar, "lib/preload-app.cjs") ?? "";
    // Bundlers may emit the same call with backticks, spaces or a different
    // quote style; compare a normalized form instead of one exact spelling.
    const normalize = (source) => source.replaceAll("`", '"');
    const compact = (source) => normalize(source).replace(/\s+/gu, "");
    const conversationCode = normalize(conversation);
    const sidebarCode = normalize(sidebar);
    assert.equal(sidebarCode.includes('"sidebar.brand.name"'), true, "installed sidebar lacks the brand-name slot");
    assert.equal(sidebarCode.includes('"sidebar.footer.action"'), true, "installed sidebar lacks the quota footer slot");
    assert.equal(sidebarCode.includes('"sidebar.settings"'), true, "installed sidebar lacks the settings section seat");
    assert.equal(compact(sidebar).includes('renderSlot("sidebar.footer.action",{wide})'), true,
        "quota footer must receive the sidebar wide/compact layout prop");
    assert.equal(conversationCode.includes('"conversation.input.right"'), true,
        "installed conversation lacks the composer right slot");
    assert.equal(preload.includes("data-windows-menu") || preload.includes("windowsMenu"), true,
        "installed desktop no longer exposes the caption menu");
    assert.equal(preload.includes("attachShadow({ mode: \"open\" })"), true,
        "caption menu shadow root is no longer open");
    console.log(`compatibility: DSH ${installedVersion}, caption shadow root and composer slots match`);
}

console.log("compatibility checks passed");