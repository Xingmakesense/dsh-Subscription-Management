import {
    amountRow,
    clamp,
    fail,
    isObject,
    iso,
    makeRow,
    nonNegative,
    number,
    optionsOf,
    parseFail,
    percentRow,
    result,
    text,
    titlePlan,
    windowSeconds
} from "./common.js";

export function kimiWindow(value) {
    if (!isObject(value)) return undefined;
    const duration = nonNegative(value.duration);
    const rawUnit = text(value.timeUnit ?? value.time_unit ?? value.unit)?.toUpperCase();
    if (duration === undefined || duration <= 0 || !rawUnit) return undefined;
    const units = {
        TIME_UNIT_MINUTE: "minute", MINUTE: "minute", MINUTES: "minute",
        TIME_UNIT_HOUR: "hour", HOUR: "hour", HOURS: "hour",
        TIME_UNIT_DAY: "day", DAY: "day", DAYS: "day",
        TIME_UNIT_WEEK: "week", WEEK: "week", WEEKS: "week",
        TIME_UNIT_MONTH: "month", MONTH: "month", MONTHS: "month"
    };
    const unit = units[rawUnit];
    if (!unit) return undefined;
    if (unit === "minute" && duration >= 60 && duration % 60 === 0) {
        return { duration: duration / 60, unit: "hour" };
    }
    return { duration, unit };
}

function kimiRow(detail, name, window) {
    if (!isObject(detail)) return null;
    let used = nonNegative(detail.used);
    const limit = nonNegative(detail.limit);
    const remaining = nonNegative(detail.remaining);
    if (used === undefined && limit !== undefined && remaining !== undefined && remaining <= limit) {
        used = limit - remaining;
    }
    return makeRow({
        name, window, used, limit,
        resetAt: detail.resetTime ?? detail.reset_at ?? detail.resetAt ?? detail.reset_time
    });
}

function microToCents(value) {
    const parsed = number(value);
    return parsed === undefined ? undefined : Math.round(parsed / 1_000_000);
}

function kimiMoney(value) {
    if (!isObject(value)) return {};
    return { cents: nonNegative(value.priceInCents), currency: text(value.currency) };
}

function parseKimiBooster(value) {
    if (!isObject(value) || !isObject(value.balance) || value.balance.type !== "BOOSTER") return null;
    const total = nonNegative(value.balance.amount);
    if (total === undefined || total <= 0) return null;
    const monthlyLimit = kimiMoney(value.monthlyChargeLimit);
    const monthlyUsed = kimiMoney(value.monthlyUsed);
    return {
        balanceCents: microToCents(value.balance.amountLeft),
        totalCents: microToCents(total),
        monthlyChargeLimitEnabled: value.monthlyChargeLimitEnabled === true,
        monthlyChargeLimitCents: monthlyLimit.cents,
        monthlyUsedCents: monthlyUsed.cents,
        currency: monthlyLimit.currency ?? monthlyUsed.currency
    };
}

function kimiRatioRow(pool, name, window) {
    if (!isObject(pool)) return null;
    const usedRatio = nonNegative(pool.used_ratio);
    if (usedRatio === undefined) return null;
    return percentRow(name, window, (1 - clamp(usedRatio, 0, 1)) * 100, pool.reset_time ?? pool.resetTime);
}

function sameKimiWindow(a, b) {
    return a?.window?.unit === b?.window?.unit && a?.window?.duration === b?.window?.duration;
}

function preferredKimiRow(counts, ratio) {
    if (!counts) return ratio;
    if (!ratio) return counts;
    if (!sameKimiWindow(counts, ratio) || !counts.resetAt || !ratio.resetAt) return ratio;
    const closeReset = Math.abs(Date.parse(counts.resetAt) - Date.parse(ratio.resetAt)) <= 2000;
    return closeReset && number(counts.remainingPercent) !== undefined
        && counts.remainingPercent < ratio.remainingPercent ? counts : ratio;
}

function kimiPlan(payload) {
    const level = text(payload.user?.membership?.level);
    if (!level || level === "LEVEL_UNSPECIFIED") return undefined;
    if (payload.version === undefined || payload.version === "GOODS_VERSION_V1") {
        const goods = {
            LEVEL_FREE: "Adagio", LEVEL_TRIAL: "Andante", LEVEL_BASIC: "Moderato",
            LEVEL_INTERMEDIATE: "Allegretto", LEVEL_ADVANCED: "Allegro"
        };
        if (goods[level]) return goods[level];
    }
    return titlePlan(level);
}

export function parseKimiUsage(payload, input) {
    const options = optionsOf(input);
    if (!isObject(payload)) throw parseFail({ id: "kimi", name: "Kimi" });
    const limits = [];
    if (payload.limits !== undefined && !Array.isArray(payload.limits)) throw parseFail({ id: "kimi" });
    for (const item of payload.limits ?? []) {
        if (!isObject(item)) continue;
        const row = kimiRow(isObject(item.detail) ? item.detail : item, item.name, kimiWindow(item.window));
        if (row) limits.push(row);
    }
    let summary = kimiRow(payload.usage);
    const pools = isObject(payload.usages) ? payload.usages : {};
    summary = preferredKimiRow(summary,
        kimiRatioRow(pools.limit_7d, "Weekly", { duration: 1, unit: "week" }));
    if (summary?.window?.unit === "week") summary = { ...summary, name: "Weekly" };

    const sessionRatio = kimiRatioRow(pools.limit_5h, "Session", { duration: 5, unit: "hour" });
    if (sessionRatio) {
        let index = limits.findIndex((row) => sameKimiWindow(row, sessionRatio));
        if (index < 0 && limits.length === 1 && limits[0].window === undefined) {
            limits[0] = { ...limits[0], window: { duration: 5, unit: "hour" } };
            index = 0;
        }
        if (index < 0) limits.push(sessionRatio);
        else limits[index] = preferredKimiRow(limits[index], sessionRatio);
    }
    const monthly = kimiRatioRow(pools.limit_month_total, "Total usage", { duration: 1, unit: "month" });
    if (monthly) limits.push(monthly);
    return result(options, {
        summary,
        limits,
        extraUsage: parseKimiBooster(payload.boosterWallet),
        plan: kimiPlan(payload)
    });
}

function headerValue(headers, name) {
    if (!headers) return undefined;
    if (typeof headers.get === "function") return number(headers.get(name));
    const key = Object.keys(headers).find((item) => item.toLowerCase() === name.toLowerCase());
    return key === undefined ? undefined : number(headers[key]);
}

function codexWindowRow(window, name, fallbackSeconds, headerPercent, now) {
    if (!isObject(window)) return null;
    const usedPercent = nonNegative(window.used_percent) ?? headerPercent;
    if (usedPercent === undefined) return null;
    const resetAt = window.reset_at ?? (nonNegative(window.reset_after_seconds) !== undefined
        ? now / 1000 + nonNegative(window.reset_after_seconds) : undefined);
    return percentRow(name, windowSeconds(window.limit_window_seconds) ?? windowSeconds(fallbackSeconds),
        100 - clamp(usedPercent, 0, 100), resetAt);
}

function codexRateRows(rateLimit, names, headerPercents, now) {
    if (!isObject(rateLimit)) return [];
    const slots = [
        { window: rateLimit.primary_window, seconds: 18000 },
        { window: rateLimit.secondary_window, seconds: 604800 }
    ];
    return slots.map((slot, index) => {
        const seconds = number(slot.window?.limit_window_seconds);
        const name = seconds === 18000 ? names[0] : seconds === 604800 ? names[1] : names[index];
        return codexWindowRow(slot.window, name, slot.seconds, headerPercents[index], now);
    }).filter(Boolean);
}

export function parseCodexUsage(payload, input) {
    const options = optionsOf(input);
    const vendor = { id: "chatgpt", name: "ChatGPT" };
    if (!isObject(payload)) throw parseFail(vendor);
    const limits = codexRateRows(payload.rate_limit, ["Session", "Weekly"], [
        headerValue(options.headers, "x-codex-primary-used-percent"),
        headerValue(options.headers, "x-codex-secondary-used-percent")
    ], options.now);
    for (const entry of Array.isArray(payload.additional_rate_limits) ? payload.additional_rate_limits : []) {
        if (!isObject(entry)) continue;
        const name = text(entry.limit_name) ?? "Model";
        limits.push(...codexRateRows(entry.rate_limit, [name, `${name} Weekly`], [undefined, undefined], options.now));
    }
    const review = codexWindowRow(payload.code_review_rate_limit?.primary_window,
        "Code reviews", 604800, undefined, options.now);
    if (review) limits.push(review);

    let extraUsage = null;
    const balance = nonNegative(payload.credits?.balance);
    if (balance !== undefined && payload.credits?.unlimited !== true) {
        // Codex's observed credit conversion is USD 0.04 per credit.
        extraUsage = { balanceCredits: balance, balanceCents: balance * 4, currency: "USD" };
    } else if (payload.credits?.has_credits === false) {
        extraUsage = { balanceCredits: 0, balanceCents: 0, currency: "USD" };
    }
    return result(options, { limits, extraUsage, plan: titlePlan(payload.plan_type) });
}

function claudeWindow(value, name, window) {
    if (!isObject(value)) return null;
    const used = nonNegative(value.utilization);
    return used === undefined ? null : percentRow(name, window, 100 - clamp(used, 0, 100), value.resets_at);
}

export function claudeProfilePlan(payload) {
    const organization = payload?.organization;
    if (!isObject(organization)) return undefined;
    const type = text(organization.organization_type)?.replace(/^claude_/, "");
    const base = titlePlan(type);
    const multiplier = text(organization.rate_limit_tier)?.match(/(\d+)x/i)?.[1];
    return base && multiplier ? `${base} ${multiplier}x` : base;
}

export function parseClaudeUsage(payload, input) {
    const options = optionsOf(input);
    const vendor = { id: "claude", name: "Claude" };
    if (!isObject(payload)) throw parseFail(vendor);
    const limits = [
        claudeWindow(payload.five_hour, "Session", { duration: 5, unit: "hour" }),
        claudeWindow(payload.seven_day, "Weekly", { duration: 1, unit: "week" }),
        claudeWindow(payload.seven_day_sonnet, "Sonnet", { duration: 1, unit: "week" }),
        claudeWindow(payload.seven_day_opus, "Opus", { duration: 1, unit: "week" }),
        claudeWindow(payload.seven_day_routines ?? payload.seven_day_cowork,
            "Daily Routines", { duration: 1, unit: "week" })
    ].filter(Boolean);
    const seen = new Set(limits.map((row) => `${row.name}:${row.resetAt ?? ""}`));
    for (const entry of Array.isArray(payload.limits) ? payload.limits : []) {
        if (!isObject(entry) || entry.kind !== "weekly_scoped") continue;
        const name = text(entry.scope?.model?.display_name);
        if (!name || name === "All models") continue;
        const used = nonNegative(entry.percent);
        const row = used === undefined ? null : percentRow(name, { duration: 1, unit: "week" },
            100 - clamp(used, 0, 100), entry.resets_at);
        if (row && !seen.has(`${row.name}:${row.resetAt ?? ""}`)) {
            limits.push(row);
            seen.add(`${row.name}:${row.resetAt ?? ""}`);
        }
    }
    if (payload.extra_usage?.is_enabled === true) {
        const row = makeRow({
            name: "Extra usage", window: { duration: 1, unit: "month" },
            used: payload.extra_usage.used_credits,
            limit: payload.extra_usage.monthly_limit
        });
        if (row) limits.push(row);
    }
    return result(options, { limits, plan: claudeProfilePlan(payload) });
}

function glmWindow(item) {
    const amount = nonNegative(item.number);
    if (item.unit === 3) return { duration: amount ?? 5, unit: "hour" };
    if (item.unit === 6) {
        const days = amount ?? 7;
        return days % 7 === 0 ? { duration: days / 7, unit: "week" } : { duration: days, unit: "day" };
    }
    return undefined;
}

export function parseGlmUsage(payload, input) {
    const options = optionsOf(input);
    const vendor = { id: "glm", name: "GLM" };
    if (!isObject(payload)) throw parseFail(vendor);
    const container = payload.data ?? payload;
    const rows = Array.isArray(container) ? container : container.limits;
    if (rows !== undefined && !Array.isArray(rows)) throw parseFail(vendor);
    const limits = [];
    for (const item of rows ?? []) {
        if (!isObject(item)) continue;
        const type = item.type ?? item.name;
        const percentage = nonNegative(item.percentage);
        if (["CREDIT_LIMIT", "TOKENS_LIMIT"].includes(type)) {
            const row = makeRow({
                name: item.unit === 6 ? "Weekly" : "Session",
                window: glmWindow(item), used: item.currentValue, limit: item.usage,
                remainingPercent: percentage === undefined ? undefined : 100 - clamp(percentage, 0, 100),
                resetAt: item.nextResetTime
            });
            if (!row && percentage !== undefined) {
                limits.push(percentRow(item.unit === 6 ? "Weekly" : "Session", glmWindow(item),
                    100 - clamp(percentage, 0, 100), item.nextResetTime));
            } else if (row) limits.push(row);
        } else if (type === "TIME_LIMIT") {
            const row = makeRow({
                name: "Web searches", window: { duration: 1, unit: "month" },
                used: item.currentValue, limit: item.usage,
                remainingPercent: percentage === undefined ? undefined : 100 - clamp(percentage, 0, 100),
                resetAt: item.nextResetTime
            });
            if (row) limits.push(row);
        }
    }
    return result(options, { limits: limits.filter(Boolean) });
}

function expandEmbedded(value, depth = 0) {
    if (depth > 12) return value;
    if (typeof value === "string") {
        const trimmed = value.trim();
        if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
        try { return expandEmbedded(JSON.parse(trimmed), depth + 1); } catch { return value; }
    }
    if (Array.isArray(value)) return value.map((item) => expandEmbedded(item, depth + 1));
    if (isObject(value)) {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandEmbedded(item, depth + 1)]));
    }
    return value;
}

function findKey(value, keys, descendArrays = true) {
    if (isObject(value)) {
        for (const key of keys) if (value[key] !== undefined) return value[key];
        for (const nested of Object.values(value)) {
            const found = findKey(nested, keys, descendArrays);
            if (found !== undefined) return found;
        }
    } else if (descendArrays && Array.isArray(value)) {
        for (const nested of value) {
            const found = findKey(nested, keys, descendArrays);
            if (found !== undefined) return found;
        }
    }
    return undefined;
}

function findObjectWithKeys(value, keys) {
    if (isObject(value)) {
        if (keys.some((key) => value[key] !== undefined)) return value;
        for (const nested of Object.values(value)) {
            const found = findObjectWithKeys(nested, keys);
            if (found) return found;
        }
    } else if (Array.isArray(value)) {
        for (const nested of value) {
            const found = findObjectWithKeys(nested, keys);
            if (found) return found;
        }
    }
    return undefined;
}

function qwenPlan(instances, payload) {
    for (const instance of instances) {
        const plan = text(instance.planName ?? instance.plan_name ?? instance.instanceName
            ?? instance.instance_name ?? instance.packageName ?? instance.package_name);
        if (plan) return plan;
    }
    return text(findKey(payload, ["planName", "plan_name", "packageName", "package_name"]));
}

function qwenActive(instance, now) {
    const status = text(instance?.status ?? instance?.instanceStatus)?.toUpperCase();
    if (["VALID", "ACTIVE"].includes(status)) return true;
    if (["EXPIRED", "INVALID", "INACTIVE", "DISABLED", "TERMINATED", "STOPPED"].includes(status)) return false;
    if (typeof instance?.active === "boolean") return instance.active;
    if (typeof instance?.isActive === "boolean") return instance.isActive;
    const end = iso(instance?.endTime ?? instance?.periodEndTime ?? instance?.expireTime ?? instance?.expirationTime);
    return end !== undefined && Date.parse(end) > now;
}

function checkQwenError(payload) {
    const vendor = { id: "qwen", name: "Qwen" };
    const codeText = text(findKey(payload, ["code", "status", "statusCode"]));
    const message = text(findKey(payload, ["message", "msg", "statusMessage", "status_msg"]))?.toLowerCase() ?? "";
    if ((codeText && /needlogin|login/i.test(codeText)) || /needlogin|console session|log in|login/i.test(message)) {
        throw fail(vendor, "AUTH", "Qwen Coding Plan API Key 在此区域不可用，可能需要控制台会话或切换区域");
    }
    const code = number(findKey(payload, ["statusCode", "status_code", "code"]));
    if (code !== undefined && code !== 0 && code !== 200) {
        throw fail(vendor, [401, 403].includes(code) ? "AUTH" : "UPSTREAM",
            "Qwen Coding Plan 凭据无效或服务请求失败", code);
    }
}

export function parseQwenUsage(payload, input) {
    const options = optionsOf(input);
    const vendor = { id: "qwen", name: "Qwen" };
    const expanded = expandEmbedded(payload);
    if (!isObject(expanded)) throw parseFail(vendor);
    checkQwenError(expanded);
    const rawInstances = findKey(expanded, ["codingPlanInstanceInfos", "coding_plan_instance_infos"]);
    const instances = Array.isArray(rawInstances) ? rawInstances.filter(isObject) : [];
    const active = instances.find((item) => qwenActive(item, options.now));
    const selected = active ?? instances[0];
    const plan = qwenPlan(selected ? [selected, ...instances] : instances, expanded);
    let quota = selected ? findKey(selected, ["codingPlanQuotaInfo", "coding_plan_quota_info"], false) : undefined;
    if (!isObject(quota)) quota = findKey(expanded, ["codingPlanQuotaInfo", "coding_plan_quota_info"]);
    if (!isObject(quota)) {
        quota = findObjectWithKeys(selected ?? expanded, [
            "per5HourUsedQuota", "per5HourTotalQuota", "perWeekUsedQuota", "perWeekTotalQuota",
            "perBillMonthUsedQuota", "perBillMonthTotalQuota"
        ]);
    }
    const hasActivePlan = Boolean(plan && (active || (!instances.length && qwenActive(expanded, options.now))));
    if (!isObject(quota)) {
        if (hasActivePlan) return result(options, { plan });
        throw parseFail(vendor);
    }
    const definitions = [
        ["Session", { duration: 5, unit: "hour" },
            ["per5HourUsedQuota", "perFiveHourUsedQuota"], ["per5HourTotalQuota", "perFiveHourTotalQuota"],
            ["per5HourQuotaNextRefreshTime", "perFiveHourQuotaNextRefreshTime"]],
        ["Weekly", { duration: 1, unit: "week" }, ["perWeekUsedQuota"], ["perWeekTotalQuota"],
            ["perWeekQuotaNextRefreshTime"]],
        ["Monthly", { duration: 1, unit: "month" },
            ["perBillMonthUsedQuota", "perMonthUsedQuota"], ["perBillMonthTotalQuota", "perMonthTotalQuota"],
            ["perBillMonthQuotaNextRefreshTime", "perMonthQuotaNextRefreshTime"]]
    ];
    const limits = definitions.map(([name, window, usedKeys, totalKeys, resetKeys]) => makeRow({
        name, window,
        used: usedKeys.map((key) => quota[key]).find((value) => value !== undefined),
        limit: totalKeys.map((key) => quota[key]).find((value) => value !== undefined),
        resetAt: resetKeys.map((key) => quota[key]).find((value) => value !== undefined)
    })).filter(Boolean);
    if (!limits.length && !hasActivePlan) throw parseFail(vendor);
    return result(options, { limits, plan });
}

export function parseDevinUsage(payload, input) {
    const options = optionsOf(input);
    const vendor = { id: "devin", name: "Devin" };
    if (!isObject(payload) || !isObject(payload.userStatus)) throw parseFail(vendor);
    const status = payload.userStatus.planStatus;
    if (!isObject(status)) throw parseFail(vendor);
    const info = isObject(status.planInfo) ? status.planInfo : {};
    const limits = [];
    const usedPercent = (value) => {
        const parsed = nonNegative(value);
        return parsed === undefined ? undefined : 100 - clamp(parsed, 0, 100);
    };
    if (info.hideDailyQuota !== true) {
        const row = percentRow("Daily quota", { duration: 1, unit: "day" },
            usedPercent(status.dailyQuotaRemainingPercent), status.dailyQuotaResetAtUnix);
        if (row) limits.push(row);
    }
    const weekly = percentRow("Weekly quota", { duration: 1, unit: "week" },
        usedPercent(status.weeklyQuotaRemainingPercent ?? status.dailyQuotaRemainingPercent),
        status.weeklyQuotaResetAtUnix);
    if (weekly) limits.push(weekly);
    const overage = nonNegative(status.overageBalanceMicros);
    const extraUsage = overage === undefined ? null : {
        balanceCents: overage / 10_000,
        currency: "USD"
    };
    return result(options, { limits, extraUsage, plan: text(info.planName) });
}

function inferRemainsMs(raw, end, now) {
    const value = nonNegative(raw);
    if (value === undefined || value <= 0) return undefined;
    const seconds = value * 1000;
    if (end !== undefined && end > now) {
        return Math.abs(seconds - (end - now)) <= Math.abs(value - (end - now)) ? seconds : value;
    }
    const max = 5.5 * 3600 * 1000;
    if (seconds <= max && value > max) return seconds;
    if (value <= max && seconds > max) return value;
    return seconds <= max ? seconds : value;
}

function miniMaxPlan(container, payload, total, region) {
    const explicit = text(container.current_subscribe_title ?? container.plan_name ?? container.plan
        ?? container.current_plan_title ?? container.combo_title ?? payload.current_subscribe_title
        ?? payload.plan_name ?? payload.plan);
    if (explicit) return explicit;
    const rounded = number(total) === undefined ? undefined : Math.round(number(total));
    if (rounded === undefined) return undefined;
    if (region === "CN") return ({ 600: "Starter", 1500: "Plus", 4500: "Max" })[rounded];
    const global = ({ 100: "Starter", 300: "Plus", 1000: "Max", 2000: "Ultra" });
    if (global[rounded]) return global[rounded];
    return rounded % 15 === 0 ? global[rounded / 15] : undefined;
}

export function parseMiniMaxUsage(payload, input) {
    const options = optionsOf(input);
    const vendor = { id: "minimax", name: "MiniMax" };
    if (!isObject(payload)) throw parseFail(vendor);
    const container = isObject(payload.data) ? payload.data : payload;
    const base = isObject(container.base_resp) ? container.base_resp : payload.base_resp;
    const status = number(base?.status_code);
    if (status !== undefined && status !== 0) {
        const message = text(base?.status_msg)?.toLowerCase() ?? "";
        const auth = status === 1004 || /cookie|log in|login/.test(message);
        throw fail(vendor, auth ? "AUTH" : "UPSTREAM",
            auth ? "MiniMax API Key 已失效，请更新凭据" : "MiniMax Token Plan 请求失败", status);
    }
    const rows = container.model_remains ?? payload.model_remains ?? container.modelRemains ?? payload.modelRemains;
    if (!Array.isArray(rows)) throw parseFail(vendor);
    if (!rows.length) return result(options);
    let chosen = rows.find((item) => nonNegative(item?.current_interval_total_count ?? item?.currentIntervalTotalCount) > 0);
    chosen ??= rows.find((item) => (item?.model_name ?? item?.modelName) === "general"
        && nonNegative(item?.current_interval_remaining_percent ?? item?.currentIntervalRemainingPercent) !== undefined);
    chosen ??= rows.find((item) => nonNegative(item?.current_interval_remaining_percent
        ?? item?.currentIntervalRemainingPercent) !== undefined);
    if (!isObject(chosen)) throw parseFail(vendor);

    const total = nonNegative(chosen.current_interval_total_count ?? chosen.currentIntervalTotalCount);
    const percent = nonNegative(chosen.current_interval_remaining_percent ?? chosen.currentIntervalRemainingPercent);
    const explicitUsed = nonNegative(chosen.current_interval_used_count ?? chosen.currentIntervalUsedCount
        ?? chosen.used_count ?? chosen.used);
    const remaining = nonNegative(chosen.current_interval_remaining_count ?? chosen.currentIntervalRemainingCount
        ?? chosen.current_interval_remains_count ?? chosen.currentIntervalRemainsCount
        ?? chosen.current_interval_remain_count ?? chosen.currentIntervalRemainCount
        ?? chosen.remaining_count ?? chosen.remainingCount ?? chosen.remains_count ?? chosen.remainsCount
        ?? chosen.remaining ?? chosen.remains ?? chosen.left_count ?? chosen.leftCount);
    const usageField = nonNegative(chosen.current_interval_usage_count ?? chosen.currentIntervalUsageCount);
    const inferredRemaining = remaining ?? usageField;
    let used = explicitUsed;
    if (used === undefined && total !== undefined && inferredRemaining !== undefined) used = total - inferredRemaining;
    if (used !== undefined && used < 0) used = undefined;

    const start = number(chosen.start_time ?? chosen.startTime);
    const end = number(chosen.end_time ?? chosen.endTime);
    const startMs = start === undefined ? undefined : (start < 10_000_000_000 ? start * 1000 : start);
    const endMs = end === undefined ? undefined : (end < 10_000_000_000 ? end * 1000 : end);
    const remains = inferRemainsMs(chosen.remains_time ?? chosen.remainsTime, endMs, options.now);
    const resetAtMs = endMs !== undefined && endMs > 0
        ? endMs : (remains === undefined ? undefined : options.now + remains);
    const resetAt = Number.isFinite(resetAtMs) ? new Date(resetAtMs).toISOString() : undefined;
    const window = startMs !== undefined && endMs !== undefined && endMs > startMs
        ? windowSeconds((endMs - startMs) / 1000) : { duration: 5, unit: "hour" };
    const region = options.region === "CN" ? "CN" : "GLOBAL";
    const plan = miniMaxPlan(container, payload, total, region);
    let row = percent !== undefined && (used === undefined || total === undefined || total === 0)
        ? percentRow("Session", window, percent, resetAt) : null;
    if (!row) {
        const scale = region === "CN" ? 1 / 15 : 1;
        row = makeRow({
            name: "Session", window,
            used: used === undefined ? undefined : used * scale,
            limit: total === undefined ? undefined : total * scale,
            remainingPercent: percent,
            resetAt
        });
    }
    if (!row) throw parseFail(vendor);
    return result(options, { limits: [row], plan });
}

export function parseTraeUsage(payload, input) {
    const options = optionsOf(input);
    const vendor = { id: "trae", name: "Trae" };
    if (!isObject(payload)) throw parseFail(vendor);
    if (payload.code === 1001) throw fail(vendor, "AUTH", "Trae 会话已过期，请重新登录 trae.cn");
    const summary = payload.usage_summary;
    if (payload.is_credits_billing !== true || !isObject(summary)) throw parseFail(vendor);
    const used = nonNegative(summary.consumed_amount);
    const limit = nonNegative(summary.total_amount);
    if (used === undefined || limit === undefined) throw parseFail(vendor);
    // Pack expiry does not establish one aggregate reset or recurring window.
    const row = makeRow({ name: "Credits", used, limit });
    const packs = Array.isArray(payload.user_entitlement_pack_list) ? payload.user_entitlement_pack_list : [];
    const subscription = packs.find((pack) => isObject(pack) && pack.group_type === 0
        && (pack.status === undefined || pack.status === 1));
    return result(options, { limits: [row], plan: text(subscription?.display_desc) });
}

function geminiTier(modelId) {
    const id = modelId.toLowerCase();
    if (id.includes("flash-lite")) return "Flash Lite";
    if (id.includes("flash")) return "Flash";
    if (id.includes("pro")) return "Pro";
    return undefined;
}

export function parseGeminiUsage(payload, input) {
    const options = optionsOf(input);
    const vendor = { id: "gemini", name: "Gemini" };
    if (!isObject(payload) || !Array.isArray(payload.buckets)) throw parseFail(vendor);
    const models = new Map();
    for (const bucket of payload.buckets) {
        if (!isObject(bucket)) continue;
        const modelId = text(bucket.modelId);
        const fraction = nonNegative(bucket.remainingFraction);
        if (!modelId || fraction === undefined) continue;
        const bounded = clamp(fraction, 0, 1);
        if (!models.has(modelId) || bounded < models.get(modelId).fraction) {
            models.set(modelId, { fraction: bounded, resetAt: bucket.resetTime });
        }
    }
    const groups = new Map();
    for (const [modelId, quota] of models) {
        const name = geminiTier(modelId) ?? modelId;
        if (!groups.has(name) || quota.fraction < groups.get(name).fraction) groups.set(name, quota);
    }
    const order = ["Pro", "Flash", "Flash Lite"];
    const names = [...groups.keys()].sort((a, b) => {
        const ai = order.includes(a) ? order.indexOf(a) : order.length;
        const bi = order.includes(b) ? order.indexOf(b) : order.length;
        return ai - bi || a.localeCompare(b);
    });
    const limits = names.map((name) => {
        const quota = groups.get(name);
        return percentRow(name, undefined, quota.fraction * 100, quota.resetAt);
    }).filter(Boolean);
    return result(options, { limits, plan: text(options.plan) });
}

export function geminiPlan(payload) {
    if (!isObject(payload)) return {};
    const paid = text(payload.paidTier?.name);
    if (paid) return { plan: paid };
    const tier = text(payload.currentTier?.id ?? payload.currentTier);
    const plan = tier === "standard-tier" ? "Paid" : tier === "free-tier" ? "Free"
        : tier === "legacy-tier" ? "Legacy" : undefined;
    const unsupported = Array.isArray(payload.ineligibleTiers) && payload.ineligibleTiers.some((item) =>
        item?.reasonCode === "UNSUPPORTED_CLIENT");
    if (unsupported && tier !== "standard-tier") {
        throw fail({ id: "gemini", name: "Gemini" }, "UNSUPPORTED",
            "Gemini CLI OAuth 不再支持此个人订阅层级，请使用受支持的 Code Assist 订阅");
    }
    const project = text(payload.cloudaicompanionProject?.id ?? payload.cloudaicompanionProject);
    return { plan, projectId: project };
}

function antigravityFraction(bucket) {
    const raw = nonNegative(bucket?.remainingFraction);
    if (raw !== undefined) return clamp(raw, 0, 1);
    if (typeof bucket?.resetTime === "string" && bucket.resetTime.trim() !== "") return 0;
    if (number(bucket?.remainingAmount) === 0) return 0;
    return undefined;
}

function antigravityWindow(bucket) {
    const label = `${text(bucket?.window) ?? ""} ${text(bucket?.bucketId) ?? ""} ${text(bucket?.displayName) ?? ""}`.toLowerCase();
    if (/5h|5-hour|five[_-]?hour/u.test(label)) return { duration: 5, unit: "hour" };
    if (/week|weekly/u.test(label)) return { duration: 1, unit: "week" };
    return undefined;
}

function antigravityGroupLabel(group) {
    const name = text(group?.displayName) ?? text(group?.description) ?? "Antigravity";
    const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
    const dedicatedArgon = /argon/iu.test(text(group?.displayName) ?? "")
        || buckets.some((bucket) => /argon/iu.test(text(bucket?.bucketId) ?? "")
            || /argon/iu.test(text(bucket?.displayName) ?? ""));
    if (dedicatedArgon) return "Gemini Argon";
    if (/claude|gpt/iu.test(name)) return "Claude / GPT";
    if (/gemini|google/iu.test(name)) return "Gemini";
    return name;
}

function antigravityFamilyOf(modelId) {
    const id = String(modelId ?? "").toLowerCase();
    if (id.includes("argon")) return "Gemini Argon";
    if (id.includes("claude")) return "Claude";
    if (id.includes("gpt")) return "GPT";
    if (id.includes("gemini") || id.includes("gemma")) return "Gemini";
    return undefined;
}

export function parseAntigravityUsage(payload, input) {
    const options = optionsOf(input);
    const vendor = { id: "antigravity", name: "Google Antigravity" };
    if (!isObject(payload)) throw parseFail(vendor);
    const groups = [];
    if (Array.isArray(payload.groups)) groups.push(...payload.groups);
    if (Array.isArray(payload.buckets) && payload.buckets.length > 0) {
        groups.push({ displayName: payload.description, buckets: payload.buckets });
    }
    const readings = [];
    for (const group of groups) {
        if (!isObject(group)) continue;
        const label = antigravityGroupLabel(group);
        for (const bucket of Array.isArray(group.buckets) ? group.buckets : []) {
            if (!isObject(bucket)) continue;
            const window = antigravityWindow(bucket);
            const fraction = antigravityFraction(bucket);
            if (window === undefined || fraction === undefined) continue;
            readings.push({ label, window, fraction, resetAt: bucket.resetTime });
        }
    }
    if (readings.length === 0 && isObject(payload.models)) {
        const families = new Map();
        for (const [modelId, entry] of Object.entries(payload.models)) {
            if (!isObject(entry)) continue;
            const family = antigravityFamilyOf(modelId);
            const fraction = antigravityFraction(entry.quotaInfo ?? {});
            if (family === undefined || fraction === undefined) continue;
            const resetAt = entry.quotaInfo?.resetTime;
            const known = families.get(family);
            if (known === undefined || fraction < known.fraction) families.set(family, { fraction, resetAt });
        }
        for (const [family, reading] of families) {
            readings.push({ label: family, window: undefined, fraction: reading.fraction, resetAt: reading.resetAt });
        }
    }
    if (readings.length === 0) throw parseFail(vendor);

    const binding = (unit) => readings
        .filter((reading) => reading.window?.unit === unit)
        .sort((left, right) => left.fraction - right.fraction)[0];
    const five = binding("hour");
    const week = binding("week");
    const unbounded = readings.filter((reading) => reading.window === undefined);
    const row = (reading, name) => reading === undefined
        ? null
        : percentRow(name, reading.window, reading.fraction * 100, reading.resetAt);

    const limits = [row(week, "周额度")];
    for (const reading of unbounded) limits.push(row(reading, reading.label));
    const unitCount = (unit) => readings.filter((reading) => reading.window?.unit === unit).length;
    const windowLabel = (unit) => unit === "hour" ? "5小时" : unit === "week" ? "周" : "额度";
    const details = readings
        .filter((reading) => reading.window === undefined || unitCount(reading.window.unit) > 1)
        .map((reading) => ({
            label: `${reading.label} ${windowLabel(reading.window?.unit)}`,
            text: `${Math.round(reading.fraction * 100)}%`
        }));

    return result(options, {
        summary: row(five, "5小时"),
        limits,
        details,
        plan: text(options.plan) ?? titlePlan(payload.description) ?? (five !== undefined || week !== undefined ? "Antigravity" : undefined)
    });
}

function mistralBudgetRow(detail, name) {
    if (!isObject(detail)) return null;
    const limit = nonNegative(detail.initial_budget);
    if (limit === undefined) return null;
    const rawPercent = number(detail.usage_percentage);
    const usedPercent = rawPercent === undefined ? undefined : clamp(rawPercent, 0, 100);
    return amountRow(name, { duration: 1, unit: "month" }, {
        used: usedPercent === undefined ? undefined : limit * usedPercent / 100,
        limit,
        currency: text(detail.currency),
        resetAt: detail.reset_at
    });
}

function mistralDetailText(row) {
    if (!row || !Number.isFinite(row.limit)) return undefined;
    const remaining = Number.isFinite(row.used) ? Math.max(0, row.limit - row.used) : row.limit;
    const currency = text(row.currency) ?? "";
    const pct = Number.isFinite(row.remainingPercent) ? ` (剩余 ${Math.round(row.remainingPercent)}%)` : "";
    return `${remaining.toFixed(2)}${currency ? ` ${currency}` : ""}${pct}`;
}

export function parseMistralUsage(payload, input) {
    const options = optionsOf(input);
    const vendor = { id: "mistral", name: "Mistral" };
    if (!isObject(payload)) throw parseFail(vendor);
    const vibe = mistralBudgetRow(payload.vibe_budget, "Vibe Code 月度额度");
    const api = mistralBudgetRow(payload.api_budget, "API 月度额度");
    const rows = [vibe, api].filter(Boolean);
    if (rows.length === 0) throw parseFail(vendor);
    // Prefer the Vibe Code pool as the headline when funded (`limit > 0`),
    // falling back to API budget when both are zero to stay aligned with gating.
    const summary = rows.find((row) => Number.isFinite(row.limit) && row.limit > 0) ?? api ?? vibe;
    const details = rows.length > 1
        ? rows.map((row) => ({ label: row.name, text: mistralDetailText(row) })).filter((item) => item.text !== undefined)
        : [];
    return result(options, {
        summary,
        limits: rows.filter((row) => row !== summary),
        details,
        plan: text(options.plan)
    });
}

function kiroPool(raw, name, window, resetAt) {
    if (!isObject(raw)) return null;
    return makeRow({
        name: text(raw.displayName) ?? name,
        window,
        used: raw.currentUsageWithPrecision ?? raw.currentUsage,
        limit: raw.usageLimitWithPrecision ?? raw.usageLimit,
        resetAt
    });
}

export function parseKiroUsage(payload, input) {
    const options = optionsOf(input);
    const vendor = { id: "kiro", name: "Kiro" };
    if (!isObject(payload)) throw parseFail(vendor);
    const breakdowns = Array.isArray(payload.usageBreakdownList) ? payload.usageBreakdownList : [];
    const primary = breakdowns.find((item) => isObject(item)
        && (item.resourceType === "CREDIT" || item.type === "CREDIT")) ?? breakdowns.find(isObject);
    const limits = [];
    if (primary) {
        const row = kiroPool(primary, "Credits", { duration: 1, unit: "month" },
            primary.nextDateReset ?? primary.resetDate);
        if (row) limits.push(row);
        const trial = primary.freeTrialInfo ?? primary.freeTrialUsage;
        if (isObject(trial) && (!trial.freeTrialStatus || trial.freeTrialStatus === "ACTIVE")) {
            const bonus = kiroPool(trial, "Bonus credits", undefined,
                trial.freeTrialExpiry ?? trial.expiryDate ?? trial.expiresAt);
            if (bonus) limits.push(bonus);
        }
        for (const item of Array.isArray(primary.bonuses) ? primary.bonuses : []) {
            if (!isObject(item) || (item.status && !["ACTIVE", "EXHAUSTED"].includes(item.status))) continue;
            const bonus = kiroPool(item, "Bonus credits", undefined, item.expiresAt ?? item.expiryDate);
            if (bonus) limits.push(bonus);
        }
    }
    return result(options, {
        limits,
        plan: titlePlan(payload.subscriptionInfo?.subscriptionTitle)
    });
}

function trpcEntries(payload) {
    if (Array.isArray(payload)) return payload;
    if (isObject(payload) && (payload.result || payload.error)) return [payload];
    if (isObject(payload)) {
        const entries = Object.entries(payload).filter(([key, value]) => /^\d+$/.test(key) && isObject(value));
        if (entries.length) return entries.sort((a, b) => Number(a[0]) - Number(b[0])).map(([, value]) => value);
    }
    return undefined;
}

function trpcPayload(entry) {
    if (!isObject(entry)) return undefined;
    if (isObject(entry.error)) {
        const inspection = JSON.stringify(entry.error).toLowerCase();
        const vendor = { id: "kilo", name: "Kilo" };
        if (/unauthorized|forbidden/.test(inspection)) {
            throw fail(vendor, "AUTH", "Kilo 凭据已失效，请更新 API Token 或重新运行 kilo auth login");
        }
        throw fail(vendor, "UPSTREAM", "Kilo tRPC 请求失败");
    }
    const data = entry.result?.data;
    if (isObject(data)) return data.json === null ? undefined : (data.json ?? data);
    return entry.result?.json === null ? undefined : entry.result?.json;
}

function kiloSubscription(payload) {
    if (!isObject(payload)) return undefined;
    if (isObject(payload.subscription)) return payload.subscription;
    if (["currentPeriodUsageUsd", "currentPeriodBaseCreditsUsd"].some((key) => payload[key] !== undefined)) return payload;
    return undefined;
}

export function parseKiloUsage(payload, input) {
    const options = optionsOf(input);
    const vendor = { id: "kilo", name: "Kilo" };
    const entries = trpcEntries(payload);
    if (!entries) throw parseFail(vendor);
    const creditsPayload = trpcPayload(entries[0]);
    const passPayload = trpcPayload(entries[1]);
    const limits = [];
    const blocks = Array.isArray(creditsPayload?.creditBlocks) ? creditsPayload.creditBlocks : [];
    let total = 0;
    let remaining = 0;
    let sawTotal = false;
    let sawRemaining = false;
    for (const block of blocks) {
        if (!isObject(block)) continue;
        const amount = nonNegative(block.amount_mUsd);
        const balance = nonNegative(block.balance_mUsd);
        if (amount !== undefined) { total += amount / 1_000_000; sawTotal = true; }
        if (balance !== undefined) { remaining += balance / 1_000_000; sawRemaining = true; }
    }
    if (sawTotal && sawRemaining) {
        const row = makeRow({ name: "Credits", used: Math.max(0, total - remaining), limit: total });
        if (row) limits.push(row);
    }
    const subscription = kiloSubscription(passPayload);
    let plan;
    if (subscription) {
        const used = nonNegative(subscription.currentPeriodUsageUsd);
        const base = nonNegative(subscription.currentPeriodBaseCreditsUsd);
        const bonus = nonNegative(subscription.currentPeriodBonusCreditsUsd) ?? 0;
        const row = makeRow({
            name: "Kilo Pass", window: { duration: 1, unit: "month" }, used,
            limit: base === undefined ? undefined : base + bonus,
            resetAt: subscription.nextBillingAt ?? subscription.nextRenewalAt
                ?? subscription.renewsAt ?? subscription.renewAt
        });
        if (row) limits.push(row);
        plan = text(subscription.tier) ?? "Kilo Pass";
    }
    return result(options, { limits, plan });
}
