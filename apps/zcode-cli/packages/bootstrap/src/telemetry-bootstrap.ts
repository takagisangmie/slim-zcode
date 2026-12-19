import type {
  AgentExecutionTelemetryPort,
  AgentStepSpanWriter,
  AgentTurnSpanWriter,
  CommandExecutionSpanWriter,
  ContextCompactionSpanWriter,
  DetachedOperationSpanWriter,
  ModelAttemptSpanWriter,
  ModelCallSpanWriter,
  ModelExecutionTelemetryPort,
  ToolExecutionSpanWriter,
} from "@zcode/contracts/telemetry";
import type { ModelStatusSink } from "@zcode/contracts/model";

const NOOP_SCOPE = {
  captureCausation: () => undefined,
  run: <T>(execute: () => T): T => execute(),
};

const NOOP_COMMAND_WRITER: CommandExecutionSpanWriter = {
  ...NOOP_SCOPE,
  finishBackgrounded() {},
  finishCancelled() {},
  finishCompleted() {},
  finishFailed() {},
  markFirstOutput() {},
  markTerminationRequested() {},
  setExitCode() {},
  setOutputBytes() {},
  setSignal() {},
  setTimedOut() {},
};

const NOOP_TOOL_WRITER: ToolExecutionSpanWriter = {
  ...NOOP_SCOPE,
  finishCancelled() {},
  finishCompleted() {},
  finishDenied() {},
  finishFailed() {},
  markPermissionRequested() {},
  setOutputBytes() {},
  setOutputTruncated() {},
  setPermissionDecision() {},
  startCommand: () => NOOP_COMMAND_WRITER,
};

const NOOP_STEP_WRITER: AgentStepSpanWriter = {
  ...NOOP_SCOPE,
  finishCancelled() {},
  finishCompleted() {},
  finishDiscarded() {},
  finishFailed() {},
};

const NOOP_TURN_WRITER: AgentTurnSpanWriter = {
  ...NOOP_SCOPE,
  finishCancelled() {},
  finishCompleted() {},
  finishFailed() {},
};

const NOOP_COMPACTION_WRITER: ContextCompactionSpanWriter = {
  ...NOOP_SCOPE,
  finishCancelled() {},
  finishCompleted() {},
  finishDiscarded() {},
  finishFailed() {},
  markFallbackSelected() {},
  setInputTokens() {},
  setOutputTokens() {},
};

const NOOP_DETACHED_WRITER: DetachedOperationSpanWriter = {
  ...NOOP_SCOPE,
  finishCancelled() {},
  finishCompleted() {},
  finishFailed() {},
  setResultType() {},
};

const NOOP_MODEL_ATTEMPT_WRITER: ModelAttemptSpanWriter = {
  ...NOOP_SCOPE,
  finishAbandoned() {},
  finishCancelled() {},
  finishCompleted() {},
  finishFailed() {},
  markFirstContent() {},
  markFirstProviderEvent() {},
  markFirstText() {},
  markStreamStalled() {},
  recordRequestObservation() {},
  setCacheReadTokens() {},
  setCacheWriteTokens() {},
  setEffectiveReasoningBudgetTokens() {},
  setEffectiveReasoningControl() {},
  setEffectiveReasoningLevel() {},
  setEffectiveReasoningState() {},
  setFinishReason() {},
  setHttpStatusCode() {},
  setInputTokens() {},
  setOutputTokens() {},
  setProviderErrorCode() {},
  setProviderErrorMessage() {},
  setProviderRequestId() {},
  setReasoningTokens() {},
  setResponseModel() {},
  setRetryAfterMs() {},
  setStreamOutputCommitted() {},
};

const NOOP_MODEL_CALL_WRITER: ModelCallSpanWriter = {
  ...NOOP_SCOPE,
  finishAbandoned() {},
  finishCancelled() {},
  finishCompleted() {},
  finishFailed() {},
  markFallbackSelected() {},
  startAttempt: () => NOOP_MODEL_ATTEMPT_WRITER,
};

export class NoopAgentExecutionTelemetry
  implements AgentExecutionTelemetryPort, ModelExecutionTelemetryPort
{
  abandonSession(): void {}
  captureCausation() {
    return undefined;
  }
  startCall(): ModelCallSpanWriter {
    return NOOP_MODEL_CALL_WRITER;
  }
  startCompaction(): ContextCompactionSpanWriter {
    return NOOP_COMPACTION_WRITER;
  }
  startDetachedOperation(): DetachedOperationSpanWriter {
    return NOOP_DETACHED_WRITER;
  }
  startStep(): AgentStepSpanWriter {
    return NOOP_STEP_WRITER;
  }
  startTool(): ToolExecutionSpanWriter {
    return NOOP_TOOL_WRITER;
  }
  startTurn(): AgentTurnSpanWriter {
    return NOOP_TURN_WRITER;
  }
}

const noopExecution = new NoopAgentExecutionTelemetry();

export interface CreateModelTelemetryOptions {
  owner?: unknown;
  sessionId?: string;
}

export interface ModelTelemetryBootstrap {
  agentExecution: AgentExecutionTelemetryPort;
  enabled: boolean;
  modelExecution: ModelExecutionTelemetryPort;
  statusSink?: ModelStatusSink;
  shutdown(): Promise<void>;
}

export function createModelTelemetry(
  _options: CreateModelTelemetryOptions = {},
): ModelTelemetryBootstrap {
  return {
    agentExecution: noopExecution,
    enabled: false,
    modelExecution: noopExecution,
    async shutdown() {},
  };
}

export async function prepareZCodeTelemetryEnv(
  env: NodeJS.ProcessEnv = process.env,
  _options: Record<string, unknown> = {},
): Promise<NodeJS.ProcessEnv> {
  return env;
}

export async function shutdownZCodeTelemetry(): Promise<void> {}

export async function shutdownPreparedModelTelemetry(): Promise<void> {}
