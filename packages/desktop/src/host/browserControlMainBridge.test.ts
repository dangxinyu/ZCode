import assert from "node:assert/strict";
import { test } from "node:test";
import { HostResponseTypes } from "@zcode/shared";
import type { BrowserBackendDescriptor, BrowserCommand, BrowserCommandResult } from "@zcode/shared";
import { createBrowserControlMainBridge } from "./browserControlMainBridge.js";

const EXTENSION_BROWSER_ID = "extension:unit-test-instance";
const LIST_COMMAND: BrowserCommand = { method: "list" };

interface SentExecuteRequest {
  requestId: string;
  browserId: string;
  browserGeneration: number;
  command: BrowserCommand;
}

/**
 * 假 main：发现列表同步应答（内容由 extensionDescriptors 决定），执行请求只记录，
 * 结果由测试显式回传。
 */
async function createHarness(options: { timeoutMs?: number } = {}) {
  const posted: unknown[] = [];
  const extensionDescriptors: BrowserBackendDescriptor[] = [];
  const bridge = createBrowserControlMainBridge({
    postToMain: (message) => {
      posted.push(message);
      if (message.type === HostResponseTypes.BrowserListRequest) {
        queueMicrotask(() =>
          bridge.handleListResult({
            requestId: message.requestId,
            browsers: [...extensionDescriptors],
          }),
        );
      }
    },
    ...options,
  });
  const iab = (await bridge.list())[0];
  assert.ok(iab);
  const sentExecuteRequests = (): SentExecuteRequest[] =>
    posted.filter(
      (message): message is SentExecuteRequest =>
        typeof message === "object" &&
        message !== null &&
        (message as { type?: unknown }).type === HostResponseTypes.BrowserExecuteRequest,
    );
  return { bridge, iab, extensionDescriptors, sentExecuteRequests };
}

test("内置浏览器命令带本桥 id 与代次发给 main", async () => {
  const { bridge, iab, sentExecuteRequests } = await createHarness();
  const pending = bridge.execute({
    browserId: iab.id,
    browserGeneration: iab.generation,
    sessionId: "session-1",
    command: LIST_COMMAND,
  });
  const [request] = sentExecuteRequests();
  assert.ok(request);
  assert.equal(request.browserId, iab.id);
  assert.equal(request.browserGeneration, iab.generation);
  const result: BrowserCommandResult = { ok: true, tabs: [], elapsedMs: 0 };
  await bridge.handleResult({ requestId: request.requestId, result });
  assert.deepEqual(await pending, result);
});

test("内置浏览器代次过期直接报 stale，不发 main", async () => {
  const { bridge, iab, sentExecuteRequests } = await createHarness();
  const outcome = await bridge.execute({
    browserId: iab.id,
    browserGeneration: iab.generation + 1,
    sessionId: "session-1",
    command: LIST_COMMAND,
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error?.code, "backend_unavailable");
  assert.match(outcome.error?.message ?? "", /is stale/);
  assert.equal(sentExecuteRequests().length, 0);
});

test("扩展后端命令原样透传 id 与代次，由 main 分流", async () => {
  const { bridge, sentExecuteRequests } = await createHarness();
  const pending = bridge.execute({
    browserId: EXTENSION_BROWSER_ID,
    browserGeneration: 3,
    sessionId: "session-1",
    command: LIST_COMMAND,
  });
  const [request] = sentExecuteRequests();
  assert.ok(request, "扩展后端命令应发给 main");
  assert.equal(request.browserId, EXTENSION_BROWSER_ID);
  assert.equal(request.browserGeneration, 3);
  const result: BrowserCommandResult = { ok: true, tabs: [], elapsedMs: 7 };
  await bridge.handleResult({ requestId: request.requestId, result });
  assert.deepEqual(await pending, result);
});

test("扩展后端未带代次时按 0 透传", async () => {
  const { bridge, sentExecuteRequests } = await createHarness();
  const pending = bridge.execute({
    browserId: EXTENSION_BROWSER_ID,
    sessionId: "session-1",
    command: LIST_COMMAND,
  });
  const [request] = sentExecuteRequests();
  assert.ok(request, "扩展后端命令应发给 main");
  assert.equal(request.browserGeneration, 0);
  await bridge.handleResult({
    requestId: request.requestId,
    result: { ok: true, tabs: [], elapsedMs: 0 },
  });
  await pending;
});

test("既非内置也非扩展的 id 仍被拒绝，不发 main", async () => {
  const { bridge, sentExecuteRequests } = await createHarness();
  const outcome = await bridge.execute({
    browserId: "cdp:unknown",
    browserGeneration: 1,
    sessionId: "session-1",
    command: LIST_COMMAND,
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error?.code, "backend_unavailable");
  assert.equal(sentExecuteRequests().length, 0);
});

test("扩展命令超时：取消请求也带扩展的 id 与代次", async () => {
  const { bridge, sentExecuteRequests } = await createHarness({ timeoutMs: 10 });
  const outcome = await bridge.execute({
    browserId: EXTENSION_BROWSER_ID,
    browserGeneration: 2,
    sessionId: "session-1",
    command: { method: "navigate", url: "https://example.com/" },
  });
  assert.equal(outcome.error?.code, "timeout");
  assert.deepEqual(
    sentExecuteRequests().map((request) => [
      request.browserId,
      request.browserGeneration,
      request.command.method,
    ]),
    [
      [EXTENSION_BROWSER_ID, 2, "navigate"],
      [EXTENSION_BROWSER_ID, 2, "cancelRequest"],
    ],
  );
});

test("list() 把 main 返回的扩展描述并进发现列表", async () => {
  const { bridge, iab, extensionDescriptors } = await createHarness();
  const extension: BrowserBackendDescriptor = {
    id: EXTENSION_BROWSER_ID,
    generation: 1,
    type: "extension",
    name: "Google Chrome (test)",
    capabilities: {},
  };
  extensionDescriptors.push(extension);
  assert.deepEqual(await bridge.list(), [iab, extension]);
});

test("list() 往返超时按空列表结算，只留内置浏览器", async () => {
  const bridge = createBrowserControlMainBridge({ postToMain: () => {}, listTimeoutMs: 10 });
  const descriptors = await bridge.list();
  assert.equal(descriptors.length, 1);
  assert.equal(descriptors[0]?.type, "iab");
});
