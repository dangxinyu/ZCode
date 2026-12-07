// Coding Plan API Key 交换重试与缓存过期验收（node:test，`pnpm exec tsx --test` 直跑）。
// 回归背景 1：登录后立即触发的权益强刷用刚签发的 OAuth token 换 Key，业务接口存在
// 传播窗口；单次失败让权益解析返回 unknown，包装层继承登录前"未连接"状态且无重试。
// 回归背景 2：copy secretKey 接口已被服务端下线（「请求地址不允许访问」），凭据改为
// access_tokens 签发的项目访问 Token（有过期时间），缓存用伴生键记录过期并支持重签。
import assert from "node:assert/strict";
import test from "node:test";
import { createAccountProviderCredentialService } from "../src/model-provider/accountProviderCredentialService.js";
import { accountProviderCredentialKey } from "../src/model-provider/accountProviderCredentialKey.js";

const identity = {
  providerId: "account:bigmodel-individual-coding-plan",
  family: "bigmodel" as const,
  accountIdentity: "acc-1",
};
const mainKey = accountProviderCredentialKey({
  providerId: identity.providerId,
  planKind: "individual-coding-plan",
  accountIdentity: identity.accountIdentity,
});

interface StubOptions {
  exchangeResults?: Array<{ apiKey: string; expiresInSeconds?: number } | null>;
  seed?: Record<string, string>;
}

function createServiceWithStub(
  calls: { count: number },
  stub: StubOptions = {},
  options?: { delayMs?: number },
) {
  const store = new Map<string, string>(Object.entries(stub.seed ?? {}));
  const saved: Array<[string, string]> = [];
  const service = createAccountProviderCredentialService({
    credentialStore: {
      loadApiKey: async (key: string) => store.get(key) ?? null,
      saveApiKey: async (key: string, value: string) => {
        store.set(key, value);
        saved.push([key, value]);
      },
      deleteApiKey: async () => {},
    },
    loadOAuthAccessToken: async () => "access-token",
    resolveProviderApiKey: async () => {
      const value = stub.exchangeResults?.[calls.count];
      calls.count += 1;
      return value ?? null;
    },
    exchangeRetryAttempts: stub.exchangeResults?.length ?? 3,
    exchangeRetryDelayMs: options?.delayMs ?? 1,
  });
  return { service, saved, store };
}

test("交换前两次失败第三次成功：重试后返回 Token，主键与过期标记分别落缓存", async () => {
  const calls = { count: 0 };
  const { service, saved, store } = createServiceWithStub(calls, {
    exchangeResults: [null, null, { apiKey: "pat-token", expiresInSeconds: 3600 }],
  });
  const apiKey = await service.loadCodingPlanApiKey({ ...identity, forceRefresh: true });
  assert.equal(apiKey, "pat-token");
  assert.equal(calls.count, 3);
  assert.equal(store.get(mainKey), "pat-token");
  const marker = Number(store.get(`${mainKey}:expires-at`));
  assert.ok(Number.isFinite(marker) && marker > Date.now());
  assert.equal(saved.length, 2);
});

test("全部尝试失败：按次数收敛返回 null，不无限重试", async () => {
  const calls = { count: 0 };
  const { service } = createServiceWithStub(calls, {
    exchangeResults: [null, null, null],
  });
  const apiKey = await service.loadCodingPlanApiKey({ ...identity, forceRefresh: true });
  assert.equal(apiKey, null);
  assert.equal(calls.count, 3);
});

test("没有 OAuth access token 时不发起任何交换", async () => {
  const calls = { count: 0 };
  const service = createAccountProviderCredentialService({
    credentialStore: {
      loadApiKey: async () => null,
      saveApiKey: async () => {},
      deleteApiKey: async () => {},
    },
    loadOAuthAccessToken: async () => null,
    resolveProviderApiKey: async () => {
      calls.count += 1;
      return { apiKey: "key" };
    },
  });
  const apiKey = await service.loadCodingPlanApiKey({ ...identity, forceRefresh: true });
  assert.equal(apiKey, null);
  assert.equal(calls.count, 0);
});

test("非强刷且缓存未过期：不发起交换", async () => {
  const calls = { count: 0 };
  const { service } = createServiceWithStub(calls, {
    seed: {
      [mainKey]: "cached-pat",
      [`${mainKey}:expires-at`]: String(Date.now() + 10 * 60_000),
    },
  });
  const apiKey = await service.loadCodingPlanApiKey(identity);
  assert.equal(apiKey, "cached-pat");
  assert.equal(calls.count, 0);
});

test("缓存过期标记已过：按缺失处理并发起重签", async () => {
  const calls = { count: 0 };
  const { service, store } = createServiceWithStub(calls, {
    seed: {
      [mainKey]: "stale-pat",
      [`${mainKey}:expires-at`]: String(Date.now() - 1_000),
    },
    exchangeResults: [{ apiKey: "fresh-pat", expiresInSeconds: 3600 }],
  });
  const apiKey = await service.loadCodingPlanApiKey(identity);
  assert.equal(apiKey, "fresh-pat");
  assert.equal(calls.count, 1);
  assert.equal(store.get(mainKey), "fresh-pat");
});

test("历史裸 Key 缓存（无过期标记）按长期有效沿用，不发起交换", async () => {
  const calls = { count: 0 };
  const { service } = createServiceWithStub(calls, { seed: { [mainKey]: "legacy-plain-key" } });
  const apiKey = await service.loadCodingPlanApiKey(identity);
  assert.equal(apiKey, "legacy-plain-key");
  assert.equal(calls.count, 0);
});
