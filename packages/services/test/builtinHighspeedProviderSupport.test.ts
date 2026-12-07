// 内置配置 highspeed（加速卡）访问类别验收（node:test，`pnpm exec tsx --test` 直跑）。
// 回归背景：线上 CDN 配置（revision ≥52）追加了 access.mode="highspeed" 的 provider 规则，
// 3.14.0 的枚举不认识它，zod 直接拒绝整份 Release，provider-settings.refresh 反复失败，
// 所有账号 provider 的模型规则无法更新，聊天侧表现为「当前没有可用模型」。
// spec：packages/provider/specs/zhipu-account-access-mode.md。
import assert from "node:assert/strict";
import test from "node:test";
import { decodeZCodeBuiltinRelease } from "@zcode/provider-node";
import {
  resolveCurrentAccountAccess,
  type AccountProviderConnectionSettings,
} from "../src/model-provider/accountProviderConnectionResolver.js";

/** 与线上 revision 52 的 providerRules[9] 同形状，值取自真实下发配置。 */
const highspeedRule = {
  providerId: "account:bigmodel-highspeed-card",
  providerName: "highspeed-card",
  config: {
    group: "bigmodel-family",
    visibility: "hidden",
    access: {
      type: "zhipu-account",
      accountType: "bigmodel",
      mode: "highspeed",
      entitled: false,
    },
    api: { type: "anthropic-messages", baseUrl: "https://provider.example/api" },
    builtinModelIds: ["GLM-Highspeed-Card"],
  },
};

const individualRule = {
  providerId: "account:bigmodel-individual-coding-plan",
  providerName: "individual-coding-plan",
  config: {
    group: "bigmodel-family",
    access: {
      type: "zhipu-account",
      accountType: "bigmodel",
      mode: "individual-coding-plan",
      entitled: false,
    },
    api: { type: "anthropic-messages", baseUrl: "https://provider.example/api" },
    builtinModelIds: ["GLM-5.4"],
  },
};

function buildRelease() {
  return {
    schemaVersion: 1,
    revision: 52,
    config: {
      providerConfigRules: {
        templateRules: [],
        providerRules: [individualRule, highspeedRule],
      },
      modelConfigRules: {
        modelRules: [],
        modelApiRules: [],
        providerSiteRules: [],
        templateModelRules: [],
        builtinProviderModelRules: [],
      },
    },
  };
}

test("内置 Release 含 highspeed 规则时整份可解码，其余 provider 不受影响", () => {
  const release = decodeZCodeBuiltinRelease(buildRelease());
  const rules = release.config.providers.toJSON();
  const highspeed = rules.find((rule) => rule.providerId === highspeedRule.providerId);
  assert.ok(highspeed, "highspeed provider 规则应保留");
  assert.equal(
    (highspeed.config.access as { mode?: string } | null | undefined)?.mode,
    "highspeed",
  );
  assert.equal(
    rules.some((rule) => rule.providerId === individualRule.providerId),
    true,
  );
});

async function resolveAccess(
  mode: "highspeed" | "off-peak" | "start-plan",
  selectionKind: AccountProviderConnectionSettings["selections"]["bigmodel"],
) {
  return resolveCurrentAccountAccess({
    access: { type: "zhipu-account", accountType: "bigmodel", mode, entitled: true },
    readSettings: async () => ({
      providerFamilyDomain: "bigmodel",
      selections: { bigmodel: selectionKind },
    }),
    loadAccountIdentity: async () => "account-identity",
  });
}

test("highspeed 按派生入口解析为当前选中套餐的 planKind", async () => {
  assert.deepEqual(await resolveAccess("highspeed", { kind: "individual-coding-plan" }), {
    type: "zhipu-account",
    family: "bigmodel",
    planKind: "individual-coding-plan",
  });
  assert.deepEqual(
    await resolveAccess("highspeed", {
      kind: "team-coding-plan",
      organizationId: "org-1",
      projectId: "proj-1",
      productId: "prod-1",
    }),
    {
      type: "zhipu-account",
      family: "bigmodel",
      planKind: "team-coding-plan",
      productId: "prod-1",
      organizationId: "org-1",
      projectId: "proj-1",
    },
  );
  // 派生入口不认 Start 选择：它不是母套餐，不能据此放行访问。
  assert.equal(await resolveAccess("highspeed", { kind: "start-plan" }), null);
  assert.deepEqual(await resolveAccess("off-peak", { kind: "individual-coding-plan" }), {
    type: "zhipu-account",
    family: "bigmodel",
    planKind: "individual-coding-plan",
  });
});
