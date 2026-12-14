# dsh-Subscription-Management 维护手册

## 模块边界

- `client/vendor-match.js`：预编译厂商索引、provider 单词/域名匹配、手填 provider 的接口域名路由表与缓存查询、会话与 `modelDirectories` 模型选择读取。
- `client/quota.js`：窗口选择、布局、按 vendor 隔离的 RPC 状态机。
- `client/balance-card.js`：卡片、模型跟随（`useSessions` + `modelDirectories`）和轮次结束刷新。
- `client/quota-settings.js`：认证页、拖动排序、API 管理。
- `client/model-settings.js`：统一「订阅管理」视图与「模型管理」编辑器，通过 DSH 原生 `remote.settings`（`describe`/`mutate`）与 `remote.llm`（`listConfigurableProviders`/`discoverModels`）实现提供方配置、模型增删改排序、上下文、图片、推理档位与「选择模型」弹窗，不新增自定义 Host 模型 RPC。
- `host/subscriptions/credentials.js`：Host 凭据、CLI 只读链接、验证指纹。
- `host/subscriptions/kimi-oauth.js`：Kimi 设备授权状态机。
- `host/subscriptions/mistral-signin.js`：Mistral Vibe PKCE 浏览器登录状态机。
- `host/subscriptions/usage/`：按 `common.js` / `oauth.js` / `parsers.js` / `fetchers.js` 拆分的只读验证、OAuth 刷新与用量解析，`host/subscriptions/usage.js` 为聚合导出入口。
- `host/provider-runtime/`：DSH 原生 provider 注册、模型发现、额度服务与遥测投影；`protocom-api.js` 为上游 vendored 文件，作者许可证见同目录 `PROTOCOM-LICENSE`。
- `host/provider-runtime/subscription-transport.js`：Claude / Codex / Mistral 共享 SSE 流式直连传输。
- `host/provider-runtime/subscription-oauth.js`：Claude / ChatGPT(Codex) 订阅登录 provider。
- `host/provider-runtime/mistral-gating.js` 与 `mistral-subscription.js`：Mistral Vibe 资格判定（未知状态默认安全 `passthrough`）与零网关直连 provider（按 `vibe_budget` 注入 `metadata.call_source`，保留缓存前缀并发送 `x-affinity`）。
- `host/provider-runtime/custom-models.js`：按分组读取用户自定义模型目录、`displayName`、`maxTokens`、输入模态与推理档位覆盖，响应 DSH 原生 `settings.mutate` 热更新，无需改动上游 vendored 文件或新增 Host 模型 RPC。
- `host/accounts.js`：DeepSeek 余额与今日账本；Host RPC 前缀路由（`createAccountRoute`）与信封处理。
- `subscriptions.json`：厂商目录唯一事实源，不得另写一份厂商清单。

`client.js` 由 `scripts/build-client.mjs` 生成，不要直接编辑。修改 `client/*.js` 后必须重新构建并运行 `--check`。修改 provider runtime 后运行 `node verify-provider-runtime.mjs`，它用 fixture 覆盖 provider 注册、模型发现、额度缓存与遥测投影，并用真实 `LlmRuntime` 验证适配器接口（当前开发依赖固定在 DSH `0.3.0-rc.2`）。修改 RPC 通道或 `host/accounts.js` 后运行 `node verify-channel.mjs`。

## 不可破坏的约束

1. 已配置不等于已验证；只有真实只读验证成功才写验证指纹，失败不得伪造认证或额度。
2. 非法 vendor 不得默认落到 Kimi；写操作、删除和登录都必须通过白名单。
3. CLI 只读链接不得改写官方凭据；手动 OAuth 只刷新本插件自己的记录，并按新 Token 计算指纹。
4. 缺失 used/limit/window 不补 0，零 limit 不伪造百分比，缺失 window 不推断为周。
5. 卡片短窗口在内、长窗口在外；两项并排，最外层整行横条。未知模型保留上一个厂商且不刷新。
5.1 厂商只能由 provider（`providerIds`、驼峰拆词、或明确非共享接口域名 `baseURL`）选出：禁止用模型名、模型前缀或子串推断厂商，否则第三方中转商提供的 GLM / Qwen / Mistral 模型会被误判成官方订阅。
5.2 API Key 类官方订阅（`modelSetup: "manual"`）在认证后不得写入原生 provider 分组、上下文或视觉设置；只有本插件实际提供原生直连模型的厂商（`modelSetup: "auto"`：四家 relay family 加 Claude/ChatGPT/Mistral Vibe 订阅）可以自动配置，且必须经 `vendorAllowsAutoModelSetup` 判定。
5.3 vendored 的 `host/provider-runtime/protocom-api.js` 保留上游协议核心与既有额外导出（`parseSseUntilEof`、`serializeChatRequest`、`serializeResponsesRequest`、`translateChatCompletions`、`translateResponses`）；只允许为 DSH 平台接口升级做最小必要适配（当前为 API Key 校验改用 `normalizeApiKey`、非 builtin `LlmError.fromFailure`、图片请求目标新字段与 `imageRequestTarget`），不得改动重试、解析、存储等核心逻辑。升级 vendored 上游时重新核对适配处。
5.4 订阅登录 provider 的凭证只能来自本插件凭据库，必须每次请求现取现刷；不得写入 URL、日志或设置项，也不得把 OAuth token 放进 `x-api-key`（Claude 要求 Bearer，且 system 首块必须是 CLI 身份串）。
5.5 卡片的 `usageByVendor` 必须保存每一家厂商的最近一次结果：新增厂商、认证成功、手动刷新都要更新它；切换厂商时不得把上一家的数字挂在新的厂商名下（未读过的厂商保持空白），也不得因为某家读取失败就清空其他厂商。
5.6 卡片的**视觉布局不得随厂商数量变化**：环与横条只显示当前厂商的窗口，多出来的厂商只允许进入悬停提示；`verify-client.mjs` 里有对应的布局回归断言。
5.7 读取分两种：**主读取**（决定卡片显示哪家、可改 status/vendor/usage、参与 generation 竞争）与**后台读取**（只更新 `usageByVendor` 里自己那一项，不得改 vendor/status/error，也不得使主读取的响应作废）。模型选择器能命中的厂商必须优先于“刚验证成功”的厂商。
5.8 厂商识别是 **provider 单词匹配**，不是白名单硬编码：先整串比对 `providerIds`，再按 provider id 的单词比对；模型名永远不参与判定（否则中转商送的 `glm-4.6` 会被当成 Z.ai 订阅）。新增厂商时只需要在目录里给出 id 与 `providerIds`。
5.9 手填 provider 的接口域名回退只服务于卡片显示：仅当 provider id 判不出厂商时，卡片才通过 DSH 原生 `remote.settings.describe()` 与 `remote.llm.listConfigurableProviders()` 读取该 provider 的 `baseURL`（只取接口域名，不取显示名，不读凭据），再交给 `vendorForProvider` 按明确域名判定。该回退不得延伸到 Host、provider 注册或请求构造，不得给手填 API 的请求增加请求头或改写请求体；查询结果缓存 5 分钟，失败或远程服务未就绪时保持原有厂商且不报错。
6. 初始化只发一次订阅请求；同厂商验证使用 `validationInFlight` 共享。自动刷新只允许卡片里那一个 60 秒 tick 的定时器：满 5 分钟、页面可见、没有请求在途才触发，手动刷新与轮次结束刷新必须重置窗口；不得恢复重复初始化、每厂商独立轮询或隐藏页轮询。
7. 卡片上半部分来自订阅厂商，下半部分始终来自 DeepSeek；今日用量只使用本插件余额差账本。
8. 秘密只由 Host 持久化，API 管理不得恢复 localStorage 明文 Key。
9. 本项目不得重新引入滑条、峰谷、节假日或档位计费引擎。
10. 测试只能使用假凭据、临时目录和 HTTP fixture，禁止读取真实账户或调用真实厂商接口。
11. 账户 RPC 只走公开接口：插件在 Host `webServer` 上注册自己的 `/dsh-subscription-management` 前缀路由并显式声明 `auth: "required"`，由 DSH 0.3 的 WebServer 在进入 handler 前鉴权；不得调用 0.3 已移除的 `Connection.requestRejection`，不得读写 Connection 插件的 fiber 内部字段（`store`/`_store`/`inject`/`rpc.handle`）。
12. 鉴权只允许 fail-closed：`auth: "required"` 的路由没有授权决定时 WebServer 默认返回 503，不得改回 `anonymous` 或绕过 `webserver/authorize`。