import type { SpawnOptions } from "node:child_process";
import type { ProcessProbe } from "../device/process-probe.js";
import type { BashFileOutput } from "./bash-file-output.js";
import type { ZCodeToolExecResource } from "@zcode/shared";
import type { NetworkEgressEnvPolicy } from "../network/subprocess-env.js";
import type { ResolvedSpawnCommand } from "./execution-command.js";
import type {
  BackgroundExecutionSnapshot,
  BackgroundExecutionStartResult,
  ExecutionResult,
  ExecutionRunOptions,
  ExecutionShellDialect,
} from "@zcode/contracts";

export interface ExitState {
  code?: number;
  signal?: string;
  error?: Error;
}

export interface BackgroundTaskRecord extends BackgroundExecutionSnapshot {
  sessionId?: string;
  isBash: boolean;
  legacyOutputEncoding: string | null;
  lastOutputBytes?: number;
  lastOutputAt?: Date;
  lastProbeCpuTimeMs?: number;
  completion: Promise<BackgroundExecutionSnapshot>;
  controller: AbortController;
  externalAbort?: () => void;
  resolveCompletion: (snapshot: BackgroundExecutionSnapshot) => void;
}

export interface ExecutionOutputPaths {
  outputPath?: string;
  stderrPersistedOutputPath?: string;
  stdoutPersistedOutputPath?: string;
}

export interface InternalExecutionRunOptions extends ExecutionRunOptions {
  preparedBashOutput?: PreparedBashOutput;
  onOutputEncodingResolved?: (encoding: string | null) => void;
  /** Bash 移交时停止前台预览并重启文件 watchdog；不复制进程或输出。 */
  bashLifecycle?: {
    isBackgrounded: () => boolean;
    onBackgrounded?: () => void;
    onExit?: () => void;
  };
  onPersistedLimit?: () => void;
  sharePersistedOutputLimitAcrossStreams?: boolean;
  shouldStopOnPersistedLimit?: () => boolean;
  shouldRetainExecutionAfterRootExit?: () => boolean;
}

export interface PreparedBashOutput {
  file: BashFileOutput;
  legacyOutputEncoding: string | null;
  /** 准备与执行交接期间仍由 close() 等待，执行接管后释放准备记录。 */
  releasePreparation: () => void;
}

export type BashBackgroundLifecycleMode = "explicit" | "auto_on_timeout";

export type BashBackgroundLifecycleResult =
  | {
      kind: "foreground";
      result: ExecutionResult;
    }
  | {
      kind: "backgrounded";
      task: BackgroundExecutionStartResult;
    };

export interface PreparedChildSpawn {
  command: ResolvedSpawnCommand;
  cwdDialect: ExecutionShellDialect;
  cwdFilePath?: string;
  spawnOptions: SpawnOptions;
}

export interface ActiveExecutionRecord {
  completion: Promise<void>;
  resolveCompletion: () => void;
  stop: (reason: StopReason) => void;
}

export interface NodeExecutionAdapterOptions {
  onToolExecResource?: (sample: ZCodeToolExecResource) => void;
  outputRootDir?: string;
  /** 仅 Bash 输出优先使用的临时父目录；不可用时复用 outputRootDir。 */
  bashOutputTempDir?: string;
  /** 前台静默保底看门狗的轮询间隔上限（ms），默认 1000ms。 */
  idleCheckIntervalMs?: number;
  maxPersistedOutputBytes?: number;
  network?: NetworkEgressEnvPolicy;
  platform?: NodeJS.Platform;
  processEnv?: NodeJS.ProcessEnv;
  /** 可选注入的进程探针（单测确定性验证用）；生产默认按需复用 createProcessProbe。 */
  processProbe?: Pick<ProcessProbe, "sampleProcessTrees" | "treeScope">;
  progressIntervalMs?: number;
  progressTailBytes?: number;
  progressThresholdMs?: number;
}

export type OutputPersistenceMode = "none" | "on_truncate" | "always";

export type StopReason = "timeout" | "idle_timeout" | "cancelled" | "output_limit";
