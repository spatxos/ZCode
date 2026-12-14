import { describe, expect, it } from "vitest";
import {
  appSettingsPatchSchema,
  appSettingsSchema,
  bashIdleTimeoutSettingsSchema,
  DEFAULT_AGENT_GUARDRAILS,
  DEFAULT_BASH_IDLE_TIMEOUT,
  isBashIdleTimeoutInactive,
  zcodeProtocolMethods,
  zcodeSessionRuntimePreferencesResultSchema,
  type BashIdleTimeoutSettings,
  type ZCodeWorkspaceRef,
} from "@zcode/shared";
import type { ProjectId, SessionId } from "@zcode/contracts";
import { createSqliteSessionStore } from "@zcode/adapters/storage";
import {
  DEFAULT_BASH_MAX_TIMEOUT_MS,
  DEFAULT_BASH_TIMEOUT_MS,
  resolveSessionBashTimeoutPolicy,
} from "@zcode/core";
import type { ZCodeAppOptions } from "../src/app/types.js";
import { runtimeConfigLogContext } from "../src/app/runtime-config.js";
import { ZCodeProtocolAgentServer } from "../src/zcode-protocol/server.js";
import { answerReplyLanguageRequest } from "./helpers/fake-host-requests.js";
import { createFakeApp } from "./helpers/fake-zcode-app.js";

// 前台 Bash 无输出静默保底的配置契约（apps/zcode-cli/docs/design/v2/tool/04-bash.md
// 「运行态健康诊断与前台静默保底」）：缺省即关闭，越界值和未知字段整体拒绝，关闭时 Host 不下发，
// 阈值来源优先级为 显式 runtimeConfig 策略 > 已开启的设置块 > 环境变量。

const VALID_BOUNDARIES: readonly [string, unknown][] = [
  ["switch on", { enabled: true }],
  ["switch off", { enabled: false }],
  ["threshold at the lower bound", { thresholdSeconds: 30 }],
  ["threshold at the upper bound", { thresholdSeconds: 3600 }],
];

const INVALID_VALUES: readonly [string, unknown][] = [
  ["threshold below range", { thresholdSeconds: 29 }],
  ["threshold above range", { thresholdSeconds: 3601 }],
  ["threshold fraction", { thresholdSeconds: 300.5 }],
  ["threshold as string", { thresholdSeconds: "300" }],
  ["threshold not finite", { thresholdSeconds: Number.POSITIVE_INFINITY }],
  ["switch as string", { enabled: "false" }],
  ["switch as number", { enabled: 0 }],
  ["unknown key", { thresholdSecond: 300 }],
  ["unknown key next to a valid one", { enabled: true, extra: true }],
  ["block as null", null],
  ["block as array", []],
];

describe("bashIdleTimeoutSettingsSchema", () => {
  it("fills defaults equal to the shipped default object", () => {
    expect(bashIdleTimeoutSettingsSchema.parse({})).toEqual(DEFAULT_BASH_IDLE_TIMEOUT);
    expect(bashIdleTimeoutSettingsSchema.parse(DEFAULT_BASH_IDLE_TIMEOUT)).toEqual(
      DEFAULT_BASH_IDLE_TIMEOUT,
    );
    // 默认关闭：升级后行为与加入前一致。
    expect(DEFAULT_BASH_IDLE_TIMEOUT.enabled).toBe(false);
  });

  it("fills the missing sibling field", () => {
    expect(bashIdleTimeoutSettingsSchema.parse({ enabled: true })).toEqual({
      enabled: true,
      thresholdSeconds: DEFAULT_BASH_IDLE_TIMEOUT.thresholdSeconds,
    });
    expect(bashIdleTimeoutSettingsSchema.parse({ thresholdSeconds: 120 })).toEqual({
      enabled: false,
      thresholdSeconds: 120,
    });
  });

  it.each(VALID_BOUNDARIES)("accepts %s", (_label, patch) => {
    expect(bashIdleTimeoutSettingsSchema.parse(patch)).toMatchObject(patch);
  });

  it.each(INVALID_VALUES)("rejects %s", (_label, patch) => {
    expect(bashIdleTimeoutSettingsSchema.safeParse(patch).success).toBe(false);
  });

  it("treats an absent or disabled block as inactive", () => {
    expect(isBashIdleTimeoutInactive(undefined)).toBe(true);
    expect(isBashIdleTimeoutInactive({ enabled: false, thresholdSeconds: 120 })).toBe(true);
    expect(isBashIdleTimeoutInactive({ enabled: true, thresholdSeconds: 120 })).toBe(false);
  });
});

describe("bashIdleTimeout on app settings", () => {
  it("fills a default block for settings saved before the field existed", () => {
    const parsed = appSettingsSchema.parse({});

    expect(parsed.bashIdleTimeout).toEqual(DEFAULT_BASH_IDLE_TIMEOUT);
    // 每次解析返回独立副本，改写某个设置对象不会污染共享的默认值。
    expect(parsed.bashIdleTimeout).not.toBe(DEFAULT_BASH_IDLE_TIMEOUT);
    expect(appSettingsSchema.parse({}).bashIdleTimeout).not.toBe(parsed.bashIdleTimeout);
  });

  it("parses an absent block and an explicit default block to the same settings", () => {
    expect(appSettingsSchema.parse({ taskAutoArchiveEnabled: true })).toEqual(
      appSettingsSchema.parse({
        taskAutoArchiveEnabled: true,
        bashIdleTimeout: DEFAULT_BASH_IDLE_TIMEOUT,
      }),
    );
  });

  it("leaves the agentGuardrails and contextCompaction blocks next to it untouched", () => {
    const parsed = appSettingsSchema.parse({
      agentGuardrails: { blockSubagents: true },
      bashIdleTimeout: { enabled: true },
    });

    expect(parsed.agentGuardrails).toEqual({ ...DEFAULT_AGENT_GUARDRAILS, blockSubagents: true });
    // 只开静默保底不会打开任何 agentGuardrails 开关。
    expect(parsed.agentGuardrails.blockSubagents).toBe(true);
    expect(parsed.bashIdleTimeout.enabled).toBe(true);
  });

  it("round-trips a saved block and rejects an invalid one", () => {
    const saved = { enabled: true, thresholdSeconds: 480 };

    expect(appSettingsSchema.parse({ bashIdleTimeout: saved }).bashIdleTimeout).toEqual(
      bashIdleTimeoutSettingsSchema.parse(saved),
    );
    expect(appSettingsSchema.safeParse({ bashIdleTimeout: { thresholdSeconds: 5 } }).success).toBe(
      false,
    );
  });

  it("lets a patch omit the block and validates it when present", () => {
    const omitted = appSettingsPatchSchema.safeParse({});

    expect(omitted.success).toBe(true);
    if (omitted.success) expect(omitted.data.bashIdleTimeout).toBeUndefined();
    expect(appSettingsPatchSchema.safeParse({ bashIdleTimeout: { enabled: true } }).success).toBe(
      true,
    );
    expect(
      appSettingsPatchSchema.safeParse({
        bashIdleTimeout: { enabled: true, unknownKey: true },
      }).success,
    ).toBe(false);
    expect(
      appSettingsPatchSchema.safeParse({ bashIdleTimeout: { thresholdSeconds: 3601 } }).success,
    ).toBe(false);
  });
});

describe("zcodeSessionRuntimePreferencesResultSchema.bashIdleTimeout", () => {
  it("accepts an old Host response without the field and validates it when present", () => {
    // 与旧 Host 的响应一致：只有必填的 nativeSearchEnhancementsEnabled，没有这个字段。
    const omitted = zcodeSessionRuntimePreferencesResultSchema.safeParse({
      nativeSearchEnhancementsEnabled: true,
    });

    expect(omitted.success).toBe(true);
    if (omitted.success) expect(omitted.data.bashIdleTimeout).toBeUndefined();

    const parsed = zcodeSessionRuntimePreferencesResultSchema.parse({
      nativeSearchEnhancementsEnabled: true,
      bashIdleTimeout: { enabled: true },
    });
    expect(parsed.bashIdleTimeout).toEqual({
      enabled: true,
      thresholdSeconds: DEFAULT_BASH_IDLE_TIMEOUT.thresholdSeconds,
    });

    for (const bashIdleTimeout of [{ enabled: true, thresholdSeconds: 1 }, { unknownKey: true }]) {
      expect(
        zcodeSessionRuntimePreferencesResultSchema.safeParse({
          nativeSearchEnhancementsEnabled: true,
          bashIdleTimeout,
        }).success,
      ).toBe(false);
    }
  });
});

describe("resolveSessionBashTimeoutPolicy", () => {
  const ENV_POLICY = {
    defaultTimeoutMs: DEFAULT_BASH_TIMEOUT_MS,
    maxTimeoutMs: DEFAULT_BASH_MAX_TIMEOUT_MS,
  };

  it("keeps the environment policy untouched when the setting is absent or disabled", () => {
    expect(resolveSessionBashTimeoutPolicy({ env: {} })).toEqual(ENV_POLICY);
    expect(
      resolveSessionBashTimeoutPolicy({ env: {}, setting: DEFAULT_BASH_IDLE_TIMEOUT }),
    ).toEqual(ENV_POLICY);
    // 独立 CLI 的入口：设置块缺席时沿用环境变量。
    expect(resolveSessionBashTimeoutPolicy({ env: { BASH_IDLE_TIMEOUT_MS: "90000" } })).toEqual({
      ...ENV_POLICY,
      idleTimeoutMs: 90_000,
    });
  });

  it("lets an enabled setting override the environment idle timeout but keep the other env limits", () => {
    expect(
      resolveSessionBashTimeoutPolicy({
        env: {
          BASH_DEFAULT_TIMEOUT_MS: "30000",
          BASH_MAX_TIMEOUT_MS: "200000",
          BASH_IDLE_TIMEOUT_MS: "90000",
        },
        setting: { enabled: true, thresholdSeconds: 300 },
      }),
    ).toEqual({ defaultTimeoutMs: 30_000, maxTimeoutMs: 200_000, idleTimeoutMs: 300_000 });
  });

  it("prefers an explicit runtimeConfig policy as a whole and only fills an absent idle timeout", () => {
    const explicit = { defaultTimeoutMs: 15_000, maxTimeoutMs: 60_000 };
    // 显式策略未带静默阈值：已开启的设置块补上；环境变量整体不参与（与加入前 `??` 语义一致）。
    expect(
      resolveSessionBashTimeoutPolicy({
        env: { BASH_IDLE_TIMEOUT_MS: "90000" },
        explicit,
        setting: { enabled: true, thresholdSeconds: 120 },
      }),
    ).toEqual({ ...explicit, idleTimeoutMs: 120_000 });
    expect(
      resolveSessionBashTimeoutPolicy({
        env: { BASH_IDLE_TIMEOUT_MS: "90000" },
        explicit,
        setting: DEFAULT_BASH_IDLE_TIMEOUT,
      }),
    ).toEqual(explicit);
    // 显式策略自带阈值时最高优先。
    expect(
      resolveSessionBashTimeoutPolicy({
        env: {},
        explicit: { ...explicit, idleTimeoutMs: 45_000 },
        setting: { enabled: true, thresholdSeconds: 120 },
      }),
    ).toEqual({ ...explicit, idleTimeoutMs: 45_000 });
  });

  it("treats a non-finite threshold as disabled instead of producing NaN", () => {
    expect(
      resolveSessionBashTimeoutPolicy({
        env: {},
        setting: { enabled: true, thresholdSeconds: Number.NaN },
      }),
    ).toEqual(ENV_POLICY);
  });
});

// ---------------------------------------------------------------------------
// 设置经协议进入 Runtime 装配：Host 下发的整块作为 App 选项交给运行实例；
// 不下发时不写这个键；fork 与旁路会话沿用父记录，不再问 Host。
// ---------------------------------------------------------------------------

const wiringWorkspace: ZCodeWorkspaceRef = {
  workspacePath: "/workspace/app",
  workspaceKey: "/workspace/app",
};

type PreferencesScope = "runtime-materialization" | "user-execution";

interface HostRuntimePreferences {
  nativeSearchEnhancementsEnabled: boolean;
  bashIdleTimeout?: BashIdleTimeoutSettings;
}

type ProtocolMessage = Parameters<ZCodeProtocolAgentServer["handleMessage"]>[0];

async function protocolResult(server: ZCodeProtocolAgentServer, message: ProtocolMessage) {
  const response = await server.handleMessage(message);
  if (!response || !("result" in response)) {
    throw new Error("Expected protocol success response: " + JSON.stringify(response));
  }
  return response.result as Record<string, unknown>;
}

type AppOptionsFromServer = Omit<ZCodeAppOptions, "providerRegistry">;

const asFakeAppOptions = (options: AppOptionsFromServer | undefined): ZCodeAppOptions | undefined =>
  options as ZCodeAppOptions | undefined;

/** 记录每个会话创建 App 时拿到的选项；App 默认用假实现，只看装配参数。 */
function startServer(
  dependencies: Partial<ConstructorParameters<typeof ZCodeProtocolAgentServer>[0]> = {},
) {
  const createdAppOptions: AppOptionsFromServer[] = [];
  const server = new ZCodeProtocolAgentServer({
    cwd: wiringWorkspace.workspacePath,
    version: "test-version",
    ...dependencies,
    createZCodeApp: (options) => {
      if (!options) throw new Error("Expected app options when creating a session app");
      createdAppOptions.push(options);
      return dependencies.createZCodeApp?.(options) ?? createFakeApp(asFakeAppOptions(options));
    },
  });
  return { server, createdAppOptions };
}

/** 假 Host：应答回复语言，并按调用次序给出运行时偏好；返回收到的请求 scope。 */
function attachRuntimePreferencesResponder(
  server: ZCodeProtocolAgentServer,
  resolvePreferences: (scope: PreferencesScope) => HostRuntimePreferences,
): PreferencesScope[] {
  const scopes: PreferencesScope[] = [];
  server.setNotificationSink((message) => {
    if (answerReplyLanguageRequest(server, message)) return;
    if (
      "id" in message &&
      message.method === zcodeProtocolMethods.sessionRequestRuntimePreferences
    ) {
      const scope = (message.params as { scope: PreferencesScope }).scope;
      scopes.push(scope);
      void server.handleMessage({ id: message.id, result: resolvePreferences(scope) });
    }
  });
  return scopes;
}

const createSession = (server: ZCodeProtocolAgentServer, id: number) =>
  protocolResult(server, {
    id,
    method: zcodeProtocolMethods.sessionCreate,
    params: { workspace: wiringWorkspace },
  });

const SHORT: BashIdleTimeoutSettings = bashIdleTimeoutSettingsSchema.parse({
  enabled: true,
  thresholdSeconds: 120,
});
const LONG: BashIdleTimeoutSettings = bashIdleTimeoutSettingsSchema.parse({
  enabled: true,
  thresholdSeconds: 900,
});

describe("bashIdleTimeout wiring into the app options", () => {
  it("passes the block the Host sends and adds no key otherwise", async () => {
    let bashIdleTimeout: BashIdleTimeoutSettings | undefined = SHORT;
    const { server, createdAppOptions } = startServer();
    attachRuntimePreferencesResponder(server, () => ({
      nativeSearchEnhancementsEnabled: false,
      bashIdleTimeout,
    }));

    await createSession(server, 1);
    // 旧 Host：响应里没有这个字段。
    bashIdleTimeout = undefined;
    await createSession(server, 2);
    // 关闭：Host 自己不会下发；万一下发，原样交给运行实例，由策略映射判定为关闭。
    bashIdleTimeout = DEFAULT_BASH_IDLE_TIMEOUT;
    await createSession(server, 3);

    expect(createdAppOptions.map((options) => options.bashIdleTimeout)).toEqual([
      SHORT,
      undefined,
      DEFAULT_BASH_IDLE_TIMEOUT,
    ]);
    // 设置块不进 runtimeConfig：没有显式策略时不写 bashTimeoutPolicy 这个键，交给 env 策略 + 设置块合并。
    expect(createdAppOptions[1]?.runtimeConfig ?? {}).not.toHaveProperty("bashTimeoutPolicy");
  });

  it("gives two sessions with different settings their own block", async () => {
    const blocks = [SHORT, LONG];
    let requests = 0;
    const { server, createdAppOptions } = startServer();
    const scopes = attachRuntimePreferencesResponder(server, () => {
      const bashIdleTimeout = blocks[requests];
      requests += 1;
      return { nativeSearchEnhancementsEnabled: false, bashIdleTimeout };
    });

    await createSession(server, 1);
    await createSession(server, 2);

    // 每个会话物化时各读一次 Host，拿到的是各自的设置块。
    expect(scopes).toEqual(["runtime-materialization", "runtime-materialization"]);
    expect(createdAppOptions.map((options) => options.bashIdleTimeout)).toEqual([SHORT, LONG]);
  });

  it("lets a forked session take over the parent's block without asking the Host", async () => {
    const store = await createSqliteSessionStore({ dbPath: ":memory:" });
    try {
      let parentSessionId = "" as SessionId;
      const { server, createdAppOptions } = startServer({
        sessionStore: store,
        createZCodeApp: (options) =>
          createFakeApp(asFakeAppOptions(options), {
            forkFromCheckpoint: async (target) => {
              const forkedSessionId = "sess_bash_idle_fork" as SessionId;
              // 与 core 的 fork 契约一致：返回之前子会话已经落库，登记时按生产语义回读。
              if (!(await store.getSession(forkedSessionId))) {
                await store.createSession({
                  id: forkedSessionId,
                  parentID: parentSessionId,
                  projectID: "project_bash_idle_fork" as ProjectId,
                  slug: "bash-idle-fork",
                  directory: wiringWorkspace.workspacePath,
                  path: wiringWorkspace.workspacePath,
                  title: "Bash idle fork",
                  version: "test-version",
                  time: { created: 2, updated: 2 },
                });
              }
              return {
                checkpoint: {} as never,
                copiedMessageCount: 1,
                forkedSessionId,
                parentSessionId,
                targetMessageId: target?.targetMessageId as never,
                restoredFiles: [],
                response: "forked",
              };
            },
          }),
      });
      // Host 只在父会话物化时被问一次；之后再问会拿到另一块的值。
      const blocks = [SHORT, LONG];
      let requests = 0;
      const scopes = attachRuntimePreferencesResponder(server, () => {
        const bashIdleTimeout = blocks[requests];
        requests += 1;
        return { nativeSearchEnhancementsEnabled: false, bashIdleTimeout };
      });

      const created = await createSession(server, 1);
      parentSessionId = (created.session as { sessionId: string }).sessionId as SessionId;
      if (!(await store.getSession(parentSessionId))) {
        await store.createSession({
          id: parentSessionId,
          projectID: "project_bash_idle_fork" as ProjectId,
          slug: "bash-idle-parent",
          directory: wiringWorkspace.workspacePath,
          path: wiringWorkspace.workspacePath,
          title: "Bash idle parent",
          version: "test-version",
          time: { created: 1, updated: 1 },
        });
      }
      const forked = await protocolResult(server, {
        id: 2,
        method: zcodeProtocolMethods.sessionFork,
        params: {
          sessionId: parentSessionId,
          target: { kind: "message", messageId: "msg_assistant_0" },
        },
      });

      expect(forked.forkedSessionId).toBe("sess_bash_idle_fork");
      expect(scopes).toEqual(["runtime-materialization"]);
      expect(createdAppOptions.map((options) => options.bashIdleTimeout)).toEqual([SHORT, SHORT]);
    } finally {
      store.close();
    }
  });
});

describe("runtimeConfigLogContext for bash idle timeout", () => {
  it("reports the idle timeout threshold only when it is configured", () => {
    type RuntimeConfig = Parameters<typeof runtimeConfigLogContext>[0];

    expect(
      runtimeConfigLogContext(
        { bashTimeoutPolicy: { idleTimeoutMs: 300_000 } } as RuntimeConfig,
        wiringWorkspace.workspacePath,
      ),
    ).toMatchObject({ bashIdleTimeoutMs: 300_000 });
    const withoutIdle = runtimeConfigLogContext({} as RuntimeConfig, wiringWorkspace.workspacePath);
    expect(withoutIdle).not.toHaveProperty("bashIdleTimeoutMs");
  });
});
