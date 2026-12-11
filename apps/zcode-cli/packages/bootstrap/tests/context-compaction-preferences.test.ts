import { describe, expect, it } from "vitest";
import {
  agentGuardrailsSettingsSchema,
  appSettingsPatchSchema,
  appSettingsSchema,
  contextCompactionSettingsSchema,
  DEFAULT_AGENT_GUARDRAILS,
  DEFAULT_CONTEXT_COMPACTION,
  isContextCompactionDefault,
  zcodeProtocolMethods,
  zcodeSessionRuntimePreferencesResultSchema,
  type ContextCompactionSettings,
  type ZCodeWorkspaceRef,
} from "@zcode/shared";
import type { ProjectId, SessionId } from "@zcode/contracts";
import { createSqliteSessionStore } from "@zcode/adapters/storage";
import type { ZCodeAppOptions } from "../src/app/types.js";
import { runtimeConfigLogContext } from "../src/app/runtime-config.js";
import { ZCodeProtocolAgentServer } from "../src/zcode-protocol/server.js";
import { answerReplyLanguageRequest } from "./helpers/fake-host-requests.js";
import { createFakeApp } from "./helpers/fake-zcode-app.js";

// 上下文压缩的配置契约（apps/zcode-cli/docs/design/v2/compact/antigravity-style-compaction.md
// 第 2 节、7.1、7.5）：缺省即既有行为，越界值和未知字段整体拒绝，全为默认值时 Host 不下发。

// 九个字段各给一个非默认值，其余字段留默认：任何一个字段离开默认值，Host 就要下发。
const NON_DEFAULT_VALUES: readonly [string, unknown][] = [
  ["autoCompactEnabled", false],
  ["autoCompactThresholdMode", "percent"],
  ["autoCompactThresholdPercent", 70],
  ["autoCompactThresholdTokens", 100_000],
  ["microcompactEnabled", true],
  ["microcompactThresholdRatio", 0.7],
  ["microcompactKeepRecentToolResults", 3],
  ["archiveTranscriptOnCompact", false],
  ["customCompactInstructions", "保留已验证的接口签名"],
];

const VALID_BOUNDARIES: readonly [string, Record<string, unknown>][] = [
  ["threshold mode percent", { autoCompactThresholdMode: "percent" }],
  ["threshold mode tokens", { autoCompactThresholdMode: "tokens" }],
  ["threshold percent at the lower bound", { autoCompactThresholdPercent: 30 }],
  ["threshold percent at the upper bound", { autoCompactThresholdPercent: 100 }],
  ["threshold tokens at the lower bound", { autoCompactThresholdTokens: 16_000 }],
  ["threshold tokens at the upper bound", { autoCompactThresholdTokens: 1_000_000 }],
  ["microcompact ratio at the lower bound", { microcompactThresholdRatio: 0.3 }],
  ["microcompact ratio at the upper bound", { microcompactThresholdRatio: 0.95 }],
  ["keep recent count at the lower bound", { microcompactKeepRecentToolResults: 1 }],
  ["keep recent count at the upper bound", { microcompactKeepRecentToolResults: 20 }],
  ["instructions at the length limit", { customCompactInstructions: "x".repeat(2000) }],
];

const INVALID_VALUES: readonly [string, unknown][] = [
  ["threshold mode outside the enum", { autoCompactThresholdMode: "absolute" }],
  ["threshold percent below range", { autoCompactThresholdPercent: 29 }],
  ["threshold percent above range", { autoCompactThresholdPercent: 101 }],
  ["threshold percent fraction", { autoCompactThresholdPercent: 85.5 }],
  ["threshold percent as string", { autoCompactThresholdPercent: "85" }],
  ["threshold tokens below range", { autoCompactThresholdTokens: 15_999 }],
  ["threshold tokens above range", { autoCompactThresholdTokens: 1_000_001 }],
  ["threshold tokens fraction", { autoCompactThresholdTokens: 140_000.5 }],
  ["threshold tokens not finite", { autoCompactThresholdTokens: Number.POSITIVE_INFINITY }],
  ["microcompact ratio below range", { microcompactThresholdRatio: 0.29 }],
  ["microcompact ratio above range", { microcompactThresholdRatio: 0.951 }],
  ["microcompact ratio as string", { microcompactThresholdRatio: "0.7" }],
  ["keep recent count below range", { microcompactKeepRecentToolResults: 0 }],
  ["keep recent count above range", { microcompactKeepRecentToolResults: 21 }],
  ["keep recent count fraction", { microcompactKeepRecentToolResults: 5.5 }],
  ["instructions over the length limit", { customCompactInstructions: "x".repeat(2001) }],
  ["instructions as number", { customCompactInstructions: 1 }],
  ["auto compact switch as string", { autoCompactEnabled: "false" }],
  ["microcompact switch as number", { microcompactEnabled: 0 }],
  ["archive switch as string", { archiveTranscriptOnCompact: "true" }],
  ["unknown key", { autoCompactThreshholdPercent: 85 }],
  ["unknown key next to a valid one", { autoCompactEnabled: false, extra: true }],
  ["block as null", null],
  ["block as array", []],
];

const keysOf = (patch: unknown): string[] =>
  patch !== null && typeof patch === "object" ? Object.keys(patch) : [];

describe("contextCompactionSettingsSchema", () => {
  it("fills defaults equal to the shipped default object", () => {
    expect(contextCompactionSettingsSchema.parse({})).toEqual(DEFAULT_CONTEXT_COMPACTION);
    expect(contextCompactionSettingsSchema.parse(DEFAULT_CONTEXT_COMPACTION)).toEqual(
      DEFAULT_CONTEXT_COMPACTION,
    );
    // 默认值里没有 microcompactThresholdRatio：缺省时运行时按 0.9，设置文件不写这一项。
    expect("microcompactThresholdRatio" in DEFAULT_CONTEXT_COMPACTION).toBe(false);
  });

  it("keeps microcompactThresholdRatio absent unless it is set explicitly", () => {
    expect(contextCompactionSettingsSchema.parse({}).microcompactThresholdRatio).toBeUndefined();
    expect(
      contextCompactionSettingsSchema.parse({ microcompactThresholdRatio: 0.7 })
        .microcompactThresholdRatio,
    ).toBe(0.7);
  });

  it.each(NON_DEFAULT_VALUES)(
    "keeps %s as given and fills the other eight fields",
    (field, value) => {
      expect(contextCompactionSettingsSchema.parse({ [field]: value })).toEqual({
        ...DEFAULT_CONTEXT_COMPACTION,
        [field]: value,
      });
    },
  );

  it.each(VALID_BOUNDARIES)("accepts %s", (_label, patch) => {
    expect(contextCompactionSettingsSchema.parse(patch)).toMatchObject(patch);
  });

  it.each(INVALID_VALUES)("rejects %s", (_label, patch) => {
    expect(contextCompactionSettingsSchema.safeParse(patch).success).toBe(false);
  });

  it("gives every field an accepted and a rejected example", () => {
    const all = contextCompactionSettingsSchema.parse(Object.fromEntries(NON_DEFAULT_VALUES));

    expect(all).toEqual({
      ...DEFAULT_CONTEXT_COMPACTION,
      ...Object.fromEntries(NON_DEFAULT_VALUES),
    });
    expect(Object.keys(all)).toHaveLength(9);
    // NON_DEFAULT_VALUES 一字段一行，正好覆盖九个字段，不多不少。
    expect(new Set(NON_DEFAULT_VALUES.map(([field]) => field))).toEqual(new Set(Object.keys(all)));

    const accepted = new Set([
      ...NON_DEFAULT_VALUES.map(([field]) => field),
      ...VALID_BOUNDARIES.flatMap(([, patch]) => Object.keys(patch)),
    ]);
    const rejected = new Set(INVALID_VALUES.flatMap(([, patch]) => keysOf(patch)));
    for (const field of Object.keys(all)) {
      expect(accepted.has(field), `${field} has no accepted example`).toBe(true);
      expect(rejected.has(field), `${field} has no rejected example`).toBe(true);
    }
  });

  it("treats a missing block and an all-default block as default", () => {
    expect(isContextCompactionDefault(undefined)).toBe(true);
    expect(isContextCompactionDefault(DEFAULT_CONTEXT_COMPACTION)).toBe(true);
    expect(isContextCompactionDefault(contextCompactionSettingsSchema.parse({}))).toBe(true);
    // 逐项显式写出默认值，与缺席等价。
    const explicit = contextCompactionSettingsSchema.parse({
      autoCompactEnabled: true,
      autoCompactThresholdMode: "default",
      autoCompactThresholdPercent: 85,
      autoCompactThresholdTokens: 140_000,
      microcompactEnabled: false,
      microcompactKeepRecentToolResults: 5,
      archiveTranscriptOnCompact: true,
      customCompactInstructions: "",
    });

    expect(isContextCompactionDefault(explicit)).toBe(true);
  });

  it.each(NON_DEFAULT_VALUES)(
    "reports non-default as soon as %s leaves its default",
    (field, value) => {
      expect(
        isContextCompactionDefault(contextCompactionSettingsSchema.parse({ [field]: value })),
      ).toBe(false);
    },
  );

  it("reports non-default for a ratio written out explicitly, even when it is 0.9", () => {
    const parsed = contextCompactionSettingsSchema.parse({ microcompactThresholdRatio: 0.9 });

    expect(isContextCompactionDefault(parsed)).toBe(false);
  });
});

describe("contextCompaction on the runtime preferences response", () => {
  it("adds no field when the Host does not send it", () => {
    const parsed = zcodeSessionRuntimePreferencesResultSchema.parse({
      nativeSearchEnhancementsEnabled: true,
    });

    expect(parsed.contextCompaction).toBeUndefined();
    // 旧 Host 的响应解析之后仍然没有这个键，转发给 CLI 的字节与加入前一致。
    expect(JSON.stringify(parsed)).not.toContain("contextCompaction");
  });

  it("returns a non-default block the Host sends as-is", () => {
    const block = contextCompactionSettingsSchema.parse({
      autoCompactThresholdMode: "percent",
      autoCompactThresholdPercent: 70,
      microcompactEnabled: true,
      microcompactThresholdRatio: 0.65,
      customCompactInstructions: "  保留已验证的接口签名  ",
    });

    const parsed = zcodeSessionRuntimePreferencesResultSchema.parse({
      nativeSearchEnhancementsEnabled: true,
      contextCompaction: block,
    });

    // 原样下发：数值与文本（含首尾空白）都不被改写。
    expect(parsed.contextCompaction).toEqual(block);
  });

  it("fills defaults for a partial block and rejects an invalid one", () => {
    const parsed = zcodeSessionRuntimePreferencesResultSchema.parse({
      nativeSearchEnhancementsEnabled: true,
      contextCompaction: { microcompactEnabled: true },
    });

    expect(parsed.contextCompaction).toEqual({
      ...DEFAULT_CONTEXT_COMPACTION,
      microcompactEnabled: true,
    });

    const invalid: unknown[] = [
      { autoCompactThresholdPercent: 120 },
      { microcompactThresholdRatio: 1 },
      { unknownKey: true },
    ];
    for (const contextCompaction of invalid) {
      expect(
        zcodeSessionRuntimePreferencesResultSchema.safeParse({
          nativeSearchEnhancementsEnabled: true,
          contextCompaction,
        }).success,
      ).toBe(false);
    }
  });

  it("keeps two different blocks independent of each other", () => {
    const parseBlock = (contextCompaction: unknown) =>
      zcodeSessionRuntimePreferencesResultSchema.parse({
        nativeSearchEnhancementsEnabled: true,
        contextCompaction,
      }).contextCompaction;

    const byPercent = parseBlock({
      autoCompactThresholdMode: "percent",
      autoCompactThresholdPercent: 60,
    });
    const byTokens = parseBlock({
      autoCompactThresholdMode: "tokens",
      autoCompactThresholdTokens: 90_000,
    });

    expect(byPercent).toMatchObject({
      autoCompactThresholdMode: "percent",
      autoCompactThresholdPercent: 60,
      autoCompactThresholdTokens: 140_000,
    });
    expect(byTokens).toMatchObject({
      autoCompactThresholdMode: "tokens",
      autoCompactThresholdTokens: 90_000,
      autoCompactThresholdPercent: 85,
    });
    expect(isContextCompactionDefault(byPercent)).toBe(false);
    expect(isContextCompactionDefault(byTokens)).toBe(false);
  });
});

describe("contextCompaction on app settings", () => {
  it("fills a default block for settings saved before the field existed", () => {
    const parsed = appSettingsSchema.parse({});

    expect(parsed.contextCompaction).toEqual(DEFAULT_CONTEXT_COMPACTION);
    // 每次解析返回独立副本，改写某个设置对象不会污染共享的默认值。
    expect(parsed.contextCompaction).not.toBe(DEFAULT_CONTEXT_COMPACTION);
    expect(appSettingsSchema.parse({}).contextCompaction).not.toBe(parsed.contextCompaction);
  });

  it("parses an absent block and an explicit default block to the same settings", () => {
    expect(appSettingsSchema.parse({ taskAutoArchiveEnabled: true })).toEqual(
      appSettingsSchema.parse({
        taskAutoArchiveEnabled: true,
        contextCompaction: DEFAULT_CONTEXT_COMPACTION,
      }),
    );
  });

  it("leaves the agentGuardrails block next to it untouched", () => {
    const parsed = appSettingsSchema.parse({
      agentGuardrails: { blockSubagents: true },
      contextCompaction: { autoCompactThresholdMode: "tokens" },
    });

    expect(parsed.agentGuardrails).toEqual(
      agentGuardrailsSettingsSchema.parse({ blockSubagents: true }),
    );
    expect(parsed.agentGuardrails).toEqual({ ...DEFAULT_AGENT_GUARDRAILS, blockSubagents: true });
    expect(parsed.contextCompaction.autoCompactThresholdMode).toBe("tokens");
  });

  it("round-trips a saved block and rejects an invalid one", () => {
    const saved = {
      autoCompactThresholdMode: "tokens" as const,
      autoCompactThresholdTokens: 120_000,
      microcompactThresholdRatio: 0.7,
    };

    expect(appSettingsSchema.parse({ contextCompaction: saved }).contextCompaction).toEqual(
      contextCompactionSettingsSchema.parse(saved),
    );
    expect(
      appSettingsSchema.safeParse({ contextCompaction: { autoCompactThresholdTokens: 1 } }).success,
    ).toBe(false);
  });

  it("lets a patch omit the block and validates it when present", () => {
    const omitted = appSettingsPatchSchema.safeParse({});

    expect(omitted.success).toBe(true);
    if (omitted.success) expect(omitted.data.contextCompaction).toBeUndefined();
    expect(
      appSettingsPatchSchema.safeParse({ contextCompaction: { microcompactEnabled: true } })
        .success,
    ).toBe(true);
    expect(
      appSettingsPatchSchema.safeParse({
        contextCompaction: { microcompactEnabled: true, unknownKey: true },
      }).success,
    ).toBe(false);
    expect(
      appSettingsPatchSchema.safeParse({ contextCompaction: { microcompactThresholdRatio: 1 } })
        .success,
    ).toBe(false);
  });

  it("drops the ratio back to the default when a patch saves the block without it", () => {
    // 整块读写：补丁里不带 microcompactThresholdRatio，就是回到缺省的 0.9。
    const patch = appSettingsPatchSchema.parse({
      contextCompaction: { microcompactEnabled: true },
    });

    expect(patch.contextCompaction).toEqual({
      ...DEFAULT_CONTEXT_COMPACTION,
      microcompactEnabled: true,
    });
  });
});

// ---------------------------------------------------------------------------
// 票 07：设置经协议进入 Runtime 配置（antigravity-style-compaction.md 7.3、7.4）。
// Host 下发的整块按映射表变成 compact 覆盖项；不下发时不写这个键，Runtime 配置与改动前一致。
// ---------------------------------------------------------------------------

const wiringWorkspace: ZCodeWorkspaceRef = {
  workspacePath: "/workspace/app",
  workspaceKey: "/workspace/app",
};

type PreferencesScope = "runtime-materialization" | "user-execution";

interface HostRuntimePreferences {
  nativeSearchEnhancementsEnabled: boolean;
  contextCompaction?: ContextCompactionSettings;
}

type ProtocolMessage = Parameters<ZCodeProtocolAgentServer["handleMessage"]>[0];

async function protocolResult(server: ZCodeProtocolAgentServer, message: ProtocolMessage) {
  const response = await server.handleMessage(message);
  if (!response || !("result" in response)) {
    throw new Error("Expected protocol success response: " + JSON.stringify(response));
  }
  return response.result as Record<string, unknown>;
}

/** 协议服务创建 App 时给出的选项；`providerRegistry` 由服务自己补，不在这份选项里。 */
type AppOptionsFromServer = Omit<ZCodeAppOptions, "providerRegistry">;

/** createFakeApp 的参数声明成了完整的 ZCodeAppOptions，但它只读 providerRegistry 以外的字段。 */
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
      // 创建会话时服务总会带选项；不带就是服务端的契约变了，让用例直接失败。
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

/** Host 下发的是整块：两个取值不同的会话各用一块。 */
const BY_PERCENT: ContextCompactionSettings = contextCompactionSettingsSchema.parse({
  autoCompactThresholdMode: "percent",
  autoCompactThresholdPercent: 60,
  customCompactInstructions: "  保留已验证的接口签名  ",
});
const BY_TOKENS: ContextCompactionSettings = contextCompactionSettingsSchema.parse({
  autoCompactThresholdMode: "tokens",
  autoCompactThresholdTokens: 50_000,
  archiveTranscriptOnCompact: false,
});
/** 两块各自的映射结果。 */
const PERCENT_CONFIG = { thresholdPercentOverride: 60, customInstructions: "保留已验证的接口签名" };
const TOKENS_CONFIG = { thresholdTokensOverride: 50_000, archiveTranscript: false };

describe("contextCompaction wiring into the runtime config", () => {
  it("maps the block the Host sends into compact overrides and adds no key otherwise", async () => {
    let contextCompaction: ContextCompactionSettings | undefined = BY_PERCENT;
    const { server, createdAppOptions } = startServer();
    attachRuntimePreferencesResponder(server, () => ({
      nativeSearchEnhancementsEnabled: false,
      contextCompaction,
    }));

    await createSession(server, 1);
    // 旧 Host：响应里没有这个字段。
    contextCompaction = undefined;
    await createSession(server, 2);
    // 全为默认值：Host 自己不会下发；万一下发，映射结果为空。
    contextCompaction = DEFAULT_CONTEXT_COMPACTION;
    await createSession(server, 3);

    expect(createdAppOptions.map((options) => options.runtimeConfig?.compact)).toEqual([
      PERCENT_CONFIG,
      undefined,
      undefined,
    ]);
    // 没有覆盖项时不写 compact 这个键，Runtime 配置与改动前一致。
    for (const options of createdAppOptions.slice(1)) {
      expect(options.runtimeConfig ?? {}).not.toHaveProperty("compact");
    }
  });

  it.each([
    ["default", undefined],
    ["percent", { thresholdPercentOverride: 70 }],
    ["tokens", { thresholdTokensOverride: 90_000 }],
  ] as const)("maps threshold mode %s onto its own override", async (mode, expected) => {
    // 百分比与固定 token 都给了值：由阈值模式决定哪一个进入 Runtime 配置。
    const contextCompaction = contextCompactionSettingsSchema.parse({
      autoCompactThresholdMode: mode,
      autoCompactThresholdPercent: 70,
      autoCompactThresholdTokens: 90_000,
    });
    const { server, createdAppOptions } = startServer();
    attachRuntimePreferencesResponder(server, () => ({
      nativeSearchEnhancementsEnabled: false,
      contextCompaction,
    }));

    await createSession(server, 1);

    if (expected === undefined) {
      expect(createdAppOptions[0]?.runtimeConfig ?? {}).not.toHaveProperty("compact");
    } else {
      expect(createdAppOptions[0]?.runtimeConfig?.compact).toEqual(expected);
    }
  });

  it("gives two sessions with different settings their own compact config", async () => {
    const blocks = [BY_PERCENT, BY_TOKENS];
    let requests = 0;
    const { server, createdAppOptions } = startServer();
    const scopes = attachRuntimePreferencesResponder(server, () => {
      const contextCompaction = blocks[requests];
      requests += 1;
      return { nativeSearchEnhancementsEnabled: false, contextCompaction };
    });

    await createSession(server, 1);
    await createSession(server, 2);

    // 每个会话物化时各读一次 Host，拿到的是各自的设置块。
    expect(scopes).toEqual(["runtime-materialization", "runtime-materialization"]);
    expect(createdAppOptions.map((options) => options.runtimeConfig?.compact)).toEqual([
      PERCENT_CONFIG,
      TOKENS_CONFIG,
    ]);
    // 各自只带自己的覆盖项：会话 A 没有固定 token 阈值，会话 B 没有自定义指令。
    expect(createdAppOptions[0]?.runtimeConfig?.compact).not.toHaveProperty(
      "thresholdTokensOverride",
    );
    expect(createdAppOptions[1]?.runtimeConfig?.compact).not.toHaveProperty("customInstructions");
  });

  it("lets a forked session take over the parent's compaction config without asking the Host", async () => {
    const store = await createSqliteSessionStore({ dbPath: ":memory:" });
    try {
      let parentSessionId = "" as SessionId;
      const { server, createdAppOptions } = startServer({
        sessionStore: store,
        createZCodeApp: (options) =>
          createFakeApp(asFakeAppOptions(options), {
            forkFromCheckpoint: async (target) => {
              const forkedSessionId = "sess_compaction_fork" as SessionId;
              // 与 core 的 fork 契约一致：返回之前子会话已经落库，登记时按生产语义回读。
              if (!(await store.getSession(forkedSessionId))) {
                await store.createSession({
                  id: forkedSessionId,
                  parentID: parentSessionId,
                  projectID: "project_compaction_fork" as ProjectId,
                  slug: "compaction-fork",
                  directory: wiringWorkspace.workspacePath,
                  path: wiringWorkspace.workspacePath,
                  title: "Compaction fork",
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
      const blocks = [BY_PERCENT, BY_TOKENS];
      let requests = 0;
      const scopes = attachRuntimePreferencesResponder(server, () => {
        const contextCompaction = blocks[requests];
        requests += 1;
        return { nativeSearchEnhancementsEnabled: false, contextCompaction };
      });

      const created = await createSession(server, 1);
      parentSessionId = (created.session as { sessionId: string }).sessionId as SessionId;
      if (!(await store.getSession(parentSessionId))) {
        await store.createSession({
          id: parentSessionId,
          projectID: "project_compaction_fork" as ProjectId,
          slug: "compaction-parent",
          directory: wiringWorkspace.workspacePath,
          path: wiringWorkspace.workspacePath,
          title: "Compaction parent",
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

      expect(forked.forkedSessionId).toBe("sess_compaction_fork");
      expect(scopes).toEqual(["runtime-materialization"]);
      expect(createdAppOptions).toHaveLength(2);
      expect(createdAppOptions[0]?.runtimeConfig?.compact).toEqual(PERCENT_CONFIG);
      // 旁路（fork）会话沿用父会话的值，没有改用 Host 现在会给出的 BY_TOKENS。
      expect(createdAppOptions[1]?.runtimeConfig?.compact).toEqual(PERCENT_CONFIG);
      expect(createdAppOptions[1]?.runtimeConfig?.compact).not.toHaveProperty(
        "thresholdTokensOverride",
      );
    } finally {
      store.close();
    }
  });
});

describe("runtimeConfigLogContext for compaction", () => {
  it("reports whether a compaction override is configured", () => {
    type RuntimeConfig = Parameters<typeof runtimeConfigLogContext>[0];

    expect(
      runtimeConfigLogContext(
        { compact: { archiveTranscript: false } } as RuntimeConfig,
        wiringWorkspace.workspacePath,
      ),
    ).toMatchObject({ contextCompactionConfigured: true });
    expect(
      runtimeConfigLogContext({} as RuntimeConfig, wiringWorkspace.workspacePath),
    ).toMatchObject({ contextCompactionConfigured: false });
  });
});
