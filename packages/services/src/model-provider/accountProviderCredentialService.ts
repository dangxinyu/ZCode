import type { ProviderFamilyDomain } from "@zcode/shared";
import type { AccountProviderCredentialStore } from "./accountProviderCredentialStore.js";
import { accountProviderCredentialKey } from "./accountProviderCredentialKey.js";
import type { ResolvedProviderApiKey } from "./accountProviderApiKeyResolver.js";

interface AccountProviderCredentialServiceOptions {
  readonly credentialStore: Pick<
    AccountProviderCredentialStore,
    "loadApiKey" | "saveApiKey" | "deleteApiKey"
  >;
  readonly loadOAuthAccessToken: (family: ProviderFamilyDomain) => Promise<string | null>;
  readonly resolveProviderApiKey: (
    family: ProviderFamilyDomain,
    accessToken: string,
  ) => Promise<ResolvedProviderApiKey | null>;
  /** Key 交换失败后的最大尝试次数（含首次）；默认 3 次。测试可注入。 */
  readonly exchangeRetryAttempts?: number;
  /** Key 交换重试间隔毫秒；默认 2000。测试可注入。 */
  readonly exchangeRetryDelayMs?: number;
  /** 当前时间源；测试可注入。 */
  readonly now?: () => number;
}

interface LoadCodingPlanApiKeyInput {
  readonly providerId: string;
  readonly family: ProviderFamilyDomain;
  readonly accountIdentity: string;
  readonly forceRefresh?: boolean;
}

interface AccountProviderCredentialService {
  loadCodingPlanApiKey(input: LoadCodingPlanApiKeyInput): Promise<string | null>;
}

/**
 * 管理 Personal Coding Plan 的账号级请求凭据。
 *
 * 账号身份只在这里生成 Credential Store 私有 key；远端解析、缓存和并发合并都留在服务内。
 *
 * 凭据已从长期 copy secretKey 改为 access_tokens 签发的项目访问 Token（有过期时间）。
 * 缓存主键仍存裸 Token（CLI 独立运行时按原样读取，不做格式耦合），
 * 过期时间写在伴生键 `<key>:expires-at` 里，只由本服务读写；过期按缺失处理并重新签发。
 */
export function createAccountProviderCredentialService(
  options: AccountProviderCredentialServiceOptions,
): AccountProviderCredentialService {
  const inFlight = new Map<string, Promise<string | null>>();

  return {
    loadCodingPlanApiKey(input) {
      const credentialKey = accountProviderCredentialKey({
        providerId: input.providerId,
        planKind: "individual-coding-plan",
        accountIdentity: input.accountIdentity,
      });
      const operationKey = `${input.forceRefresh ? "refresh" : "load"}:${credentialKey}`;
      const current = inFlight.get(operationKey);
      if (current) return current;

      const operation = loadCodingPlanApiKey({
        credentialKey,
        family: input.family,
        forceRefresh: input.forceRefresh === true,
        options,
      });
      inFlight.set(operationKey, operation);
      const clearOperation = () => {
        if (inFlight.get(operationKey) === operation) {
          inFlight.delete(operationKey);
        }
      };
      void operation.then(clearOperation, clearOperation);
      return operation;
    },
  };
}

/** Key 交换失败后的默认最大尝试次数（含首次）。 */
const EXCHANGE_RETRY_MAX_ATTEMPTS = 3;
/** Key 交换重试默认间隔毫秒。 */
const EXCHANGE_RETRY_DELAY_MS = 2_000;
/** 响应缺 expiresIn 时的保守缓存时长。 */
const API_KEY_CACHE_DEFAULT_TTL_MS = 30 * 60_000;
/** 提前失效安全余量毫秒。 */
const API_KEY_CACHE_TTL_SAFETY_MS = 5 * 60_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function expiresAtMarkerKey(credentialKey: string): string {
  return `${credentialKey}:expires-at`;
}

/** 读取缓存 Token；伴生过期标记已过或缺失时按缺失处理（触发重签）。 */
async function readCachedApiKey(
  params: Pick<
    LoadCodingPlanApiKeyParams,
    "credentialKey" | "options"
  >,
  now: number,
): Promise<string | null> {
  const cached = normalizeSecret(
    await params.options.credentialStore.loadApiKey(params.credentialKey),
  );
  if (!cached) return null;
  const markerRaw = normalizeSecret(
    await params.options.credentialStore.loadApiKey(expiresAtMarkerKey(params.credentialKey)),
  );
  // 历史裸 Key 缓存没有过期标记：按长期有效沿用，保证旧缓存平滑过渡。
  if (!markerRaw) return cached;
  const expiresAt = Number(markerRaw);
  if (!Number.isFinite(expiresAt) || now >= expiresAt) return null;
  return cached;
}

interface LoadCodingPlanApiKeyParams {
  readonly credentialKey: string;
  readonly family: ProviderFamilyDomain;
  readonly forceRefresh: boolean;
  readonly options: AccountProviderCredentialServiceOptions;
}

async function loadCodingPlanApiKey(params: LoadCodingPlanApiKeyParams): Promise<string | null> {
  const now = params.options.now ?? Date.now;
  if (!params.forceRefresh) {
    const cached = await readCachedApiKey(params, now());
    if (cached) return cached;
  }

  const accessToken = normalizeSecret(await params.options.loadOAuthAccessToken(params.family));
  if (!accessToken) return null;

  // 修复原因：登录后立即触发的权益强刷会用刚签发的 OAuth token 换 Coding Plan Key，
  // 业务接口存在短暂传播窗口；单次失败让本轮权益解析只能返回 unknown，包装层会
  // 整体继承登录前的"未连接"状态，而登录后没有任何重试触发，UI 直到重启都无法恢复。
  // 这里对交换本身做有界重试（默认 3 次 × 2s），窗口内的失败不再固化成不可用。
  const maxAttempts = params.options.exchangeRetryAttempts ?? EXCHANGE_RETRY_MAX_ATTEMPTS;
  const retryDelayMs = params.options.exchangeRetryDelayMs ?? EXCHANGE_RETRY_DELAY_MS;
  for (let attempt = 1; ; attempt += 1) {
    const resolved = await params.options.resolveProviderApiKey(params.family, accessToken);
    const apiKey = normalizeSecret(resolved?.apiKey);
    if (resolved && apiKey) {
      const ttlMs =
        typeof resolved.expiresInSeconds === "number" && Number.isFinite(resolved.expiresInSeconds)
          ? Math.max(resolved.expiresInSeconds * 1_000 - API_KEY_CACHE_TTL_SAFETY_MS, 60_000)
          : API_KEY_CACHE_DEFAULT_TTL_MS;
      await params.options.credentialStore.saveApiKey(params.credentialKey, apiKey);
      await params.options.credentialStore.saveApiKey(
        expiresAtMarkerKey(params.credentialKey),
        String(Math.floor(now() + ttlMs)),
      );
      return apiKey;
    }
    if (attempt >= maxAttempts) return null;
    await delay(retryDelayMs);
  }
}

function normalizeSecret(value: string | null | undefined): string | null {
  const normalized = value?.trim() ?? "";
  return normalized || null;
}
