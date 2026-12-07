import {
  BIGMODEL_PROVIDER_ID,
  resolveBigModelApiOrigin,
  ZAI_PROVIDER_ID,
  ZCODE_VERSION,
} from "@zcode/shared";
import { createServiceLogger } from "../logger/serviceLogger.js";
import { ZAI_API_HOST } from "../providers/api/apiEndpoints.js";
import {
  DEFAULT_ORG_NAME,
  DEFAULT_PROJECT_NAME,
  ZCODE_API_KEY_NAME,
  type AccountApiProviderId,
  type RemoteApiKeySummary,
  type RemoteCustomerInfo,
} from "./accountProviderApiTypes.js";

const log = createServiceLogger("account-api-key");

/** Key 创建用途场景；与官方 4.0.0 的 API_KEY_USAGE_SCENE.CODING_PLAN 同值（=1）。 */
const API_KEY_USAGE_SCENE_CODING_PLAN = 1;

export interface ResolvedProviderApiKey {
  readonly apiKey: string;
  /** 项目访问 Token 有效期（秒）；响应缺失时由调用方按保守默认处理。 */
  readonly expiresInSeconds?: number;
}

interface RemoteProjectAccessToken {
  /** 签发的项目访问 Token；字段名与官方 4.0.0 响应 schema 同名（不是 token）。 */
  accessToken?: string;
  /** 服务端成功响应可缺省该字段，缺省视为已启用（官方 4.0.0 同款 preprocess）。 */
  enable?: boolean;
  expiresIn?: number;
}

export function pickOrgAndProject(customerInfo: RemoteCustomerInfo): {
  organizationId: string;
  projectId: string;
} | null {
  const personalOrganizations = (customerInfo.organizations ?? [])
    .map((organization) => ({
      organization,
      // Team Plan 项目会和个人项目一起返回；个人 Key 只能从非团队项目解析。
      projects: (organization.projects ?? []).filter(
        (project) => String(project.projectType ?? "").trim() !== "2",
      ),
    }))
    .filter(({ organization, projects }) =>
      Boolean(organization.organizationId && projects.length),
    );
  if (personalOrganizations.length === 0) {
    return null;
  }

  const selected =
    personalOrganizations.find(({ organization }) =>
      (organization.organizationName ?? "").includes(DEFAULT_ORG_NAME),
    ) ?? personalOrganizations[0];
  if (!selected?.organization.organizationId) {
    return null;
  }

  const project =
    selected.projects.find((item) => (item.projectName ?? "").includes(DEFAULT_PROJECT_NAME)) ??
    selected.projects[0];
  if (!project?.projectId) {
    return null;
  }

  return {
    organizationId: selected.organization.organizationId,
    projectId: project.projectId,
  };
}

function createBizAuthHeaders(authorization: string): Record<string, string> {
  return {
    Authorization: authorization,
    "Content-Type": "application/json",
  };
}

export class AccountProviderApiKeyResolver {
  constructor(
    private readonly fetchRemoteData: <T>(url: string, init: RequestInit) => Promise<T | null>,
  ) {}

  async resolveProviderApiKey(
    provider: AccountApiProviderId,
    accessToken: string,
  ): Promise<ResolvedProviderApiKey | null> {
    // 修复原因：交换失败此前完全静默，登录后 Key 缺失导致权益解析返回 unknown
    // 并继承"未连接"时没有任何现场可查。这里必须留下失败记录（不含敏感数据）。
    let resolved: ResolvedProviderApiKey | null = null;
    try {
      if (provider === BIGMODEL_PROVIDER_ID) {
        resolved = await this.resolveBizApiKey(resolveBigModelApiOrigin(process.env), accessToken);
      } else if (provider === ZAI_PROVIDER_ID) {
        // Provider Connection 已把 Z.AI access token 持久化为业务 token。
        resolved = await this.resolveBizApiKey(
          ZAI_API_HOST,
          `Bearer ${accessToken}`,
        );
      }
    } catch (error) {
      log.warn(undefined, "Coding Plan API Key 交换失败", {
        provider,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }

    if (!resolved) {
      log.warn(undefined, "Coding Plan API Key 交换返回空", { provider });
    }
    return resolved;
  }

  private async resolveBizApiKey(
    host: string,
    authorization: string,
  ): Promise<ResolvedProviderApiKey | null> {
    const customerInfo = await this.fetchRemoteData<RemoteCustomerInfo>(
      `${host}/api/biz/customer/getCustomerInfo`,
      {
        method: "GET",
        headers: createBizAuthHeaders(authorization),
      },
    );
    if (!customerInfo) {
      return null;
    }

    const location = pickOrgAndProject(customerInfo);
    if (!location) {
      return null;
    }

    const listUrl =
      `${host}/api/biz/v1/organization/${location.organizationId}` +
      `/projects/${location.projectId}/api_keys`;

    const apiKeys =
      (await this.fetchRemoteData<RemoteApiKeySummary[]>(listUrl, {
        method: "GET",
        headers: createBizAuthHeaders(authorization),
      })) ?? [];

    let apiKeyEntry = apiKeys.find((item) => item.name === ZCODE_API_KEY_NAME) ?? null;

    if (!apiKeyEntry?.apiKey?.trim()) {
      apiKeyEntry = await this.fetchRemoteData<RemoteApiKeySummary>(listUrl, {
        method: "POST",
        headers: createBizAuthHeaders(authorization),
        // usageScene 与官方 4.0.0 对齐（1 = Coding Plan）；缺失时服务端会拒绝创建。
        body: JSON.stringify({ name: ZCODE_API_KEY_NAME, usageScene: API_KEY_USAGE_SCENE_CODING_PLAN }),
      });
    }

    // api_keys 条目的 apiKey 字段是 Key ID（官方 4.0.0 同语义），不是可用的请求凭据。
    const apiKeyId = apiKeyEntry?.apiKey?.trim() ?? "";
    if (!apiKeyId) {
      return null;
    }

    // 修复原因：copy secretKey 接口已被服务端下线（返回「请求地址不允许访问」，
    // 2026-12-07 实测），官方 4.0.0 已改为按 Key 签发项目访问 Token。老客户端
    // 停留在 copy 步骤必然失败；这里对齐签发接口，用返回的 Token 作为请求凭据。
    const issued = await this.fetchRemoteData<RemoteProjectAccessToken>(
      `${listUrl}/${encodeURIComponent(apiKeyId)}/access_tokens`,
      {
        method: "POST",
        headers: createBizAuthHeaders(authorization),
        body: JSON.stringify({ clientType: "zcode", clientVersion: ZCODE_VERSION }),
      },
    );

    const token = issued?.accessToken?.trim() ?? "";
    const enable = issued?.enable ?? true;
    if (!issued || !enable || !token) {
      return null;
    }

    return {
      apiKey: token,
      expiresInSeconds: typeof issued.expiresIn === "number" ? issued.expiresIn : undefined,
    };
  }
}
