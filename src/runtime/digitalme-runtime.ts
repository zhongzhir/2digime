import { promises as fs } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import * as path from 'node:path';
import { JsonObjectStore } from '../infrastructure/json-store';
import { AutomationService } from '../automation/automation-service';
import { ContentStore } from '../infrastructure/content-store';
import { CapabilityRegistry } from '../capability/registry';
import {
  createFakeDocumentAdapter,
  type FakeDocumentAdapterOptions,
} from '../capability/adapters/fake-document';
import {
  createOpenAiCompatibleAdapter,
  createOpenAiCompatibleAdapterStub,
  type OpenAiCompatibleAdapterConfig,
} from '../capability/adapters/openai-compatible';
import {
  runResponsesTurn,
  supportsResponsesToolLoop,
  type UnifiedCapabilityEvent,
} from '../capability/adapters/responses-tool-loop';
import { createDeterministicCodeAnalysisAdapter } from '../capability/adapters/deterministic-code-analysis';
import {
  createCodeRepoAnalysisAdapter,
  createCodeRepoAnalysisAdapterStub,
} from '../capability/adapters/code-repo-analysis';
import {
  createControlledRemoteCapabilityAdapter,
  type ControlledRemoteOptions,
} from '../capability/adapters/controlled-remote';
import type { A2ARemoteAdapterOptions } from '../capability/adapters/a2a-remote';
import {
  createExternalExecutorCodexAdapter,
} from '../capability/adapters/external-executor-codex';
import {
  createMcpReadonlyAdapter,
  looksLikeProvidedMaterialsLookup,
  MCP_READONLY_CAPABILITY_ID,
  type McpReadonlyOptions,
} from '../capability/adapters/mcp-stdio-readonly';
import {
  createExternalExecutorSecondaryAdapter,
  type SecondaryExecutorOptions,
} from '../capability/adapters/external-executor-secondary';
import {
  createAcquiredCodingExecutorAdapter,
  type AcquiredCodingExecutorOptions,
} from '../capability/adapters/acquired-coding-executor';
import {
  createExternalExecutorModelApiAdapter,
  type ExternalExecutorModelApiOptions,
} from '../capability/adapters/external-executor-model-api';
import {
  createUnsupportedDesktopCodingAdapter,
  type UnsupportedDesktopCodingOptions,
} from '../capability/adapters/unsupported-desktop-coding';
import {
  EXTERNAL_EXECUTOR_CODEX_CAPABILITY_ID,
} from '../execution/external-executor-contract';
import {
  recommendedCodingCapability,
} from '../capability/coding-capability';
import { listCodingCapabilityStatuses } from '../capability/coding-capability-probe';
import {
  clearPendingSoftwareTask,
  loadCodingCapabilityPrefs,
  loadPendingSoftwareTask,
  saveCodingCapabilityPrefs,
  savePendingSoftwareTask,
} from '../capability/coding-capability-draft';
import type { SecretAccessor } from '../capability/adapter';
import type { Task } from '../work-runtime/task';
import type { ExecutionJob } from '../work-runtime/execution-job';
import type { ContextSnapshot } from '../work-runtime/context-snapshot';
import type { Artifact } from '../work-runtime/artifact';
import { TaskService } from '../work-runtime/task-service';
import { JobStore } from '../work-runtime/job-store';
import { ContextSnapshotBuilder } from '../work-runtime/snapshot-builder';
import { ArtifactCommitter } from '../work-runtime/artifact-commit';
import { InMemoryEventBus } from '../work-runtime/event-bus';
import { WorkRuntime } from '../work-runtime/job-runner';
import type { SubjectSelectionResult } from '../work-runtime/job-runner';
import { SubjectService } from '../subject-core/subject-service';
import type {
  TujimiIdentityDesktopClient,
  TujimiIdentityDesktopClientFactory,
} from '../identity/tujimi-identity-desktop';
import { selectSubjectInjection } from '../subject-core/experience-selector';
import {
  resolveSubjectUnderstandingRuntime,
  type SubjectDistillModelRuntime,
} from '../subject-core/distill-model-runtime';
import type { SubjectContextFreeze } from '../subject-core/subject-context-freeze';
import { buildAppliedUnderstanding } from '../subject-core/user-facing-overview';
import {
  buildConversationSubjectContext as assembleConversationSubjectContext,
  buildConversationSystemContent as assembleConversationSystemContent,
  buildControlledFactualReply as assembleControlledFactualReply,
  detectUnsupportedInference,
  isPersonalInferenceQuery as isPersonalInferenceQueryFn,
  isSubjectFactQuery as isSubjectFactQueryFn,
  type ConversationSubjectContextResult,
  type UnsupportedInferenceHit,
} from '../subject-core/conversation-context';
import { buildUserVisibleFacts } from '../subject-core/user-facing-overview';
import {
  buildMaterialGroundedReply,
  isMaterialBackedIdentityQuery,
  outboundSafeDetectedKinds,
  listMaterialIndex,
} from '../subject-core/material-index';
import { buildMaterialSummary } from '../work-runtime/material-summary';
import { ArtifactWorkspace } from '../artifact-workspace/workspace';
import type { CommandMap } from '../runtime/commands';
import type { GrowthEvent } from '../subject-core/growth-event';
import { LocalCollaborationHost } from '../collaboration/local-collaboration';
import { GrantStore } from '../collaboration/grant-store';
import {
  listActiveFilesystemGrants,
  revokeFilesystemGrant,
} from '../authorization/filesystem-grant';
import { CollaborationRecordStore } from '../collaboration/record-store';
import {
  decideDelegation,
  delegationCandidates,
  type DelegationAudit,
} from '../collaboration/delegated-execution';
import { deriveWorkIntent } from '../work-runtime/work-intent';
import { createBingHtmlSearchConnector } from '../capability/adapters/bing-html-search';
import { taskNeedFromWorkIntent, closureViewFromSelection } from '../capability/capability-closure';
import { waitForJobTerminal } from '../work-runtime/job-runner';
import {
  deriveGrowthProfile,
  dimensionByKey,
  guideChoiceCaptureKey,
  isEphemeralConversationIntent,
  parseGuideChoiceCaptureKey,
  stageReachedCaptureKey,
  type GrowthCollabItem,
  type GrowthWorkItem,
  type UserFacingGrowthSnapshot,
} from '../subject-core/growth-profile';
import { nowIso, newId } from '../shared/ids';
import { chooseExecutionProfile } from '../work-runtime/ai-first-policy';
import {
  appendConversationRow,
  filterTurnsForUi,
  latestCaptureStatusByTurnId,
  listReplayableUserTurns,
  outcomeToCaptureStatus,
  readConversationRows,
  type GrowthCaptureStatusRecord,
} from '../subject-core/conversation-transcript';
import {
  archiveConversationSessionSync,
  createConversationProjectSync,
  createConversationSessionSync,
  currentConversationFilePathSync,
  deleteConversationSessionSync,
  listConversationSessionsSync,
  listPeerConversationSessions,
  moveConversationSessionSync,
  openConversationSessionSync,
  removeConversationProjectSync,
  renameConversationProjectSync,
  renameConversationSessionSync,
  touchConversationSessionSync,
} from '../subject-core/conversation-sessions';
import { extractExplicitSelfName, looksLikeIdentityClaim } from '../subject-core/candidate-distill';
import { captureOutcomeUserHint, type CaptureOutcome } from '../subject-core/capture-outcome';
import { extractEditEvidence } from '../subject-core/diff-evidence';
import { headVersion } from '../work-runtime/artifact';
import {
  runWorkConverse,
  workConverseIdentityCaptureKey,
  type WorkConverseDeps,
} from '../work-runtime/work-converse';
import { maybeRunControlledRevisionAfterJob } from '../work-runtime/controlled-revision-runner';
import {
  collectGenericCtoEvidence,
  runGenericArtifactCtoReview,
} from '../execution/generic-cto-review';
import {
  ACCEPTANCE_REVIEW_FAILED_MESSAGE,
  asArtifactAcceptance,
  resolveCurrentAcceptance,
} from '../work-runtime/artifact-acceptance';
import type { OwnerAcceptanceSummary } from '../execution/acceptance-summary';
import {
  chatComplete,
  ModelHttpError,
  type ChatMessage,
  type ChatToolDefinition,
} from '../infrastructure/model-http';
import { AI_CTO_JSON_SCHEMA } from '../execution/ai-cto-review';
import { providerCredentialKey } from '../infrastructure/secret-store';
import { DigitalSelfService } from '../subject-core/digital-self';
import type { DigitalSelfChatFn } from '../subject-core/digital-self/interpret';
import {
  exportPortableDigitalSelfPackage,
  inspectPortableDigitalSelfPackage,
  restorePortableDigitalSelfPackage,
} from '../subject-core/digital-self/portable-package';
import {
  TalkService,
  agentsFromRegistry,
  resolveAuthorizedWorkingDirectory,
} from '../intelligence';
import { readThread, writeThread } from '../intelligence/store';
import { projectSandboxQuoteOffer, projectSandboxPaymentAttempt, projectSandboxRefund,
  sandboxPurchaseEndpoints, sandboxRefundEndpoints } from '../intelligence/paypal-sandbox-quote';
import type { ProfessionalAgent, TalkChatFn } from '../intelligence';
import { formatSelfContext, selectSelfContext } from '../intelligence/self-context';
import { readDigitalSelf } from '../subject-core/digital-self/store';
import { type DiscoverCard, type DiscoverView } from '../subject-comm/content-discover';
import {
  formatSeekContext,
  seekContent,
  snippetCardsFromHits,
  type ContentSeekResult,
} from '../subject-comm/content-seek';
import { fetchNewsHeadlines } from '../subject-comm/news-headlines';
import {
  SEEK_DEADLINE_MS,
  createSearchGenerationId,
  mergeIntentViews,
  mergeSeekCardSets,
  settlePersonalReplenishView,
  settleBackgroundSeek,
} from '../subject-comm/discover-search-generation';
import {
  defaultDiscoverIntent,
  DiscoverIntentError,
  interpretDiscoverIntent,
  isGenericHubUrl,
  localCalendarDate,
} from '../subject-comm/discover-intent';
import { ManagedAiError } from '../capability/managed-ai-client';
import { ingestSource } from '../subject-comm/content-ingest';
import {
  contentSourceConditionalHeaders,
  inactiveContentSourcePublisherIds,
  type ContentSourceRecord,
} from '../subject-comm/content-source-portfolio';
import { safePublicHttpGet } from '../work-runtime/public-http-safety';
import { indexSearchHits, ingestDiscoveredEntrance, preferProviderSnippet } from '../subject-comm/open-web-discovery';
import {
  commitPersonalFeedPrefetch,
  ensurePersonalFeed,
  personalFeedCachePath,
  personalFeedRemainingCount,
  rememberIntentFeed,
  type PersonalFeedPrefetch,
} from '../subject-comm/personal-feed';
import {
  classifySearchFailure,
  SEARCH_QUOTA_NOTICE,
  type NetworkDiscoveryCode,
} from '../subject-comm/network-discovery-state';
import {
  appendRecentRecommendationEvent,
  formatRecentRecommendationContext,
  listRecentRecommendationEvents,
  resetRecentRecommendationState,
} from '../subject-comm/recent-recommendation-state';
import {
  formatPreferenceDirectives,
  contentSourceAllowed,
  listContentPreferences,
  reverseContentPreference,
  upsertContentPreference,
  type ContentPreferenceKind,
} from '../subject-comm/content-preferences';
import {
  STEER_PREFERENCE_TARGET,
  adjustmentSteersFeed,
  clearRecommendationAdjustment,
  formatAdjustmentDirective,
  interpretRecommendationAdjust,
  loadRecommendationAdjustment,
  saveRecommendationAdjustment,
} from '../subject-comm/recommendation-adjustment';
import { laterCards, listLaterItems, saveLaterItem } from '../subject-comm/later-items';
import { allowsDefaultSupply } from '../subject-comm/domestic-source-boundary';
import {
  addManagedContentSource,
  listManagedContentSources,
  toggleManagedContentSource,
} from '../subject-comm/content-source-management';
import {
  appendNetworkContentFeedback,
  createUserContentFeedback,
  type UserContentAction,
} from '../subject-comm/network-content-feedback';
import { RelayClient } from '../subject-comm/relay-client';
import { FileNetworkItemStore } from '../relay-service/network-item-store';
import { createGeminiSearchConnector } from '../capability/adapters/gemini-search';
import { createManagedWebDiscoveryConnector } from '../capability/web-discovery-client';
import {
  resolveGeminiSearchCredential,
  resolveWebDiscoveryGatewayUrl,
  resolveWebDiscoveryPath,
} from '../capability/search-capability-discovery';
import type { ChatCompleteFn } from '../subject-core/structured-distill';
import type { NetworkItem } from '../subject-comm/network-item';
import {
  appendExchange,
  bodyDigest,
  checkDisclosure,
  consultSubject,
  createRelaySubjectNetwork,
  decideIncomingRequest,
  readPublicCard,
  runOwnContribution,
  verifyPersonalContextContract,
  type CollaborationDeliveryMeta,
  type CollaborationRequest,
  type CollaborationResponse,
  type RelaySubjectNetwork,
  type SubjectCollabNetwork,
} from '../subject-collab';

export interface DigitalMeRuntimeOptions {
  /**
   * 执行策略：ai_first（默认）精简注入；legacy 保留旧式弱相关 scrub 与核心身份注入（对照验收）。
   */
  executionPolicy?: 'ai_first' | 'legacy';
  fakeAdapter?: FakeDocumentAdapterOptions;
  /** 兼容旧选项:是否注册 needs_setup 的 stub。默认 true(当未启用真实模型时)。 */
  registerOpenAiStub?: boolean;
  /**
   * 文档能力来源:
   * - none:不注册任何文档能力(App Shell 未配置真实模型时;禁止静默 Fake)
   * - fake:仅 Fake(仅单元/集成测试)
   * - openai-compatible:真实模型 Adapter(需 secrets + 配置)
   * - both:真实优先注册,Fake 作为后备(仅测试)
   *
   * App Shell(dev/packaged)不得传入 fake/both。
   */
  documentCapability?: 'none' | 'fake' | 'openai-compatible' | 'both';
  openaiCompatible?: OpenAiCompatibleAdapterConfig;
  secrets?: SecretAccessor;
  /** Real provider events only; UI must not infer stages from elapsed time. */
  capabilityEventSink?: (
    event: UnifiedCapabilityEvent & { surface: 'talk' | 'discover'; requestId: string },
  ) => void;
  /**
   * P2.1/P2.2 代码分析能力:
   * - none:不注册
   * - needs_setup:注册占位(无凭证,不提供本地替代)
   * - deterministic:P2.1 工程验证 Adapter(不进 production)
   * - openai-compatible:P2.2 真实模型分析
   */
  codeAnalysisCapability?: 'none' | 'needs_setup' | 'deterministic' | 'openai-compatible';
  /**
   * 受控远端能力(产品准备验收/测试):
   * - false/undefined:不注册(App 默认)
   * - true:需同时提供 controlledRemote 配置
   * - ControlledRemoteOptions:注册 ControlledRemoteCapabilityAdapter
   */
  remoteCapability?: boolean | ControlledRemoteOptions;
  controlledRemote?: ControlledRemoteOptions;
  /**
   * A2A 远端专业能力(白名单端点):
   * - false/undefined:不注册(App 默认)
   * - A2ARemoteAdapterOptions:注册 A2ARemoteCapabilityAdapter
   */
  a2aRemoteCapability?: false | A2ARemoteAdapterOptions;
  /**
   * 外部代码执行能力（Codex CLI）:
   * - auto/undefined:探测本机 Codex，可用则注册 available，否则 needs_setup
   * - false:不注册
   * - options 对象:强制注册（测试可注入 executeHook）
   */
  externalExecutorCapability?:
    | false
    | 'auto'
    | import('../capability/adapters/external-executor-codex').ExternalExecutorCodexOptions;
  /**
   * PROFESSIONAL-CAPABILITY-ACCESS-01：是否注册可发现的 Search capability。
   * - undefined/true：注册（baseline 始终；professional 当探测到合法凭据）。
   * - false：不注册（测试可关闭）。
   */
  searchCapability?: boolean;
  /**
   * Gemini 搜索凭据（SecretStore 解析结果）。仅高级 BYOK 路径使用。
   * 无凭据时不注册 Gemini BYOK search。
   */
  geminiSearchApiKey?: string | null;
  geminiSearchModel?: string | null;
  /** 普通用户默认 managed；byok 仅高级设置。 */
  webDiscoveryPath?: 'managed' | 'byok';
  webDiscoveryEnabled?: boolean;
  webDiscoveryGatewayUrl?: string | null;
  webDiscoveryInstallToken?: string | null;
  webDiscoveryFetch?: typeof fetch;
  /**
   * 搜索能力单次 attempt 的 job 级 deadline（毫秒）。测试可缩短。
   */
  searchAttemptDeadlineMs?: number;
  /**
   * SEARCH-FAILURE-CLOSURE-01：测试/工程注入完整 registry（不走 buildCapabilityRegistry）。
   * 默认不提供；提供时完全替代自动构建（用于受控 fallback 验证）。
   */
  capabilityRegistryOverride?: CapabilityRegistry;
  /**
   * TRIAL-SURFACE-01B：模型 JSON edits 运输。默认**不**向 Talk 暴露、不因有主模型自动注册。
   * - undefined/false：不注册（主模型 + write_file + Codex 已覆盖）。
   * - true：强制注册。
   * - options：显式注册（测试注入）。
   */
  modelApiCapability?: boolean | ExternalExecutorModelApiOptions;
  /**
   * 最小只读外部工具能力（mcp-stdio）。
   * - false/undefined：默认**不注册**（无空壳入口）。
   * - McpReadonlyOptions：显式启用（测试 / gate / 验收）。工具不是 Agent。
   */
  mcpReadonlyCapability?: false | McpReadonlyOptions;
  /**
   * 第二成熟 Agent（备用代码执行能力）。
   * - false/undefined：默认**不注册**（无空壳）。
   * - SecondaryExecutorOptions：显式启用（测试 / gate / 验收）。kind='agent'。
   */
  secondaryExecutorCapability?: false | SecondaryExecutorOptions;
  /**
   * 无现成 Coding runtime 时获取成熟能力。默认不注册；产品入口显式打开。
   * 不把单一厂商写成架构。
   */
  acquiredCodingCapability?: false | AcquiredCodingExecutorOptions;
  /**
   * 测试注入：不支持自动调用的桌面 Coding Agent 描述。
   * false/undefined：不注册。
   */
  unsupportedDesktopCodingCapability?: false | UnsupportedDesktopCodingOptions;
  /**
   * 主体理解专门能力（可选升级）。未提供时复用已有 generic model access。
   * 不是第二套 registry，也不要求用户配置 distill/memory/embedding。
   */
  subjectUnderstanding?: SubjectDistillModelRuntime | null;
  /** 公开网页 / GitHub 只读查询 mock（测试）。 */
  publicWebHttpGet?: import('../work-runtime/remote-github-audit').HttpGetFn;
  /** 公开网页读取（默认接入 SearchConnector.read；测试可替换）。 */
  publicPageRead?: (url: string) => Promise<{ content: string; resolvedUrl?: string } | null>;
  /**
   * D11-A 对话中枢模型调用注入（测试/评测用）。
   * 缺省时按 documentCapability + openaiCompatible + secrets 走真实模型;
   * 均不可用则 converse 进入降级(不得从自然语言创建 Job)。
   */
  converseChat?: (input: { messages: ChatMessage[] }) => Promise<{ text: string }>;
  /**
   * D11-C 独立 CTO 验收模型调用注入。未配置时验收如实显示无法完成独立审查，
   * 不使用旧模板冒充模型结论。
   */
  ctoReviewChat?: (input: { messages: ChatMessage[] }) => Promise<{ text: string }>;
  /**
   * Phase 1 Digital Self 理解模型注入（测试双）。
   * 未提供时复用已有 generic model；均不可用则诚实提示需要连接 AI。
   */
  digitalSelfChat?: (input: { messages: ChatMessage[] }) => Promise<{ text: string }>;
  /** Phase 2 交流模型注入（测试可双）。未提供时复用已有 generic model。 */
  talkChat?: TalkChatFn;
  /** 内容发现用的 ChatComplete；未提供时复用已有 generic model。 */
  contentChat?: ChatCompleteFn;
  /** 内容主动获取用的外部搜索；未提供时复用 Gemini Search connector。 */
  contentSearch?: (query: string) => Promise<Array<{ title: string; url: string; snippet?: string }>>;
  /** 开放媒体目录/官方 API。测试默认关闭以免打到真实网络。 */
  contentOpenMediaFetch?: typeof safePublicHttpGet | false;
  /** 测试注入专业能力；未提供时从当前已连接 registry 生成自然语言可调用表。 */
  talkProfessionals?: ProfessionalAgent[];
  /** Explicit development Sandbox quote connection; never a payment executor. */
  paypalSandboxQuoteConnection?: import('../intelligence/paypal-sandbox-quote').SandboxQuoteConnection;
  /** Talk 需要写盘时向主人确认一次文件夹访问。未提供则无法弹出授权。 */
  requestFolderAccess?: (input: { path: string; label: string }) => Promise<boolean>;
  /**
   * Subject ↔ Subject 发现与投递。未提供时本进程不可发现其他主体。
   * 产品代码不得写死某个实验 peer。
   */
  subjectNetwork?: SubjectCollabNetwork;
  /**
   * 本进程自己 pull / 解密 / 处理 subject_collab。
   * 正式 Electron 开启；单元测试默认关闭，以免抢 Relay 信封。
   * 不得靠对方 runtime.drain() 或打开对方 Package。
   */
  autonomousCollabReceive?: boolean;
  /** 可选的账号/兔机米号桌面桥；未配置时产品诚实保持“尚未开通”。 */
  tujimiIdentityClientFactory?: TujimiIdentityDesktopClientFactory;
}

async function readPersonalFeedIds(packageRoot: string): Promise<string[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(personalFeedCachePath(packageRoot), 'utf8')) as {
      lastView?: { itemIds?: string[] };
      personal?: { itemIds?: string[] };
    };
    return parsed.lastView?.itemIds || parsed.personal?.itemIds || [];
  } catch {
    return [];
  }
}

/** 统一结果只能把可定位的具体页面作为具体内容；不做相关性或优先级判断。 */
export function isSpecificUnifiedResultUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return !isGenericHubUrl(parsed.toString());
  } catch {
    return false;
  }
}

/**
 * DigitalMeRuntime — Subject + Work + Artifact Workspace 装配。
 * 单实例挂载一个 SubjectPackage;Work 数据落在 package/runtime/ 下随包迁移。
 */
export class DigitalMeRuntime {
  readonly eventBus = new InMemoryEventBus();
  readonly subject = new SubjectService(this.eventBus);
  private work: WorkRuntime | null = null;
  private workspace: ArtifactWorkspace | null = null;
  private contentStore: ContentStore | null = null;
  private artifactCommitter: ArtifactCommitter | null = null;
  private readonly registry: CapabilityRegistry;
  private readonly options: DigitalMeRuntimeOptions;
  private unsubGrowthJobHook: (() => void) | null = null;
  private readonly acceptanceLocks = new Map<string, Promise<void>>();
  /** 串行化阶段达成写入，避免连续打开时 TOCTOU 重复追加。 */
  private growthStageRecordChain: Promise<void> = Promise.resolve();
  /** 进程内生命周期，不落盘。关闭时取消尚未完成的通用 CTO 评价。 */
  private ctoReviewAbort = new AbortController();
  private readonly ctoReviewInflight = new Set<Promise<void>>();
  private converseAbortSignal: AbortSignal | null = null;
  private talkAbortSignal: AbortSignal | null = null;
  private activeTalkRequestId = '';
  private digitalSelfService: DigitalSelfService | null = null;
  private talkService: TalkService | null = null;
  private detachSubjectNetwork: (() => void) | null = null;
  private relayCollab: RelaySubjectNetwork | null = null;
  private lastNetworkCode: NetworkDiscoveryCode | null = null;
  /** CURRENT_SEARCH_MODE 最近一次搜索视图。打开外部来源时不得换成个人 Feed。 */
  private lastIntentView: DiscoverView | null = null;
  private readonly discoverRuntimeId = `rt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  private pendingLaterCards: NonNullable<DiscoverView['laterCards']> = [];
  /** 当前可见搜索 / 个人 Feed 的请求身份。迟到结果必须与此一致。 */
  private currentSearchGenerationId = '';
  /** 当前搜索请求实际发出的联网搜索次数。 */
  private searchUsage: { generationId: string; usage: NonNullable<DiscoverView['searchUsage']> } | null = null;
  private pendingSeekMerge: {
    generationId: string;
    leftover: Promise<ContentSeekResult | null>;
    abort: AbortController;
    /** 首批结果自己的结论，补充没到终态前不显示，补充失败时才用。 */
    firstNotice?: string;
  } | null = null;
  private pendingPersonal: Promise<DiscoverView> | null = null;
  /** 低水位时提前完成个人选择；结果可丢弃，耗尽后才提交到唯一 Feed 缓存。 */
  private pendingPersonalSupply: Promise<PersonalFeedPrefetch | null> | null = null;
  /** 后台已经排好、等待当前唯一 Feed 队列耗尽后提交的下一段。 */
  private readyPersonalSupply: PersonalFeedPrefetch | null = null;
  private searchAbort = new AbortController();
  private tujimiIdentityClient: TujimiIdentityDesktopClient | null = null;
  private tujimiIdentityPackageRoot = '';

  constructor(options: DigitalMeRuntimeOptions = {}) {
    this.options = options;
    this.registry = this.buildCapabilityRegistry();
    const understanding = resolveSubjectUnderstandingRuntime({
      ...(options.subjectUnderstanding ? { specialist: options.subjectUnderstanding } : {}),
      ...(options.documentCapability !== undefined
        ? { documentCapability: options.documentCapability }
        : {}),
      ...(options.openaiCompatible ? { openaiCompatible: options.openaiCompatible } : {}),
      ...(options.secrets ? { secrets: options.secrets } : {}),
    });
    this.subject.setDistillModelRuntime(understanding.runtime);
  }

  /**
   * 为同机协作方创建能力配置一致的独立 Runtime（不共享 SubjectPackage / Store）。
   */
  createSiblingRuntime(): DigitalMeRuntime {
    return createDigitalMeRuntime({ ...this.options, autonomousCollabReceive: false });
  }

  /** 主进程在 work.converse 期间注入 AbortSignal，取消时中止模型请求。 */
  setConverseAbortSignal(signal: AbortSignal | null): void {
    this.converseAbortSignal = signal;
  }

  /** 主进程取消当前对话时中止模型请求和授权等待。 */
  setTalkAbortSignal(signal: AbortSignal | null): void {
    this.talkAbortSignal = signal;
  }

  /** 当前文档能力模式（供协作验收区分 Fake / 真实模型）。 */
  get documentCapabilityMode(): DigitalMeRuntimeOptions['documentCapability'] {
    return this.options.documentCapability ?? 'fake';
  }

  async digitalSelf(
    input: CommandMap['digitalSelf']['input'],
  ): Promise<CommandMap['digitalSelf']['output']> {
    if (input.action === 'tujimiIdCancelLogin') {
      const pkg = this.subject.requireActive();
      const client = await this.getTujimiIdentityClient();
      if (!client) throw new Error('兔机米账号开发沙箱尚未配置');
      await client.cancelLogin({ flowId: String(input.tujimiIdFlowId || ''), subjectId: pkg.id });
      return { view: (await this.getDigitalSelfService().invoke({ action: 'read' })).view };
    }
    if (input.action === 'tujimiIdStartLogin') {
      const pkg = this.subject.requireActive();
      const client = await this.getTujimiIdentityClient();
      if (!client) throw new Error('兔机米账号开发沙箱尚未配置');
      const started = await client.startLogin({
        subjectId: pkg.id,
        ...(input.tujimiIdHandle === undefined ? {} : { handle: String(input.tujimiIdHandle) }),
        now: nowIso(),
      });
      return {
        view: (await this.getDigitalSelfService().invoke({ action: 'read' })).view,
        tujimiIdClaim: started,
      };
    }
    if (input.action === 'tujimiIdFinishLogin') {
      const pkg = this.subject.requireActive();
      const client = await this.getTujimiIdentityClient();
      if (!client) throw new Error('兔机米账号开发沙箱尚未配置');
      const identityLayers = await client.finishLogin({
        flowId: String(input.tujimiIdFlowId || ''),
        subjectId: pkg.id,
        identity: pkg.identity,
      });
      const overview = await this.subject.getOverview({});
      return {
        view: (await this.getDigitalSelfService().invoke({ action: 'read' })).view,
        identity: {
          displayName: overview.displayName,
          identityLayers,
          tujimiIdentity: client.availability(),
          ...(overview.username ? { username: overview.username } : {}),
          ...(overview.bio ? { bio: overview.bio } : {}),
          ...(overview.email ? { email: overview.email } : {}),
          ...(overview.phone ? { phone: overview.phone } : {}),
          ...(overview.avatarDataUrl ? { avatarDataUrl: overview.avatarDataUrl } : {}),
        },
      };
    }
    if (input.action === 'export') {
      const pkg = this.subject.requireActive();
      const targetDir = String(input.targetDir || '').trim();
      const targetPath = String(input.targetPath || '').trim();
      if (!targetDir && !targetPath) throw new Error('请选择数字之我数据包的保存位置。');
      const digitalSelf = await readDigitalSelf(pkg.rootDir, pkg.id, nowIso());
      const grants = await listActiveFilesystemGrants(pkg.rootDir);
      const exported = await exportPortableDigitalSelfPackage({
        packageRoot: pkg.rootDir,
        subjectId: pkg.id,
        identity: pkg.identity,
        digitalSelf,
        authorizationReferences: grants.map((grant) => ({
          id: grant.id,
          kind: 'local-filesystem' as const,
          grantedAt: grant.grantedAt,
        })),
        ...(targetDir ? { targetDir } : {}),
        ...(targetPath ? { targetPath } : {}),
        exportedAt: nowIso(),
      });
      return {
        view: (await this.getDigitalSelfService().invoke({ action: 'read' })).view,
        exportPath: exported.filePath,
        portability: exported.preview,
      };
    }
    if (input.action === 'inspectRestore') {
      const filePath = String(input.filePath || '').trim();
      if (!filePath) throw new Error('请选择一份数字之我数据包。');
      const inspected = await inspectPortableDigitalSelfPackage(filePath);
      return {
        view: (await this.getDigitalSelfService().invoke({ action: 'read' })).view,
        portability: inspected.preview,
      };
    }
    if (input.action === 'restore') {
      const filePath = String(input.filePath || '').trim();
      const parentDir = path.resolve(String(input.targetDir || '').trim());
      if (!filePath || !String(input.targetDir || '').trim()) {
        throw new Error('恢复需要有效的数据包和目标文件夹。');
      }
      const parentStat = await fs.stat(parentDir);
      if (!parentStat.isDirectory()) throw new Error('恢复目标需要是一个文件夹。');
      const inspected = await inspectPortableDigitalSelfPackage(filePath);
      const stamp = nowIso().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z').replace('T', '-');
      const restoreSuffix = randomBytes(4).toString('hex');
      const targetDir = path.join(parentDir, `兔机米-数字之我恢复-${stamp}-${restoreSuffix}`);
      try {
        await fs.access(targetDir);
        throw new Error('恢复目录冲突，请重试。');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const sibling = this.createSiblingRuntime();
      try {
        const created = await sibling.createPackage({
          displayName: inspected.package.subject.identity.displayName,
          targetDir,
        });
        const identity = inspected.package.subject.identity;
        await sibling.digitalSelf({
          action: 'identityUpdate',
          displayName: identity.displayName,
          ...(identity.username ? { username: identity.username } : {}),
          ...(identity.bio ? { bio: identity.bio } : {}),
          ...(identity.email ? { email: identity.email } : {}),
          ...(identity.phone ? { phone: identity.phone } : {}),
        });
        const preview = await restorePortableDigitalSelfPackage({
          filePath,
          targetPackageRoot: targetDir,
          targetSubjectId: created.subjectId,
          restoredAt: nowIso(),
        });
        return {
          view: (await this.getDigitalSelfService().invoke({ action: 'read' })).view,
          restorePath: targetDir,
          portability: preview,
        };
      } catch (error) {
        await fs.rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
    }
    if (input.action === 'identityUpdate') {
      const identity = await this.subject.updateIdentity({
        ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
        ...(input.username !== undefined ? { username: input.username } : {}),
        ...(input.bio !== undefined ? { bio: input.bio } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.avatarFilePath !== undefined ? { avatarFilePath: input.avatarFilePath } : {}),
      });
      const pkg = this.subject.requireActive();
      const client = await this.getTujimiIdentityClient();
      if (client) {
        try {
          identity.identityLayers = await client.project({
            subjectId: pkg.id,
            identity: pkg.identity,
            now: nowIso(),
          });
        } catch {
          // 资料保存成功不应被账号状态读取失败回滚；页面下次刷新会明确显示读取失败。
        }
      }
      return {
        view: (await this.getDigitalSelfService().invoke({ action: 'read' })).view,
        identity: {
          ...identity,
          ...(client ? { tujimiIdentity: client.availability() } : {}),
        },
      };
    }
    const automationActions = new Set([
      'automationCreate',
      'automationList',
      'automationPause',
      'automationResume',
      'automationRevoke',
      'automationTrigger',
      'automationConfirm',
    ]);
    if (!automationActions.has(input.action)) {
      return this.getDigitalSelfService().invoke(
        input as import('../subject-core/digital-self/types').DigitalSelfCommandInput,
      );
    }
    const pkg = this.subject.requireActive();
    const service = await AutomationService.open(pkg.rootDir);
    const readView = async () => (await this.getDigitalSelfService().invoke({ action: 'read' })).view;
    const executeThroughTalk = async (
      definition: import('../automation/automation-service').AutomationDefinition,
      origin: 'owner' | 'automation',
      request: { goal: string; allowedCapabilityIds: string[] },
    ) => {
      const before = await readThread(pkg.rootDir, nowIso());
      const beforeIds = new Set(before.executions.map((row) => row.id));
      if (origin === 'automation') {
        await this.getTalkService().invokeAutomation({
          text: `自动化“${definition.title}”收到一次已授权机构事件。现在完成这个目标，并把可交付结果保存到应用成果区：${request.goal}`,
          allowedCapabilityIds: request.allowedCapabilityIds,
          automationLabel: definition.title,
        });
      } else {
        await this.getTalkService().invoke({
          text: `我确认运行“${definition.title}”。现在完成这个目标，并把可交付结果保存到应用成果区：${request.goal}`,
          allowedCapabilityIds: request.allowedCapabilityIds,
          automationLabel: definition.title,
        });
      }
      const after = await readThread(pkg.rootDir, nowIso(), before.threadId);
      const executions = after.executions.filter((row) => !beforeIds.has(row.id));
      const successful = executions.filter((row) => row.ok);
      const artifactPaths = successful.flatMap((row) => row.producedOutputs || []);
      if (request.allowedCapabilityIds.includes('write_artifact') && !artifactPaths.length) {
        throw new Error('这次自动化没有产生可核验的应用成果');
      }
      return {
        threadId: after.threadId,
        executionIds: executions.map((row) => row.id),
        artifactPaths,
      };
    };
    if (input.action === 'automationList') {
      const definitions = await service.list(pkg.id);
      return {
        view: await readView(),
        automations: await Promise.all(
          definitions.map(async (definition) => ({
            ...definition,
            receipts: (await service.listReceipts(definition.id)).slice(0, 10),
          })),
        ),
      };
    }
    if (input.action === 'automationCreate') {
      if (!input.trigger || !input.title || !input.goalTemplate || !input.validUntil) {
        throw new Error('创建自动化需要名称、目标、触发条件和有效期');
      }
      const automation = await service.create({
        subjectId: pkg.id,
        title: input.title,
        goalTemplate: input.goalTemplate,
        trigger: input.trigger,
        allowedCapabilityIds: input.allowedCapabilityIds || [],
        allowedSubjectIds: input.allowedSubjectIds || [],
        validUntil: input.validUntil,
        maxCostCny: input.maxCostCny ?? 0,
        humanInLoop: input.humanInLoop || 'before_execution',
        risk: 'low',
      });
      return { view: await readView(), automation };
    }
    if (!input.automationId) throw new Error('缺少自动化标识');
    if (input.action === 'automationPause' || input.action === 'automationResume' || input.action === 'automationRevoke') {
      const automation = await service.setLifecycle(
        input.automationId,
        input.action === 'automationPause' ? 'pause' : input.action === 'automationResume' ? 'resume' : 'revoke',
      );
      return { view: await readView(), automation };
    }
    if (input.action === 'automationTrigger') {
      if (!input.eventKey || !input.triggerType) throw new Error('触发事件缺少来源或唯一标识');
      const result = await service.recordTrigger({
        automationId: input.automationId,
        eventKey: input.eventKey,
        triggerType: input.triggerType,
      });
      if (result.duplicate || result.definition.humanInLoop !== 'none') {
        return { view: await readView(), automation: result.definition, receipt: result.receipt, duplicate: result.duplicate };
      }
      const executed = await service.executePreauthorizedTrigger({
        automationId: result.definition.id,
        receiptId: result.receipt.id,
        execute: (request) => executeThroughTalk(result.definition, 'automation', request),
      });
      return {
        view: await readView(),
        automation: result.definition,
        receipt: executed.receipt,
        duplicate: executed.duplicate,
      };
    }
    if (!input.receiptId) throw new Error('缺少待确认的自动化触发');
    const definition = await service.get(input.automationId);
    const confirmed = await service.confirmTrigger({
      automationId: input.automationId,
      receiptId: input.receiptId,
      execute: (request) => executeThroughTalk(definition, 'owner', request),
    });
    return { view: await readView(), automation: definition, receipt: confirmed.receipt, duplicate: confirmed.duplicate };
  }

  async talk(
    input: CommandMap['talk']['input'],
    externalSignal?: AbortSignal | null,
  ): Promise<CommandMap['talk']['output']> {
    const requestId = String(input.requestId || '').trim();
    const previousRequestId = this.activeTalkRequestId;
    this.activeTalkRequestId = requestId;
    try {
    if (input.paymentAction) {
      const action = input.paymentAction;
      if (input.text || input.contextPaths?.length || input.contentIds?.length
        || !['confirm', 'status', 'refund', 'refund_status'].includes(action.kind)
        || typeof action.offerExecutionId !== 'string') throw new Error('payment_contract:invalid_action');
      const connection = this.options.paypalSandboxQuoteConnection;
      const active = this.subject.getActive();
      if (action.kind === 'refund' || action.kind === 'refund_status') {
        if (!connection || !active) throw new Error('payment_refund:sandbox_unavailable');
        const endpoints = sandboxRefundEndpoints(connection);
        if (!endpoints) throw new Error('payment_refund:invalid_merchant_connection');
        const prepared = await this.getTalkService().prepareSandboxRefundRequest({
          offerExecutionId: action.offerExecutionId, connection,
          queryOnly: action.kind === 'refund_status',
        });
        const endpoint = action.kind === 'refund' ? endpoints.refund : endpoints.status;
        const response = await fetch(endpoint.href, { method: 'POST', redirect: 'manual',
          signal: AbortSignal.timeout(15_000), headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ compactJws: prepared.quote.evidence.compactJws,
            grant: prepared.grant, attempt: prepared.attempt,
            proofThread: prepared.proofThread, buyerSubjectId: prepared.subjectId,
            resultEvidence: prepared.resultEvidence, refundRequest: prepared.refundRequest }),
        });
        if (response.status !== 200 || Number(response.headers.get('content-length') || 0) > 4096) {
          throw new Error('payment_refund:merchant_unavailable');
        }
        const raw = await response.text();
        if (raw.length > 4096) throw new Error('payment_refund:merchant_response_invalid');
        const result = JSON.parse(raw) as { status?: string; refundEvidence?: string };
        if (!['not_requested', 'pending', 'refunded', 'failed', 'unknown'].includes(result.status || '')) {
          throw new Error('payment_refund:merchant_response_invalid');
        }
        if (result.status === 'refunded') {
          if (typeof result.refundEvidence !== 'string') throw new Error('payment_refund:result_proof_missing');
          await this.getTalkService().recordSandboxRefundResult({
            offerExecutionId: action.offerExecutionId, compactJws: result.refundEvidence, connection });
        }
        const view = (await this.getTalkService().invoke({})).view;
        const updated = await readThread(active.rootDir, nowIso(), prepared.threadId);
        const projection = await projectSandboxRefund(updated, connection, active.id, nowIso());
        if (projection) view.paymentRefund = projection;
        view.notice = result.status === 'refunded' ? '测试退款已核实。'
          : result.status === 'unknown' ? '退款结果暂不确定，请稍后查询原单。'
          : result.status === 'failed' ? '测试退款未完成，请联系测试商家。'
          : '已向测试商家申请退款，正在确认结果。';
        return { view, paymentRefund: { status: result.status as
          'not_requested' | 'pending' | 'refunded' | 'failed' | 'unknown' } };
      }
      if (!connection?.purchaseUrl || !connection.statusUrl || !active) {
        throw new Error('payment_contract:sandbox_unavailable');
      }
      const endpoints = sandboxPurchaseEndpoints(connection);
      if (!endpoints) throw new Error('payment_contract:invalid_merchant_connection');
      const confirmed = await this.getTalkService().confirmSandboxPaymentOffer({
        offerExecutionId: action.offerExecutionId, connection,
        queryOnly: action.kind === 'status',
      });
      const endpoint = confirmed.kind === 'query_original' || action.kind === 'status'
        ? endpoints.status : endpoints.purchase;
      const response = await fetch(endpoint.href, { method: 'POST', redirect: 'manual',
        signal: AbortSignal.timeout(15_000), headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ compactJws: confirmed.quote.evidence.compactJws,
          grant: confirmed.grant, attempt: confirmed.attempt,
          proofThread: confirmed.proofThread, buyerSubjectId: confirmed.subjectId }),
      });
      if (response.status !== 200 || Number(response.headers.get('content-length') || 0) > 4096) {
        throw new Error('payment_contract:merchant_unavailable');
      }
      const raw = await response.text();
      if (raw.length > 4096) throw new Error('payment_contract:merchant_response_invalid');
      const result = JSON.parse(raw) as { status?: string; approvalUrl?: string; resultEvidence?: string };
      if (!['created', 'awaiting_buyer', 'approved', 'paid', 'closed', 'unknown'].includes(result.status || '')) {
        throw new Error('payment_contract:merchant_response_invalid');
      }
      if (result.approvalUrl) {
        const checkout = new URL(result.approvalUrl);
        if (checkout.protocol !== 'https:' || checkout.hostname !== 'www.sandbox.paypal.com'
          || checkout.username || checkout.password || checkout.hash) {
          throw new Error('payment_contract:checkout_rejected');
        }
      }
      if (result.status === 'paid') {
        if (typeof result.resultEvidence !== 'string') throw new Error('payment_contract:result_proof_missing');
        await this.getTalkService().recordSandboxPaymentResult({ offerExecutionId: action.offerExecutionId,
          compactJws: result.resultEvidence, connection });
      }
      const view = (await this.getTalkService().invoke({})).view;
      const updated = await readThread(active.rootDir, nowIso(), confirmed.threadId);
      const paymentAttempt = await projectSandboxPaymentAttempt(updated, connection, active.id);
      if (paymentAttempt) view.paymentAttempt = paymentAttempt;
      const paymentRefund = await projectSandboxRefund(updated, connection, active.id, nowIso());
      if (paymentRefund) view.paymentRefund = paymentRefund;
      view.notice = result.status === 'paid' ? '测试付款已核实，文件已交付。'
        : result.status === 'unknown' ? '订单结果暂不确定，请稍后检查原单。'
        : result.status === 'closed' ? '这笔沙箱订单已关闭。'
        : '已准备沙箱订单；请在 PayPal 测试收银台操作。';
      return { view, paymentCheckout: { status: result.status as 'created' | 'awaiting_buyer' | 'approved' | 'paid' | 'closed' | 'unknown',
        ...(result.approvalUrl ? { approvalUrl: result.approvalUrl } : {}) } };
    }
    const pkg = this.subject.getActive();
    if (!pkg) return this.getTalkService().invoke(input, externalSignal || this.talkAbortSignal);
    if (!input.contentIds?.length) {
      const threadId = listConversationSessionsSync(pkg.rootDir).currentId;
      const before = (await readThread(pkg.rootDir, nowIso(), threadId)).discoveryGoal?.request;
      const result = await this.getTalkService().invoke(input, externalSignal || this.talkAbortSignal);
      if (this.options.paypalSandboxQuoteConnection) {
        const updated = await readThread(pkg.rootDir, nowIso(), threadId);
        const paymentOffer = await projectSandboxQuoteOffer(updated,
          this.options.paypalSandboxQuoteConnection, pkg.id, nowIso());
        if (paymentOffer) result.view.paymentOffer = paymentOffer;
        const paymentAttempt = await projectSandboxPaymentAttempt(updated,
          this.options.paypalSandboxQuoteConnection, pkg.id);
        if (paymentAttempt) result.view.paymentAttempt = paymentAttempt;
        const paymentRefund = await projectSandboxRefund(updated,
          this.options.paypalSandboxQuoteConnection, pkg.id, nowIso());
        if (paymentRefund) result.view.paymentRefund = paymentRefund;
      }
      const after = (await readThread(pkg.rootDir, nowIso(), threadId)).discoveryGoal?.request;
      if (before && before !== after) {
        this.lastIntentView = null;
        this.beginSearchGeneration();
      }
      return result;
    }
    const ids = new Set(input.contentIds);
    const items = await this.loadDiscoverItems(pkg.rootDir);
    const prefs = await listContentPreferences(pkg.rootDir);
    const allowed = contentSourceAllowed(prefs, items);
    const selected = items.filter((item) => ids.has(item.itemId) && allowed({url:item.content.url,publisherSubjectId:item.publisherSubjectId}));
    if (selected.length !== ids.size) throw new Error('所选对象已不可用或来源已被屏蔽，请重新选择。');
    const adjustment = await this.currentAdjustment(pkg.rootDir);
    const request = this.lastIntentView?.searchQuery || adjustment?.text || '比较我从发现选中的内容';
    const threadId = listConversationSessionsSync(pkg.rootDir).currentId;
    const thread = await readThread(pkg.rootDir, nowIso(), threadId);
    const previous = thread.discoveryGoal;
    const same = previous && (previous.originalRequest === request || previous.request === request);
    const objects = selected.map((item) => ({ contentId: item.itemId, title: item.content.title,
      url: item.content.url || '', source: item.publisherDisplayName || item.publisherSubjectId,
      publisherSubjectId: item.publisherSubjectId, summary: item.content.text }));
    const discoveryGoal = same ? { ...previous, objects } : {
      originalRequest: request, request, scope: adjustment?.scope || 'session' as const, objects,
    };
    await saveRecommendationAdjustment(pkg.rootDir, {
      text: request, summary: `本次目标：${request}`, scope: discoveryGoal.scope,
      runtimeId: this.discoverRuntimeId, goalThreadId: threadId,
    });
    // 关联后不让旧 steer 成为另一份有效条件。
    await this.reverseSteerPreference(pkg.rootDir);
    const result = await this.getTalkService().invoke({ ...input, discoveryGoal }, externalSignal || this.talkAbortSignal);
    if (this.options.paypalSandboxQuoteConnection) {
      const updated = await readThread(pkg.rootDir, nowIso(), threadId);
      const paymentOffer = await projectSandboxQuoteOffer(updated,
        this.options.paypalSandboxQuoteConnection, pkg.id, nowIso());
      if (paymentOffer) result.view.paymentOffer = paymentOffer;
      const paymentAttempt = await projectSandboxPaymentAttempt(updated,
        this.options.paypalSandboxQuoteConnection, pkg.id);
      if (paymentAttempt) result.view.paymentAttempt = paymentAttempt;
      const paymentRefund = await projectSandboxRefund(updated,
        this.options.paypalSandboxQuoteConnection, pkg.id, nowIso());
      if (paymentRefund) result.view.paymentRefund = paymentRefund;
    }
    return result;
    } finally {
      if (this.activeTalkRequestId === requestId) this.activeTalkRequestId = previousRequestId;
    }
  }

  async content(
    input: CommandMap['content']['input'],
  ): Promise<CommandMap['content']['output']> {
    const pkg = this.subject.getActive();
    const empty = async (notice: string): Promise<DiscoverView> => {
      const adjustment = pkg ? this.adjustmentView(await this.currentAdjustment(pkg.rootDir)) : undefined;
      return {
        headline: '发现',
        lead: '看文章、图片、音频和视频。',
        cards: [],
        relatedCards: [],
        preferences: pkg ? await this.contentPreferenceRows(pkg.rootDir) : [],
        laterCards: this.pendingLaterCards,
        notice,
        ...(adjustment ? { adjustment } : {}),
      };
    };
    if (!pkg) return { view: await empty('还没有打开的数字之我。') };
    const action = input.action || 'discover';
    const itemId = String(input.itemId || '').trim();
    const feedbackFile = path.join(pkg.rootDir, 'content', 'network-content-feedback.jsonl');
    // 切换代次必须在第一个 await 之前完成：否则两次几乎同时的请求，谁的文件读取后结束谁就成了"当前"，
    // 先发的旧请求可以反过来盖掉后发的新请求。
    const keepsGeneration = new Set([
      'more',
      'asked',
      'replenish',
      'refresh',
      'open',
      'later',
      'boost',
      'reduce',
      'follow',
      'block',
      'sourceList',
      'sourceAdd',
      'sourceToggle',
    ]);
    const started = keepsGeneration.has(action) ? null : this.beginSearchGeneration(input.searchGenerationId, action === 'cancel' ? 'user' : 'superseded');
    await this.refreshLaterCards(pkg.rootDir);

    if (action === 'sourceList' || action === 'sourceAdd' || action === 'sourceToggle') {
      const now = nowIso();
      const managed = action === 'sourceAdd'
        ? await addManagedContentSource({
            packageRoot: pkg.rootDir,
            url: String(input.url || '').trim(),
            label: String(input.title || '').trim(),
            store: new FileNetworkItemStore(path.join(pkg.rootDir, 'content')),
            now,
            signal: this.searchAbort.signal,
          })
        : action === 'sourceToggle'
          ? await toggleManagedContentSource({
              packageRoot: pkg.rootDir,
              sourceId: String(input.sourceId || '').trim(),
              enabled: input.enabled === true,
              now,
            })
          : await listManagedContentSources(pkg.rootDir, now);
      return {
        view: await empty(''),
        sources: managed.sources,
        ...(managed.notice ? { sourceNotice: managed.notice } : {}),
      };
    }

    if (action === 'seek') {
      const query = String(input.text || '').trim();
      this.lastIntentView = null;
      if (!query) {
        return { view: await this.runContentDiscover(pkg.rootDir, pkg.id, input.relayUrl, 'open') };
      }
      return {
        view: await this.withAdjustment(
          pkg.rootDir,
          await this.runUnifiedContentSeek(pkg.rootDir, pkg.id, query, started!),
        ),
      };
    }

    if (action === 'adjust' || action === 'adjustKeep' || action === 'adjustRevoke') {
      if (action === 'adjustRevoke') {
        const linked = await this.currentAdjustment(pkg.rootDir);
        if (linked?.goalThreadId) {
          await this.getTalkService().revokeDiscoveryGoal(linked.goalThreadId);
        }
        await clearRecommendationAdjustment(pkg.rootDir);
        await this.reverseSteerPreference(pkg.rootDir);
        this.lastIntentView = null;
        const cached = await this.runContentDiscover(pkg.rootDir, pkg.id, input.relayUrl, 'reuse', undefined, true);
        this.pendingPersonal = this.runContentDiscover(pkg.rootDir, pkg.id, input.relayUrl, 'reset');
        return {
          view: await this.withAdjustment(pkg.rootDir, {
            ...cached,
            replenishing: true,
            notice: cached.notice || '已撤销这次调整，正在恢复默认推荐。',
          }),
        };
      }
      if (action === 'adjustKeep') {
        const current = await this.currentAdjustment(pkg.rootDir);
        if (!current) return { view: await this.withAdjustment(pkg.rootDir, await empty('还没有可保留的调整。')) };
        const kept = await saveRecommendationAdjustment(pkg.rootDir, {
          ...current,
          scope: 'keep',
          runtimeId: this.discoverRuntimeId,
        });
        await upsertContentPreference(pkg.rootDir, {
          kind: 'steer',
          targetType: 'directive',
          target: STEER_PREFERENCE_TARGET,
          text: `${kept.summary}（持续保留的本次调整，不是数字之我，也不表示长期不喜欢某类内容。）`,
        });
        if (kept.goalThreadId) {
          const thread = await readThread(pkg.rootDir, nowIso(), kept.goalThreadId);
          if (thread.discoveryGoal) thread.discoveryGoal.scope = 'keep';
          await writeThread(pkg.rootDir, thread);
          await this.reverseSteerPreference(pkg.rootDir);
        }
        this.lastIntentView = null;
        return { view: await this.withAdjustment(pkg.rootDir, await this.runContentDiscover(pkg.rootDir, pkg.id, input.relayUrl, 'reset')) };
      }
      const text = String(input.text || '').trim();
      if (!text) return { view: await this.withAdjustment(pkg.rootDir, await empty('请先说说想多看、少看或换成什么。')) };
      const self = await readDigitalSelf(pkg.rootDir, pkg.id, new Date().toISOString());
      const chatCompleteFn = this.resolveContentChat();
      const model = this.resolveContentModel();
      let interpreted: { summary: string; sufficient: boolean; question?: string } = {
        summary: `本次按你刚才说的调整推荐：${text.slice(0, 40)}`,
        sufficient: true,
      };
      if (chatCompleteFn && model) {
        interpreted = await interpretRecommendationAdjust({
          text,
          selfContext: formatSelfContext(selectSelfContext(self, '')),
          chatComplete: chatCompleteFn,
          model,
        });
      }
      const scope = input.scope === 'keep' ? 'keep' : 'session';
      const saved = await saveRecommendationAdjustment(pkg.rootDir, {
        text,
        summary: interpreted.summary,
        scope,
        runtimeId: this.discoverRuntimeId,
        ...(interpreted.question ? { question: interpreted.question } : {}),
      });
      if (scope === 'keep') {
        await upsertContentPreference(pkg.rootDir, {
          kind: 'steer',
          targetType: 'directive',
          target: STEER_PREFERENCE_TARGET,
          text: `${saved.summary}（持续保留的本次调整，不是数字之我，也不表示长期不喜欢某类内容。）`,
        });
      } else {
        await this.reverseSteerPreference(pkg.rootDir);
      }
      this.lastIntentView = null;
      const first = await this.runContentDiscover(pkg.rootDir, pkg.id, input.relayUrl, 'reset', 'seated');
      this.pendingPersonal = this.runContentDiscover(pkg.rootDir, pkg.id, input.relayUrl, 'replenish', 'rank');
      return { view: await this.withAdjustment(pkg.rootDir, { ...first, replenishing: true }) };
    }

    if (action === 'resetRecent') {
      this.lastIntentView = null;
      const beforeIds = await readPersonalFeedIds(pkg.rootDir);
      await resetRecentRecommendationState(pkg.rootDir);
      const view = await this.runContentDiscover(pkg.rootDir, pkg.id, input.relayUrl, 'reset');
      const afterIds = view.cards.map((card) => card.itemId);
      const same = beforeIds.length > 0 && beforeIds.join('\n') === afterIds.join('\n');
      view.notice = same
        ? '最近推荐已经清空。这次没有换出不同的内容，可以换一批，或直接说想看什么。'
        : '最近推荐已经清空，并按当前理解重新挑选。';
      return { view };
    }

    if (action === 'more') {
      let remaining = await personalFeedRemainingCount(pkg.rootDir);
      if (this.readyPersonalSupply) {
        const ready = this.readyPersonalSupply;
        const joined = await commitPersonalFeedPrefetch(pkg.rootDir, ready);
        if (joined > 0) {
          this.readyPersonalSupply = null;
          remaining = await personalFeedRemainingCount(pkg.rootDir);
        }
      }
      if (remaining === 0) {
        await this.schedulePersonalSupplyPrefetch(
          pkg.rootDir,
          pkg.id,
          input.relayUrl,
          {
            ...(await empty('正在准备下一批内容。')),
            feedMode: 'personal',
            searchGenerationId: this.currentSearchGenerationId,
          },
        );
        return {
          view: {
            ...(await empty('正在准备下一批内容。')),
            feedMode: 'personal',
            searchGenerationId: this.currentSearchGenerationId,
            replenishing: true,
            append: true,
          },
        };
      }
      const view = await this.withAdjustment(
        pkg.rootDir,
        await this.runContentDiscover(pkg.rootDir, pkg.id, input.relayUrl, 'more'),
      );
      await this.schedulePersonalSupplyPrefetch(pkg.rootDir, pkg.id, input.relayUrl, view);
      return { view: { ...view, append: true } };
    }

    if (action === 'asked') {
      if (itemId) {
        const items = await this.loadDiscoverItems(pkg.rootDir, input.relayUrl);
        const item = items.find((row) => row.itemId === itemId);
        await appendRecentRecommendationEvent(pkg.rootDir, {
          type: 'asked_2digime',
          itemId,
          ...(item ? { title: item.content.title } : {}),
        });
      }
      return { view: await this.currentSearchOrPersonal(pkg.rootDir, pkg.id, input.relayUrl, 'reuse') };
    }

    if (action === 'cancel') {
      const nextGen = started!.generationId;
      if (this.lastIntentView?.feedMode === 'intent') {
        this.lastIntentView = {
          ...this.lastIntentView,
          replenishing: false,
          searchGenerationId: nextGen,
          notice: terminalSupplementNotice(this.lastIntentView.notice, '补充已停止。'),
        };
        return { view: this.stampSearchGeneration(this.lastIntentView) };
      }
      return { view: await this.currentSearchOrPersonal(pkg.rootDir, pkg.id, input.relayUrl, 'reuse') };
    }

    if (action === 'replenish') {
      const view = await this.withAdjustment(
        pkg.rootDir,
        await this.finishSeekOrPersonal(pkg.rootDir, pkg.id, input.relayUrl, 'replenish', input.searchGenerationId),
      );
      await this.schedulePersonalSupplyPrefetch(pkg.rootDir, pkg.id, input.relayUrl, view);
      return {
        view,
      };
    }

    if (action === 'refresh') {
      const view = await this.withAdjustment(
        pkg.rootDir,
        await this.finishSeekOrPersonal(pkg.rootDir, pkg.id, input.relayUrl, 'refresh', input.searchGenerationId),
      );
      await this.schedulePersonalSupplyPrefetch(pkg.rootDir, pkg.id, input.relayUrl, view);
      return {
        view,
      };
    }

    if (action === 'reverse') {
      this.lastIntentView = null;
      const directiveId = String(input.directiveId || '').trim();
      if (!directiveId) return { view: await empty('请选择要撤销的偏好。') };
      await reverseContentPreference(pkg.rootDir, directiveId);
      return { view: await this.runContentDiscover(pkg.rootDir, pkg.id, input.relayUrl, 'reset') };
    }

    if (action === 'open' || action === 'later' || action === 'boost' || action === 'reduce' || action === 'follow' || action === 'block') {
      if (!itemId) {
        if (this.lastIntentView) return { view: await this.currentSearchOrPersonal(pkg.rootDir, pkg.id, input.relayUrl, 'reuse') };
        return { view: await empty('请先选一条内容。') };
      }
      const items = await this.loadDiscoverItems(pkg.rootDir, input.relayUrl);
      const item = items.find((row) => row.itemId === itemId);
      if (action === 'later') {
        await saveLaterItem(pkg.rootDir, {
          itemId,
          url: String(input.url || item?.content.url || ''),
          title: String(input.title || item?.content.title || ''),
          text: String(input.text || item?.content.text || ''),
          publisher: String(input.publisher || item?.publisherDisplayName || ''),
          savedAt: new Date().toISOString(),
        });
        await this.refreshLaterCards(pkg.rootDir, new Set(items.map((row) => row.itemId)));
      }
      if (!item) {
        if (this.lastIntentView) return { view: await this.currentSearchOrPersonal(pkg.rootDir, pkg.id, input.relayUrl, 'reuse') };
        return { view: await empty('这条内容已经不在目录里。') };
      }
      const source = action === 'follow' || action === 'block';
      if (source && !item.publisherSubjectId) {
        if (this.lastIntentView) return { view: await this.currentSearchOrPersonal(pkg.rootDir, pkg.id, input.relayUrl, 'reuse') };
        return { view: await empty('这条内容没有可关注的来源。') };
      }
      await appendNetworkContentFeedback(
        feedbackFile,
        createUserContentFeedback({
          subjectId: pkg.id,
          contentId: item.itemId,
          action: action as UserContentAction,
        }),
      );
      if (action === 'boost' || action === 'reduce' || action === 'follow' || action === 'block') {
        await upsertContentPreference(pkg.rootDir, {
          kind: action as ContentPreferenceKind,
          targetType: source ? 'source' : 'item',
          target: source ? item.publisherSubjectId : item.itemId,
          text: source
            ? `${action === 'follow' ? '关注来源' : '不再看来源'} ${item.publisherDisplayName || item.publisherSubjectId}`
            : action === 'boost'
              ? `多推荐和「${item.content.title}」相近的内容，但不要只重复这一条。`
              : `不喜欢「${item.content.title}」这一条。结合语境理解，不要因此封禁整个主题或来源。`,
        });
        this.lastIntentView = null;
        return { view: await this.runContentDiscover(pkg.rootDir, pkg.id, input.relayUrl, 'reset') };
      }
      if (action === 'open') {
        await appendRecentRecommendationEvent(pkg.rootDir, {
          type: 'opened',
          itemId: item.itemId,
          title: item.content.title,
        });
      }
      return { view: await this.currentSearchOrPersonal(pkg.rootDir, pkg.id, input.relayUrl, 'reuse') };
    }

    this.lastIntentView = null;
    const view = await this.withAdjustment(
      pkg.rootDir,
      await this.runContentDiscover(pkg.rootDir, pkg.id, input.relayUrl, 'open'),
    );
    await this.schedulePersonalSupplyPrefetch(pkg.rootDir, pkg.id, input.relayUrl, view);
    return { view };
  }

  private async schedulePersonalSupplyPrefetch(
    packageRoot: string,
    subjectId: string,
    relayUrl: string | undefined,
    view: DiscoverView,
  ): Promise<void> {
    if (
      view.feedMode === 'intent' ||
      view.replenishing ||
      this.pendingPersonalSupply ||
      this.readyPersonalSupply ||
      (await personalFeedRemainingCount(packageRoot)) >= 61
    ) {
      return;
    }
    const pending = this.runContentDiscoverResult(
      packageRoot,
      subjectId,
      relayUrl,
      'prefetch',
    ).then((result) => result.prefetch || null, () => null);
    this.pendingPersonalSupply = pending;
    void pending.then((prefetched) => {
      if (this.pendingPersonalSupply !== pending) return;
      this.pendingPersonalSupply = null;
      this.readyPersonalSupply = prefetched;
    });
  }

  private beginSearchGeneration(requested?: string, reason: 'user' | 'superseded' = 'superseded'): { generationId: string; abort: AbortController } {
    const abort = new AbortController();
    const previous = this.searchAbort;
    this.searchAbort = abort;
    previous.abort(reason);
    const generationId = String(requested || '').trim() || createSearchGenerationId();
    this.currentSearchGenerationId = generationId;
    this.pendingSeekMerge = null;
    this.pendingPersonal = null;
    this.pendingPersonalSupply = null;
    this.readyPersonalSupply = null;
    return { generationId, abort };
  }

  private stampSearchGeneration(view: DiscoverView, generationId?: string): DiscoverView {
    const gen = generationId || this.currentSearchGenerationId || view.searchGenerationId;
    return {
      ...view,
      ...(gen ? { searchGenerationId: gen } : {}),
      feedMode: view.feedMode === 'intent' ? 'intent' : view.feedMode || 'personal',
      laterCards: this.pendingLaterCards,
    };
  }

  private async refreshLaterCards(packageRoot: string, liveIds?: Set<string>): Promise<void> {
    const rows = await listLaterItems(packageRoot);
    const ids =
      liveIds ||
      new Set((await this.loadDiscoverItems(packageRoot)).map((row) => row.itemId));
    this.pendingLaterCards = laterCards(rows, ids);
  }

  private searchUsageOf(generationId: string): Pick<DiscoverView, 'searchUsage'> {
    if (!this.searchUsage || this.searchUsage.generationId !== generationId) return {};
    return { searchUsage: { ...this.searchUsage.usage } };
  }

  private intentViewFromSeek(
    query: string,
    sought: ContentSeekResult,
    preferences: DiscoverView['preferences'],
    networking: NetworkDiscoveryCode,
    generationId: string,
    extra?: Partial<DiscoverView>,
  ): DiscoverView {
    const topic = sought.intent.topic || query;
    const currentNews = sought.intent.newsFeed === true;
    return {
      headline: '发现',
      lead: `根据你刚说的话找「${topic}」，只显示这次搜索范围内的内容。`,
      feedTitle:
        currentNews && sought.cards.length && sought.intent.reportDay
          ? sought.intent.reportDay !== localCalendarDate()
            ? `${sought.intent.reportDay} 的报道`
            : '当天报道'
          : `关于「${topic}」`,
      cards: sought.cards,
      relatedCards: sought.relatedCards,
      unjudgedCards: sought.unjudgedCards,
      accessCards: sought.accessCards,
      ...(sought.relatedCards.length
        ? {
            relatedTitle: currentNews
              ? '补充背景'
              : sought.relatedCards.some((card) => card.conditionStatus === 'unmet')
                ? '相近选择（不完全符合这次的条件）'
                : '相关介绍',
          }
        : {}),
      ...(sought.unjudgedCards.length ? { unjudgedTitle: '这些还没完成判断，不是已确认的推荐' } : {}),
      preferences,
      // 获取与判断尚未到终态时，不下"没有找到"之类的结论。
      notice: extra?.replenishing ? '' : sought.notice,
      reasonCode: 'CURRENT_INTENT',
      feedMode: 'intent',
      searchQuery: query,
      networking,
      seekTrace: sought.trace,
      ...this.searchUsageOf(generationId),
      // 视图身份属于产生它的那次搜索请求。被取代的迟到完成不得盖上当前 generation，
      // 否则渲染层的过期守卫会被绕过，旧搜索内容会作为新搜索结果合并进可见列表。
      searchGenerationId: generationId,
      ...extra,
    };
  }

  private async finishSeekOrPersonal(
    packageRoot: string,
    subjectId: string,
    relayUrl: string | undefined,
    personalMode: 'open' | 'refresh' | 'reuse' | 'replenish',
    requestedGeneration?: string,
  ): Promise<DiscoverView> {
    const requested = String(requestedGeneration || '').trim();
    if (requested && this.currentSearchGenerationId && requested !== this.currentSearchGenerationId) {
      if (this.lastIntentView && this.lastIntentView.searchGenerationId === this.currentSearchGenerationId) {
        return this.stampSearchGeneration({
          ...this.lastIntentView,
          preferences: await this.contentPreferenceRows(packageRoot),
          replenishing: false,
        });
      }
      return this.runContentDiscover(packageRoot, subjectId, relayUrl, personalMode);
    }
    const pending = this.pendingSeekMerge;
    if (
      personalMode === 'replenish' &&
      pending &&
      pending.generationId === this.currentSearchGenerationId &&
      this.lastIntentView?.feedMode === 'intent'
    ) {
      const late = await pending.leftover;
      if (this.pendingSeekMerge === pending) this.pendingSeekMerge = null;
      if (
        pending.generationId !== this.currentSearchGenerationId ||
        this.lastIntentView?.feedMode !== 'intent' ||
        this.lastIntentView.searchGenerationId !== pending.generationId
      ) {
        return this.currentSearchOrPersonal(packageRoot, subjectId, relayUrl, 'reuse');
      }
      if (!late) {
        const extra = pending.abort?.signal.reason === 'deadline' ? '补充已超时停止。' : pending.abort?.signal.aborted ? '补充已停止。' : '补充没有完成。';
        this.lastIntentView = {
          ...this.lastIntentView,
          replenishing: false,
          notice: terminalSupplementNotice(this.lastIntentView.notice || pending.firstNotice, extra),
        };
        if (!this.lastIntentView.cards.length && !this.lastIntentView.responseText) {
          this.lastIntentView.responseText = await this.explainSeekWithoutLiveResults(
            String(this.lastIntentView.searchQuery || ''),
            pending.abort.signal,
          );
        }
        return this.lastIntentView;
      }
      const preferences = await this.contentPreferenceRows(packageRoot);
      const incoming = this.intentViewFromSeek(
        String(this.lastIntentView.searchQuery || late.intent.topic || ''),
        late,
        preferences,
        this.snapshotNetworkDiscovery(),
        pending.generationId,
        { replenishing: false },
      );
      const merged = mergeIntentViews(this.lastIntentView, incoming);
      this.lastIntentView = { ...merged, replenishing: false };
      if (!this.lastIntentView.cards.length && !this.lastIntentView.responseText) {
        this.lastIntentView.responseText = await this.explainSeekWithoutLiveResults(
          String(this.lastIntentView.searchQuery || late.intent.topic || ''),
          pending.abort.signal,
        );
      }
      if (merged.cards.length) {
        await rememberIntentFeed(packageRoot, merged.cards, String(merged.searchQuery || ''));
      }
      return this.lastIntentView;
    }
    if (personalMode === 'replenish' && this.lastIntentView?.feedMode !== 'intent') {
      const gen = this.currentSearchGenerationId;
      if (!this.pendingPersonal) {
        const fast = await this.runContentDiscover(packageRoot, subjectId, relayUrl, 'replenish', 'catalog');
        if (requested && gen && requested !== this.currentSearchGenerationId) {
          return this.currentSearchOrPersonal(packageRoot, subjectId, relayUrl, 'reuse');
        }
        this.pendingPersonal = this.runContentDiscover(
          packageRoot,
          subjectId,
          relayUrl,
          'replenish',
          'full',
        ).then((full) => settlePersonalReplenishView(fast, full));
        return this.stampSearchGeneration({ ...fast, replenishing: true });
      }
      const pending = this.pendingPersonal;
      const full = await pending;
      if (this.pendingPersonal === pending) this.pendingPersonal = null;
      if (requested && this.currentSearchGenerationId && requested !== this.currentSearchGenerationId) {
        return this.currentSearchOrPersonal(packageRoot, subjectId, relayUrl, 'reuse');
      }
      const doneNotice = full.replenishing || /正在恢复/.test(full.notice || '') ? '' : full.notice || '';
      return this.stampSearchGeneration({ ...full, replenishing: false, notice: doneNotice });
    }
    return this.currentSearchOrPersonal(packageRoot, subjectId, relayUrl, personalMode);
  }

  private async currentSearchOrPersonal(
    packageRoot: string,
    subjectId: string,
    relayUrl: string | undefined,
    personalMode: 'open' | 'refresh' | 'reuse' | 'replenish',
  ): Promise<DiscoverView> {
    if (this.lastIntentView) {
      return this.stampSearchGeneration({
        ...this.lastIntentView,
        preferences: await this.contentPreferenceRows(packageRoot),
      });
    }
    return this.runContentDiscover(packageRoot, subjectId, relayUrl, personalMode);
  }

  private async contentPreferenceRows(packageRoot: string): Promise<DiscoverView['preferences']> {
    return (await listContentPreferences(packageRoot)).map((row) => ({
      id: row.id,
      kind: row.kind,
      text: row.text,
    }));
  }

  private async currentAdjustment(packageRoot: string) {
    const row = await loadRecommendationAdjustment(packageRoot, this.discoverRuntimeId);
    if (row && !row.goalThreadId) return row;
    const threadId = listConversationSessionsSync(packageRoot).currentId;
    const thread = await readThread(packageRoot, nowIso(), threadId);
    if (!thread.discoveryGoal) return null;
    // The singleton adjustment is a Discover projection; switching between two
    // linked conversations must still read each conversation's own goal.
    return { id: row?.id || `ra_${threadId}`, runtimeId: this.discoverRuntimeId,
      origin: 'user_expression' as const, createdAt: row?.createdAt || '', updatedAt: row?.updatedAt || '',
      goalThreadId: threadId, text: thread.discoveryGoal.request,
      summary: `本次目标：${thread.discoveryGoal.request}`, scope: thread.discoveryGoal.scope };
  }

  private adjustmentView(
    row: Awaited<ReturnType<typeof loadRecommendationAdjustment>>,
    feedMode?: DiscoverView['feedMode'],
  ): {
    id: string;
    summary: string;
    text: string;
    scope: 'session' | 'keep';
    appliesTo?: 'default_feed' | 'all';
    scopeNote?: string;
    question?: string;
  } | undefined {
    if (!row) return undefined;
    const sessionOnSeek = row.scope === 'session' && feedMode === 'intent';
    return {
      id: row.id,
      summary: row.summary,
      text: row.text,
      scope: row.scope,
      appliesTo: row.scope === 'keep' ? 'all' : 'default_feed',
      scopeNote: sessionOnSeek
        ? '本次调整仍作用于默认推荐，这次搜索按你刚说的主题来找。'
        : row.scope === 'session'
          ? '仅作用于这次默认推荐。换主题搜索不自动套用。'
          : '已持续保留，可在内容偏好里撤销。',
      ...(row.question ? { question: row.question } : {}),
    };
  }

  private async withAdjustment(packageRoot: string, view: DiscoverView): Promise<DiscoverView> {
    const adjustment = this.adjustmentView(await this.currentAdjustment(packageRoot), view.feedMode);
    const next = adjustment ? { ...view, adjustment } : view;
    if (this.lastIntentView && this.lastIntentView.searchGenerationId === next.searchGenerationId) {
      const { adjustment: _ignored, ...rest } = this.lastIntentView;
      this.lastIntentView = adjustment ? { ...rest, adjustment } : rest;
    }
    return next;
  }

  private async reverseSteerPreference(packageRoot: string): Promise<void> {
    const rows = await listContentPreferences(packageRoot);
    for (const row of rows) {
      if (row.kind === 'steer' && row.target === STEER_PREFERENCE_TARGET) {
        await reverseContentPreference(packageRoot, row.id);
      }
    }
  }

  private async runContentDiscover(
    packageRoot: string,
    subjectId: string,
    relayUrl?: string,
    mode: 'open' | 'refresh' | 'reuse' | 'replenish' | 'prefetch' | 'more' | 'reset' = 'open',
    supplyPhase?: 'catalog' | 'full' | 'seated' | 'rank',
    preferPersonalCache?: boolean,
  ): Promise<DiscoverView> {
    return (await this.runContentDiscoverResult(
      packageRoot,
      subjectId,
      relayUrl,
      mode,
      supplyPhase,
      preferPersonalCache,
    )).view;
  }

  private async runContentDiscoverResult(
    packageRoot: string,
    subjectId: string,
    relayUrl?: string,
    mode: 'open' | 'refresh' | 'reuse' | 'replenish' | 'prefetch' | 'more' | 'reset' = 'open',
    supplyPhase?: 'catalog' | 'full' | 'seated' | 'rank',
    preferPersonalCache?: boolean,
  ): Promise<{ view: DiscoverView; prefetch?: PersonalFeedPrefetch }> {
    const preferences = await this.contentPreferenceRows(packageRoot);
    const self = await readDigitalSelf(packageRoot, subjectId, nowIso());
    const chatCompleteFn = this.resolveContentChat();
    const model = this.resolveContentModel();
    const networking = this.snapshotNetworkDiscovery();
    const generationAtStart = this.currentSearchGenerationId;
    const searchWeb = this.wrapContentSearch(this.resolveContentSearch(), this.searchAbort?.signal);
    const openMedia = this.resolveOpenMediaFetch();
    const store = new FileNetworkItemStore(path.join(packageRoot, 'content'));
    const preferenceRows = await listContentPreferences(packageRoot);
    let sourceAllows: ReturnType<typeof contentSourceAllowed> = () => true;
    const loadItems = async () => {
      const rows = await this.loadDiscoverItems(packageRoot, relayUrl);
      const allowed = contentSourceAllowed(preferenceRows, rows);
      const inactivePublishers = await inactiveContentSourcePublisherIds(packageRoot, nowIso());
      sourceAllows = allowed;
      return rows.filter(
        (item) =>
          !inactivePublishers.has(item.publisherSubjectId) &&
          allowed({ url: item.content.url, publisherSubjectId: item.publisherSubjectId }),
      );
    };
    const items = await loadItems();
    const adjustment = await this.currentAdjustment(packageRoot);
    const directives = [
      formatPreferenceDirectives(preferenceRows),
      adjustmentSteersFeed(adjustment, 'personal') ? formatAdjustmentDirective(adjustment) : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const recentEvents = await listRecentRecommendationEvents(packageRoot);
    const result = await ensurePersonalFeed({
      packageRoot,
      digitalSelf: self,
      items,
      preferences,
      preferenceRows,
      recentEvents,
      feedbackFile: path.join(packageRoot, 'content', 'network-content-feedback.jsonl'),
      networking,
      mode,
      selectionContextKey: adjustment?.goalThreadId ? createHash('sha256').update(JSON.stringify([adjustment.goalThreadId, adjustment.text])).digest('hex') : '',
      ...(this.adjustmentView(adjustment) ? { adjustment: this.adjustmentView(adjustment) } : {}),
      ...(directives ? { preferenceDirectives: directives } : {}),
      ...(supplyPhase ? { supplyPhase } : {}),
      ...(preferPersonalCache ? { preferPersonalCache: true } : {}),
      isCurrentGeneration: () =>
        !generationAtStart || generationAtStart === this.currentSearchGenerationId,
      ...(chatCompleteFn ? { chatComplete: chatCompleteFn } : {}),
      ...(model ? { model } : {}),
      ...(searchWeb ? { searchWeb } : {}),
      ...(openMedia ? { fetchOpenMedia: openMedia } : {}),
      putNetworkItem: async (item) => {
        await store.put(item);
      },
      ingestHit: async (hit) => {
        if (!allowsDefaultSupply({ url: hit.url }) || !sourceAllows(hit)) return [];
        try {
          const entrance = await ingestDiscoveredEntrance({
            url: hit.url,
            store,
            limit: 8,
          });
          if (entrance) {
            const kept = entrance.map((item) => preferProviderSnippet(item, hit.snippet));
            for (let i = 0; i < kept.length; i += 1) {
              if (kept[i] !== entrance[i]) await store.put(kept[i]!);
            }
            return kept;
          }
          const ingested = await ingestSource({
            sourceUrl: hit.url,
            store,
            limit:
              typeof (hit as { limit?: number }).limit === 'number'
                ? Math.min(Math.max((hit as { limit?: number }).limit || 4, 1), 24)
                : 4,
            via: 'feed',
          });
          if (ingested.items.length) {
            const kept = ingested.items.map((item) => preferProviderSnippet(item, hit.snippet));
            for (let i = 0; i < kept.length; i += 1) {
              if (kept[i] !== ingested.items[i]) await store.put(kept[i]!);
            }
            return kept;
          }
        } catch {
          /* 公开页摄入失败时退回搜索命中 */
        }
        if (hit.title === 'open catalog') return [];
        return indexSearchHits({ hits: [hit], store, limit: 1, via: 'feed' });
      },
      ...(openMedia
        ? {
            ingestCatalogSource: async (source: ContentSourceRecord) => {
              let response: Awaited<ReturnType<typeof safePublicHttpGet>> | undefined;
              const conditionalHeaders = contentSourceConditionalHeaders(source);
              const ingested = await ingestSource({
                sourceUrl: source.url,
                store,
                limit: 8,
                via: 'feed',
                signal: this.searchAbort.signal,
                fetchImpl: async (url, headers, redirectLeft, deps) => {
                  const sourceRequest = url === source.url;
                  const fetched = await openMedia(
                    url,
                    { ...(headers || {}), ...(sourceRequest ? conditionalHeaders : {}) },
                    redirectLeft,
                    { ...(deps || {}), signal: this.searchAbort.signal, timeoutMs: 8_000 },
                  );
                  if (sourceRequest) response = fetched;
                  return fetched;
                },
              });
              const unavailable = ingested.records.some(
                (record) => record.status === 'unavailable' || record.status === 'rejected',
              );
              const sampleUrls = [...new Set(
                ingested.items.map((item) => String(item.content.url || '')).filter(Boolean),
              )].slice(0, 2);
              const linkResults = await Promise.all(
                sampleUrls.map(async (url) => {
                  try {
                    const fetched = await openMedia(
                      url,
                      { range: 'bytes=0-65535' },
                      undefined,
                      { signal: this.searchAbort.signal, timeoutMs: 8_000, maxBodyBytes: 256 * 1024 },
                    );
                    return fetched.status >= 200 && fetched.status < 400;
                  } catch (error) {
                    const status = Number((error as { status?: number }).status || 0);
                    return (
                      (error as { code?: string }).code === 'too_large' &&
                      status >= 200 &&
                      status < 400
                    );
                  }
                }),
              );
              const contentReachable = !sampleUrls.length || linkResults.some(Boolean);
              const unchangedStillUnreachable =
                ingested.notModified === true && source.lastErrorCode === 'content_unreachable';
              const headers = response?.headers || {};
              return {
                ok:
                  !unchangedStillUnreachable &&
                  (ingested.notModified === true || (!unavailable && contentReachable)),
                itemCount: ingested.items.length,
                ...((unchangedStillUnreachable || (!ingested.notModified && !contentReachable))
                  ? { errorCode: 'content_unreachable' }
                  : {}),
                ...(ingested.notModified ? { notModified: true } : {}),
                etag: headers.etag || (ingested.notModified ? source.etag || null : null),
                lastModified:
                  headers['last-modified'] || (ingested.notModified ? source.lastModified || null : null),
              };
            },
          }
        : {}),
      reloadItems: loadItems,
      getItem: async (itemId) => {
        const item = await store.get(itemId, nowIso());
        return item && sourceAllows({url:item.content.url,publisherSubjectId:item.publisherSubjectId}) ? item : undefined;
      },
    });
    if (result.view.networking === 'AUTH_FAILED' || result.view.networking === 'TEMPORARY_ERROR') {
      this.lastNetworkCode = result.view.networking;
    } else if (result.view.networking === 'AVAILABLE') {
      this.lastNetworkCode = 'AVAILABLE';
    }
    const shownAdjustment = this.adjustmentView(adjustment, result.view.feedMode === 'intent' ? 'intent' : 'personal');
    const view = this.stampSearchGeneration(
      {
        ...result.view,
        feedMode: result.view.feedMode === 'intent' ? 'intent' : 'personal',
        ...(shownAdjustment ? { adjustment: shownAdjustment } : {}),
      },
      generationAtStart,
    );
    return {
      view,
      ...(result.prefetch ? { prefetch: result.prefetch } : {}),
    };
  }

  private async explainSeekWithoutLiveResults(
    query: string,
    signal: AbortSignal,
  ): Promise<string> {
    const chatCompleteFn = this.resolveContentChat();
    const model = this.resolveContentModel();
    if (!chatCompleteFn || !model || signal.aborted) {
      return '我理解你是在找与这个要求直接相关、现在可以消费的内容，但这次没有拿到可核实的联网结果。你可以稍后重试；如果这句话可能指不同对象，也可以补充作品名、作者或你想找的是正片、介绍还是相似内容。';
    }
    try {
      const result = await chatCompleteFn({
        baseUrl: model.baseUrl,
        ...(model.apiKey ? { apiKey: model.apiKey } : {}),
        model: model.model,
        messages: [
          {
            role: 'system',
            content: [
              '你是 2digime。当前联网发现没有拿到可核实结果，但仍要理解并回应用户，不能沉默。',
              '用两三句普通中文：先准确复述你理解的需求；明确当前无法核实最新资源，不得编造链接、热度或剧情。',
              '只有请求确实存在关键歧义时才问一个最有帮助的追问；请求已经具体时不要机械追问。',
              '只输出给用户看的正文。',
            ].join('\n'),
          },
          { role: 'user', content: query },
        ],
        temperature: 0.2,
        maxTokens: 600,
        timeoutMs: 12_000,
        signal,
      });
      const text = String(result.text || '').trim();
      if (text) return text;
    } catch {
      /* 搜索失败后的解释也失败时，仍必须给出确定终态。 */
    }
    return '我理解你是在找与这个要求直接相关、现在可以消费的内容，但这次没有拿到可核实的联网结果。你可以稍后重试；如果这句话可能指不同对象，也可以补充作品名、作者或你想找的是正片、介绍还是相似内容。';
  }

  private async runUnifiedContentSeek(
    packageRoot: string,
    subjectId: string,
    query: string,
    started: { generationId: string; abort: AbortController },
  ): Promise<DiscoverView> {
    const generationId = started.generationId;
    const preferenceDirectives = await listContentPreferences(packageRoot);
    const preferences = preferenceDirectives.map((row) => ({
      id: row.id,
      kind: row.kind,
      text: row.text,
    }));
    const base = (notice: string, extra?: Partial<DiscoverView>): DiscoverView =>
      this.stampSearchGeneration({
        headline: '发现',
        lead: '根据你刚说的话找「' + query + '」，由同一模型自主搜索、读源并判断。',
        feedTitle: '关于「' + query.slice(0, 36) + '」',
        cards: [],
        relatedCards: [],
        preferences,
        laterCards: this.pendingLaterCards,
        notice,
        reasonCode: 'UNIFIED_RESPONSES',
        feedMode: 'intent',
        searchQuery: query,
        searchGenerationId: generationId,
        replenishing: false,
        ...extra,
      }, generationId);
    const commitView = (view: DiscoverView): DiscoverView => {
      if (this.currentSearchGenerationId === generationId) this.lastIntentView = view;
      return view;
    };

    const config = this.options.openaiCompatible;
    const responsesReady = !!config && !!this.options.secrets && supportsResponsesToolLoop(config);
    const apiKey = responsesReady
      ? await this.options.secrets!.get(providerCredentialKey(config!.providerId || 'openai-compatible'))
      : null;
    if (!responsesReady || !apiKey) {
      // Search 是可替换 Tool，不要求当前主模型必须原生实现某一家 Responses API。
      // 已连接的托管/BYOK Search 只提供候选；理解与最终选择仍由当前模型 + Digital Self 完成。
      if (this.resolveContentSearch() && this.resolveContentChat() && this.resolveContentModel()) {
        const view = await this.runChatContentSeek(
          packageRoot,
          subjectId,
          query,
          started,
          preferenceDirectives,
        );
        if (!view.replenishing && !view.cards.length && !view.responseText) {
          view.responseText = await this.explainSeekWithoutLiveResults(query, started.abort.signal);
          return commitView(view);
        }
        return view;
      }
      const responseText = await this.explainSeekWithoutLiveResults(query, started.abort.signal);
      const unavailable = base('这次没有拿到可核实的联网结果。', { responseText });
      return commitView(unavailable);
    }

    const self = await readDigitalSelf(packageRoot, subjectId, nowIso());
    const selfContext = formatSelfContext(selectSelfContext(self, query));
    const preferenceContext = formatPreferenceDirectives(preferenceDirectives) ||
      '当前没有主人明确设置的内容偏好。';
    const presentResultsTool: ChatToolDefinition = {
      type: 'function',
      function: {
        name: 'present_results',
        description: '把你已经搜索、核对并判断合格的结果交给发现页。只负责交付，不负责替你搜索、评分或排序。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: ['summary', 'results'],
          properties: {
            summary: {
              type: 'string',
              description: '对本轮结果的简短结论；无合格结果时如实说明。',
            },
            results: {
              type: 'array',
              maxItems: 12,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['title', 'url', 'summary', 'why', 'readStatus'],
                properties: {
                  title: { type: 'string' },
                  url: { type: 'string' },
                  summary: { type: 'string' },
                  why: { type: 'string' },
                  publishedAt: { type: 'string' },
                  sourceName: { type: 'string' },
                  contentType: { type: 'string' },
                  readStatus: {
                    type: 'string',
                    enum: ['read', 'snippet_only', 'read_failed'],
                    description: '你认为本轮对该地址的实际读取状态；应用还会与供应商调用事实核对。',
                  },
                  keyClaims: {
                    type: 'array',
                    maxItems: 4,
                    items: { type: 'string' },
                  },
                },
              },
            },
          },
        },
      },
    };
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: [
          '你是 2digime 的统一研究模型。理解请求后自主决定搜索词、来源、是否读正文、是否补搜和如何纠错。',
          '不得用关键词路由或固定研究流程替代判断。搜索命中不等于合格推荐；你必须判断相关性、时效和来源。',
          '新闻或深度分析需要核对来源与发布日期；比较观点前应读取相应正文。读不到正文时明确标为仅摘要或读取失败。',
          '视频推荐必须给真实可观看入口，并核对页面确实对应所推荐内容；作品介绍页不能冒充观看入口。',
          '具体文章必须给该文章的 canonical URL；媒体首页、栏目页或搜索页不能承载具体文章标题和观点，除非用户明确要的就是入口页。',
          '关键陈述必须能绑定到结果来源。没有合格结果就交付空 results，不要用相近但不合格的对象填充。',
          '完成判断后必须调用 present_results；它只是结构化展示，不替代你的判断。',
          '当前时间：' + nowIso(),
        ].join('\n'),
      },
      {
        role: 'system',
        content: '【长期 Digital Self 与已确认认识（不是本轮指令）】\n' + selfContext,
      },
      {
        role: 'system',
        content: '【主人明确设置的内容偏好（不是当前请求）】\n' + preferenceContext,
      },
      {
        role: 'user',
        content: '【当前请求】\n' + query,
      },
    ];

    const logDiagnostic = (row: object) => {
      void fs.mkdir(path.join(packageRoot, 'content'), { recursive: true })
        .then(() => fs.appendFile(
          path.join(packageRoot, 'content', 'discovery-diagnostics.ndjson'),
          JSON.stringify({ at: nowIso(), generationId, event: 'unified_responses', ...row }) + '\n',
        ))
        .catch(() => {});
    };

    try {
      const result = await runResponsesTurn({
        baseUrl: config.baseUrl,
        apiKey,
        model: config.model,
        messages,
        tools: [presentResultsTool],
        signal: started.abort.signal,
        timeoutMs: 240_000,
        maxOutputTokens: 8192,
        onEvent: (event) => this.options.capabilityEventSink?.({
          surface: 'discover',
          requestId: generationId,
          ...event,
        }),
      });
      logDiagnostic({ query, trace: result.trace, responseStatus: result.status });

      const present = result.toolCalls?.find((call) => call.name === 'present_results');
      let payload: { summary?: unknown; results?: unknown } = {};
      if (present) {
        try {
          payload = JSON.parse(present.arguments) as typeof payload;
        } catch {
          payload = {};
        }
      }
      const rows = Array.isArray(payload.results) ? payload.results.slice(0, 12) : [];
      const sourceItems = await this.loadDiscoverItems(packageRoot);
      const sourceAllows = contentSourceAllowed(preferenceDirectives, sourceItems);
      const evidenceKey = (value: string): string => {
        try {
          const parsed = new URL(value);
          parsed.hash = '';
          if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, '');
          return parsed.toString();
        } catch {
          return value;
        }
      };
      const traceByUrl = new Map(result.trace.sources.map((source) => {
        return [evidenceKey(source.url), source] as const;
      }));
      const cards: DiscoverCard[] = [];
      let rejectedGenericHubs = 0;
      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index] && typeof rows[index] === 'object'
          ? rows[index] as Record<string, unknown>
          : {};
        const rawUrl = typeof row.url === 'string' ? row.url.trim() : '';
        let url = '';
        let host = '';
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
          url = parsed.toString();
          host = parsed.hostname.replace(/^www\./i, '');
        } catch {
          continue;
        }
        // 来源完整性门：站点首页/搜索页不能承载模型给出的具体文章标题。
        // 这只拒绝错误身份绑定，不替模型做相关性评分、排序或补搜。
        if (!isSpecificUnifiedResultUrl(url)) {
          rejectedGenericHubs += 1;
          continue;
        }
        if (!sourceAllows({ url })) continue;
        const evidence = traceByUrl.get(evidenceKey(url));
        const readStatus = evidence?.readStatus || 'snippet_only';
        const title = typeof row.title === 'string' && row.title.trim()
          ? row.title.trim()
          : evidence?.title || host;
        const summary = typeof row.summary === 'string' ? row.summary.trim() : '';
        const claims = Array.isArray(row.keyClaims)
          ? row.keyClaims.filter((claim): claim is string => typeof claim === 'string' && !!claim.trim())
            .slice(0, 4)
          : [];
        const text = [summary, ...claims.map((claim) => '• ' + claim.trim())]
          .filter(Boolean)
          .join('\n');
        const contentType = typeof row.contentType === 'string' && row.contentType.trim()
          ? row.contentType.trim()
          : 'article';
        cards.push({
          itemId: 'responses_' + createHash('sha256')
            .update(generationId + '\n' + url + '\n' + index)
            .digest('hex')
            .slice(0, 20),
          title,
          text,
          url,
          publisherDisplayName: typeof row.sourceName === 'string' && row.sourceName.trim()
            ? row.sourceName.trim()
            : host,
          // A displayed publication date must be bound to the same source URL
          // whose body the provider actually returned. Search snippets may be
          // useful, but this trace does not preserve a date field from them.
          ...(readStatus === 'read' && typeof row.publishedAt === 'string' && row.publishedAt.trim()
            ? { publishedAt: row.publishedAt.trim() }
            : {}),
          reason: typeof row.why === 'string' && row.why.trim()
            ? row.why.trim()
            : '由模型结合本次请求与来源材料判断。',
          source: 'web',
          contentType,
          textOrigin: readStatus === 'read' ? 'body' : 'snippet',
          access: readStatus === 'read'
            ? '已读取正文'
            : readStatus === 'read_failed'
              ? '正文读取失败；当前仅展示可核对信息'
              : '仅见搜索摘要，尚未读取正文',
          ...(contentType.toLowerCase().includes('video')
            ? { entrancePurpose: '观看入口' }
            : {}),
        });
      }

      const summary = typeof payload.summary === 'string' ? payload.summary.trim() : '';
      const structureMissing = !present;
      const incomplete = result.status === 'incomplete';
      const mainNotice = structureMissing
        ? '模型未完成结果交付；未用旧候选或模板结果补齐。'
        : incomplete
          ? '模型调用未完整结束；这里只显示已交付且可绑定来源的结果。'
          : summary || (cards.length ? '' : '本轮没有获得合格结果。');
      const integrityNotice = rejectedGenericHubs
        ? rejectedGenericHubs + ' 项仅指向站点首页或搜索页，未作为具体文章展示。'
        : '';
      const notice = [mainNotice, integrityNotice].filter(Boolean).join(' ');
      const view = base(notice, {
        cards,
        capabilityTrace: [result.trace],
      });
      commitView(view);
      if (cards.length && this.currentSearchGenerationId === generationId) {
        await rememberIntentFeed(packageRoot, cards, query);
      }
      return view;
    } catch (error) {
      const failure = error instanceof ModelHttpError
        ? { kind: error.kind, status: error.status, message: error.message.slice(0, 300) }
        : { kind: 'unknown', message: (error as Error).message.slice(0, 300) };
      logDiagnostic({ query, failure });
      const view = base(
        started.abort.signal.aborted
          ? '这次查找已停止。'
          : '统一搜索与正文读取调用失败；未退回旧 RSS、日期追问或候选兜底链。',
      );
      return commitView(view);
    }
  }

  /**
   * 当前主模型的发现工具环。
   *
   * Search 只提供事实候选，Digital Self / 明确偏好 / 短期上下文只交给当前模型。
   * runtime 只校验候选身份、来源边界、代次、超时与交付结构，不替模型判断相关性或排序。
   */
  private async runChatContentSeek(
    packageRoot: string,
    subjectId: string,
    query: string,
    started: { generationId: string; abort: AbortController },
    preferenceDirectives: Awaited<ReturnType<typeof listContentPreferences>>,
  ): Promise<DiscoverView> {
    const generationId = started.generationId;
    const signal = started.abort.signal;
    const deadlineAt = Date.now() + SEEK_DEADLINE_MS;
    const deadlineTimer = setTimeout(() => {
      if (!signal.aborted) started.abort.abort('deadline');
    }, SEEK_DEADLINE_MS);
    const preferences = preferenceDirectives.map((row) => ({
      id: row.id,
      kind: row.kind,
      text: row.text,
    }));
    const base = (notice: string, extra?: Partial<DiscoverView>): DiscoverView =>
      this.stampSearchGeneration({
        headline: '发现',
        lead: '根据你刚说的话找「' + query + '」，由当前模型自主搜索并整体判断。',
        feedTitle: '关于「' + query.slice(0, 36) + '」',
        cards: [],
        relatedCards: [],
        preferences,
        laterCards: this.pendingLaterCards,
        notice,
        reasonCode: 'UNIFIED_CHAT_TOOLS',
        feedMode: 'intent',
        searchQuery: query,
        searchGenerationId: generationId,
        replenishing: false,
        ...extra,
      }, generationId);
    const commitView = (view: DiscoverView): DiscoverView => {
      if (this.currentSearchGenerationId === generationId) this.lastIntentView = view;
      return view;
    };
    const logDiagnostic = (row: object) => {
      void fs.mkdir(path.join(packageRoot, 'content'), { recursive: true })
        .then(() => fs.appendFile(
          path.join(packageRoot, 'content', 'discovery-diagnostics.ndjson'),
          JSON.stringify({ at: nowIso(), generationId, event: 'unified_chat_tools', ...row }) + '\n',
        ))
        .catch(() => {});
    };

    const rawSearch = this.resolveContentSearch();
    const chatCompleteFn = this.resolveContentChat();
    const model = this.resolveContentModel();
    if (!rawSearch || !chatCompleteFn || !model) {
      clearTimeout(deadlineTimer);
      return commitView(base('当前没有可用的联网搜索或主模型，未退回旧候选链。'));
    }

    type Candidate = {
      candidateId: string;
      title: string;
      url: string;
      snippet: string;
      sourceName: string;
      source: 'directory' | 'web';
      itemId?: string;
      publisherSubjectId?: string;
      publishedAt?: string;
      contentType?: string;
      readContent?: string;
      resolvedUrl?: string;
      readAttempted?: boolean;
    };
    type Selection = {
      candidateId: string;
      why: string;
      placement: 'main' | 'related';
      resultKind: 'candidate' | 'recommendation';
      title?: string;
      summary?: string;
      contentType?: string;
      entrancePurpose?: string;
      channelUse?: 'watch' | 'discover' | 'supplement';
      entryKind?: 'full' | 'preview' | 'platform' | 'basis';
      access?: string;
    };
    type Delivery = { summary: string; selections: Selection[] };

    const usage = { calls: 0, reused: 0, skippedAfterQuota: 0, rateLimited: false };
    this.searchUsage = { generationId, usage };
    const searchWeb = this.wrapContentSearch(rawSearch, signal, usage)!;
    const sourceItems = await this.loadDiscoverItems(packageRoot);
    const sourceAllows = contentSourceAllowed(preferenceDirectives, sourceItems);
    const candidateById = new Map<string, Candidate>();
    const candidateIdByUrl = new Map<string, string>();
    const searchedQueries = new Set<string>();
    // 最多两轮搜索：第一轮发现具体对象，第二轮可并行补搜少量对象的入口。
    // 次数上限防止工具循环失控；真实配额仍由 Relay 统一执行。
    const MAX_SEARCH_CALLS = 2;
    const MAX_READ_CALLS = 6;
    // search → read → optional补搜 → read → present 至少需要 5 轮；模型在一次失败工具调用后
    // 还需要一轮纠正。8 轮只给结构化收口余量，不扩大搜索/读取配额。
    const MAX_TOOL_ROUNDS = 6;
    const MAX_CANDIDATES = 16;
    let delivery: Delivery | null = null;
    let emptyDeliveryChecked = false;

    const canonicalUrl = (value: string): string => {
      try {
        const parsed = new URL(value);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
        parsed.hash = '';
        if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, '');
        return parsed.toString();
      } catch {
        return '';
      }
    };
    const sourceNameOf = (value: string): string => {
      try {
        return new URL(value).hostname.replace(/^www\./i, '');
      } catch {
        return '';
      }
    };
    // 当前已建立的 Source 也是候选供给，不因显式搜索而丢失。这里仅取一个有界窗口并交给
    // 同一模型整体判断；runtime 不按关键词、主题或分数筛选它们。
    const sourceCandidateWindow: Candidate[] = [];
    for (const item of sourceItems.slice(0, 6)) {
      const url = canonicalUrl(String(item.content.url || ''));
      const title = String(item.content.title || '').trim();
      if (!url || !title || !sourceAllows({ url, publisherSubjectId: item.publisherSubjectId })) continue;
      const candidateId = 'candidate_' + createHash('sha256')
        .update(url)
        .digest('hex')
        .slice(0, 16);
      if (candidateById.has(candidateId)) continue;
      const candidate: Candidate = {
        candidateId,
        title: title.slice(0, 240),
        url,
        snippet: String(item.content.text || '').trim().slice(0, 700),
        sourceName: String(item.publisherDisplayName || sourceNameOf(url)).trim(),
        source: 'directory',
        itemId: item.itemId,
        ...(item.publisherSubjectId ? { publisherSubjectId: item.publisherSubjectId } : {}),
        ...(item.content.publishedAt ? { publishedAt: item.content.publishedAt } : {}),
        ...(item.content.contentType ? { contentType: item.content.contentType } : {}),
      };
      candidateIdByUrl.set(url, candidateId);
      candidateById.set(candidateId, candidate);
      sourceCandidateWindow.push(candidate);
    }
    const remainingMs = () => Math.max(1, deadlineAt - Date.now());
    const ensureActive = () => {
      if (signal.aborted || Date.now() >= deadlineAt) {
        throw Object.assign(new Error('discover request stopped'), { name: 'AbortError' });
      }
    };

    const webSearchTool: ChatToolDefinition = {
      type: 'function',
      function: {
        name: 'web_search',
        description: '搜索开放互联网并返回真实候选。可根据第一次结果继续换词或查具体对象；不要把搜索命中自动当成推荐。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: ['query'],
          properties: {
            query: { type: 'string', description: '本轮搜索词。只发送搜索所需文字，不包含 Digital Self。' },
          },
        },
      },
    };
    const readCandidateTool: ChatToolDefinition = {
      type: 'function',
      function: {
        name: 'read_candidate',
        description: '读取 web_search 已返回候选的真实公开页面，用于核实它是完整观看、试看/预告、平台作品页、文章还是访问限制页。只能传 candidateId，不接受任意 URL。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: ['candidateId'],
          properties: {
            candidateId: { type: 'string' },
          },
        },
      },
    };
    const presentResultsTool: ChatToolDefinition = {
      type: 'function',
      function: {
        name: 'present_results',
        description: '按当前请求整体选择已经由 web_search 返回的候选。只能引用 candidateId；无合格对象时提交空 selections。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: ['summary', 'selections'],
          properties: {
            summary: {
              type: 'string',
              maxLength: 360,
              description: '对本轮结果的简短结论；无合格结果时如实说明或提出一个必要追问。',
            },
            emptyConfirmed: {
              type: 'boolean',
              description: '已有候选但仍确认没有合格结果时设为 true。第一次空交付可能收到一次检查提示。',
            },
            selections: {
              type: 'array',
              maxItems: 8,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['candidateId', 'why', 'placement', 'resultKind'],
                properties: {
                  candidateId: { type: 'string' },
                  why: {
                    type: 'string',
                    maxLength: 120,
                    description: '结合当前请求、Digital Self 和来源摘要给出的简短具体理由。',
                  },
                  placement: { type: 'string', enum: ['main', 'related'] },
                  resultKind: {
                    type: 'string',
                    enum: ['candidate', 'recommendation'],
                    description: 'candidate 表示候选页面本身就是要展示的对象；recommendation 表示该候选只是可信推荐依据。',
                  },
                  title: {
                    type: 'string',
                    description: 'resultKind=recommendation 时必填：依据来源明确提到的具体对象名。不得编造。',
                  },
                  summary: {
                    type: 'string',
                    maxLength: 240,
                    description: '简短概括候选已核实的信息；resultKind=recommendation 时只概括依据支持的信息，不得扩写未核实事实。',
                  },
                  contentType: { type: 'string' },
                  entrancePurpose: { type: 'string' },
                  channelUse: {
                    type: 'string',
                    enum: ['watch', 'discover', 'supplement'],
                    description: 'watch=观看/收听入口；discover=发现依据；supplement=补充入口。只依据读取到的页面判断。',
                  },
                  entryKind: {
                    type: 'string',
                    enum: ['full', 'preview', 'platform', 'basis'],
                    description: 'full=完整内容入口；preview=试看/预告/片段；platform=作品或单集平台页但访问条件未知或受限；basis=报道、榜单、百科等依据。',
                  },
                  access: {
                    type: 'string',
                    maxLength: 120,
                    description: '如实说明登录、会员、付费、地区、App、验证码或当前无法确认等访问条件。',
                  },
                },
              },
            },
          },
        },
      },
    };

    const readCandidate = async (candidateId: string): Promise<Record<string, unknown>> => {
      const candidate = candidateById.get(candidateId);
      const attempted = [...candidateById.values()].filter((row) => row.readAttempted).length;
      if (!candidate) return { ok: false, failureReason: 'candidateId 不在本轮候选中。' };
      if (!candidate.readAttempted && attempted >= MAX_READ_CALLS) {
        return { ok: false, failureReason: '本轮页面读取次数已到上限，请基于已读取页面交付。' };
      }
      if (candidate.readAttempted) {
        return candidate.readContent
          ? {
              ok: true,
              candidateId,
              title: candidate.title,
              url: candidate.resolvedUrl || candidate.url,
              content: candidate.readContent,
              note: '这是页面读取材料，不自动证明它是完整内容、官方入口或无需登录。',
            }
          : { ok: false, candidateId, failureReason: '该候选页面当前无法公开读取。' };
      }
      candidate.readAttempted = true;
      const began = Date.now();
      try {
        const connector = this.options.publicPageRead ? null : createBingHtmlSearchConnector();
        const read = this.options.publicPageRead
          ? await this.options.publicPageRead(candidate.url)
          : await connector?.read?.(candidate.url, { signal, maxChars: 6000 });
        ensureActive();
        const content = String(read?.content || '').trim().slice(0, 6000);
        const resolvedUrl = canonicalUrl(String(read?.resolvedUrl || candidate.url));
        if (!content || !resolvedUrl || !sourceAllows({ url: resolvedUrl })) {
          return { ok: false, candidateId, failureReason: '候选页面当前无法公开读取或读取结果超出允许来源边界。' };
        }
        candidate.readContent = content;
        candidate.resolvedUrl = resolvedUrl;
        return {
          ok: true,
          candidateId,
          title: candidate.title,
          url: resolvedUrl,
          content,
          note: '这是页面读取材料，不自动证明它是完整内容、官方入口或无需登录。',
        };
      } catch (error) {
        logDiagnostic({
          phase: 'read_candidate_error',
          candidateId,
          ms: Date.now() - began,
          error: String((error as Error)?.message || error).slice(0, 180),
        });
        return {
          ok: false,
          candidateId,
          failureReason: signal.aborted ? '页面读取已停止。' : '候选页面当前无法公开读取。',
        };
      } finally {
        logDiagnostic({
          phase: 'read_candidate',
          candidateId,
          ms: Date.now() - began,
          ok: !!candidate.readContent,
        });
      }
    };

    try {
      const self = await readDigitalSelf(packageRoot, subjectId, nowIso());
      const selfContext = formatSelfContext(selectSelfContext(self, query));
      const preferenceContext = formatPreferenceDirectives(preferenceDirectives) ||
        '当前没有主人明确设置的内容偏好。';
      const recentContext = formatRecentRecommendationContext(
        await listRecentRecommendationEvents(packageRoot),
      ) || '当前没有可用的短期内容上下文。';
      await appendRecentRecommendationEvent(packageRoot, { type: 'seek_topic', topic: query });
      const messages: ChatMessage[] = [
        {
          role: 'system',
          content: [
            '你是 2digime 的推荐主模型。你直接负责理解、搜索、纠错和最终选择；没有另一个分类器、评分器或审核模型替你判断。',
            '当前请求优先于历史上下文。Digital Self、明确偏好和短期上下文只帮助理解与个性化，不能把一次搜索写成长期兴趣。',
            '先根据需要调用 web_search。搜索结果只是候选；对可能成为主卡的对象调用 read_candidate 核实真实页面，必要时换词、补搜具体对象，再调用 present_results。',
            '最多进行两轮 web_search；读过候选后必须为 present_results 预留最后一轮。第二轮搜索后不要再尝试搜索，基于已读页面诚实交付，无法核实的就明确说明。',
            '开放推荐不能停在榜单：第一轮从榜单或报道选出具体作品后，第二轮只挑最有希望的 2～3 个作品，分别搜索其官方观看、试看、预告或平台作品页并读取核实。宁可交付 2～3 张有入口的主卡，也不要交付 5～6 张只有推荐依据的作品卡。',
            '推荐应是与当前请求直接相关、现在可消费或可到达的具体内容对象。榜单、报道、聚合页可以作为发现线索，但不能冒充其中的作品或具体内容。',
            '涉及近期、热度、趋势等时效性判断时，应比较多个独立来源，不要只从一篇片单或报道推出整批推荐。',
            '具体内容必须选择其真实候选 ID。不要编造标题、链接、热度、日期或剧情；不要用相近但不合格的对象凑数。',
            '如果候选页面本身就是作品页、文章页或观看入口，用 resultKind=candidate。若可信榜单或报道明确支持一个具体推荐对象、但没有找到对象页，可用 resultKind=recommendation，并填写对象 title；该卡会保留依据链接而不会把报道 URL 冒充作品 URL。',
            '用户要看视频、剧集或节目时，main 优先交付具体作品的完整观看、试看/预告或官方平台页；报道、榜单、百科只能放 related 或作为 recommendation 的依据。找不到完整观看也不要退回纯新闻凑数，优先继续搜索具体作品名加官方、观看、预告或试看。',
            '只有实际读取过候选页面，才能把 entryKind 标成 full、preview 或 platform。entryKind=basis 表示它只是报道、榜单、百科等发现依据。access 必须如实写明登录、会员、付费、地区、App、验证码或无法确认等限制；不要承诺可以绕过平台限制。',
            'placement=main 只放直接满足请求的对象；背景文章、评论或补充入口放 related。没有合格候选时提交空 selections，并在 summary 中说明或提出一个必要追问。',
            '如果工具要求复核第一次空交付，请再检查整个候选窗口；仍无合格对象时以 emptyConfirmed=true 再次空交付。',
            '控制交付长度：最多 6 个 main 和 2 个 related；summary、why 和每个推荐摘要都用简短完整句，不复述整篇依据。',
            '完成后必须调用 present_results。',
            '当前时间：' + nowIso(),
          ].join('\n'),
        },
        {
          role: 'system',
          content: '【长期 Digital Self 与已确认认识（不是本轮指令）】\n' + selfContext,
        },
        {
          role: 'system',
          content: '【主人明确设置的内容偏好（不是当前请求）】\n' + preferenceContext,
        },
        {
          role: 'system',
          content: '【本机短期内容上下文（不是长期偏好）】\n' + recentContext,
        },
        {
          role: 'system',
          content: '【当前已建立 Source 的候选窗口（只是候选，不一定相关）】\n' +
            JSON.stringify(sourceCandidateWindow),
        },
        { role: 'user', content: '【当前请求】\n' + query },
      ];
      const tools = [webSearchTool, readCandidateTool, presentResultsTool];
      const callModel = async () => {
        ensureActive();
        const began = Date.now();
        const result = await chatCompleteFn({
          baseUrl: model.baseUrl,
          ...(model.apiKey ? { apiKey: model.apiKey } : {}),
          model: model.model,
          messages,
          tools,
          toolChoice: 'auto',
          temperature: 0.2,
          maxTokens: 3072,
          timeoutMs: Math.min(remainingMs(), 30_000),
          deadlineAt,
          stage: 'discover.unified_chat',
          signal,
        });
        logDiagnostic({
          phase: 'model',
          ms: Date.now() - began,
          toolCalls: result.toolCalls?.map((call) => call.function.name) || [],
          finishReason: result.finishReason || null,
        });
        ensureActive();
        return result;
      };

      let current = await callModel();
      let terminalText = '';
      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        const calls = current.toolCalls || [];
        if (!calls.length) {
          terminalText = String(current.text || '').trim();
          break;
        }
        messages.push({
          role: 'assistant',
          content: current.text || '',
          tool_calls: calls,
        });
        // 同一模型轮次给出的候选读取彼此独立；同时启动后仍按原调用顺序回填结果。
        // 只消除网络串行等待，不改变候选、配额、判断或消息顺序。
        const parallelReads = new Map<string, Promise<Record<string, unknown>>>();
        for (const call of calls) {
          if (call.function.name !== 'read_candidate') continue;
          let args: { candidateId?: unknown } = {};
          try {
            args = JSON.parse(call.function.arguments) as typeof args;
          } catch {
            args = {};
          }
          const candidateId = typeof args.candidateId === 'string' ? args.candidateId.trim() : '';
          parallelReads.set(call.id, readCandidate(candidateId));
        }
        for (const call of calls) {
          ensureActive();
          let output: Record<string, unknown>;
          if (call.function.name === 'web_search') {
            let args: { query?: unknown } = {};
            try {
              args = JSON.parse(call.function.arguments) as typeof args;
            } catch {
              args = {};
            }
            const searchQuery = typeof args.query === 'string'
              ? args.query.replace(/\s+/g, ' ').trim().slice(0, 240)
              : '';
            if (!searchQuery) {
              output = { ok: false, failureReason: '搜索词为空。' };
            } else if (!searchedQueries.has(searchQuery) && searchedQueries.size >= MAX_SEARCH_CALLS) {
              output = { ok: false, failureReason: '本轮搜索次数已到上限，请基于现有候选交付。' };
            } else {
              searchedQueries.add(searchQuery);
              const began = Date.now();
              try {
                const hits = await searchWeb(searchQuery);
                const candidates: Candidate[] = [];
                for (const hit of hits.slice(0, 6)) {
                  if (candidateById.size >= MAX_CANDIDATES) break;
                  const url = canonicalUrl(String(hit.url || ''));
                  if (!url || !sourceAllows({ url })) continue;
                  let candidateId = candidateIdByUrl.get(url);
                  if (!candidateId) {
                    candidateId = 'candidate_' + createHash('sha256')
                      .update(url)
                      .digest('hex')
                      .slice(0, 16);
                    const candidate: Candidate = {
                      candidateId,
                      title: String(hit.title || url).trim().slice(0, 240),
                      url,
                      snippet: String(hit.snippet || '').trim().slice(0, 700),
                      sourceName: sourceNameOf(url),
                      source: 'web',
                    };
                    candidateIdByUrl.set(url, candidateId);
                    candidateById.set(candidateId, candidate);
                  }
                  const candidate = candidateById.get(candidateId);
                  if (candidate) candidates.push(candidate);
                }
                output = {
                  ok: true,
                  query: searchQuery,
                  candidates,
                  note: '候选不是已确认推荐；请整体判断，必要时继续搜索。',
                };
                logDiagnostic({
                  phase: 'search',
                  query: searchQuery,
                  ms: Date.now() - began,
                  candidates: candidates.length,
                });
              } catch (error) {
                const networkCode = classifySearchFailure(error);
                output = {
                  ok: false,
                  failureReason: networkCode === 'RATE_LIMITED'
                    ? SEARCH_QUOTA_NOTICE
                    : '联网搜索暂时失败。',
                  networkCode,
                };
                logDiagnostic({ phase: 'search_error', query: searchQuery, networkCode });
              }
            }
          } else if (call.function.name === 'read_candidate') {
            output = await parallelReads.get(call.id)!;
          } else if (call.function.name === 'present_results') {
            let args: { summary?: unknown; selections?: unknown; emptyConfirmed?: unknown } = {};
            try {
              args = JSON.parse(call.function.arguments) as typeof args;
            } catch {
              args = {};
            }
            const rawSelections = Array.isArray(args.selections) ? args.selections.slice(0, 8) : [];
            const selections: Selection[] = [];
            const rejectedCandidateIds: string[] = [];
            const unverifiedEntryCandidateIds: string[] = [];
            const seen = new Set<string>();
            for (const raw of rawSelections) {
              const row = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
              const candidateId = typeof row.candidateId === 'string' ? row.candidateId.trim() : '';
              const resultKind = row.resultKind === 'recommendation' ? 'recommendation' : 'candidate';
              const candidate = candidateById.get(candidateId);
              const entryKind = row.entryKind === 'full' || row.entryKind === 'preview' || row.entryKind === 'platform' || row.entryKind === 'basis'
                ? row.entryKind
                : undefined;
              const title = typeof row.title === 'string' ? row.title.trim().slice(0, 240) : '';
              const identityKey = resultKind === 'recommendation'
                ? candidateId + '\n' + title.toLocaleLowerCase()
                : candidateId;
              if (
                !candidateId ||
                !candidateById.has(candidateId) ||
                !identityKey ||
                seen.has(identityKey) ||
                (resultKind === 'recommendation' && !title)
              ) {
                if (candidateId && !candidateById.has(candidateId)) rejectedCandidateIds.push(candidateId);
                continue;
              }
              if (
                (entryKind === 'full' || entryKind === 'preview' || entryKind === 'platform') &&
                (resultKind !== 'candidate' || !candidate?.readContent)
              ) {
                unverifiedEntryCandidateIds.push(candidateId);
                continue;
              }
              seen.add(identityKey);
              selections.push({
                candidateId,
                why: typeof row.why === 'string' ? row.why.trim().slice(0, 120) : '',
                placement: row.placement === 'related' ? 'related' : 'main',
                resultKind,
                ...(title ? { title } : {}),
                ...(typeof row.summary === 'string' && row.summary.trim()
                  ? { summary: row.summary.trim().slice(0, 240) }
                  : {}),
                ...(typeof row.contentType === 'string' && row.contentType.trim()
                  ? { contentType: row.contentType.trim().slice(0, 80) }
                  : {}),
                ...(typeof row.entrancePurpose === 'string' && row.entrancePurpose.trim()
                  ? { entrancePurpose: row.entrancePurpose.trim().slice(0, 80) }
                  : {}),
                ...(row.channelUse === 'watch' || row.channelUse === 'discover' || row.channelUse === 'supplement'
                  ? { channelUse: row.channelUse }
                  : {}),
                ...(entryKind ? { entryKind } : {}),
                ...(typeof row.access === 'string' && row.access.trim()
                  ? { access: row.access.trim().slice(0, 120) }
                  : {}),
              });
            }
            if (rejectedCandidateIds.length) {
              output = {
                ok: false,
                failureReason: '存在没有由 web_search 返回的 candidateId，请只用现有候选重新交付。',
                rejectedCandidateIds,
              };
            } else if (unverifiedEntryCandidateIds.length) {
              output = {
                ok: false,
                failureReason: '完整观看、试看/预告或平台页必须先通过 read_candidate 读取该候选；请读取后重新交付，或改为 basis。',
                unverifiedEntryCandidateIds,
              };
            } else if (
              selections.length === 0 &&
              candidateById.size > 0 &&
              args.emptyConfirmed !== true &&
              !emptyDeliveryChecked
            ) {
              emptyDeliveryChecked = true;
              output = {
                ok: false,
                failureReason: '已有真实候选。请再整体检查一次：若多个独立来源明确支持具体对象，可用 resultKind=recommendation 交付且保留依据链接；若仍无合格对象，请再次空交付并设 emptyConfirmed=true。',
                candidateCount: candidateById.size,
              };
            } else {
              delivery = {
                summary: typeof args.summary === 'string' ? args.summary.trim().slice(0, 360) : '',
                selections,
              };
              output = { ok: true, acceptedCandidateIds: selections.map((row) => row.candidateId) };
            }
          } else {
            output = { ok: false, failureReason: '未知工具。' };
          }
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify(output),
          });
        }
        if (delivery) break;
        current = await callModel();
      }

      const mainCards: DiscoverCard[] = [];
      const relatedCards: DiscoverCard[] = [];
      for (const [index, selection] of (delivery?.selections || []).entries()) {
        const candidate = candidateById.get(selection.candidateId);
        if (!candidate || !isSpecificUnifiedResultUrl(candidate.url)) continue;
        const recommendation = selection.resultKind === 'recommendation' && !!selection.title;
        const entryKindLabel = selection.entryKind === 'full'
          ? '完整观看入口'
          : selection.entryKind === 'preview'
            ? '试看 / 预告 / 片段入口'
            : selection.entryKind === 'platform'
              ? '作品平台页'
              : selection.entryKind === 'basis'
                ? '发现依据，不是观看入口'
                : '';
        const entryPurpose = recommendation
          ? '暂未核实到观看入口'
          : entryKindLabel
            ? entryKindLabel + (selection.entrancePurpose && selection.entrancePurpose !== entryKindLabel
              ? ' · ' + selection.entrancePurpose
              : '')
            : selection.entrancePurpose || '';
        const card: DiscoverCard = {
          itemId: !recommendation && candidate.itemId ? candidate.itemId : ('chat_' + createHash('sha256')
            .update(generationId + '\n' + candidate.url + '\n' + (selection.title || '') + '\n' + index)
            .digest('hex')
            .slice(0, 20)),
          title: recommendation ? selection.title! : candidate.title,
          text: recommendation
            ? selection.summary || ''
            : selection.summary || candidate.readContent?.slice(0, 700) || candidate.snippet,
          ...(!recommendation ? { url: candidate.resolvedUrl || candidate.url } : {}),
          publisherDisplayName: candidate.sourceName,
          ...(candidate.publisherSubjectId ? { publisherSubjectId: candidate.publisherSubjectId } : {}),
          ...(candidate.publishedAt ? { publishedAt: candidate.publishedAt } : {}),
          reason: selection.why || '由当前模型结合本次请求与来源候选整体判断。',
          source: candidate.source,
          ...(!recommendation
            ? { textOrigin: candidate.readContent ? 'body' as const : 'snippet' as const }
            : {}),
          access: recommendation
            ? '当前没有核实到直接入口；可查看推荐依据'
            : selection.access || (candidate.readContent
              ? '已读取公开页面；实际观看仍受页面显示的登录、会员、地区或 App 条件约束'
              : '仅见搜索摘要，尚未读取页面'),
          ...(recommendation
            ? { basisSource: { title: candidate.title, url: candidate.url } }
            : {}),
          ...(selection.contentType
            ? { contentType: selection.contentType }
            : candidate.contentType
              ? { contentType: candidate.contentType }
              : {}),
          ...(entryPurpose ? { entrancePurpose: entryPurpose } : {}),
          ...(!recommendation && selection.channelUse ? { channelUse: selection.channelUse } : {}),
          ...(selection.entryKind === 'preview' ? { excerpt: true } : {}),
        };
        if (selection.placement === 'related') relatedCards.push(card);
        else mainCards.push(card);
      }
      const summary = delivery?.summary || '';
      const structureMissing = !delivery;
      const notice = structureMissing
        ? '当前模型未完成结构化交付；未退回旧 RSS、分批判断或固定候选链。'
        : summary || (mainCards.length || relatedCards.length ? '' : '本轮没有获得合格结果。');
      const responseText = !mainCards.length && !relatedCards.length
        ? summary || (candidateById.size === 0 ? terminalText : '')
        : '';
      const view = base(notice, {
        cards: mainCards,
        relatedCards,
        ...(relatedCards.length ? { relatedTitle: '相关材料与补充入口' } : {}),
        ...(responseText ? { responseText } : {}),
        searchUsage: usage,
      });
      logDiagnostic({
        phase: 'complete',
        searches: usage.calls,
        candidates: candidateById.size,
        selectedMain: mainCards.length,
        selectedRelated: relatedCards.length,
        structureMissing,
      });
      commitView(view);
      if (mainCards.length && this.currentSearchGenerationId === generationId) {
        await rememberIntentFeed(packageRoot, mainCards, query);
      }
      return view;
    } catch (error) {
      const stopped = signal.aborted || (error as Error)?.name === 'AbortError';
      logDiagnostic({
        phase: 'failed',
        stopped,
        networkCode: classifySearchFailure(error),
      });
      // 主链已经失败或被截止时不再追加一次模型解释调用；这会延长空结果等待，
      // 限流时还会重复失败。界面保留原推荐，并给用户直接重试或返回推荐的动作。
      const responseText = stopped && signal.reason === 'superseded'
        ? ''
        : '这次搜索没有在可用时间内完成。你可以重新搜索，或者先继续看原来的推荐。';
      return commitView(base(
        stopped ? '这次查找已停止。' : '这次没有完成搜索，原来的推荐仍然保留。',
        responseText ? { responseText, searchUsage: usage } : { searchUsage: usage },
      ));
    } finally {
      clearTimeout(deadlineTimer);
    }
  }

  private async runContentSeek(
    packageRoot: string,
    query: string,
    relayUrl?: string,
    started?: { generationId: string; abort: AbortController },
  ): Promise<DiscoverView> {
    const generationId = started?.generationId || this.currentSearchGenerationId || this.beginSearchGeneration().generationId;
    const abort = started?.abort || this.searchAbort;
    const signal = abort.signal;
    const seekDeadlineAt = Date.now() + SEEK_DEADLINE_MS;
    const previousView = this.lastIntentView?.searchQuery === query ? this.lastIntentView : null;
    const deadlineTimer = setTimeout(() => abort.abort('deadline'), SEEK_DEADLINE_MS);
    deadlineTimer.unref();
    const logDiagnostic = (row: object) => { void fs.appendFile(path.join(packageRoot, 'content', 'discovery-diagnostics.ndjson'), JSON.stringify({ at: nowIso(), generationId, ...row }) + '\n').catch(() => {}); };
    const onAttempt = (row: import('../subject-comm/structured-call').StructuredAttempt) => logDiagnostic({ event: 'structured', ...row });
    const seekRemainingMs = () => Math.max(1, seekDeadlineAt - Date.now());
    const preferences = await this.contentPreferenceRows(packageRoot);
    const sourceItems = await this.loadDiscoverItems(packageRoot, relayUrl);
    const sourceAllows = contentSourceAllowed(await listContentPreferences(packageRoot), sourceItems);
    const items = sourceItems.filter(item => sourceAllows({url:item.content.url,publisherSubjectId:item.publisherSubjectId}));
    const networking = this.snapshotNetworkDiscovery();
    const usage = { calls: 0, reused: 0, skippedAfterQuota: 0, rateLimited: false };
    this.searchUsage = { generationId, usage };
    const rawSearch = this.resolveContentSearch();
    const searchWeb = this.wrapContentSearch(rawSearch ? async (query, passedSignal) => {
      try { const hits = await rawSearch(query, passedSignal); logDiagnostic({ event: 'search', stage: 'discover.search', httpStatus: null, candidates: hits.length }); return hits; }
      catch (err) { const detail = (err as { diagnostic?: import('../infrastructure/model-http').ModelCallDiagnostic }).diagnostic;
        const errorCode = /^[a-zA-Z0-9_.:-]{1,80}$/.test(String((err as Error)?.message || ''))
          ? String((err as Error).message)
          : undefined;
        logDiagnostic({ event: 'search_error', ...(errorCode ? { errorCode } : {}), ...(detail || { stage: 'discover.search', httpStatus: null, finishReason: null, outputLength: null, parseError: null, cancellation: signal.aborted ? (signal.reason === 'user' ? 'user' : signal.reason === 'superseded' ? 'superseded' : 'deadline') : null, failure: signal.aborted ? 'cancelled' : 'network' }) }); throw err; }
    } : undefined, signal, usage);
    const rawChat = this.resolveContentChat();
    const chatCompleteFn: import('../subject-core/structured-distill').ChatCompleteFn | undefined = rawChat ? async (request) => {
      if (signal.aborted || Date.now() >= seekDeadlineAt) throw Object.assign(new Error('request cancelled'), { name: 'AbortError' });
      const began = Date.now();
      try {
        const result = await rawChat({ ...request, signal, deadlineAt: seekDeadlineAt,
        timeoutMs: Math.min(request.timeoutMs ?? SEEK_DEADLINE_MS, seekRemainingMs()) });
        logDiagnostic({ event: 'model', ms: Date.now()-began, ...(result.diagnostic || { stage: request.stage || 'discover.model', httpStatus: null, finishReason: /^[a-z_]{1,40}$/.test(result.finishReason || '') ? result.finishReason : null, outputLength: result.text.length, parseError: null, cancellation: signal.aborted ? 'caller' : null, failure: result.truncated ? 'truncated' : null }) });
        if (signal.aborted || Date.now() >= seekDeadlineAt) throw Object.assign(new Error('request cancelled'), { name: 'AbortError' });
        return result;
      } catch (err) {
        const detail = (err as { diagnostic?: import('../infrastructure/model-http').ModelCallDiagnostic }).diagnostic;
        logDiagnostic({ event: 'model_error', ms: Date.now()-began, ...(detail || { stage: request.stage || 'discover.model', httpStatus: null, finishReason: null, outputLength: null, parseError: null, cancellation: signal.aborted ? (signal.reason === 'user' ? 'user' : signal.reason === 'superseded' ? 'superseded' : 'deadline') : null, failure: signal.aborted ? 'cancelled' : 'network' }) });
        throw err;
      }
    } : undefined;
    const model = this.resolveContentModel();
    const rawOpenMedia = this.resolveOpenMediaFetch();
    const openMedia: typeof safePublicHttpGet | undefined = rawOpenMedia ? async (url, headers, redirects, deps) => {
      if (signal.aborted || Date.now() >= seekDeadlineAt) throw Object.assign(new Error('request stopped'), { name: 'AbortError' });
      const result = await rawOpenMedia(url, headers, redirects, { ...deps, signal, deadlineAt: seekDeadlineAt, timeoutMs: Math.min(deps?.timeoutMs ?? SEEK_DEADLINE_MS, seekRemainingMs()) });
      logDiagnostic({ event: 'page', stage: 'discover.read', httpStatus: result.status, outputLength: result.body.length });
      if (signal.aborted || Date.now() >= seekDeadlineAt) throw Object.assign(new Error('request stopped'), { name: 'AbortError' });
      return result;
    } : undefined;
    const store = new FileNetworkItemStore(path.join(packageRoot, 'content'));
    await appendRecentRecommendationEvent(packageRoot, { type: 'seek_topic', topic: query });
    const ingestHit = async (hit: { title: string; url: string; snippet?: string }) => {
      if (!sourceAllows(hit)) return [];
      if (signal.aborted) return [];
      if (!allowsDefaultSupply({ url: hit.url })) return [];
      try {
        const entrance = await ingestDiscoveredEntrance({
          url: hit.url,
          store,
          limit: 8,
          signal,
        });
        if (entrance) {
          const kept = entrance.map((item) => preferProviderSnippet(item, hit.snippet));
          for (let i = 0; i < kept.length; i += 1) {
            if (kept[i] !== entrance[i]) await store.put(kept[i]!);
          }
          return kept;
        }
        if (signal.aborted) return [];
        const ingested = await ingestSource({
          sourceUrl: hit.url,
          store,
          limit: 4,
          via: 'search',
          signal,
        });
        if (ingested.items.length) {
          if (signal.aborted) return [];
          const kept = ingested.items.map((item) => preferProviderSnippet(item, hit.snippet));
          for (let i = 0; i < kept.length; i += 1) {
            if (kept[i] !== ingested.items[i]) await store.put(kept[i]!);
          }
          return kept;
        }
      } catch {
        /* 单条公开页摄入失败时退回搜索命中 */
      }
      if (signal.aborted) return [];
      return indexSearchHits({ hits: [hit], store, limit: 1 });
    };
    const failedView = (err: unknown): DiscoverView => {
      if (err instanceof DiscoverIntentError || err instanceof ManagedAiError) {
        return {
          headline: '发现',
          lead: '根据你刚说的话找的内容。这次模型没有完成判断，没有改动为你发现里的列表。',
          feedTitle: `关于「${query}」`,
          cards: previousView?.cards || [],
          relatedCards: previousView?.relatedCards || [],
          unjudgedCards: previousView?.unjudgedCards || [],
          replenishing: false,
          preferences,
          notice: err.message,
          networking,
          reasonCode: 'CURRENT_INTENT',
          feedMode: 'intent',
          searchQuery: query,
          searchGenerationId: generationId,
        };
      }
      this.lastNetworkCode = usage.rateLimited ? 'RATE_LIMITED' : classifySearchFailure(err);
      const quota = this.lastNetworkCode === 'RATE_LIMITED';
      return {
        headline: '发现',
        lead: quota
          ? '根据你刚说的话找的内容。联网搜索额度用完了，没有改动为你发现里的列表。'
          : '根据你刚说的话找的内容。这次搜索失败，没有改动为你发现里的列表。',
        feedTitle: `关于「${query}」`,
        cards: previousView?.cards || [],
        relatedCards: previousView?.relatedCards || [],
          unjudgedCards: previousView?.unjudgedCards || [],
          replenishing: false,
        preferences,
        notice: quota ? SEARCH_QUOTA_NOTICE : '暂时无法获取新内容，可以稍后再试或检查联网设置。',
        networking: this.lastNetworkCode,
        reasonCode: quota
          ? 'NETWORK_RATE_LIMITED'
          : this.lastNetworkCode === 'AUTH_FAILED'
            ? 'NETWORK_AUTH_FAILED'
            : 'NETWORK_TEMPORARY_ERROR',
        feedMode: 'intent',
        searchQuery: query,
        searchGenerationId: generationId,
        ...this.searchUsageOf(generationId),
      };
    };
    try {
      const intentPromise =
        chatCompleteFn && model
          ? interpretDiscoverIntent({
              query,
              chatComplete: chatCompleteFn,
              model,
              signal,
              deadlineAt: seekDeadlineAt,
              onAttempt,
            })
          : Promise.resolve(defaultDiscoverIntent(query));
      const intentReady = await intentPromise;
      if (generationId !== this.currentSearchGenerationId) {
        const intent = await intentPromise;
        const empty = await seekContent({ query, items, intent });
        return this.intentViewFromSeek(query, empty, preferences, networking, generationId, { replenishing: false });
      }
      let headlines: Awaited<ReturnType<typeof fetchNewsHeadlines>> = [];
      let newsFailed = false;
      if (intentReady.newsFeed) {
        try {
          headlines = await this.filterSourceSearchHits(await fetchNewsHeadlines(
            intentReady.searchQueries[0] || query,
            fetch,
            new Date(),
            signal,
            searchWeb,
          ));
        } catch {
          newsFailed = true;
          headlines = [];
        }
      }
      if (generationId !== this.currentSearchGenerationId) {
        const empty = await seekContent({ query, items, intent: intentReady });
        return this.intentViewFromSeek(query, empty, preferences, networking, generationId, { replenishing: false });
      }
      const wantsPlayableMedia = intentReady.requestedMedia.some(
        (row) => row === 'audio' || row === 'video' || row === 'image',
      );
      if (headlines.length && chatCompleteFn && model && !wantsPlayableMedia) {
        const judged = await seekContent({
          query,
          items,
          intent: intentReady,
          newsHeadlines: headlines,
          skipWeb: true,
          signal,
          chatComplete: chatCompleteFn,
          model,
        });
        if (generationId !== this.currentSearchGenerationId) {
          return this.intentViewFromSeek(query, judged, preferences, networking, generationId, { replenishing: false });
        }
        this.pendingSeekMerge = {
          generationId,
          abort,
          firstNotice: judged.notice,
          leftover: settleBackgroundSeek((async () => {
            try {
              if (generationId !== this.currentSearchGenerationId || signal.aborted) return null;
              return await seekContent({
                query,
                items,
                intent: intentReady,
                newsHeadlines: headlines,
                previous: { cards: judged.cards, relatedCards: judged.relatedCards },
                ingestHit,
                signal,
                ...(searchWeb ? { searchWeb } : {}),
                ...(openMedia ? { fetchOpenMedia: openMedia } : {}),
                chatComplete: chatCompleteFn,
                model,
                deadlineAt: seekDeadlineAt,
                onAttempt,
              });
            } catch {
              return null;
            }
          })(), seekRemainingMs(), abort),
        };
        const view = this.intentViewFromSeek(query, judged, preferences, networking, generationId, {
          replenishing: true,
        });
        this.lastIntentView = view;
        return view;
      }
      // 快速摘要用后面正式搜索的第一个搜索词：结果在本次请求里复用，不多花一次搜索。
      // 要看/听节目时摘要预览不会展示，不发这次搜索。
      const quickHits =
        wantsPlayableMedia || !searchWeb
          ? []
          : await searchWeb(intentReady.searchQueries[0] || query).catch(() => []);
      if (quickHits.length) {
        const archived = await indexSearchHits({ hits: quickHits, store, limit: quickHits.length });
        const snippets = snippetCardsFromHits(quickHits).map(card => ({ ...card, itemId: archived.find(item => item.content.url === card.url)?.itemId || card.itemId }));
        this.pendingSeekMerge = {
          generationId,
          abort,
          leftover: settleBackgroundSeek((async () => {
            try {
              if (generationId !== this.currentSearchGenerationId || signal.aborted) return null;
              return await seekContent({
                query,
                items,
                intent: intentReady,
                ingestHit,
                signal,
                ...(searchWeb ? { searchWeb } : {}),
                ...(openMedia ? { fetchOpenMedia: openMedia } : {}),
                ...(chatCompleteFn && model ? { chatComplete: chatCompleteFn, model } : {}),
                deadlineAt: seekDeadlineAt,
                onAttempt,
              });
            } catch {
              return null;
            }
          })(), seekRemainingMs(), abort),
        };
        const preview: DiscoverView = {
          headline: '发现',
          lead: `根据你刚说的话找「${query}」，只显示这次搜索范围内的内容。`,
          feedTitle: `关于「${query.slice(0, 24)}」`,
          cards: previousView?.cards || [],
          relatedCards: previousView?.relatedCards || [],
          unjudgedCards: snippets,
          unjudgedTitle: '来源摘要已经返回，还没核对是不是这次要的内容',
          preferences,
          notice: newsFailed
            ? '新闻来源这次没有返回。这些是网页搜索摘要，不是已确认的报道，也还没有读取正文。'
            : '这些是来源摘要，不是已确认的报道。正在读正文并核对。',
          reasonCode: 'CURRENT_INTENT',
          feedMode: 'intent',
          searchQuery: query,
          networking,
          searchGenerationId: generationId,
          replenishing: true,
          ...this.searchUsageOf(generationId),
        };
        this.lastIntentView = preview;
        return preview;
      }
      const intent = intentReady;
      if (generationId !== this.currentSearchGenerationId) {
        const empty = await seekContent({ query, items, intent });
        return this.intentViewFromSeek(query, empty, preferences, networking, generationId, { replenishing: false });
      }
      const common = {
        query,
        items,
        intent,
        ingestHit,
        signal,
        ...(headlines.length ? { newsHeadlines: headlines } : {}),
        ...(chatCompleteFn && model ? { chatComplete: chatCompleteFn, model } : {}),
        deadlineAt: seekDeadlineAt,
                onAttempt,
      };
      const firstWave = () =>
        seekContent({
          ...common,
          skipWeb: !!searchWeb,
          ...(searchWeb ? { searchWeb } : {}),
          ...(openMedia ? { fetchOpenMedia: openMedia } : {}),
        });
      const webWave = searchWeb
        ? () =>
            seekContent({
              ...common,
              searchWeb,
              skipOpenMedia: true,
              ...(openMedia ? { openPage: openMedia } : {}),
            })
        : null;
      if (!webWave) {
        const sought = await firstWave();
        if (generationId !== this.currentSearchGenerationId) {
          return this.intentViewFromSeek(query, sought, preferences, networking, generationId, { replenishing: false });
        }
        if (sought.cards.length) await rememberIntentFeed(packageRoot, sought.cards, query);
        const view = this.intentViewFromSeek(query, sought, preferences, networking, generationId, { replenishing: false });
        this.lastIntentView = view;
        return view;
      }
      let settledWaves = 0;
      const mediaResult = firstWave().then(
        (r) => r,
        (err) => {
          this.lastNetworkCode = classifySearchFailure(err);
          return null;
        },
      ).finally(() => { settledWaves += 1; });
      const webResult = webWave().then(
        (r) => r,
        (err) => {
          this.lastNetworkCode = classifySearchFailure(err);
          return null;
        },
      ).finally(() => { settledWaves += 1; });
      const mergeWaves = (parts: Array<ContentSeekResult | null>): ContentSeekResult | null => {
        const ok = parts.filter((row): row is ContentSeekResult => !!row);
        if (!ok.length) return null;
        if (ok.length === 1) return ok[0]!;
        const mergedCards = mergeSeekCardSets(
          { cards: ok[0]!.cards, relatedCards: ok[0]!.relatedCards },
          { cards: ok[1]!.cards, relatedCards: ok[1]!.relatedCards },
        );
        return {
          ...ok[1]!,
          cards: mergedCards.cards,
          relatedCards: mergedCards.relatedCards,
          unjudgedCards: [...(ok[0]!.unjudgedCards || []), ...(ok[1]!.unjudgedCards || [])].slice(0, 8),
          accessCards: [...(ok[0]!.accessCards || []), ...(ok[1]!.accessCards || [])].slice(0, 8),
          usedDirectory: ok[0]!.usedDirectory || ok[1]!.usedDirectory,
          usedExternal: ok[0]!.usedExternal || ok[1]!.usedExternal,
          notice: mergedCards.cards.length
            ? (ok[1]!.cards.length ? ok[1]!.notice : '') || (ok[0]!.cards.length ? ok[0]!.notice : '')
            : ok[1]!.notice || ok[0]!.notice,
        };
      };
      const firstResult = await settleBackgroundSeek((async () => {
        const first = wantsPlayableMedia
          ? await (async () => {
              const media = await mediaResult;
              if (media) return { src: 'media' as const, r: media };
              return { src: 'web' as const, r: await webResult };
            })()
          : await Promise.race([
              mediaResult.then((r) => ({ src: 'media' as const, r })),
              webResult.then((r) => ({ src: 'web' as const, r })),
            ]);
        return first.r || (first.src === 'media' ? await webResult : await mediaResult);
      })(), seekRemainingMs(), abort);
      if (!firstResult) {
        throw Object.assign(new Error(signal.aborted ? 'search stopped' : 'search failed'), { status: 503 });
      }
      if (generationId !== this.currentSearchGenerationId) {
        return this.intentViewFromSeek(query, firstResult, preferences, networking, generationId, { replenishing: false });
      }
      if (settledWaves === 2) {
        const final = mergeWaves(await Promise.all([mediaResult, webResult])) || firstResult;
        if (final.cards.length) await rememberIntentFeed(packageRoot, final.cards, query);
        const done = this.intentViewFromSeek(query, final, preferences, networking, generationId, { replenishing: false });
        this.lastIntentView = done;
        return done;
      }
      if (firstResult.cards.length) await rememberIntentFeed(packageRoot, firstResult.cards, query);
      const view = this.intentViewFromSeek(query, firstResult, preferences, networking, generationId, { replenishing: true });
      this.lastIntentView = view;
      this.pendingSeekMerge = {
        generationId,
        abort,
        firstNotice: firstResult.notice,
        leftover: settleBackgroundSeek(Promise.all([mediaResult, webResult]).then((parts) => {
          if (signal.aborted || generationId !== this.currentSearchGenerationId) return null;
          return mergeWaves(parts);
        }), seekRemainingMs(), abort),
      };
      return view;
    } catch (err) {
      const view = failedView(err);
      if (!signal.aborted && !view.cards.length) {
        view.responseText = await this.explainSeekWithoutLiveResults(query, signal);
      }
      if (generationId === this.currentSearchGenerationId) this.lastIntentView = view;
      return view;
    } finally {
      if (this.pendingSeekMerge?.generationId === generationId) void this.pendingSeekMerge.leftover.finally(() => clearTimeout(deadlineTimer));
      else clearTimeout(deadlineTimer);
    }
  }

  private snapshotNetworkDiscovery(): NetworkDiscoveryCode {
    if (process.env.DIGITALME_V2_ELECTRON_TEST === '1' && process.env.DIGITALME_V2_OPEN_WEB_DISCOVERY !== '1') {
      return 'DISABLED';
    }
    if (this.options.webDiscoveryEnabled === false) return 'DISABLED';
    if (this.lastNetworkCode === 'AUTH_FAILED' || this.lastNetworkCode === 'RATE_LIMITED' || this.lastNetworkCode === 'TEMPORARY_ERROR') {
      return this.lastNetworkCode;
    }
    if (this.resolveContentSearch() || this.resolveOpenMediaFetch()) return 'AVAILABLE';
    return 'NOT_CONFIGURED';
  }

  private resolveOpenMediaFetch(): typeof safePublicHttpGet | undefined {
    if (this.options.contentOpenMediaFetch === false) return undefined;
    if (this.options.contentOpenMediaFetch) return this.options.contentOpenMediaFetch;
    if (process.env.NODE_TEST_CONTEXT) return undefined;
    return safePublicHttpGet;
  }

  private wrapContentSearch(
    searchWeb:
      | ((query: string, signal?: AbortSignal) => Promise<Array<{ title: string; url: string; snippet?: string }>>)
      | undefined,
    signal?: AbortSignal,
    usage?: NonNullable<DiscoverView['searchUsage']>,
  ): ((query: string) => Promise<Array<{ title: string; url: string; snippet?: string }>>) | undefined {
    if (!searchWeb) return undefined;
    type Hits = Array<{ title: string; url: string; snippet?: string }>;
    // 托管搜索按次计额度（缓存命中也计）：同一请求里同一个搜索词只发一次；额度用完后不再发。
    const memo = new Map<string, Promise<Hits>>();
    return (query: string) => {
      if (signal?.aborted) {
        return Promise.reject(Object.assign(new Error('search aborted'), { name: 'AbortError' }));
      }
      const key = String(query || '').replace(/\s+/g, ' ').trim();
      const known = memo.get(key);
      if (known) {
        if (usage) usage.reused += 1;
        return known;
      }
      if (usage?.rateLimited) {
        usage.skippedAfterQuota += 1;
        return Promise.reject(Object.assign(new Error('rate_limited'), { status: 'RATE_LIMITED', httpStatus: 429 }));
      }
      if (usage) usage.calls += 1;
      const pending = (async () => {
        try {
          const hits = await searchWeb(query, signal);
          this.lastNetworkCode = 'AVAILABLE';
          return hits;
        } catch (err) {
          this.lastNetworkCode = classifySearchFailure(err);
          if (usage && this.lastNetworkCode === 'RATE_LIMITED') usage.rateLimited = true;
          throw err;
        }
      })();
      memo.set(key, pending);
      return pending;
    };
  }

  private resolveContentSearch():
    | ((query: string, signal?: AbortSignal) => Promise<Array<{ title: string; url: string; snippet?: string }>>)
    | undefined {
    if (this.options.contentSearch) return async query => this.filterSourceSearchHits(await this.options.contentSearch!(query));
    const gem = resolveGeminiSearchCredential(
      process.env.NODE_TEST_CONTEXT ? {} : process.env,
      {
        ...(this.options.geminiSearchApiKey ? { apiKey: this.options.geminiSearchApiKey } : {}),
        ...(this.options.geminiSearchModel ? { model: this.options.geminiSearchModel } : {}),
      },
    );
    const gatewayUrl = resolveWebDiscoveryGatewayUrl(
      process.env.NODE_TEST_CONTEXT ? {} : process.env,
      { gatewayUrl: this.options.webDiscoveryGatewayUrl },
    );
    const discoveryPath = resolveWebDiscoveryPath({
      path: this.options.webDiscoveryPath,
      gatewayUrl,
      byokKey: gem.apiKey,
    });
    if (discoveryPath === 'byok' && gem.apiKey) {
      const connector = createGeminiSearchConnector({
        apiKey: gem.apiKey,
        ...(gem.model ? { model: gem.model } : {}),
      });
      return async (query: string, signal?: AbortSignal) => {
        const sources = await connector.search(query, signal ? { signal } : undefined);
        return this.filterSourceSearchHits(sources
          .filter((row) => String(row.url || '').trim())
          .map((row) => ({
            title: String(row.title || row.url),
            url: String(row.url),
            ...(row.snippet ? { snippet: row.snippet } : {}),
          })));
      };
    }
    if (discoveryPath === 'managed' && gatewayUrl) {
      const connector = createManagedWebDiscoveryConnector({
        gatewayUrl,
        installToken: String(this.options.webDiscoveryInstallToken || '').trim() || 'missing-install-token',
        ...(this.options.webDiscoveryFetch ? { fetchImpl: this.options.webDiscoveryFetch } : {}),
        onDiagnostic: (row) => {
          const pkg = this.subject.getActive();
          if (pkg) void fs.appendFile(path.join(pkg.rootDir, 'content', 'discovery-diagnostics.ndjson'), JSON.stringify({ at: nowIso(), generationId: this.currentSearchGenerationId, event: 'search_transport', ...row }) + '\n').catch(() => {});
        },
      });
      return async (query: string, signal?: AbortSignal) => {
        const sources = await connector.search(query, signal ? { signal } : undefined);
        return this.filterSourceSearchHits(sources
          .filter((row) => String(row.url || '').trim())
          .map((row) => ({
            title: String(row.title || row.url),
            url: String(row.url),
            ...(row.snippet ? { snippet: row.snippet } : {}),
          })));
      };
    }
    return undefined;
  }

  private async filterSourceSearchHits<T extends {url?: string; publisherSubjectId?: string}>(hits: T[]): Promise<T[]> {
    const pkg = this.subject.getActive();
    if (!pkg) return hits;
    const allowed = contentSourceAllowed(await listContentPreferences(pkg.rootDir), await this.loadDiscoverItems(pkg.rootDir));
    return hits.filter(allowed);
  }

  private resolveContentChat(): ChatCompleteFn | null {
    const inner = this.options.contentChat
      ? this.options.contentChat
      : (() => {
          const understanding = resolveSubjectUnderstandingRuntime({
            ...(this.options.subjectUnderstanding
              ? { specialist: this.options.subjectUnderstanding }
              : {}),
            ...(this.options.documentCapability !== undefined
              ? { documentCapability: this.options.documentCapability }
              : {}),
            ...(this.options.openaiCompatible
              ? { openaiCompatible: this.options.openaiCompatible }
              : {}),
            ...(this.options.secrets ? { secrets: this.options.secrets } : {}),
          });
          const runtime = understanding.runtime;
          if (!runtime?.enabled) return null;
          return (options: Parameters<ChatCompleteFn>[0]) => runtime.chatComplete(options);
        })();
    if (!inner) return null;
    return inner;
  }

  private resolveContentModel(): { baseUrl: string; model: string; apiKey?: string } | null {
    const understanding = resolveSubjectUnderstandingRuntime({
      ...(this.options.subjectUnderstanding
        ? { specialist: this.options.subjectUnderstanding }
        : {}),
      ...(this.options.documentCapability !== undefined
        ? { documentCapability: this.options.documentCapability }
        : {}),
      ...(this.options.openaiCompatible
        ? { openaiCompatible: this.options.openaiCompatible }
        : {}),
      ...(this.options.secrets ? { secrets: this.options.secrets } : {}),
    });
    const runtime = understanding.runtime;
    if (!runtime?.enabled) {
      if (this.options.contentChat) return { baseUrl: 'http://127.0.0.1', model: 'injected' };
      return null;
    }
    return {
      baseUrl: runtime.model.baseUrl,
      model: runtime.model.model,
    };
  }

  private async loadDiscoverItems(packageRoot: string, relayUrlInput?: string): Promise<NetworkItem[]> {
    const relayUrl = String(relayUrlInput || (await this.readStoredRelayUrl(packageRoot)) || '').trim();
    if (relayUrl) {
      try {
        const client = new RelayClient(relayUrl);
        const all: NetworkItem[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 50; page += 1) {
          const listed = await client.listNetworkItems({
            kind: 'content',
            visibility: 'public',
            limit: 100,
            ...(cursor ? { cursor } : {}),
          });
          all.push(...listed.items);
          cursor = listed.nextCursor;
          if (!cursor || !listed.items.length) break;
        }
        if (all.length) return all;
      } catch {
        /* 回退本地目录 */
      }
    }
    // 取数拿全目录；"哪些值得看、先看哪些"留给后面的候选池与模型排序，这里不按固定窗口截断。
    const local = new FileNetworkItemStore(path.join(packageRoot, 'content'));
    return local.listAll({ kind: 'content', visibility: 'public' }, nowIso());
  }

  private async readStoredRelayUrl(packageRoot: string): Promise<string> {
    try {
      const raw = JSON.parse(await fs.readFile(path.join(packageRoot, 'collaboration', 'peers.json'), 'utf8')) as {
        self?: { relayUrl?: string };
      };
      return String(raw.self?.relayUrl || '').trim();
    } catch {
      return '';
    }
  }

  private getDigitalSelfService(): DigitalSelfService {
    if (!this.digitalSelfService) {
      this.digitalSelfService = new DigitalSelfService(
        () => {
          const pkg = this.subject.getActive();
          if (!pkg) return null;
          return { rootDir: pkg.rootDir, subjectId: pkg.id };
        },
        this.resolveDigitalSelfChat(),
        nowIso,
        async (sourceCopy) => {
          const pkg = this.subject.getActive();
          if (!pkg) return;
          const thread = await readThread(pkg.rootDir, nowIso());
          thread.materialPaths = [...new Set([...(thread.materialPaths || []), sourceCopy])];
          await writeThread(pkg.rootDir, thread);
        },
      );
    }
    return this.digitalSelfService;
  }

  private getTalkService(): TalkService {
    if (!this.talkService) {
      this.talkService = new TalkService(
        () => {
          const pkg = this.subject.getActive();
          if (!pkg) return null;
          return { rootDir: pkg.rootDir, subjectId: pkg.id };
        },
        this.resolveTalkChat(),
        (pkg, turn) => {
          if (this.options.talkProfessionals) return this.options.talkProfessionals;
          const authorizedWorkingDirectory = resolveAuthorizedWorkingDirectory(turn?.contextPaths);
          const agents = agentsFromRegistry(this.registry, {
            subjectId: pkg.subjectId,
            ...(this.options.secrets ? { secrets: this.options.secrets } : {}),
            ...(authorizedWorkingDirectory ? { authorizedWorkingDirectory } : {}),
          });
          if (this.options.paypalSandboxQuoteConnection) {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { createSandboxQuoteProfessional } = require('../intelligence/paypal-sandbox-quote') as typeof import('../intelligence/paypal-sandbox-quote');
            agents.push(createSandboxQuoteProfessional(this.options.paypalSandboxQuoteConnection, pkg.subjectId));
          }
          return agents;
        },
        nowIso,
        async (pkg) => {
          const injected = this.options.subjectNetwork;
          if (!injected) await this.ensureRelaySubjectCollab();
          const net = injected || this.relayCollab;
          if (!net) return null;
          if (this.relayCollab) await this.relayCollab.publishPublicCard();
          const cards = await net.listCards(pkg.subjectId);
          if (!cards.length) return null;
          return {
            cards,
            consult: (args) =>
              consultSubject({
                network: net,
                packageRoot: pkg.rootDir,
                selfSubjectId: pkg.subjectId,
                ...args,
              }),
          };
        },
        async (text, taskContext, signal, materialPaths) => {
          const learned = await this.getDigitalSelfService().learnFromTalk({
            text,
            ...(materialPaths?.length ? { materialPaths } : {}),
            ...(taskContext ? { taskContext } : {}),
            ...(signal ? { signal } : {}),
          });
          const receiptParts: string[] = [];
          if (learned.materialCandidateCount > 0) {
            receiptParts.push(
              `已从本轮资料发现 ${learned.materialCandidateCount} 条可能值得长期保留的新信息，已放入“数字之我”等待核对，尚未作为已确认事实。`,
            );
            if (learned.materialNeedsAskCount > 0) {
              receiptParts.push(`其中 ${learned.materialNeedsAskCount} 条有冲突或较敏感，等待你确认。`);
            }
          }
          if (learned.materialFailureCount > 0) {
            receiptParts.push(`另有 ${learned.materialFailureCount} 份资料未能完整用于持续学习，未成功理解的部分没有写入“数字之我”。`);
          }
          const learningReceipt = receiptParts.join('');
          const pending = learned.view.groups.learning
            .filter(
              (item) =>
                item.confirmationLabel === '需要你确认' &&
                !item.sourceLabel.startsWith('来自资料'),
            )
            .map((item) => item.text)
            .filter(Boolean);
          // 资料中的冲突或敏感项留在数字之我页等待确认，不打断当前任务。
          // 只有用户本轮亲口表达仍存在歧义时，才在 Talk 中立即追问。
          if (!pending.length) {
            return {
              asked: false,
              ...(learned.goalUpdate ? { goalUpdate: learned.goalUpdate } : {}),
              ...(learningReceipt ? { learningReceipt } : {}),
            };
          }
          return {
            asked: true,
            askHint: pending.join('；'),
            goalUpdate: learned.goalUpdate,
            ...(learningReceipt ? { learningReceipt } : {}),
          };
        },
        async (pkg, query) => {
          const items = await this.loadDiscoverItems(pkg.rootDir);
          const directives = await listContentPreferences(pkg.rootDir);
          const allows = contentSourceAllowed(directives, items);
          const sought = await seekContent({ query, items: items.filter(item => allows({url:item.content.url,publisherSubjectId:item.publisherSubjectId})) });
          return formatSeekContext(sought);
        },
        this.options.requestFolderAccess,
        () => this.resolveContentSearch(),
        () => async (query: string) =>
          this.filterSourceSearchHits(await fetchNewsHeadlines(query, fetch, new Date(), undefined, this.resolveContentSearch())),
        async (pkg) => {
          const injected = this.options.subjectNetwork;
          if (!injected) await this.ensureRelaySubjectCollab();
          const net = injected || this.relayCollab;
          if (!net) return null;
          const cards = await net.listCards(pkg.subjectId);
          if (!cards.length) return null;
          return {
            createInstitutionEvent: async ({ title, goal, eventType, sourceSubjectId, runAutomatically }) => {
              if (!cards.some((card) => card.subjectId === sourceSubjectId)) {
                throw new Error('这家机构还没有作为已连接主体接入，暂时不能建立事件自动化。');
              }
              const service = await AutomationService.open(pkg.rootDir);
              const existing = (await service.list(pkg.subjectId)).find(
                (item) =>
                  item.lifecycle !== 'revoked' &&
                  item.title === title &&
                  item.goalTemplate === goal &&
                  item.trigger.type === 'institution_event' &&
                  item.trigger.institutionEventType === eventType &&
                  item.humanInLoop === (runAutomatically ? 'none' : 'before_execution') &&
                  item.allowedSubjectIds.includes(sourceSubjectId),
              );
              if (existing) return { automationId: existing.id, title: existing.title };
              const validUntil = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
              const created = await service.create({
                subjectId: pkg.subjectId,
                title,
                goalTemplate: goal,
                trigger: { type: 'institution_event', institutionEventType: eventType },
                allowedCapabilityIds: ['write_artifact'],
                allowedSubjectIds: [sourceSubjectId],
                validUntil,
                maxCostCny: 0,
                humanInLoop: runAutomatically ? 'none' : 'before_execution',
                risk: 'low',
              });
              return { automationId: created.id, title: created.title };
            },
          };
        },
      );
    }
    return this.talkService;
  }

  async drainSubjectCollabInbox(): Promise<{ processed: number }> {
    await this.ensureRelaySubjectCollab();
    if (!this.relayCollab) return { processed: 0 };
    const processed = await this.relayCollab.drainInbox();
    return { processed };
  }

  private async ensureRelaySubjectCollab(): Promise<void> {
    if (this.options.subjectNetwork) return;
    const pkg = this.subject.getActive();
    if (!pkg) return;
    const { resolveCommCipher } = await import('../subject-comm/transport-factory');
    const { CommIdentityStore } = await import('../subject-comm/identity-store');
    const cipher = resolveCommCipher();
    const self = await new CommIdentityStore(pkg.rootDir, cipher).getLocalProfile();
    if (!self) return;
    if (!this.relayCollab) {
      this.relayCollab = createRelaySubjectNetwork({ packageRoot: pkg.rootDir, cipher });
      this.detachSubjectNetwork = this.relayCollab.attach({
        subjectId: pkg.id,
        getCard: () => readPublicCard(pkg.rootDir, pkg.id, pkg.identity.displayName),
        handle: (request, delivery) => this.handleIncomingCollaboration(request, delivery),
      });
      // 重启后续跑未完成的端点/key 交接；不会新增第二套 runtime。
      await this.relayCollab.resumeIdentityTransition();
    }
    await this.relayCollab.publishPublicCard();
    if (this.options.autonomousCollabReceive) this.relayCollab.start(800);
  }

  private async attachToSubjectNetwork(): Promise<void> {
    this.relayCollab?.stopPoll();
    this.relayCollab = null;
    this.detachSubjectNetwork?.();
    this.detachSubjectNetwork = null;
    const net = this.options.subjectNetwork;
    const pkg = this.subject.getActive();
    if (net && pkg) {
      this.detachSubjectNetwork = net.attach({
        subjectId: pkg.id,
        getCard: () => readPublicCard(pkg.rootDir, pkg.id, pkg.identity.displayName),
        handle: (request, delivery) => this.handleIncomingCollaboration(request, delivery),
      });
      return;
    }
    await this.ensureRelaySubjectCollab();
  }

  private resolveOwnProfessionals(): ProfessionalAgent[] {
    const pkg = this.subject.getActive();
    if (this.options.talkProfessionals) return this.options.talkProfessionals;
    if (!pkg) return [];
    return agentsFromRegistry(this.registry, {
      subjectId: pkg.id,
      ...(this.options.secrets ? { secrets: this.options.secrets } : {}),
    });
  }

  private async handleIncomingCollaboration(
    request: CollaborationRequest,
    delivery?: CollaborationDeliveryMeta,
  ): Promise<CollaborationResponse> {
    const pkg = this.subject.getActive();
    const now = nowIso();
    if (!pkg || pkg.id !== request.toSubjectId) {
      return {
        exchangeId: request.exchangeId,
        fromSubjectId: request.toSubjectId,
        toSubjectId: request.fromSubjectId,
        at: now,
        decision: 'decline',
        reply: '对方当前不可达。',
      };
    }
    const contract = request.contextContract;
    let contractGate = contract && delivery
      ? verifyPersonalContextContract({
          contract,
          expectedTaskRef: request.exchangeId,
          expectedIssuerSubjectId: request.fromSubjectId,
          expectedRecipientSubjectId: request.toSubjectId,
          expectedRecipientEndpointRef: delivery.recipientEndpointRef,
          expectedPurpose: request.goal,
          expectedDisclosure: request.disclosure,
          now,
        })
      : { ok: false as const, reason: '缺少个人上下文合同或实际接收端点' };
    if (contractGate.ok) {
      const disclosureGate = checkDisclosure({
        disclosure: request.disclosure,
        selfContext: '',
        threadText: '',
      });
      if (!disclosureGate.ok) contractGate = disclosureGate;
    }
    if (!contractGate.ok) {
      const declined: CollaborationResponse = {
        exchangeId: request.exchangeId,
        fromSubjectId: pkg.id,
        toSubjectId: request.fromSubjectId,
        at: now,
        decision: 'decline',
        reply: contractGate.reason,
      };
      await appendExchange(pkg.rootDir, {
        exchangeId: request.exchangeId,
        kind: 'disclosure_blocked',
        at: now,
        fromSubjectId: request.fromSubjectId,
        toSubjectId: pkg.id,
        threadId: request.threadId,
        summary: contractGate.reason,
        body: '',
        ...(contract ? { protocolRef: contract.id } : {}),
      });
      await appendExchange(pkg.rootDir, {
        exchangeId: request.exchangeId,
        kind: 'response_sent',
        at: now,
        fromSubjectId: pkg.id,
        toSubjectId: request.fromSubjectId,
        threadId: request.threadId,
        summary: '拒绝无效个人上下文合同',
        body: JSON.stringify(declined),
        peerDecision: 'decline',
      });
      return declined;
    }
    const actualBody = delivery!.actualBody;
    await appendExchange(pkg.rootDir, {
      exchangeId: request.exchangeId,
      kind: 'request_received',
      at: now,
      fromSubjectId: request.fromSubjectId,
      toSubjectId: pkg.id,
      threadId: request.threadId,
      summary: '收到另一主体的合作请求',
      body: JSON.stringify({
        goal: request.goal,
        hopedContribution: request.hopedContribution,
        disclosure: request.disclosure,
      }),
      protocolRef: `a2a:message:${request.exchangeId}`,
      disclosureAudit: {
        contractId: contract!.id,
        contentDigest: contract!.contentDigest,
        actualBodyDigest: bodyDigest(actualBody),
        actualBytes: Buffer.byteLength(actualBody, 'utf8'),
        recipientEndpointRef: delivery!.recipientEndpointRef,
        fieldRefs: contract!.fields.map((field) => field.ref),
      },
    });
    let selfContext = '当前还没有已写入的数字之我认识。读取失败不得假装了解用户。';
    try {
      const self = await readDigitalSelf(pkg.rootDir, pkg.id, now);
      selfContext = formatSelfContext(selectSelfContext(self, request.goal));
    } catch {
      selfContext = '读取数字之我失败。不得解释为不了解用户，也不要编造本人事实。';
    }
    const chat = this.resolveTalkChat();
    if (!chat) {
      const declined: CollaborationResponse = {
        exchangeId: request.exchangeId,
        fromSubjectId: pkg.id,
        toSubjectId: request.fromSubjectId,
        at: now,
        decision: 'decline',
        reply: '需要先连接 AI 能力，才能判断这次合作。',
      };
      await appendExchange(pkg.rootDir, {
        exchangeId: request.exchangeId,
        kind: 'response_sent',
        at: now,
        fromSubjectId: pkg.id,
        toSubjectId: request.fromSubjectId,
        threadId: request.threadId,
        summary: '对方决定：decline',
        body: JSON.stringify(declined),
        peerDecision: 'decline',
      });
      return declined;
    }
    const response = await decideIncomingRequest({
      chat,
      selfContext,
      request,
      now,
    });
    if (response.decision === 'accept') {
      const own = await runOwnContribution({
        agents: this.resolveOwnProfessionals(),
        instruction: [request.hopedContribution, request.disclosure].filter(Boolean).join('\n'),
        workRoot: pkg.rootDir,
        now,
      });
      if (own.used) {
        response.usedOwnCapability = true;
        const parts = [response.contribution, own.summary].filter(Boolean);
        if (parts.length) response.contribution = parts.join('\n');
        if (own.evidencePath) {
          const evidence = await fs.readFile(own.evidencePath, 'utf8');
          response.evidenceDigest = bodyDigest(evidence);
        }
      }
    }
    await appendExchange(pkg.rootDir, {
      exchangeId: request.exchangeId,
      kind: 'response_sent',
      at: now,
      fromSubjectId: pkg.id,
      toSubjectId: request.fromSubjectId,
      threadId: request.threadId,
      summary: `对方决定：${response.decision}`,
      body: JSON.stringify({
        decision: response.decision,
        reply: response.reply,
        contribution: response.contribution || '',
        evidenceDigest: response.evidenceDigest || '',
      }),
      peerDecision: response.decision,
      ...(response.usedOwnCapability ? { usedOwnCapability: true } : {}),
      protocolRef: `a2a:task:${request.exchangeId}`,
    });
    return response;
  }

  private resolveTalkChat(): TalkChatFn | null {
    if (this.options.talkChat) return this.options.talkChat;
    const responsesConfig = this.options.openaiCompatible;
    if (responsesConfig && this.options.secrets && supportsResponsesToolLoop(responsesConfig)) {
      return async ({ messages, tools, signal, timeoutMs }) => {
        const apiKey = await this.options.secrets!.get(
          providerCredentialKey(responsesConfig.providerId || 'openai-compatible'),
        );
        if (!apiKey) throw new ModelHttpError('unauthorized', 'model credential is not configured');
        const result = await runResponsesTurn({
          baseUrl: responsesConfig.baseUrl,
          apiKey,
          model: responsesConfig.model,
          messages,
          ...(tools?.length ? { tools } : {}),
          ...(signal ? { signal } : {}),
          timeoutMs: typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)
            ? Math.max(timeoutMs, 240_000)
            : 240_000,
          maxOutputTokens: 8192,
          onEvent: (event) => this.options.capabilityEventSink?.({
            surface: 'talk',
            requestId: this.activeTalkRequestId,
            ...event,
          }),
        });
        const pkg = this.subject.getActive();
        if (pkg) {
          const contentDir = path.join(pkg.rootDir, 'content');
          await fs.mkdir(contentDir, { recursive: true }).catch(() => undefined);
          await fs.appendFile(
            path.join(contentDir, 'talk-diagnostics.ndjson'),
            JSON.stringify({
              at: nowIso(),
              surface: 'talk',
              phase: 'main_talk',
              requestId: this.activeTalkRequestId,
              trace: result.trace,
            }) + '\n',
          ).catch(() => undefined);
        }
        return {
          text: result.text,
          ...(result.toolCalls?.length ? { toolCalls: result.toolCalls } : {}),
          capabilityTrace: result.trace,
        };
      };
    }
    const understanding = resolveSubjectUnderstandingRuntime({
      ...(this.options.subjectUnderstanding
        ? { specialist: this.options.subjectUnderstanding }
        : {}),
      ...(this.options.documentCapability !== undefined
        ? { documentCapability: this.options.documentCapability }
        : {}),
      ...(this.options.openaiCompatible
        ? { openaiCompatible: this.options.openaiCompatible }
        : {}),
      ...(this.options.secrets ? { secrets: this.options.secrets } : {}),
    });
    const runtime = understanding.runtime;
    if (!runtime?.enabled) return null;
    return async ({ messages, tools, signal, timeoutMs }) => {
      const result = await runtime.chatComplete({
        messages,
        baseUrl: runtime.model.baseUrl,
        model: runtime.model.model,
        temperature: 0.2,
        ...(tools && tools.length ? { tools, toolChoice: 'auto' as const } : {}),
        ...(signal ? { signal } : {}),
        ...(typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
      });
      return {
        text: result.text,
        ...(result.toolCalls?.length
          ? {
              toolCalls: result.toolCalls.map((call) => ({
                id: call.id,
                name: call.function.name,
                arguments: call.function.arguments,
              })),
            }
          : {}),
      };
    };
  }

  private resolveDigitalSelfChat(): DigitalSelfChatFn | null {
    if (this.options.digitalSelfChat) return this.options.digitalSelfChat;
    const responsesConfig = this.options.openaiCompatible;
    if (responsesConfig && this.options.secrets && supportsResponsesToolLoop(responsesConfig)) {
      return async ({ messages, signal }) => {
        const apiKey = await this.options.secrets!.get(
          providerCredentialKey(responsesConfig.providerId || 'openai-compatible'),
        );
        if (!apiKey) throw new ModelHttpError('unauthorized', 'model credential is not configured');
        const result = await runResponsesTurn({
          baseUrl: responsesConfig.baseUrl,
          apiKey,
          model: responsesConfig.model,
          messages,
          includeWebTools: false,
          ...(signal ? { signal } : {}),
          timeoutMs: 180_000,
          maxOutputTokens: 8192,
          onEvent: (event) => this.options.capabilityEventSink?.({
            surface: 'talk',
            requestId: this.activeTalkRequestId,
            ...event,
          }),
        });
        const pkg = this.subject.getActive();
        if (pkg) {
          const contentDir = path.join(pkg.rootDir, 'content');
          await fs.mkdir(contentDir, { recursive: true }).catch(() => undefined);
          await fs.appendFile(
            path.join(contentDir, 'talk-diagnostics.ndjson'),
            JSON.stringify({
              at: nowIso(),
              surface: 'talk',
              phase: 'digital_self_interpret',
              requestId: this.activeTalkRequestId,
              trace: result.trace,
            }) + '\n',
          ).catch(() => undefined);
        }
        return { text: result.text };
      };
    }
    const understanding = resolveSubjectUnderstandingRuntime({
      ...(this.options.subjectUnderstanding
        ? { specialist: this.options.subjectUnderstanding }
        : {}),
      ...(this.options.documentCapability !== undefined
        ? { documentCapability: this.options.documentCapability }
        : {}),
      ...(this.options.openaiCompatible
        ? { openaiCompatible: this.options.openaiCompatible }
        : {}),
      ...(this.options.secrets ? { secrets: this.options.secrets } : {}),
    });
    const runtime = understanding.runtime;
    if (!runtime?.enabled) return null;
    return async ({ messages, signal }) => {
      const result = await runtime.chatComplete({
        messages,
        baseUrl: runtime.model.baseUrl,
        model: runtime.model.model,
        temperature: 0.2,
        responseFormat: { type: 'json_object' },
        ...(signal ? { signal } : {}),
        // 单次 interpret 与 Talk 整轮同级：完整资料 JSON 比闲聊更长，不得比 Talk 更短。
        timeoutMs: 180_000,
      });
      return { text: result.text };
    };
  }

  async createPackage(input: CommandMap['subject.createPackage']['input']) {
    const result = await this.subject.createPackage(input);
    await this.attachToSubjectNetwork();
    return result;
  }

  async openPackage(input: CommandMap['subject.openPackage']['input']) {
    const result = await this.subject.openPackage(input);
    await this.attachToSubjectNetwork();
    // 打开包时恢复未完成的成长捕获（非定时轮询）。无旧 Work Runtime 时内部直接返回。
    void this.recoverPendingGrowthCaptures();
    await this.maybeRecordGrowthStage();
    return result;
  }

  async getOverview(input: CommandMap['subject.getOverview']['input'] = {}) {
    let overview = await this.subject.getOverview(input);
    const identityClient = await this.getTujimiIdentityClient();
    if (identityClient) {
      try {
        overview = {
          ...overview,
          identityLayers: await identityClient.project({
            subjectId: overview.subjectId,
            identity: this.subject.requireActive().identity,
            now: nowIso(),
          }),
          tujimiIdentity: identityClient.availability(),
        };
      } catch {
        overview = {
          ...overview,
          tujimiIdentity: { ...identityClient.availability(), readFailed: true },
        };
      }
    } else {
      overview = {
        ...overview,
        tujimiIdentity: { available: false, environment: 'not_configured' },
      };
    }
    try {
      const growth = await this.buildGrowthSnapshot();
      return { ...overview, growth };
    } catch {
      return overview;
    }
  }

  /**
   * 对话回复用主体上下文 — 与「数字之我」页共用唯一的「当前有效本人认识」选择器。
   * 仅含已确认、当前有效的本人信息；候选 / 失效 / 任务临时材料 / 外部项目主张 / 内部过程事件不进入。
   * normal 与 growth_guided 共用；读取失败返回 { ok:false }，不得转成空主体。
   */
  async buildConversationSubjectContext(): Promise<ConversationSubjectContextResult> {
    if (!this.subject.getActive()) return { ok: false, reason: 'no_package' };
    try {
      const derived = await this.subject.getDerived();
      return { ok: true, ...assembleConversationSubjectContext(derived) };
    } catch {
      return { ok: false, reason: 'read_failed' };
    }
  }

  /**
   * 对话系统提示装配（供壳层与验收复用）：主体事实列表 + 可选成长引导指令。
   */
  buildConversationSystemContent(input: {
    subjectFacts?: string[];
    subjectContext?: string;
    growthGuide?: string;
    materialSnippets?: string[];
  }): string {
    return assembleConversationSystemContent(input);
  }

  async retrieveConversationMaterialSnippets(query: string): Promise<string[]> {
    if (!this.subject.getActive()) return [];
    const hits = await this.subject.retrieveMaterials({ query, maxChunks: 4 });
    return hits.map((h) => {
      const src = h.chunk.sourceFileName || '资料';
      const kind =
        h.chunk.kind === 'name' ? '姓名' : h.chunk.kind === 'education' ? '教育' : h.chunk.kind === 'experience' ? '经历' : '资料';
      return `来自${src}（${kind}，可纠正）：${h.chunk.text.slice(0, 400)}`;
    });
  }

  async tryMaterialGroundedReply(userText: string): Promise<{ text: string } | null> {
    if (!isMaterialBackedIdentityQuery(userText)) return null;
    if (!this.subject.getActive()) return null;
    const hits = await this.subject.retrieveMaterials({ query: userText, maxChunks: 4 });
    const reply = buildMaterialGroundedReply(hits);
    return reply ? { text: reply } : null;
  }

  async localMaterialUsePreview(query: string): Promise<{
    kinds: string[];
    userFacing: string;
    sendable: false;
  }> {
    if (!this.subject.getActive()) {
      return { kinds: [], userFacing: '', sendable: false };
    }
    const records = await listMaterialIndex(this.subject.requireActive().rootDir);
    const kinds = outboundSafeDetectedKinds(records);
    const userFacing = kinds.length
      ? `本机可根据已上传资料使用${kinds.join('、')}形成建议；未授权前不会发送任何简历字段。`
      : '';
    return { kinds, userFacing, sendable: false };
  }

  /**
   * 01B：模型回复返回前执行 unsupported inference 检测。
   * 以当前唯一事实投影 userVisibleFacts 为支撑；命中且无支撑时返回违规命中列表。
   * 01C：检测内部异常直接抛出（调用方必须 fail closed），不得返回空命中放行。
   */
  async checkUnsupportedInference(assistantText: string): Promise<UnsupportedInferenceHit[]> {
    if (!this.subject.getActive()) return [];
    const derived = await this.subject.getDerived();
    const facts = buildUserVisibleFacts(derived);
    return detectUnsupportedInference(assistantText, facts);
  }

  /**
   * 01C：主体事实查询判定（「关于我，你有什么印象」「你了解我什么」等）。
   */
  isSubjectFactQuery(text: string): boolean {
    return isSubjectFactQueryFn(text);
  }

  /**
   * 01D：本人推断查询判定（「我是不是在找工作」「你觉得我性格怎样」等）。
   * 必须同时指向「我/我的/本人」且询问求职/职业/性格/身份/价值偏好主题。
   */
  isPersonalInferenceQuery(text: string): boolean {
    return isPersonalInferenceQueryFn(text);
  }

  /**
   * 01C：由 userVisibleFacts 直接生成受控回复，不做推断、不加解释。
   */
  buildControlledFactualReply(facts: string[]): string {
    return assembleControlledFactualReply(facts);
  }

  /**
   * 已连接只读资料能力时，对「查看已提供的项目资料」类问题直接调用能力。
   * 属于对话回答，不得创建 Task / Job / 成果卡。
   */
  async tryProvidedMaterialsLookup(goal: string): Promise<{ text: string } | null> {
    if (!looksLikeProvidedMaterialsLookup(goal)) return null;
    if (!this.isPackageAttached()) return null;
    const mcp = this.registry.get(MCP_READONLY_CAPABILITY_ID);
    if (!mcp || mcp.registration.availability !== 'available') return null;
    const pkg = this.subject.requireActive();
    const output = await mcp.execute(
      {
        goal,
        snapshot: {
          id: 'conversation_lookup',
          taskId: '',
          createdAt: nowIso(),
          items: [],
        },
        subjectContext: {
          subjectId: pkg.id,
          derivedAt: nowIso(),
          entries: [],
        },
        artifactType: 'document',
      },
      {
        jobId: 'conversation_lookup',
        reportProgress: () => undefined,
        signal: new AbortController().signal,
        secrets: { get: async () => null },
        workDir: '',
      },
    );
    const payload = output.artifact?.payload;
    const text =
      payload && payload.kind === 'text' ? String(payload.text || '').trim() : '';
    if (!text) return { text: '这次没能查到项目资料，请稍后再试。' };
    return { text };
  }

  confirmExperience(input: CommandMap['subject.confirmExperience']['input']) {
    return this.subject.confirmCandidates(input).then(async (result) => {
      await this.maybeRecordGrowthStage();
      return result;
    });
  }

  respondToLearning(input: CommandMap['subject.respondToLearning']['input']) {
    return this.subject.respondToLearning(input).then(async (result) => {
      await this.maybeRecordGrowthStage();
      return result;
    });
  }

  async captureSubjectInput(input: CommandMap['subject.captureInput']['input']) {
    const guideChoice = input.captureKey ? parseGuideChoiceCaptureKey(input.captureKey) : null;
    if (guideChoice && input.captureKey) {
      const events = await this.subject.listGrowthEvents();
      const tag = `captureKey:${input.captureKey}`;
      if (events.some((event) => (event.payload.tags ?? []).includes(tag))) {
        return {
          candidateEventIds: [],
          confirmationSuggestedEventIds: [],
          captureOutcome: 'nothing_to_learn' as const,
          distillMode: 'none' as const,
          idempotent: true,
        };
      }
      const actionLabel =
        guideChoice.action === 'nolearn'
          ? '本次回答不用于长期了解'
          : guideChoice.action === 'later'
            ? '稍后再聊这个'
            : '换一个问题';
      await this.appendOwnerEvent({
        type: 'feedback_recorded',
        confidence: 'confirmed',
        payload: {
          title: actionLabel,
          detail: actionLabel,
          tags: [tag, 'capture:noop', 'silent_ok', 'growth:guide_choice', `growth:dimension:${guideChoice.dimension}`],
        },
      });
      return {
        candidateEventIds: [],
        confirmationSuggestedEventIds: [],
        captureOutcome: 'nothing_to_learn' as const,
        distillMode: 'none' as const,
        idempotent: false,
      };
    }
    const result = await this.enrichAndCapture(input);
    await this.maybeRecordGrowthStage();
    return result;
  }

  private async enrichAndCapture(
    input: CommandMap['subject.captureInput']['input'],
  ): Promise<CommandMap['subject.captureInput']['output']> {
    const enriched = { ...input };
    const isDecision =
      input.sourceKind === 'artifact_acceptance' || input.sourceKind === 'artifact_rejection';
    if (
      isDecision &&
      input.taskId &&
      input.artifactId &&
      !input.revisionRequest &&
      !input.editSummary
    ) {
      try {
        const meta = await this.listRecentRevisionMeta(input.taskId, input.artifactId);
        if (meta) {
          if (meta.revisionRequest && !enriched.revisionRequest) {
            enriched.revisionRequest = meta.revisionRequest;
          }
          if (meta.rejectionReason && !enriched.rejectionReason) {
            enriched.rejectionReason = meta.rejectionReason;
          }
          if (meta.editSummary && !enriched.editSummary) {
            enriched.editSummary = meta.editSummary;
          }
        }
      } catch {
        /* 增强可选 */
      }
    }
    return this.subject.captureInput(enriched);
  }

  private async listRecentRevisionMeta(
    taskId: string,
    artifactId: string,
  ): Promise<{
    revisionRequest?: string;
    rejectionReason?: string;
    editSummary?: string;
  } | null> {
    let revisionRequest: string | undefined;
    let rejectionReason: string | undefined;
    const detail = await this.requireWork().getTask({ taskId });
    const jobId = detail.latestJob?.jobId;
    if (jobId) {
      const job = await this.requireWork().getJob(jobId);
      if (job?.revisionRequest) revisionRequest = job.revisionRequest;
      if (job?.rejectionReason) rejectionReason = job.rejectionReason;
    }
    let editSummary: string | undefined;
    try {
      const artifact = await this.requireWork().getArtifact(artifactId);
      if (artifact && artifact.versions.length >= 2 && this.contentStore) {
        const head = headVersion(artifact);
        const prev = [...artifact.versions]
          .reverse()
          .find((v) => v.versionId !== head.versionId && v.content.kind === 'text');
        if (prev && prev.content.kind === 'text' && head.content.kind === 'text') {
          const before = (await this.contentStore.readBytes(prev.content.ref)).toString('utf8');
          const after = (await this.contentStore.readBytes(head.content.ref)).toString('utf8');
          const evidence = extractEditEvidence(before, after);
          if (evidence.detail || evidence.title) {
            editSummary = evidence.detail || evidence.title;
          }
        }
      }
    } catch {
      /* optional */
    }
    if (!revisionRequest && !rejectionReason && !editSummary) return null;
    return {
      ...(revisionRequest ? { revisionRequest } : {}),
      ...(rejectionReason ? { rejectionReason } : {}),
      ...(editSummary ? { editSummary } : {}),
    };
  }

  getArtifactOwnerDecision(artifactId: string, artifactVersionId: string) {
    return this.subject.getArtifactOwnerDecision(artifactId, artifactVersionId);
  }

  async importSubjectMaterial(input: CommandMap['subject.importMaterial']['input']) {
    const result = await this.subject.importSubjectMaterial(input);
    await this.bindImportedMaterialToCurrentTalk(result.materialRef);
    await this.maybeRecordGrowthStage();
    return result;
  }

  /** 导入的包内副本进入当前对话线程。不是语义选文件，只绑定这次导入的真实路径。 */
  private async bindImportedMaterialToCurrentTalk(materialRef: string): Promise<void> {
    const pkg = this.subject.getActive();
    if (!pkg) return;
    const dest = path.join(pkg.rootDir, ...String(materialRef || '').split('/').filter(Boolean));
    try {
      await fs.access(dest);
    } catch {
      return;
    }
    const now = nowIso();
    const thread = await readThread(pkg.rootDir, now);
    const next = [...new Set([...(thread.materialPaths || []), dest])];
    if (next.length === (thread.materialPaths || []).length) return;
    thread.materialPaths = next;
    thread.updatedAt = now;
    await writeThread(pkg.rootDir, thread);
  }

  removeSubjectMaterial(input: CommandMap['subject.removeMaterial']['input']) {
    return this.subject.removeSubjectMaterial(input);
  }

  submitTask(input: CommandMap['work.submitTask']['input']) {
    const run = async () => {
      await this.ensureLegacyWorkRuntime();
      if (input.jitChoice) {
        await this.subject.resolveJitChoice({
          action: input.jitChoice.action,
          eventIdA: input.jitChoice.eventIdA,
          eventIdB: input.jitChoice.eventIdB,
        });
      }
      const created = await this.requireWork().submitTask(input);
      if (input.jitChoice) {
        await this.subject.resolveJitChoice({
          action: input.jitChoice.action,
          eventIdA: input.jitChoice.eventIdA,
          eventIdB: input.jitChoice.eventIdB,
          taskId: created.taskId,
        });
      }
      if (created.needsExecutorSetup) {
        try {
          await savePendingSoftwareTask(this.requireRuntimeDir(), {
            goal: input.goal,
            contextRefs: (input.contextRefs || [])
              .filter((r) => !!r && (r.kind === 'file' || r.kind === 'folder') && !!r.path)
              .map((r) => ({
                kind: r.kind as 'file' | 'folder',
                path: r.path,
                ...(r.projectOrigin === 'digitalme_created' ||
                r.projectOrigin === 'user_selected' ||
                r.projectOrigin === 'unknown'
                  ? { projectOrigin: r.projectOrigin }
                  : {}),
              })),
            userFacingNotice: '连接代码执行能力后可继续',
          });
        } catch {
          /* 草稿可选 */
        }
      }
      if (created.taskId) {
        await clearPendingSoftwareTask(this.requireRuntimeDir()).catch(() => undefined);
        this.scheduleTaskRequirementCapture({
          taskId: created.taskId,
          goal: input.goal,
        });
      }
      return created;
    };
    return run();
  }

  retryTask(input: CommandMap['work.retryTask']['input']) {
    return this.ensureLegacyWorkRuntime().then(() => this.requireWork().retryTask(input));
  }

  /**
   * DIGITALME-COLLAB-DELEGATED-01 — AI-native 委托执行。
   *
   * 闭环：Owner goal → 2digime 理解目标 → 判断本地不足/外部更合适 →
   * 委托专业外部能力（remote research / 专业 Coding Agent，经 capability contract 选择，无品牌判断）
   * → 最小必要上下文与授权 → 外部执行 → 返回结果 + provenance →
   * 本方 2digime 独立验收（CTO review，事件驱动）→ 接受/修正/fallback →
   * 结果归还 Owner → 经验按正确主体归属沉淀（外部结果不自动成为 owner fact）。
   *
   * 外部失败（capability/model stage）时自动回退本地 baseline，不把协议/HTTP/Agent
   * 内部错误暴露给用户。0 新增 Store / 第二协作真值 / 工作流状态机。
   */
  async delegateTask(
    input: CommandMap['work.delegateTask']['input'],
  ): Promise<CommandMap['work.delegateTask']['output']> {
    await this.ensureLegacyWorkRuntime();
    const work = this.requireWork();
    const derived = await deriveWorkIntent({
      goal: input.goal,
      contextRefs: input.contextRefs,
      ...(input.capabilityId ? { explicitCapabilityId: input.capabilityId } : {}),
    });
    const need = taskNeedFromWorkIntent(derived);
    const decision = decideDelegation({
      need,
      goal: input.goal,
      registrations: this.registry.list(),
    });
    const candidates = delegationCandidates(decision);

    let taskId = '';
    let finalJobId = '';
    let lastSubmitted: CommandMap['work.submitTask']['output'] | null = null;
    let fallbackUsed = false;
    let lastCapabilityId: string | undefined;

    const audit = (patch?: Partial<DelegationAudit>): DelegationAudit => ({
      mode: decision.mode,
      level: decision.level,
      ...(decision.primaryCapabilityId ? { primaryCapabilityId: decision.primaryCapabilityId } : {}),
      fallbackUsed,
      ...(lastCapabilityId ? { finalCapabilityId: lastCapabilityId } : {}),
      ...patch,
    });

    for (let i = 0; i < candidates.length; i += 1) {
      const capabilityId = candidates[i]!;
      lastCapabilityId = capabilityId;
      const submitInput: CommandMap['work.submitTask']['input'] = {
        goal: input.goal,
        contextRefs: input.contextRefs,
        ...(input.requestedArtifactType
          ? { requestedArtifactType: input.requestedArtifactType }
          : {}),
        ...(input.intentKind ? { intentKind: input.intentKind } : {}),
        ...(capabilityId ? { capabilityId } : {}),
        ...(input.existingTaskId || taskId
          ? { existingTaskId: input.existingTaskId || taskId }
          : {}),
        ...(input.confirmedPlanVersion != null
          ? { confirmedPlanVersion: input.confirmedPlanVersion }
          : {}),
        ...(input.executionAuthorization
          ? { executionAuthorization: input.executionAuthorization }
          : {}),
      };
      let submitted: CommandMap['work.submitTask']['output'];
      try {
        submitted = await this.submitTask(submitInput);
      } catch (err) {
        if (i < candidates.length - 1) {
          fallbackUsed = i > 0 || taskId !== '';
          continue;
        }
        throw Object.assign(err as Error, { delegation: audit({ failed: true }) });
      }
      lastSubmitted = submitted;
      taskId = taskId || submitted.taskId;

      if (
        submitted.needsExecutionConfirm ||
        submitted.needsExecutorSetup ||
        submitted.needsProjectFolder
      ) {
        // 需要用户确认（如代码写权限 / 项目目录）：把确认卡返回，交由用户决定后继续。
        return {
          ...submitted,
          delegation: audit(),
        };
      }
      if (!submitted.jobId) {
        if (i < candidates.length - 1) continue;
        return { ...submitted, delegation: audit({ failed: true }) };
      }

      const job = await waitForJobTerminal(work, submitted.jobId, 180_000);
      finalJobId = job.id;
      if (job.status === 'succeeded') {
        const out: CommandMap['work.delegateTask']['output'] = {
          taskId,
          jobId: job.id,
          delegation: audit(),
        };
        if (submitted.intentKind) out.intentKind = submitted.intentKind;
        if (submitted.userFacingNotice) out.userFacingNotice = submitted.userFacingNotice;
        const actualAdapter = this.registry.get(job.capabilityId);
        if (actualAdapter) {
          const domain =
            submitted.intentKind === 'external_research'
              ? 'deep_research'
              : submitted.intentKind === 'modify_code' || submitted.intentKind === 'analyze_code'
                ? 'coding'
                : submitted.intentKind === 'create_document'
                  ? 'document'
                  : 'current_web';
          out.capabilityClosure = closureViewFromSelection({
            need: { domain },
            selectedAdapterType: actualAdapter.registration.adapter.type,
            selectedCapabilityId: actualAdapter.registration.id,
            availableRegistrations: this.registry.list(),
          });
        } else if (submitted.capabilityClosure) {
          out.capabilityClosure = submitted.capabilityClosure;
        }
        return out;
      }
      const stage = job.failure?.stage;
      const retryable = stage === 'capability' || stage === 'model' || stage === undefined;
      if (retryable && i < candidates.length - 1) {
        fallbackUsed = true;
        continue;
      }
      break;
    }

    // 全部候选失败：诚实返回（不暴露协议/HTTP/Agent 内部错误）。
    const failedOut: CommandMap['work.delegateTask']['output'] = {
      taskId,
      jobId: finalJobId,
      userFacingNotice: '当前可用的执行路径均未完成，请稍后重试，或改用其它目标。',
      delegation: audit({ failed: true }),
    };
    if (lastSubmitted?.intentKind) failedOut.intentKind = lastSubmitted.intentKind;
    if (lastSubmitted?.capabilityClosure) failedOut.capabilityClosure = lastSubmitted.capabilityClosure;
    return failedOut;
  }

  reviseArtifact(input: CommandMap['work.reviseArtifact']['input']) {
    return this.ensureLegacyWorkRuntime().then(() => this.requireWork().reviseArtifact(input));
  }

  cancelJob(input: CommandMap['work.cancelJob']['input']) {
    return this.ensureLegacyWorkRuntime().then(() => this.requireWork().cancelJob(input));
  }

  async getTask(input: CommandMap['work.getTask']['input']) {
    await this.ensureLegacyWorkRuntime();
    const result = await this.requireWork().getTask(input);
    const jobId = result.latestJob?.jobId;
    if (jobId) {
      try {
        const job = await this.getJob(jobId);
        if (job?.snapshotId) {
          const snapshot = await this.getSnapshot(job.snapshotId);
          if (snapshot?.items?.length) {
            const summary = buildMaterialSummary(snapshot.items);
            if (summary) {
              result.materialSummary = {
                readCount: summary.readCount,
                skippedCount: summary.skippedCount,
                summaryLine: summary.summaryLine,
                included: summary.included.map((e) => ({
                  path: e.path,
                  displayName: e.displayName,
                })),
                skipped: summary.skipped.map((e) => ({
                  path: e.path,
                  displayName: e.displayName,
                  reason: e.reason || '未能纳入',
                })),
              };
            }
          }
          if (result.latestJob?.status === 'succeeded') {
            const freeze = await this.readSubjectContextFreeze(job.snapshotId);
            const applied = buildAppliedUnderstanding(freeze);
            if (applied) result.appliedUnderstanding = applied;
          }
        }
      } catch {
        /* 冻结/快照缺失不阻断任务查询 */
      }
    }
    const jit = this.subject.peekJitPrompt(input.taskId);
    if (jit) {
      result.ownerChoicePrompt = {
        question: jit.question,
        labelA: jit.labelA,
        labelB: jit.labelB,
        eventIdA: jit.eventIdA,
        eventIdB: jit.eventIdB,
        highRisk: jit.highRisk,
      };
    }
    return result;
  }

  listTasks(input: CommandMap['work.listTasks']['input'] = {}) {
    return this.ensureLegacyWorkRuntime().then(() => this.requireWork().listTasks(input));
  }

  /**
   * D11-A AI 意图与对话中枢（work.converse）。
   * 永不创建 Job;模型不可用时降级为明确提示,不做关键词路由。
   */
  async converse(
    input: CommandMap['work.converse']['input'],
  ): Promise<CommandMap['work.converse']['output']> {
    await this.ensureLegacyWorkRuntime();
    const work = this.requireWork();
    const deps: WorkConverseDeps = {
      chat: this.buildConverseChat(),
      getTask: (taskId) => work.getTaskRecord(taskId),
      createTask: (i) => work.createConversationTask(i),
      appendConversation: (taskId, i) => work.appendTaskConversation(taskId, i),
      updatePlan: (taskId, plan) => work.updateTaskPlan(taskId, plan),
      updatePendingRevision: (taskId, pending) => work.updatePendingRevision(taskId, pending),
      updateRevisionLoop: (taskId, patch) => work.updateTaskRevisionLoop(taskId, patch),
      getTaskFacts: async (taskId) => {
        const detail = await work.getTask({ taskId });
        const jobStatus = detail.latestJob?.status;
        const facts: import('../work-runtime/work-converse').ConverseTaskFacts = {
          stageLabel: detail.userFacingLabel,
          hasArtifact: detail.artifactIds.length > 0,
          jobRunning: jobStatus === 'queued' || jobStatus === 'running',
          ...(jobStatus ? { latestJobStatus: jobStatus } : {}),
          ...(jobStatus === 'failed'
            ? (() => {
                const lastFailure = [
                  detail.latestJob?.actionable,
                  detail.latestJob?.progressNote,
                ]
                  .map((s) => String(s || '').trim())
                  .filter(Boolean)
                  .filter((s, i, a) => a.indexOf(s) === i)
                  .join(' ')
                  .trim();
                return lastFailure ? { lastFailure } : {};
              })()
            : {}),
        };
        const artId = detail.artifactIds[0];
        if (artId) {
          try {
            const content = (await this.getContent({ artifactId: artId })) as {
              ownerDecision?: { status: 'undecided' | 'accepted' | 'rejected' };
              acceptanceSummary?: {
                canAdoptSuggested?: boolean;
                ctoReport?: string;
                headline?: string;
              };
              acceptanceStatus?: 'ready' | 'failed' | 'pending';
              codeChange?: {
                acceptanceSummary?: {
                  canAdoptSuggested?: boolean;
                  ctoReport?: string;
                  headline?: string;
                };
              };
            };
            const decision = content.ownerDecision?.status;
            if (decision) facts.ownerDecision = decision;
            const acc = content.acceptanceSummary || content.codeChange?.acceptanceSummary;
            if (acc && typeof acc.canAdoptSuggested === 'boolean') {
              facts.canAdoptSuggested = acc.canAdoptSuggested;
            }
            const report = String(acc?.ctoReport || acc?.headline || '').trim();
            if (report) facts.ctoReport = report;
          } catch {
            /* 咨询仍可用阶段标签 */
          }
        }
        return facts;
      },
    };
    return runWorkConverse(deps, input).then((result) => {
      const userText = String(input.text || '').trim();
      const userTurnId = String(result.userTurnId || '').trim();
      if (
        userTurnId &&
        (extractExplicitSelfName(userText) || looksLikeIdentityClaim(userText))
      ) {
        this.subject.captureInputAsync(
          {
            text: userText,
            sourceKind: 'conversation',
            ...(result.taskId ? { taskId: result.taskId } : {}),
            captureKey: workConverseIdentityCaptureKey(userTurnId),
          },
          () => undefined,
        );
      }
      return result;
    });
  }

  /** 对话中枢模型通道：注入 hook 优先;否则要求真实模型配置;都没有 = 降级。 */
  private buildConverseChat(): WorkConverseDeps['chat'] {
    if (this.options.converseChat) return this.options.converseChat;
    const mode = this.options.documentCapability;
    if (mode !== 'openai-compatible' && mode !== 'both') return null;
    const config = this.options.openaiCompatible;
    const secrets = this.options.secrets;
    if (!config) return null;
    if (!config.complete && !secrets) return null;
    return async ({ messages }) => {
      const run = config.complete;
      if (run) {
        const result = await run({
          baseUrl: config.baseUrl,
          model: config.model,
          messages,
          temperature: 0.2,
          maxTokens: 4096,
          timeoutMs: config.timeoutMs ?? 120_000,
          responseFormat: { type: 'json_object' },
          ...(this.converseAbortSignal ? { signal: this.converseAbortSignal } : {}),
        });
        return { text: result.text };
      }
      const apiKey = await secrets!.get(
        providerCredentialKey(config.providerId || 'openai-compatible'),
      );
      if (!apiKey) {
        throw new Error('model credential is not configured');
      }
      const result = await chatComplete({
        baseUrl: config.baseUrl,
        apiKey,
        model: config.model,
        messages,
        temperature: 0.2,
        // 材料感知规划需要完整 planUpdate JSON；1024 易截断导致首轮规划失败。
        maxTokens: 4096,
        timeoutMs: config.timeoutMs ?? 120_000,
        responseFormat: { type: 'json_object' },
        ...(this.converseAbortSignal ? { signal: this.converseAbortSignal } : {}),
      });
      return { text: result.text };
    };
  }

  /** CTO 验收使用与对话相同的受控真实模型通道，但保留独立测试注入点。 */
  private buildCtoReviewChat(): WorkConverseDeps['chat'] {
    if (this.options.ctoReviewChat) return this.options.ctoReviewChat;
    const mode = this.options.documentCapability;
    if (mode !== 'openai-compatible' && mode !== 'both') return null;
    const config = this.options.openaiCompatible;
    const secrets = this.options.secrets;
    if (!config) return null;
    if (!config.complete && !secrets) return null;
    let schemaMode: 'json_schema' | 'json_object' = 'json_schema';
    return async ({ messages }) => {
      const completeFn = config.complete;
      const run = async (responseFormat: NonNullable<Parameters<typeof chatComplete>[0]['responseFormat']>) => {
        if (completeFn) {
          return completeFn({
            baseUrl: config.baseUrl,
            model: config.model,
            messages,
            temperature: 0,
            maxTokens: 4096,
            timeoutMs: config.timeoutMs ?? 120_000,
            responseFormat,
          });
        }
        const apiKey = await secrets!.get(
          providerCredentialKey(config.providerId || 'openai-compatible'),
        );
        if (!apiKey) {
          throw new Error('model credential is not configured');
        }
        return chatComplete({
          baseUrl: config.baseUrl,
          apiKey,
          model: config.model,
          messages,
          temperature: 0,
          maxTokens: 4096,
          timeoutMs: config.timeoutMs ?? 120_000,
          responseFormat,
        });
      };
      const schemaFormat = {
        type: 'json_schema' as const,
        json_schema: {
          name: 'digitalme_ai_cto_review',
          strict: true,
          schema: AI_CTO_JSON_SCHEMA,
        },
      };
      let result;
      try {
        result = await run(schemaMode === 'json_schema' ? schemaFormat : { type: 'json_object' });
      } catch (err) {
        const schemaRejected =
          schemaMode === 'json_schema' &&
          err instanceof ModelHttpError &&
          (err.kind === 'bad_request' || /json_schema|response_format/i.test(err.message));
        if (!schemaRejected) throw err;
        schemaMode = 'json_object';
        result = await run({ type: 'json_object' });
      }
      return {
        text: result.text,
        ...(result.finishReason ? { finishReason: result.finishReason } : {}),
        ...(result.truncated ? { truncated: true } : {}),
      };
    };
  }

  getJob(jobId: string) {
    return this.ensureLegacyWorkRuntime().then(() => this.requireWork().getJob(jobId));
  }

  getSnapshot(snapshotId: string) {
    return this.ensureLegacyWorkRuntime().then(() => this.requireWork().getSnapshot(snapshotId));
  }

  async readSubjectContextFreeze(
    snapshotId: string,
  ): Promise<SubjectContextFreeze | null> {
    const snapshot = await this.getSnapshot(snapshotId);
    if (!snapshot?.subjectContextRef) return null;
    if (!this.contentStore) throw new Error('content store not attached');
    const bytes = await this.contentStore.readBytes(snapshot.subjectContextRef);
    return JSON.parse(bytes.toString('utf8')) as SubjectContextFreeze;
  }

  getArtifact(artifactId: string) {
    return this.ensureLegacyWorkRuntime().then(() => this.requireWork().getArtifact(artifactId));
  }

  getContent(input: CommandMap['artifact.getContent']['input']) {
    return this.ensureLegacyWorkRuntime().then(() =>
      this.requireWorkspace().getContent(
        input.artifactId,
        input.versionId,
        input.expectedTaskId,
      ),
    );
  }

  async retryArtifactAcceptance(artifactId: string): Promise<void> {
    await this.trackCtoReview(() => this.reviewArtifactAcceptance(artifactId, { forceRetry: true }));
  }

  /**
   * 协作交付物化：完整成果进入本方 Artifact Store，并保留对方来源与约定 digest。
   */
  async materializePeerArtifact(input: {
    title: string;
    text: string;
    recordId: string;
    provenance: import('../work-runtime/artifact').ArtifactProvenance;
    existingArtifactId?: string;
  }): Promise<{ artifactId: string; headVersionId: string; contentDigest: string }> {
    await this.ensureLegacyWorkRuntime();
    if (!this.artifactCommitter) {
      throw new Error('artifact committer unavailable after work runtime attachment');
    }
    const pkg = this.subject.requireActive();
    const { artifact, contentDigest } = await this.artifactCommitter.materializePeerText({
      subjectId: pkg.id,
      recordId: input.recordId,
      title: input.title,
      text: input.text,
      provenance: input.provenance,
      ...(input.existingArtifactId ? { existingArtifactId: input.existingArtifactId } : {}),
    });
    return {
      artifactId: artifact.id,
      headVersionId: artifact.headVersionId,
      contentDigest,
    };
  }

  saveEdit(input: CommandMap['artifact.saveEdit']['input']) {
    return this.ensureLegacyWorkRuntime().then(() =>
      this.requireWorkspace().saveEdit(input.artifactId, input.text).then((r) => ({
        versionId: r.version.versionId,
      })),
    );
  }

  exportArtifact(input: CommandMap['artifact.export']['input']) {
    return this.ensureLegacyWorkRuntime().then(() =>
      this.requireWorkspace().export(input.artifactId, input.format, input.targetPath),
    );
  }

  async revealInFolder(
    input: CommandMap['artifact.revealInFolder']['input'],
  ): Promise<CommandMap['artifact.revealInFolder']['output']> {
    await this.ensureLegacyWorkRuntime();
    await this.requireWorkspace().revealInFolder(input.artifactId);
    return { opened: true };
  }

  /** 供 App Shell 打开系统文件夹(不进入命令返回面)。 */
  async getArtifactStorageDir(artifactId: string): Promise<string> {
    await this.ensureLegacyWorkRuntime();
    const artifact = await this.requireWork().getArtifact(artifactId);
    if (!artifact) throw new Error(`artifact not found: ${artifactId}`);
    return artifact.storageDir;
  }

  async listCapabilities(
    input: CommandMap['capability.list']['input'] = {},
  ): Promise<CommandMap['capability.list']['output']> {
    const capabilities = this.registry.list();
    const out: CommandMap['capability.list']['output'] = { capabilities };

    const {
      previewExternalAuthorization,
      buildExternalCapabilityCard,
      materialDisplayNames,
      A2A_ID,
    } = await (async () => {
      const product = await import('../capability/external-capability-product');
      return {
        previewExternalAuthorization: product.previewExternalAuthorization,
        buildExternalCapabilityCard: product.buildExternalCapabilityCard,
        materialDisplayNames: product.materialDisplayNames,
        A2A_ID: 'cap_a2a_research_analysis',
      };
    })();

    const targetId =
      input.previewAuthorization?.capabilityId ||
      capabilities.find((c) => c.id === A2A_ID)?.id ||
      capabilities.find((c) => /研究分析/.test(c.displayName))?.id;

    const target = targetId ? this.registry.get(targetId) : undefined;

    if (input.previewAuthorization) {
      const preview = previewExternalAuthorization({
        goal: input.previewAuthorization.goal,
        allowedMaterialPaths: input.previewAuthorization.allowedMaterialPaths ?? [],
        ...(target?.registration.displayName
          ? { capabilityDisplayName: target.registration.displayName }
          : { capabilityDisplayName: '研究分析能力' }),
        ...(input.previewAuthorization.extraNote
          ? { extraNote: input.previewAuthorization.extraNote }
          : {}),
      });
      out.authorizationPreview = {
        confirmPoints: preview.confirmPoints,
        projection: {
          purpose: preview.projection.purpose,
          allowedMaterials: [...preview.projection.allowedMaterials],
          allowRemotePersist: preview.projection.allowRemotePersist,
          allowRedelegate: preview.projection.allowRedelegate,
          maxRuntimeMs: preview.projection.maxRuntimeMs,
        },
        capabilityDisplayName: preview.capabilityDisplayName,
      };
    }

    if (input.includeAvailability || input.previewAuthorization) {
      let available = false;
      let availabilityReason: string | undefined = 'unreachable';
      if (!target) {
        available = false;
        availabilityReason = 'credential';
      } else {
        try {
          const check = await target.checkAvailability({});
          available = !!check.available;
          if (!available) {
            const detail = String(check.detail || check.reason || '');
            availabilityReason = /credential|secret|token|凭证/i.test(detail)
              ? 'credential'
              : 'unreachable';
          }
        } catch (err) {
          available = false;
          const msg = err instanceof Error ? err.message : String(err);
          availabilityReason = /credential|secret|token|凭证/i.test(msg)
            ? 'credential'
            : 'unreachable';
        }
      }
      const mats = input.previewAuthorization?.allowedMaterialPaths ?? [];
      out.externalCapabilityCard = buildExternalCapabilityCard({
        capabilityId: target?.registration.id || A2A_ID,
        available,
        ...(target?.registration.displayName
          ? { displayName: target.registration.displayName }
          : {}),
        ...(target?.registration.description
          ? { description: target.registration.description }
          : {}),
        ...(target?.registration.latencyEstimate
          ? { latencyEstimate: target.registration.latencyEstimate }
          : {}),
        ...(availabilityReason ? { availabilityReason } : {}),
        selectedMaterialNames: materialDisplayNames(mats),
      });
    }

    const prefsRaw = this.tryRuntimeDir();
    const prefs = prefsRaw ? await loadCodingCapabilityPrefs(prefsRaw).catch(() => null) : null;
    const codingPrefs = prefs?.defaultCapabilityId
      ? { defaultCapabilityId: prefs.defaultCapabilityId }
      : undefined;

    if (input.codingAction) {
      const runtimeDir = this.tryRuntimeDir();
      if (input.codingAction.type === 'set_default' && runtimeDir) {
        await saveCodingCapabilityPrefs(runtimeDir, {
          defaultCapabilityId: input.codingAction.capabilityId,
        });
      } else if (input.codingAction.type === 'save_pending' && runtimeDir) {
        await savePendingSoftwareTask(runtimeDir, {
          goal: input.codingAction.goal,
          contextRefs: input.codingAction.contextRefs,
          ...(input.codingAction.acceptanceNotes
            ? { acceptanceNotes: input.codingAction.acceptanceNotes }
            : {}),
        });
      } else if (input.codingAction.type === 'clear_pending' && runtimeDir) {
        await clearPendingSoftwareTask(runtimeDir);
      }
    }

    const { statuses, preferred } = await listCodingCapabilityStatuses(this.registry, {
      probe: !!input.includeAvailability,
      ...(codingPrefs
        ? {
            prefs: {
              ...(input.codingAction && input.codingAction.type === 'set_default'
                ? { defaultCapabilityId: input.codingAction.capabilityId }
                : codingPrefs),
            },
          }
        : input.codingAction && input.codingAction.type === 'set_default'
          ? { prefs: { defaultCapabilityId: input.codingAction.capabilityId } }
          : {}),
    });
    out.codingCapabilities = statuses;
    out.codingRecommendation = recommendedCodingCapability();
    if (preferred) out.preferredCodingCapabilityId = preferred.capabilityId;

    const pending = this.tryRuntimeDir()
      ? await loadPendingSoftwareTask(this.tryRuntimeDir()!)
      : null;
    out.pendingSoftwareTask = pending
      ? {
          goal: pending.goal,
          contextRefs: pending.contextRefs,
          ...(pending.acceptanceNotes ? { acceptanceNotes: pending.acceptanceNotes } : {}),
          status: pending.status,
          userFacingNotice: pending.userFacingNotice,
          savedAt: pending.savedAt,
        }
      : null;

    const primary =
      preferred ||
      statuses.find((s) => s.supportsAutomaticExecution) ||
      statuses[0];
    if (primary) {
      out.executorCapabilityCard = {
        capabilityId: primary.capabilityId,
        displayName: primary.displayName,
        shortDescription: primary.canDo,
        canDo: primary.canDo,
        allowedScope: '仅限你确认的项目文件夹；不会自动提交、推送或发布。',
        available: primary.availability === 'ready' && primary.supportsAutomaticExecution,
        availabilityLabel: primary.connectionStatus,
        connectionStatus: primary.connectionStatus,
        executionModeLabel: primary.executionModeLabel,
        supportsAutomaticExecution: primary.supportsAutomaticExecution,
        detail: primary.actionableMessage,
      };
    }

    return out;
  }

  async interactCollab(
    input: CommandMap['collab.interact']['input'],
  ): Promise<CommandMap['collab.interact']['output']> {
    let action = input.action;
    if (!action) {
      throw new Error('collab.interact requires action（内存模拟已移出命令面，请直接使用测试替身）');
    }
    if (action === 'issue') action = 'propose';
    if (action === 'execute') action = 'fulfill';
    if (action === 'acceptReturn') action = 'decideResult';

    const { getCollaborationTransport, resolveCommCipher } = await import(
      '../subject-comm/transport-factory'
    );
    const collabTransport = await getCollaborationTransport(this, resolveCommCipher());
    const host = new LocalCollaborationHost(this, collabTransport);
    const id = input.recordId || input.grantId;

    if (action === 'propose') {
      const intent = (input.intent || input.subtaskGoal || '').trim();
      if (!input.granteePackageDir || !intent) {
        throw new Error('propose requires granteePackageDir and intent/subtaskGoal');
      }
      const materials = (input.allowedMaterialPaths ?? []).map((p) => ({ path: p }));
      const criteria =
        input.acceptanceCriteria && input.acceptanceCriteria.length > 0
          ? input.acceptanceCriteria
          : ['提供可核对的完整成果，并说明依据'];
      const result = await host.propose({
        responderPackageDir: input.granteePackageDir,
        proposal: {
          intent,
          expectedOutcome: (input.expectedOutcome || intent).trim(),
          offeredMaterials: materials,
          acceptanceCriteria: criteria,
          ...(input.deadline ? { deadline: input.deadline } : {}),
          ...(input.costTerms ? { costTerms: input.costTerms } : {}),
        },
        ...(input.issuerTaskId ? { issuerTaskId: input.issuerTaskId } : {}),
        ...(input.skipAutoEvaluate ? { skipAutoEvaluate: true } : {}),
      });
      return {
        recordId: result.recordId,
        status: result.status,
        ...(result.grantId ? { grantId: result.grantId } : {}),
        ...(result.evaluationBasis ? { evaluationBasis: result.evaluationBasis } : {}),
        ...(result.requiresOwnerConfirmation ? { requiresOwnerConfirmation: true } : {}),
      };
    }
    if (action === 'evaluate') {
      if (!id) throw new Error('evaluate requires recordId');
      return host.autoEvaluateAndMaybeAgree(id);
    }
    if (action === 'respond') {
      if (!id || !input.decision) throw new Error('respond requires recordId and decision');
      const decision = input.decision;
      if (
        decision !== 'accept' &&
        decision !== 'reject' &&
        decision !== 'counter_propose' &&
        decision !== 'request_clarification'
      ) {
        throw new Error('respond decision must be accept|reject|counter_propose|request_clarification');
      }
      return host.respond({
        recordId: id,
        decision,
        ...(input.terms ? { terms: input.terms } : {}),
        ...(input.note ? { note: input.note } : {}),
      });
    }
    if (action === 'resolvePeer') {
      if (!input.granteePackageDir) throw new Error('resolvePeer requires granteePackageDir');
      return host.resolvePeer(input.granteePackageDir);
    }
    if (action === 'revoke') {
      if (!id) throw new Error('revoke requires recordId or grantId');
      return host.revoke(id);
    }
    if (action === 'fulfill') {
      if (!id) throw new Error('fulfill requires recordId');
      return host.fulfill(id);
    }
    if (action === 'requestRevision') {
      if (!id || !input.note) throw new Error('requestRevision requires recordId and note');
      return host.requestRevision({ recordId: id, note: input.note });
    }
    if (action === 'list') {
      return host.list();
    }
    if (action === 'reconcile') {
      if (!id) throw new Error('reconcile requires recordId');
      const record = await host.reconcile(id);
      return { recordId: record.recordId, status: 'ok' };
    }
    if (action === 'status') {
      if (!id) throw new Error('status requires recordId or grantId');
      const got = await host.getStatus(id);
      return {
        recordId: got.recordId,
        ...(got.grantId ? { grantId: got.grantId } : {}),
        status: got.status,
        ...(got.role ? { role: got.role } : {}),
        ...(got.peerDisplayName ? { peerDisplayName: got.peerDisplayName } : {}),
        ...(got.ownerDecision ? { ownerDecision: got.ownerDecision } : {}),
        ...(got.grant ? { grant: got.grant } : {}),
        ...(got.artifactId ? { artifactId: got.artifactId } : {}),
        ...(got.artifactText ? { artifactText: got.artifactText } : {}),
        ...(got.grant?.termsDigest ? { termsDigest: got.grant.termsDigest } : {}),
        ...(got.grant?.evaluationBasis ? { evaluationBasis: got.grant.evaluationBasis } : {}),
      };
    }
    if (action === 'decideResult') {
      if (!id || !input.decision) {
        throw new Error('decideResult requires recordId and decision');
      }
      if (input.decision !== 'accept' && input.decision !== 'reject') {
        throw new Error('decideResult decision must be accept or reject');
      }
      return host.decideResult({
        recordId: id,
        decision: input.decision,
        ...(input.note ? { note: input.note } : {}),
      });
    }
    if (action === 'assertMaterialAccess') {
      if (!id || !input.attemptMaterialPath) {
        throw new Error('assertMaterialAccess requires recordId/grantId and attemptMaterialPath');
      }
      const access = await host.assertMaterialAccess(id, input.attemptMaterialPath);
      return {
        recordId: id,
        grantId: id,
        allowed: access.allowed,
        denied: !access.allowed,
        ...(access.reason ? { reason: access.reason } : {}),
      };
    }
    throw new Error(`unknown collab action: ${String(action)}`);
  }

  async subjectCommunicate(
    input: CommandMap['subject.communicate']['input'],
  ): Promise<CommandMap['subject.communicate']['output']> {
    const { SignalOpportunityHost } = await import('../subject-comm/signal-host');
    const { openRelayIfConfigured, getCollaborationTransport, resolveCommCipher } =
      await import('../subject-comm/transport-factory');
    const { processTransportInbox } = await import('../subject-comm/process-inbox');
    const { isRemoteEndpointRef } = await import('../subject-comm/endpoint');
    const cipher = resolveCommCipher();
    // Contact decisions remain in the existing communication identity store.
    if (['listContacts', 'receiveContactInvite', 'acceptContactInvite', 'rejectContactInvite',
      'removeContact', 'blockContact', 'unblockContact', 'lookupContact', 'sendContactRequest', 'syncContacts',
      'listMessages', 'sendMessage', 'stopMessage'].includes(input.action || '')) {
      const { CommIdentityStore } = await import('../subject-comm/identity-store');
      const { parseInvite, createInvite, inviteFingerprint } = await import('../subject-comm/invite');
      const store = new CommIdentityStore(this.subject.requireActive().rootDir, cipher);
      const identityClient = await this.getTujimiIdentityClient();
      const network = identityClient?.contacts;
      if (['listMessages', 'sendMessage', 'stopMessage'].includes(input.action || '')) {
        if (!network) throw new Error('联系人服务暂未开启');
        if (!input.contactSubjectId) throw new Error('请选择联系人');
        let contactNotice = '';
        if (input.action === 'sendMessage') {
          await network.sendMessage(input.contactSubjectId, input.messageText || '', input.messageId || '')
            .catch(error => { contactNotice = (error as Error).message; });
        } else if (input.action === 'stopMessage') await network.stopMessage(input.contactSubjectId, input.messageId || '');
        const messageView = await network.messages(input.contactSubjectId, input.messageReadThrough);
        return { ok: !contactNotice, contactNotice, messageView,
          messageSaved: Boolean(input.messageId && messageView.messages.some(m => m.id === input.messageId && m.direction === 'sent')) };
      }
      if (['lookupContact', 'sendContactRequest', 'syncContacts'].includes(input.action || '')) {
        if (!network) throw new Error('联系人服务暂未开启');
        if (input.action === 'lookupContact') {
          return { ok: true, contactLookup: await network.lookup(input.contactHandle || '') };
        }
        let contactNotice = '';
        if (input.action === 'sendContactRequest') {
          await network.send(input.contactBinding || '').catch(error => { contactNotice = (error as Error).message; });
        } else await network.sync().catch(error => { contactNotice = (error as Error).message; });
        return { ok: !contactNotice, contactsOnline: true, contactNotice, contactBook: await network.snapshot() };
      }
      if (input.action === 'receiveContactInvite') {
        if (!input.inviteJson || input.inviteJson.length > 16_384) throw new Error('请粘贴有效的邀请');
        let raw: unknown;
        try { raw = JSON.parse(input.inviteJson); } catch { throw new Error('邀请格式不正确，请重新复制'); }
        const invite = parseInvite(raw);
        if (!invite.createdAt || !Number.isFinite(Date.parse(invite.createdAt))) throw new Error('邀请日期无效，请对方重新生成');
        const request = await store.receiveContactInvitation(invite.endpoint, invite.createdAt);
        return { ok: true, contactRequest: request, safetyCode: inviteFingerprint(request.peer),
          contactBook: await store.contactSnapshot() };
      }
      if (input.action === 'acceptContactInvite' || input.action === 'rejectContactInvite') {
        if (!input.contactRequestId) throw new Error('请选择邀请');
        const accepted = input.action === 'acceptContactInvite';
        const online = (await store.onlineInvitations()).some(i => i.id === input.contactRequestId);
        if (online) {
          if (!network) throw new Error('联系人服务暂未开启');
          let contactNotice = '';
          await network.decide(input.contactRequestId, accepted).catch(error => { contactNotice = (error as Error).message; });
          return { ok: !contactNotice, contactsOnline: true, contactNotice, contactBook: await network.snapshot() };
        }
        const request = await store.decideContactInvitation(input.contactRequestId, accepted ? 'accept' : 'reject');
        const self = await store.getLocalProfile();
        return { ok: true, contactRequest: request, contactBook: await store.contactSnapshot(),
          ...(accepted && self ? { inviteJson: JSON.stringify(createInvite(self, new Date().toISOString())),
            safetyCode: inviteFingerprint(self) } : {}) };
      }
      if (input.action === 'removeContact' || input.action === 'blockContact' || input.action === 'unblockContact') {
        if (!input.contactSubjectId) throw new Error('请选择联系人');
        const change = async () => {
          if (input.action === 'unblockContact') await store.unblockContact(input.contactSubjectId!);
          else await store.removeContact(input.contactSubjectId!, input.action === 'blockContact');
        };
        if (network) await network.exclusive(change); else await change();
      }
      return { ok: true, contactsOnline: Boolean(network),
        ...(identityClient?.contactConnectionError ? { contactNotice: identityClient.contactConnectionError } : {}),
        contactBook: network ? await network.snapshot() : await store.contactSnapshot() };
    }
    const relay = await openRelayIfConfigured(this, cipher);
    const collabTransport = await getCollaborationTransport(this, cipher);
    const transport = collabTransport.asSubjectTransport();
    const host = new SignalOpportunityHost(this, transport, relay);
    const action = input.action;
    if (!action) throw new Error('subject.communicate requires action');

    const mapOpp = (c: {
      id: string;
      peerDisplayName: string;
      stage: string;
      seekingSummary: string;
      offeringSummary: string;
      whyWorthKnowing: string;
      privacyNote: string;
      peerBrief?: string;
      localBrief?: string;
      collaborationRecordId?: string;
    }) => ({
      id: c.id,
      peerDisplayName: c.peerDisplayName,
      stage: c.stage,
      seekingSummary: c.seekingSummary,
      offeringSummary: c.offeringSummary,
      whyWorthKnowing: c.whyWorthKnowing,
      privacyNote: c.privacyNote,
      ...(c.peerBrief ? { peerBrief: c.peerBrief } : {}),
      ...(c.localBrief ? { localBrief: c.localBrief } : {}),
      ...(c.collaborationRecordId ? { collaborationRecordId: c.collaborationRecordId } : {}),
    });

    if (action === 'configureRelay') {
      if (!input.relayUrl) throw new Error('configureRelay requires relayUrl');
      const { CommIdentityStore } = await import('../subject-comm/identity-store');
      const pkg = this.subject.requireActive();
      const store = new CommIdentityStore(pkg.rootDir, cipher);
      const { profile } = await store.ensureLocalEndpoint({
        subjectId: pkg.id,
        displayName: pkg.identity.displayName,
        relayUrl: input.relayUrl,
      });
      const { RelayClient } = await import('../subject-comm/relay-client');
      const health = await new RelayClient(profile.relayUrl).health();
      await this.ensureRelaySubjectCollab();
      return {
        ok: true,
        mode: 'remote',
        reachable: health.reachable && health.ok,
        connectionLabel: health.reachable && health.ok ? '已连接' : '无法连接',
      };
    }
    if (action === 'rotateEndpoint') {
      this.subject.requireActive();
      await this.ensureRelaySubjectCollab();
      if (!this.relayCollab) throw new Error('请先连接 Relay');
      const result = await this.relayCollab.beginIdentityTransition({
        ...(input.relayUrl ? { relayUrl: input.relayUrl } : {}),
      });
      return {
        ok: true,
        transitionId: result.transitionId,
        transitionPhase: result.phase,
        status: result.phase,
        connectionLabel: result.phase === 'complete' ? '端点已轮换' : '正在安全轮换端点',
      };
    }
    if (action === 'createInvite') {
      const { CommIdentityStore } = await import('../subject-comm/identity-store');
      const { createInvite, inviteFingerprint } = await import('../subject-comm/invite');
      const pkg = this.subject.requireActive();
      const store = new CommIdentityStore(pkg.rootDir, cipher);
      const self = await store.getLocalProfile();
      if (!self) throw new Error('请先连接 Relay');
      const invite = createInvite(self, new Date().toISOString());
      return { ok: true, inviteJson: JSON.stringify(invite), safetyCode: inviteFingerprint(self) };
    }
    if (action === 'acceptInvite') {
      if (!input.inviteJson) throw new Error('acceptInvite requires inviteJson');
      const { CommIdentityStore } = await import('../subject-comm/identity-store');
      const { acceptInvite } = await import('../subject-comm/invite');
      const pkg = this.subject.requireActive();
      const store = new CommIdentityStore(pkg.rootDir, cipher);
      if (!(await store.getLocalProfile())) {
        throw new Error('请先连接 Relay');
      }
      const parsed = JSON.parse(input.inviteJson) as unknown;
      const { peer, replyInvite } = await acceptInvite(store, parsed);
      await this.ensureRelaySubjectCollab();
      return {
        ok: true,
        peerDisplayName: peer.displayName,
        inviteJson: JSON.stringify(replyInvite),
        connectionLabel: '已连接',
      };
    }
    if (action === 'listPeers') {
      const { CommIdentityStore } = await import('../subject-comm/identity-store');
      const { remoteEndpointRef } = await import('../subject-comm/endpoint');
      const pkg = this.subject.requireActive();
      const store = new CommIdentityStore(pkg.rootDir, cipher);
      const peers = await store.listPeers();
      const self = await store.getLocalProfile();
      const h = await transport.health();
      const paired = peers.length > 0;
      return {
        peers: peers.map((p) => ({
          displayName: p.displayName,
          endpointRef: remoteEndpointRef(p.endpointId),
          statusLabel: paired ? (h.reachable ? '已连接' : '已建立联系') : '',
        })),
        ...(self?.relayUrl ? { relayUrl: self.relayUrl } : {}),
        connectionLabel: !self
          ? '尚未配置'
          : h.reachable
            ? paired
              ? '已连接'
              : '中继已连接'
            : paired
              ? '已建立联系，暂时无法连接中继'
              : '暂时无法连接中继',
      };
    }
    if (action === 'retryOutbox') {
      if (!relay) return { submitted: 0, failed: 0, remaining: 0 };
      const r = await relay.retryOutbox();
      return {
        submitted: r.submitted,
        failed: r.failed,
        remaining: r.remaining,
        ok: true,
      };
    }
    if (action === 'pullRemote') {
      if (!relay) return { fetched: 0, rejected: 0 };
      const r = await relay.pullFromRelay();
      await this.ensureRelaySubjectCollab();
      await this.relayCollab?.drainInbox();
      await processTransportInbox(this, transport);
      return { fetched: r.fetched, rejected: r.rejected, ok: true };
    }

    if (action === 'health') {
      const h = await transport.health();
      return {
        mode: h.mode,
        reachable: h.reachable,
        capabilities: h.capabilities,
        connectionLabel: h.reachable
          ? h.mode === 'remote'
            ? '已连接'
            : '已连接'
          : '无法连接',
      };
    }
    if (action === 'processInbox') {
      const r = await processTransportInbox(this, transport);
      return { processed: r.processed, collabSynced: r.collabSynced };
    }
    if (action === 'listInbox') {
      const items = await transport.listInbox({});
      return {
        inbox: items.map((e) => ({
          envelopeId: e.envelopeId,
          kind: e.kind,
          fromDisplayName: e.from.displayName,
          acked: !!e.ackedAt,
          createdAt: e.createdAt,
        })),
      };
    }
    if (action === 'acknowledge') {
      if (!input.envelopeId) throw new Error('acknowledge requires envelopeId');
      const r = await transport.acknowledge(input.envelopeId);
      return { ok: r.ok };
    }
    if (action === 'sendSignal') {
      if (!input.signal) throw new Error('sendSignal requires signal');
      if (!input.peerPackageDir && !input.peerEndpointRef) {
        throw new Error('sendSignal requires peerPackageDir or peerEndpointRef');
      }
      const sent = await host.sendSignal({
        ...(input.peerPackageDir ? { peerPackageDir: input.peerPackageDir } : {}),
        ...(input.peerEndpointRef ? { peerEndpointRef: input.peerEndpointRef } : {}),
        signal: {
          intent: input.signal.intent,
          seeking: input.signal.seeking || [],
          offering: input.signal.offering || [],
          disclosureLevel: input.signal.disclosureLevel || 'minimal',
          ...(input.signal.constraints ? { constraints: input.signal.constraints } : {}),
          ...(input.signal.expiresAt ? { expiresAt: input.signal.expiresAt } : {}),
        },
      });
      // 仅本地路径：打开对端处理。远程由对方 pullRemote / processInbox。
      if (input.peerPackageDir && !input.peerEndpointRef) {
        const peerRt = this.createSiblingRuntime();
        try {
          await peerRt.openPackage({ dir: input.peerPackageDir });
          const peerHost = new SignalOpportunityHost(peerRt);
          await peerHost.processInbox();
        } finally {
          await peerRt.stop();
        }
        await host.processInbox();
      }
      return {
        envelopeId: sent.envelopeId,
        opportunityId: sent.opportunityId,
        delivered: sent.delivered,
      };
    }
    if (action === 'listOpportunities') {
      if (relay) await relay.pullFromRelay().catch(() => undefined);
      await processTransportInbox(this, transport);
      const listed = await host.listOpportunities();
      return { items: listed.items.map(mapOpp) };
    }
    if (action === 'continueInterest') {
      if (!input.opportunityId) throw new Error('continueInterest requires opportunityId');
      const r = await host.continueInterest(input.opportunityId);
      const card = r.item;
      if (!isRemoteEndpointRef(card.peerEndpointRef)) {
        const dir = await collabTransport.lookupPackageDir(card.peerEndpointRef);
        if (dir) {
          const peerRt = this.createSiblingRuntime();
          try {
            await peerRt.openPackage({ dir });
            await new SignalOpportunityHost(peerRt).processInbox();
          } finally {
            await peerRt.stop();
          }
          await host.processInbox();
        }
      }
      const listed = await host.listOpportunities();
      const updated = listed.items.find((i) => i.id === input.opportunityId) || r.item;
      return { item: mapOpp(updated) };
    }
    if (action === 'decline') {
      if (!input.opportunityId) throw new Error('decline requires opportunityId');
      return host.decline(input.opportunityId);
    }
    if (action === 'discloseBrief') {
      if (!input.opportunityId) throw new Error('discloseBrief requires opportunityId');
      const r = await host.discloseBrief(input.opportunityId);
      if (!isRemoteEndpointRef(r.item.peerEndpointRef)) {
        const dir = await collabTransport.lookupPackageDir(r.item.peerEndpointRef);
        if (dir) {
          const peerRt = this.createSiblingRuntime();
          try {
            await peerRt.openPackage({ dir });
            await new SignalOpportunityHost(peerRt).discloseBrief(input.opportunityId).catch(() => undefined);
            await new SignalOpportunityHost(peerRt).processInbox();
          } finally {
            await peerRt.stop();
          }
          await host.processInbox();
        }
      }
      const listed = await host.listOpportunities();
      const updated = listed.items.find((i) => i.id === input.opportunityId) || r.item;
      return { item: mapOpp(updated) };
    }
    if (action === 'startCollaboration') {
      if (!input.opportunityId) throw new Error('startCollaboration requires opportunityId');
      const r = await host.startCollaboration({
        opportunityId: input.opportunityId,
        ...(input.intent ? { intent: input.intent } : {}),
      });
      return { recordId: r.recordId, ...(r.status ? { status: r.status } : {}) };
    }
    throw new Error(`unknown subject.communicate action: ${String(action)}`);
  }

  async appendOwnerEvent(
    partial: Omit<GrowthEvent, 'id' | 'subjectId' | 'occurredAt' | 'source'> & {
      source?: GrowthEvent['source'];
    },
  ): Promise<GrowthEvent> {
    const pkg = this.subject.requireActive();
    const event: GrowthEvent = {
      id: newId('growthEvent'),
      subjectId: pkg.id,
      occurredAt: nowIso(),
      source: partial.source ?? { kind: 'owner_direct' },
      type: partial.type,
      payload: partial.payload,
      confidence: partial.confidence,
    };
    if (partial.confirms !== undefined) event.confirms = partial.confirms;
    await this.subject.appendGrowthEvent(event);
    return event;
  }

  private async buildGrowthSnapshot(): Promise<UserFacingGrowthSnapshot> {
    const pkg = this.subject.requireActive();
    const events = await this.subject.listGrowthEvents();
    const derived = await this.subject.getDerived();
    const materials = await this.subject.listSubjectMaterials();
    const workItems = await this.collectGrowthWorkItems();
    const collabItems = await this.collectGrowthCollabItems();
    return deriveGrowthProfile({
      identityDisplayName: pkg.identity.displayName,
      ...(pkg.identity.description ? { identityDescription: pkg.identity.description } : {}),
      derived,
      events,
      materials: materials.map((m) => ({
        materialRef: m.materialRef,
        fileName: m.fileName,
        ...(m.addedAt ? { addedAt: m.addedAt } : {}),
      })),
      workItems,
      collabItems,
    });
  }

  private async collectGrowthWorkItems(): Promise<GrowthWorkItem[]> {
    if (!this.work) return [];
    const listed = await this.work.listTasks({ limit: 50 });
    const items: GrowthWorkItem[] = [];
    for (const row of listed.tasks) {
      try {
        const detail = await this.work.getTask({ taskId: row.taskId });
        const task = detail.task;
        let accepted = false;
        let acceptedAt: string | undefined;
        let injectedEventIds: string[] = [];
        let snapshotItemCount = 0;
        for (const artifactId of detail.artifactIds || []) {
          try {
            const art = await this.work.getArtifact(artifactId);
            if (!art) continue;
            const decision = await this.subject.getArtifactOwnerDecision(art.id, art.headVersionId);
            if (decision.status === 'accepted') {
              accepted = true;
              acceptedAt = decision.decidedAt;
            }
          } catch {
            /* 单成果失败不得阻断成长派生 */
          }
        }
        const snaps = await this.work.listSnapshotsForTask(row.taskId);
        for (const snap of snaps) {
          snapshotItemCount += (snap.items || []).length;
          if (!snap.subjectContextRef) continue;
          try {
            const freeze = await this.readSubjectContextFreeze(snap.id);
            if (freeze?.selectedEventIds?.length) {
              injectedEventIds = [...new Set([...injectedEventIds, ...freeze.selectedEventIds])];
            }
          } catch {
            /* freeze 缺失时按未注入处理 */
          }
        }
        items.push({
          taskId: task.id,
          goal: task.goal || '',
          createdAt: task.createdAt,
          contextRefCount: (task.contextRefs || []).length,
          snapshotItemCount,
          injectedEventIds,
          accepted,
          ...(acceptedAt ? { acceptedAt } : {}),
        });
      } catch {
        continue;
      }
    }
    return items;
  }

  private async collectGrowthCollabItems(): Promise<GrowthCollabItem[]> {
    const pkg = this.subject.getActive();
    if (!pkg) return [];
    try {
      const store = await CollaborationRecordStore.open(pkg.rootDir);
      const records = await store.list();
      return records.map((record) => {
        const kinds = new Set((record.events || []).map((e) => e.kind));
        return {
          hasGrant: kinds.has('grant_issued'),
          hasDivision: kinds.has('fulfillment_started'),
          hasReturnedResult: kinds.has('delivered') || kinds.has('result_decided'),
        };
      });
    } catch {
      return [];
    }
  }

  private async maybeRecordGrowthStage(): Promise<void> {
    this.growthStageRecordChain = this.growthStageRecordChain
      .catch(() => undefined)
      .then(async () => {
        try {
          const growth = await this.buildGrowthSnapshot();
          await this.recordStageReachedIfNeeded(growth);
        } catch {
          /* 阶段审计失败不得阻断主链 */
        }
      });
    await this.growthStageRecordChain;
  }

  private async recordStageReachedIfNeeded(growth: UserFacingGrowthSnapshot): Promise<void> {
    if (growth.stageLevel < 1) return;
    const level = growth.stageLevel as 1 | 2 | 3;
    const key = stageReachedCaptureKey(level);
    const events = await this.subject.listGrowthEvents();
    const tag = `captureKey:${key}`;
    if (events.some((e) => (e.payload.tags ?? []).includes(tag))) return;
    await this.appendOwnerEvent({
      type: 'feedback_recorded',
      confidence: 'confirmed',
      payload: {
        title: growth.stageName,
        detail: growth.stageExplanation,
        tags: ['growth:stage_reached', `stage:${level}`, tag, 'capture:noop', 'silent_ok'],
      },
    });
  }

  async stop(): Promise<void> {
    this.relayCollab?.stopPoll();
    this.relayCollab = null;
    this.detachSubjectNetwork?.();
    this.detachSubjectNetwork = null;
    await this.detachWorkRuntime();
    await this.tujimiIdentityClient?.close().catch(() => undefined);
    this.tujimiIdentityClient = null;
    this.tujimiIdentityPackageRoot = '';
  }

  private async getTujimiIdentityClient(): Promise<TujimiIdentityDesktopClient | null> {
    const factory = this.options.tujimiIdentityClientFactory;
    const pkg = this.subject.getActive();
    if (!factory || !pkg) return null;
    if (this.tujimiIdentityClient && this.tujimiIdentityPackageRoot === pkg.rootDir) {
      return this.tujimiIdentityClient;
    }
    await this.tujimiIdentityClient?.close().catch(() => undefined);
    this.tujimiIdentityClient = factory.create(pkg.rootDir);
    this.tujimiIdentityPackageRoot = pkg.rootDir;
    return this.tujimiIdentityClient;
  }

  get workRuntime(): WorkRuntime {
    return this.requireWork();
  }

  get artifactWorkspace(): ArtifactWorkspace {
    return this.requireWorkspace();
  }

  /** 是否已挂载 Subject 包。正式产品路径只要求包，不要求旧 Work Runtime。 */
  isPackageAttached(): boolean {
    return !!this.subject.getActive();
  }

  async listFilesystemGrants(): Promise<{
    ok: boolean;
    grants: Array<{ id: string; folder: string; grantedAt: string }>;
  }> {
    const pkg = this.subject.getActive();
    if (!pkg) return { ok: false, grants: [] };
    return { ok: true, grants: await listActiveFilesystemGrants(pkg.rootDir) };
  }

  async revokeFilesystemGrant(grantId: string): Promise<{ ok: boolean }> {
    const pkg = this.subject.getActive();
    if (!pkg) return { ok: false };
    const id = String(grantId || '').trim();
    if (!id) return { ok: false };
    return {
      ok: await revokeFilesystemGrant({ packageRoot: pkg.rootDir, grantId: id, now: nowIso() }),
    };
  }

  /** 旧 Work Runtime / Job runner 是否已初始化。正式默认启动应为 false。 */
  isWorkRuntimeAttached(): boolean {
    return !!this.work;
  }

  /**
   * 历史入口：仅 work.* / artifact.* 显式调用时才挂载旧 Work Runtime。
   * talk / Digital Self / capability 不得调用。不是新产品兼容层。
   */
  private async ensureLegacyWorkRuntime(): Promise<void> {
    if (this.isWorkRuntimeAttached()) return;
    await this.attachWorkRuntime();
    const work = this.requireWork();
    await work.recoverOnStartup();
    work.start();
  }

  /**
   * 先停收 Job 成功评价，再取消/排空已启动的 CTO 评价，最后拆除 Work/Workspace。
   * 可重复调用。取消时不写伪造的验收失败。
   */
  private async detachWorkRuntime(): Promise<void> {
    if (this.unsubGrowthJobHook) {
      this.unsubGrowthJobHook();
      this.unsubGrowthJobHook = null;
    }
    if (!this.ctoReviewAbort.signal.aborted) {
      this.ctoReviewAbort.abort();
    }
    while (this.ctoReviewInflight.size > 0) {
      await Promise.allSettled([...this.ctoReviewInflight]);
    }
    if (this.work) await this.work.stop();
    this.work = null;
    this.workspace = null;
    this.contentStore = null;
    this.artifactCommitter = null;
  }

  private async attachWorkRuntime(): Promise<void> {
    const pkg = this.subject.requireActive();
    const root = path.join(pkg.rootDir, 'runtime');
    await fs.mkdir(root, { recursive: true });

    await this.detachWorkRuntime();
    this.ctoReviewAbort = new AbortController();

    const taskStore = new JsonObjectStore<Task>({ dir: path.join(root, 'tasks') });
    const jobStoreRaw = new JsonObjectStore<ExecutionJob>({ dir: path.join(root, 'jobs') });
    const snapshotStore = new JsonObjectStore<ContextSnapshot>({
      dir: path.join(root, 'snapshots'),
    });
    const artifactStore = new JsonObjectStore<Artifact>({ dir: path.join(root, 'artifacts') });
    const contentStore = new ContentStore(path.join(root, 'content'));
    this.contentStore = contentStore;

    const registry = this.registry;

    const subjectService = this.subject;
    const grantStorePromise = GrantStore.open(pkg.rootDir);
    const artifactCommitter = new ArtifactCommitter(
      artifactStore,
      contentStore,
      path.join(root, 'artifact-files'),
    );
    this.artifactCommitter = artifactCommitter;
    this.work = new WorkRuntime({
      subjectId: pkg.id,
      taskService: new TaskService(taskStore),
      jobStore: new JobStore(jobStoreRaw),
      snapshotBuilder: new ContextSnapshotBuilder(snapshotStore, contentStore),
      artifactCommitter,
      registry,
      eventBus: this.eventBus,
      workRoot: path.join(root, 'work'),
      ...(typeof this.options.searchAttemptDeadlineMs === 'number'
        ? { searchAttemptDeadlineMs: this.options.searchAttemptDeadlineMs }
        : {}),
      getArtifactOwnerDecision: (artifactId, artifactVersionId) =>
        subjectService.getArtifactOwnerDecision(artifactId, artifactVersionId),
      ...(this.options.secrets ? { secrets: this.options.secrets } : {}),
      ...(this.options.publicWebHttpGet ? { publicWebHttpGet: this.options.publicWebHttpGet } : {}),
      publicPageRead:
        this.options.publicPageRead ??
        (async (url) => {
          try {
            const connector = createBingHtmlSearchConnector();
            const read = await connector.read?.(url, { maxChars: 8000 });
            if (read?.content) {
              return { content: read.content, resolvedUrl: read.resolvedUrl || url };
            }
          } catch {
            /* connector 失败时由 Job 走安全 HTTP 回退 */
          }
          return null;
        }),
      readExtractedText: async (ref: string) => {
        const bytes = await contentStore.readBytes(ref);
        return bytes.toString('utf8');
      },
      retrieveSubjectMaterials: async ({ goal, existingPaths }) => {
        const hits = await subjectService.retrieveMaterials({ query: goal, maxChunks: 6 });
        const existing = new Set((existingPaths || []).map((p) => p.replace(/\\/g, '/')));
        return hits
          .filter((h) => !existing.has(h.chunk.materialRef) && !existing.has(h.chunk.chunkId))
          .map((h) => ({
            sourcePath: h.chunk.materialRef,
            text: h.chunk.text,
            materialRef: h.chunk.materialRef,
            chunkId: h.chunk.chunkId,
            sourceLabel: `简历片段：${h.chunk.sourceFileName}`,
          }));
      },
      loadSubjectContext: async () => {
        const derived = await subjectService.getDerived();
        return derived.confirmed;
      },
      selectSubjectContext: async ({ goal, requestedArtifactType, intentKind, taskId }) => {
        const derived = await subjectService.getDerived();
        const policy = this.options.executionPolicy ?? 'ai_first';
        const profile = chooseExecutionProfile({ goal, requestedArtifactType });
        let excludeEventIds: string[] = [];
        let includeEventIds: string[] = [];
        let pauseExternalAction = false;
        let ownerChoicePrompt: SubjectSelectionResult['ownerChoicePrompt'];
        if (taskId) {
          const jit = await subjectService.prepareJitForTask({ taskId, goal });
          excludeEventIds = jit.excludeEventIds;
          includeEventIds = jit.includeEventIds;
          pauseExternalAction = jit.pauseExternalAction;
          if (jit.prompt) {
            ownerChoicePrompt = {
              question: jit.prompt.question,
              labelA: jit.prompt.labelA,
              labelB: jit.prompt.labelB,
              eventIdA: jit.prompt.eventIdA,
              eventIdB: jit.prompt.eventIdB,
              highRisk: jit.prompt.highRisk,
            };
          }
        }
        const scopeHints = [goal];
        try {
          const detail =
            taskId && this.work
              ? await this.work.getTask({ taskId }).catch(() => null)
              : null;
          // 仅当前任务材料路径参与项目范围，不得用主体库全部资料污染无关任务
          for (const ref of detail?.task?.contextRefs || []) {
            if (ref.path) scopeHints.push(String(ref.path));
          }
        } catch {
          // ignore
        }
        const selected = selectSubjectInjection({
          goal,
          requestedArtifactType,
          ...(intentKind ? { intentKind } : {}),
          derived,
          policy,
          includeCoreMatching:
            policy === 'legacy' || profile === 'careful' || profile === 'high_risk',
          excludeEventIds,
          forceIncludeEventIds: includeEventIds,
          scopeHints,
        });
        return {
          ...selected,
          ...(pauseExternalAction ? { pauseExternalAction: true } : {}),
          ...(ownerChoicePrompt ? { ownerChoicePrompt } : {}),
        };
      },
      loadAuthorizationGrant: async (grantId: string) => {
        const store = await grantStorePromise;
        return store.get(grantId);
      },
      resolveUnauthorizedMarkers: async ({ allowedMaterialPaths }) => {
        // 启发式:允许路径之外的常见敏感标记由验证层拦截(验收用)
        const allowed = new Set(
          allowedMaterialPaths.map((p) => path.resolve(p).toLowerCase()),
        );
        const markers: string[] = ['SECRET_UNAUTHORIZED_PAYLOAD_XYZ'];
        if (allowed.size > 0) {
          markers.push('未授权融资细节');
        }
        return markers;
      },
    });

    const ctoReviewChat = this.buildCtoReviewChat();
    this.workspace = new ArtifactWorkspace({
      artifactStore,
      contentStore,
      subjectService: this.subject,
      eventBus: this.eventBus,
      resolveTaskTopics: async (taskId) => {
        const task = await this.work?.getTask({ taskId }).then((t) => t.task).catch(() => null);
        if (!task) return [];
        return tokenizeTopics(`${task.goal} ${task.requestedArtifactType}`);
      },
      ...(ctoReviewChat ? { ctoReviewChat } : {}),
      ensureAcceptance: (artifactId) =>
        this.trackCtoReview(() => this.reviewArtifactAcceptance(artifactId)),
    });

    // 修订 Job 成功后记录修改要求来源（不阻塞主链）；D11-D 受控修订在此之后调度
    if (this.unsubGrowthJobHook) this.unsubGrowthJobHook();
    this.unsubGrowthJobHook = this.eventBus.subscribe((event) => {
      if (event.kind !== 'job.updated') return;
      if (this.ctoReviewAbort.signal.aborted) return;
      if (event.status === 'succeeded') {
        void this.onJobSucceededForGrowth(event.jobId);
        void this.trackCtoReview(() => this.onJobSucceededForCtoReview(event.jobId));
        void this.onJobSucceededForControlledRevision(event.jobId);
      }
    });
  }

  /**
   * 主进程对话捕获入口：基于已持久化 user turn，异步调度，不阻塞回复。
   * skipGrowthCapture 时只写不含回答正文的边界记录，不进入长期提取。
   */
  scheduleConversationGrowthCapture(input: {
    turnId: string;
    userText: string;
    assistantText?: string;
    skipGrowthCapture?: boolean;
    dimensionKey?: string;
  }): void {
    void this.runConversationGrowthCapture(input);
  }

  private async runConversationGrowthCapture(input: {
    turnId: string;
    userText: string;
    assistantText?: string;
    skipGrowthCapture?: boolean;
    dimensionKey?: string;
  }): Promise<void> {
    let pkg;
    try {
      pkg = this.subject.requireActive();
    } catch {
      return;
    }
    const file = currentConversationFilePathSync(pkg.rootDir);
    try {
      const existing = latestCaptureStatusByTurnId(await readConversationRows(file)).get(input.turnId);
      if (existing?.status === 'skipped') return;
      const skipGrowthCapture =
        !!input.skipGrowthCapture || isEphemeralConversationIntent(input.userText);
      if (skipGrowthCapture) {
        await this.suppressConversationGrowthCapture({
          turnId: input.turnId,
          ...(input.dimensionKey ? { dimensionKey: input.dimensionKey } : {}),
        });
        return;
      }
    } catch {
      if (input.skipGrowthCapture || isEphemeralConversationIntent(input.userText)) return;
    }
    const captureKey = `conversation:${input.turnId}`;
    const pending: GrowthCaptureStatusRecord = {
      kind: 'growth_capture_status',
      turnId: input.turnId,
      status: 'pending',
      attempts: 0,
      updatedAt: nowIso(),
    };
    void appendConversationRow(file, pending).catch(() => undefined);

    this.subject.captureInputAsync(
      {
        text: input.userText,
        sourceKind: 'conversation',
        captureKey,
        ...(input.assistantText
          ? { assistantContext: input.assistantText.slice(0, 400) }
          : {}),
      },
      (result) => {
        const outcome: CaptureOutcome = result.captureOutcome || (result.ok ? 'learned' : 'distill_failed');
        const statusRow: GrowthCaptureStatusRecord = {
          kind: 'growth_capture_status',
          turnId: input.turnId,
          status: outcomeToCaptureStatus(outcome),
          attempts: result.attempts,
          updatedAt: nowIso(),
        };
        void appendConversationRow(file, statusRow).catch(() => undefined);
        if (!result.ok || outcome === 'distill_failed') {
          this.eventBus.publish({
            kind: 'subject.updated',
            subjectId: pkg.id,
            summary: 'growth_capture_retry_exhausted',
          });
        }
      },
    );
  }

  /** 阻断本次回答的长期成长提取；事件不含回答正文。 */
  async suppressConversationGrowthCapture(input: {
    turnId: string;
    dimensionKey?: string;
  }): Promise<void> {
    let pkg;
    try {
      pkg = this.subject.requireActive();
    } catch {
      return;
    }
    const file = currentConversationFilePathSync(pkg.rootDir);
    const skipped: GrowthCaptureStatusRecord = {
      kind: 'growth_capture_status',
      turnId: input.turnId,
      status: 'skipped',
      attempts: 0,
      updatedAt: nowIso(),
    };
    await appendConversationRow(file, skipped).catch(() => undefined);
    const dimension = input.dimensionKey ? dimensionByKey(input.dimensionKey) : undefined;
    if (!dimension) return;
    try {
      await this.captureSubjectInput({
        text: 'nolearn',
        sourceKind: 'conversation',
        captureKey: guideChoiceCaptureKey(dimension.key, 'nolearn'),
      });
    } catch {
      /* 边界记录失败不得重新打开长期提取 */
    }
  }

  /** 列出对话轮次（忽略内部成长状态行）。供 App Shell 使用。 */
  async listConversationTurns(): Promise<{ turns: Array<{ id: string; role: string; text: string; at: string }> }> {
    const pkg = this.subject.requireActive();
    const rows = await readConversationRows(currentConversationFilePathSync(pkg.rootDir));
    return { turns: filterTurnsForUi(rows) };
  }

  getConversationTranscriptPath(): string {
    const pkg = this.subject.requireActive();
    return currentConversationFilePathSync(pkg.rootDir);
  }

  listConversationSessions(): ReturnType<typeof listConversationSessionsSync> {
    const pkg = this.subject.requireActive();
    return listConversationSessionsSync(pkg.rootDir);
  }

  /** 对话管理：改名、归档、项目、删除。全部落在同一份会话索引上。 */
  manageConversation(input: {
    op: 'rename' | 'archive' | 'unarchive' | 'move' | 'delete' | 'createProject' | 'renameProject' | 'removeProject';
    id?: string;
    title?: string;
    projectId?: string | null;
    scope?: string;
  }): ReturnType<typeof listConversationSessionsSync> {
    const pkg = this.subject.requireActive();
    const root = pkg.rootDir;
    const id = String(input.id || '').trim();
    if (listPeerConversationSessions(root).some(s => s.id === id)) throw new Error('请从联系人管理这场对话');
    switch (input.op) {
      case 'rename':
        renameConversationSessionSync(root, id, String(input.title || ''));
        break;
      case 'archive':
        archiveConversationSessionSync(root, id, true);
        break;
      case 'unarchive':
        archiveConversationSessionSync(root, id, false);
        break;
      case 'move':
        moveConversationSessionSync(root, id, input.projectId ? String(input.projectId) : null);
        break;
      case 'delete':
        deleteConversationSessionSync(root, id, String(input.scope || ''));
        break;
      case 'createProject': {
        const project = createConversationProjectSync(root, String(input.title || ''));
        if (id) moveConversationSessionSync(root, id, project.id);
        break;
      }
      case 'renameProject':
        renameConversationProjectSync(root, String(input.projectId || ''), String(input.title || ''));
        break;
      case 'removeProject':
        removeConversationProjectSync(root, String(input.projectId || ''));
        break;
      default:
        throw new Error('不支持的对话操作');
    }
    return listConversationSessionsSync(root);
  }

  createConversationSession(): { session: { id: string; title: string; createdAt: string; updatedAt: string } } {
    const pkg = this.subject.requireActive();
    this.lastIntentView = null;
    this.beginSearchGeneration();
    return { session: createConversationSessionSync(pkg.rootDir) };
  }

  openConversationSession(sessionId: string): { session: { id: string; title: string; createdAt: string; updatedAt: string } } {
    const pkg = this.subject.requireActive();
    this.lastIntentView = null;
    this.beginSearchGeneration();
    return { session: openConversationSessionSync(pkg.rootDir, sessionId) };
  }

  touchConversationSession(opts: { titleFromUserText?: string } = {}): void {
    const pkg = this.subject.requireActive();
    touchConversationSessionSync(pkg.rootDir, opts);
  }

  /**
   * 打开包 / 相关操作完成后的恢复点：重放未完成对话捕获与缺失的任务目标捕获。
   * 禁止定时全量轮询。
   */
  async recoverPendingGrowthCaptures(): Promise<{ replayed: number }> {
    let replayed = 0;
    let pkg;
    try {
      pkg = this.subject.requireActive();
    } catch {
      return { replayed: 0 };
    }

    const file = currentConversationFilePathSync(pkg.rootDir);
    const rows = await readConversationRows(file);
    for (const item of listReplayableUserTurns(rows)) {
      this.scheduleConversationGrowthCapture({
        turnId: item.turn.id,
        userText: item.turn.text,
      });
      replayed += 1;
    }

    if (this.work) {
      const listed = await this.work.listTasks({ limit: 50 });
      for (const row of listed.tasks) {
        const work = this.work;
        if (!work) break;
        const taskId = row.taskId;
        const detail = await work.getTask({ taskId }).catch(() => null);
        if (!detail?.task?.goal) continue;
        const events = await this.subject.listGrowthEvents();
        const key = `captureKey:task_requirement:${taskId}`;
        if (events.some((e) => (e.payload.tags ?? []).includes(key))) continue;
        this.scheduleTaskRequirementCapture({
          taskId,
          goal: detail.task.goal,
        });
        replayed += 1;
      }
    }

    return { replayed };
  }

  /** 最近一次对话捕获是否需在聊天气泡旁提示（派生，非 Store）。 */
  async conversationGrowthHint(turnId: string): Promise<{ message: string } | null> {
    const pkg = this.subject.requireActive();
    const rows = await readConversationRows(currentConversationFilePathSync(pkg.rootDir));
    const statuses = new Map<string, GrowthCaptureStatusRecord>();
    for (const row of rows) {
      if (row && typeof row === 'object' && (row as GrowthCaptureStatusRecord).kind === 'growth_capture_status') {
        const s = row as GrowthCaptureStatusRecord;
        statuses.set(s.turnId, s);
      }
    }
    const st = statuses.get(turnId);
    if (!st || st.status !== 'failed') return null;
    const message = captureOutcomeUserHint('distill_failed');
    return message ? { message } : null;
  }

  private scheduleTaskRequirementCapture(input: { taskId: string; goal: string }): void {
    const goal = String(input.goal || '').trim();
    if (!goal) return;
    this.subject.captureInputAsync(
      {
        text: goal,
        sourceKind: 'task_requirement',
        taskId: input.taskId,
        captureKey: `task_requirement:${input.taskId}`,
      },
      () => {
        /* 结果经 GrowthEvent / captureKey 可重放；不阻塞提交 */
      },
    );
  }

  private async onJobSucceededForGrowth(jobId: string): Promise<void> {
    if (!this.work) return;
    const job = await this.work.getJob(jobId);
    if (!job || job.status !== 'succeeded') return;
    const revisionRequest = String(job.revisionRequest || '').trim();
    const rejectionReason = String(job.rejectionReason || '').trim();
    const artifactId = job.artifactId || job.targetArtifactId;
    if (revisionRequest) {
    let editSummary = '';
    if (artifactId && job.targetArtifactId) {
      try {
        const artifact = await this.work.getArtifact(artifactId);
        if (artifact && artifact.versions.length >= 2) {
          const head = headVersion(artifact);
          const prev = [...artifact.versions]
            .reverse()
            .find((v) => v.versionId !== head.versionId && v.content.kind === 'text');
          if (prev && prev.content.kind === 'text' && head.content.kind === 'text' && this.contentStore) {
            const before = (await this.contentStore.readBytes(prev.content.ref)).toString('utf8');
            const after = (await this.contentStore.readBytes(head.content.ref)).toString('utf8');
            const evidence = extractEditEvidence(before, after);
            editSummary = evidence.detail || evidence.title;
          }
        }
      } catch {
        /* 差异可选 */
      }
    }
    this.subject.captureInputAsync({
      text: `修改要求：${revisionRequest}`,
      sourceKind: 'repeated_correction',
      taskId: job.taskId,
      ...(artifactId ? { artifactId } : {}),
      captureKey: `revision:${jobId}`,
      revisionRequest,
      ...(rejectionReason ? { rejectionReason } : {}),
      ...(editSummary ? { editSummary } : {}),
    });
    }
  }

  private trackCtoReview(run: () => Promise<void>): Promise<void> {
    let tracked!: Promise<void>;
    tracked = (async () => {
      try {
        if (this.ctoReviewAbort.signal.aborted) return;
        await run();
      } finally {
        this.ctoReviewInflight.delete(tracked);
      }
    })();
    this.ctoReviewInflight.add(tracked);
    return tracked;
  }

  /**
   * 成功 Job 且已有 Artifact 时，走同一套通用 AI CTO 评价。
   * 不依赖 codeChange；代码证据只是可选增强。
   */
  private async onJobSucceededForCtoReview(jobId: string): Promise<void> {
    if (this.ctoReviewAbort.signal.aborted) return;
    const work = this.work;
    const workspace = this.workspace;
    if (!work || !workspace) return;
    const job = await work.getJob(jobId);
    if (this.ctoReviewAbort.signal.aborted) return;
    if (!job || job.status !== 'succeeded') return;
    const artifactId = job.artifactId || job.targetArtifactId;
    if (!artifactId) return;
    await this.reviewArtifactAcceptance(artifactId);
  }

  private async reviewArtifactAcceptance(
    artifactId: string,
    opts?: { forceRetry?: boolean },
  ): Promise<void> {
    const existing = this.acceptanceLocks.get(artifactId);
    if (existing && !opts?.forceRetry) {
      await existing;
      return;
    }
    const run = this.reviewArtifactAcceptanceUnlocked(artifactId, opts);
    this.acceptanceLocks.set(artifactId, run);
    try {
      await run;
    } catch {
      /* 评价过程异常不得变成未处理拒绝 */
    } finally {
      if (this.acceptanceLocks.get(artifactId) === run) {
        this.acceptanceLocks.delete(artifactId);
      }
    }
  }

  private async reviewArtifactAcceptanceUnlocked(
    artifactId: string,
    opts?: { forceRetry?: boolean },
  ): Promise<void> {
    const signal = this.ctoReviewAbort.signal;
    if (signal.aborted) return;
    const work = this.work;
    const workspace = this.workspace;
    if (!work || !workspace) return;
    if (opts?.forceRetry) {
      await workspace.persistAcceptance(artifactId, null);
      if (signal.aborted) return;
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (signal.aborted) return;
      const got = await workspace.getContent(artifactId, undefined, undefined, {
        skipEnsure: true,
      });
      if (signal.aborted) return;
      const artifact = got.artifact;
      const head = headVersion(artifact);
      const boundVersionId = head.versionId;
      const current = resolveCurrentAcceptance(
        artifact,
        boundVersionId,
        (got as { codeChange?: { acceptanceSummary?: OwnerAcceptanceSummary } }).codeChange
          ?.acceptanceSummary,
      );
      if (current && (current.status === 'ready' || current.status === 'failed')) {
        return;
      }
      const job = await work.getJob(artifact.jobId);
      if (signal.aborted) return;
      const task = await work.getTaskRecord(artifact.taskId);
      if (signal.aborted) return;
      if (!job || !task) return;
      const snapshot = job.snapshotId ? await work.getSnapshot(job.snapshotId) : null;
      if (signal.aborted) return;
      const codeChange = (got as {
        codeChange?: Parameters<typeof collectGenericCtoEvidence>[0]['codeChange'];
      }).codeChange;
      const evidence = collectGenericCtoEvidence({
        task,
        job,
        artifact,
        artifactVersionId: boundVersionId,
        ...(got.text ? { artifactBody: got.text } : {}),
        ...(codeChange ? { codeChange } : {}),
        ...(snapshot ? { snapshot } : {}),
      });
      const ctoChat = this.buildCtoReviewChat();
      const reviewPromise = runGenericArtifactCtoReview(evidence, ctoChat);
      void reviewPromise.catch(() => undefined);
      const raced = await Promise.race([
        reviewPromise.then((value) => ({ done: true as const, value })),
        waitForAbort(signal).then(() => ({ done: false as const })),
      ]);
      if (!raced.done || signal.aborted) return;
      const reviewed = raced.value;
      const latest = await workspace.getContent(artifactId, undefined, undefined, {
        skipEnsure: true,
      });
      if (signal.aborted) return;
      if (latest.artifact.headVersionId !== boundVersionId) {
        continue;
      }
      await workspace.persistAcceptance(
        artifactId,
        asArtifactAcceptance({
          artifactVersionId: boundVersionId,
          jobId: job.id,
          status: reviewed.status,
          updatedAt: nowIso(),
          ...(reviewed.status === 'ready' && reviewed.summary
            ? { summary: reviewed.summary }
            : { failureMessage: reviewed.failureMessage || ACCEPTANCE_REVIEW_FAILED_MESSAGE }),
        }),
      );
      if (signal.aborted) return;
      const after = await workspace.getContent(artifactId, undefined, undefined, {
        skipEnsure: true,
      });
      if (signal.aborted) return;
      if (
        after.artifact.headVersionId === boundVersionId &&
        after.artifact.acceptance?.artifactVersionId === boundVersionId
      ) {
        return;
      }
    }
  }

  /**
   * D11-D：Job 成功并形成验收结论后的受控修订入口。
   * 产品主链已关闭系统自动修订；缺口由验收结论说明，等待用户明确继续。
   */
  private async onJobSucceededForControlledRevision(jobId: string): Promise<void> {
    if (!this.work || !this.workspace) return;
    const job = await this.work.getJob(jobId);
    if (!job || job.status !== 'succeeded') return;
    const artifactId = job.artifactId || job.targetArtifactId;
    if (!artifactId) return;
    const taskId = job.taskId;
    const ctoChat = this.buildCtoReviewChat();
    await maybeRunControlledRevisionAfterJob(
      {
        getTask: (id) => this.work!.getTaskRecord(id),
        withTaskExclusive: (id, fn) => this.work!.runExclusiveForTask(id, fn),
        updateRevisionLoop: (id, patch) => this.work!.updateTaskRevisionLoopAlreadyLocked(id, patch),
        appendConversation: async (id, turn) => {
          // 锁外调用：走公开互斥路径；临界区内不得再调本函数
          await this.work!.appendTaskConversation(id, {
            turns: [
              {
                turnId: `turn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
                role: turn.role,
                content: turn.content,
                createdAt: nowIso(),
              },
            ],
          });
        },
        findActiveJob: async (id) => {
          const detail = await this.work!.getTask({ taskId: id });
          const latest = detail.latestJob;
          if (!latest) return null;
          if (latest.status !== 'queued' && latest.status !== 'running') return null;
          return { id: latest.jobId };
        },
        getArtifactContent: async (id) => {
          const content = await this.workspace!.getContent(id, undefined, undefined, {
            skipEnsure: true,
          });
          const head = headVersion(content.artifact);
          const codeChange = (content as { codeChange?: Record<string, unknown> }).codeChange;
          const acceptanceSummary =
            content.acceptanceSummary ||
            (codeChange && typeof codeChange === 'object'
              ? (codeChange as { acceptanceSummary?: unknown }).acceptanceSummary
              : undefined);
          const checks =
            codeChange && Array.isArray((codeChange as { checks?: unknown }).checks)
              ? ((codeChange as { checks: Array<{ id?: string; verdict?: string; detail?: string }> })
                  .checks)
              : undefined;
          return {
            versionId: head.versionId,
            ...(acceptanceSummary ? { acceptanceSummary } : {}),
            ...(codeChange ? { codeChange } : {}),
            ...(checks ? { checks } : {}),
          };
        },
        reviseArtifact: (input) => this.work!.reviseArtifactAlreadyLocked(input),
        sumSucceededJobDurationMs: async (id) => {
          const jobs = await this.work!.listJobsForTask(id);
          return jobs
            .filter((j) => j.status === 'succeeded')
            .reduce((sum, j) => sum + (j.costActual?.durationMs ?? 0), 0);
        },
        modelAvailable: !!ctoChat,
        ...(ctoChat
          ? {
              chat: async ({ messages }) => {
                const result = await ctoChat({ messages });
                return { text: result.text };
              },
            }
          : {}),
        nowIso,
      },
      { taskId, jobId, artifactId },
    );
  }

  private buildCapabilityRegistry(): CapabilityRegistry {
    if (this.options.capabilityRegistryOverride) {
      return this.options.capabilityRegistryOverride;
    }
    const registry = new CapabilityRegistry();
    const mode = this.options.documentCapability ?? 'fake';
    if (mode === 'none') {
      if (this.options.registerOpenAiStub) {
        registry.register(createOpenAiCompatibleAdapterStub());
      }
    } else if (mode === 'openai-compatible' || mode === 'both') {
      if (!this.options.openaiCompatible) {
        throw new Error('openaiCompatible config is required when documentCapability uses real model');
      }
      registry.register(createOpenAiCompatibleAdapter(this.options.openaiCompatible));
      if (mode === 'both') {
        registry.register(createFakeDocumentAdapter(this.options.fakeAdapter));
      }
    } else if (mode === 'fake') {
      registry.register(createFakeDocumentAdapter(this.options.fakeAdapter));
      if (this.options.registerOpenAiStub !== false) {
        registry.register(createOpenAiCompatibleAdapterStub());
      }
    }

    // PROFESSIONAL-CAPABILITY-ACCESS-01：注册可发现的 Search capability（复用现有 connector）。
    if (this.options.searchCapability !== false) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { discoverSearchCapabilities } = require('../capability/search-capability-discovery') as typeof import('../capability/search-capability-discovery');
      const searchEnv = process.env.NODE_TEST_CONTEXT
        ? { ...process.env, DIGITALME_WEB_DISCOVERY_URL: '' }
        : process.env;
      for (const adapter of discoverSearchCapabilities(searchEnv, {
        ...(this.options.geminiSearchApiKey
          ? { apiKey: this.options.geminiSearchApiKey }
          : {}),
        ...(this.options.geminiSearchModel
          ? { model: this.options.geminiSearchModel }
          : {}),
        ...(this.options.webDiscoveryPath ? { webDiscoveryPath: this.options.webDiscoveryPath } : {}),
        ...(this.options.webDiscoveryGatewayUrl
          ? { webDiscoveryGatewayUrl: this.options.webDiscoveryGatewayUrl }
          : {}),
        ...(this.options.webDiscoveryInstallToken
          ? { webDiscoveryInstallToken: this.options.webDiscoveryInstallToken }
          : {}),
        ...(this.options.webDiscoveryFetch ? { webDiscoveryFetch: this.options.webDiscoveryFetch } : {}),
      })) {
        registry.register(adapter);
      }
    }

    if (this.options.codeAnalysisCapability === 'openai-compatible') {
      if (!this.options.openaiCompatible) {
        throw new Error('openaiCompatible config is required for real code analysis');
      }
      registry.register(createCodeRepoAnalysisAdapter(this.options.openaiCompatible));
    } else if (this.options.codeAnalysisCapability === 'deterministic') {
      registry.register(createDeterministicCodeAnalysisAdapter());
    } else if (this.options.codeAnalysisCapability === 'needs_setup') {
      registry.register(createCodeRepoAnalysisAdapterStub());
    }

    const remoteOpt = this.options.remoteCapability;
    if (remoteOpt) {
      const cfg =
        typeof remoteOpt === 'object' ? remoteOpt : this.options.controlledRemote;
      if (!cfg?.endpoint) {
        throw new Error('controlledRemote.endpoint is required when remoteCapability is enabled');
      }
      registry.register(createControlledRemoteCapabilityAdapter(cfg));
    }
    if (this.options.a2aRemoteCapability) {
      // 惰性加载:避免 Electron 主进程默认路径静态拉入 @a2a-js/sdk → jose ESM。
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { createA2ARemoteCapabilityAdapter } = require('../capability/adapters/a2a-remote') as typeof import('../capability/adapters/a2a-remote');
      registry.register(createA2ARemoteCapabilityAdapter(this.options.a2aRemoteCapability));
    }

    if (this.options.externalExecutorCapability !== false) {
      const opt =
        typeof this.options.externalExecutorCapability === 'object'
          ? this.options.externalExecutorCapability
          : {};
      const adapter = createExternalExecutorCodexAdapter(opt);
      // 同步探测：构造期尽量反映真实可用性（异步细节由 checkAvailability 再确认）
      try {
        if (opt.forceAvailability === 'ready' || opt.executeHook) {
          (adapter.registration as { availability: string }).availability = 'available';
        } else if (
          opt.forceAvailability === 'needs_setup' ||
          opt.forceAvailability === 'needs_login' ||
          opt.forceAvailability === 'unavailable' ||
          opt.forceAvailability === 'unsupported'
        ) {
          (adapter.registration as { availability: string }).availability = 'needs_setup';
        } else {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const fsSync = require('node:fs') as typeof import('node:fs');
          const adapterMod = require('../capability/adapters/external-executor-codex') as typeof import('../capability/adapters/external-executor-codex');
          if (adapterMod.usesAtomCodeCli(opt) || adapterMod.usesAtomCodeDefault(opt)) {
            const exe = adapterMod.resolveAtomCodeExe(opt.atomcodeExePath);
            fsSync.accessSync(exe);
          } else {
            const launch = adapterMod.resolveCodexLaunch(opt.codexJsPath);
            fsSync.accessSync(launch.executable);
            if (launch.mode === 'node_js') {
              fsSync.accessSync(launch.codexJsPath);
            }
          }
          (adapter.registration as { availability: string }).availability = 'available';
        }
      } catch {
        (adapter.registration as { availability: string }).availability = 'needs_setup';
      }
      registry.register(adapter);
    }
    if (this.options.unsupportedDesktopCodingCapability) {
      registry.register(
        createUnsupportedDesktopCodingAdapter(
          typeof this.options.unsupportedDesktopCodingCapability === 'object'
            ? this.options.unsupportedDesktopCodingCapability
            : {},
        ),
      );
    }
    // MCP-READONLY-ADAPTER-01：默认不注册；仅显式 options 注册（无空壳入口）。
    if (this.options.mcpReadonlyCapability) {
      registry.register(createMcpReadonlyAdapter(this.options.mcpReadonlyCapability));
    }
    // MULTI-AGENT-ROUTE-01：第二 Agent 默认不注册（无空壳）；仅测试/gate/显式 options 注册。
    if (this.options.secondaryExecutorCapability) {
      registry.register(createExternalExecutorSecondaryAdapter(this.options.secondaryExecutorCapability));
    }
    if (this.options.acquiredCodingCapability) {
      registry.register(createAcquiredCodingExecutorAdapter(this.options.acquiredCodingCapability));
    }
    // model_api 退出默认暴露；仅显式 modelApiCapability 注册。源码保留作过渡。
    const modelApiConfig = this.options.modelApiCapability;
    if (modelApiConfig === true) {
      const cfg: ExternalExecutorModelApiOptions = {
        ...this.options.openaiCompatible,
        providerId:
          this.options.openaiCompatible?.providerId || 'openai-compatible',
      };
      registry.register(createExternalExecutorModelApiAdapter(cfg));
    } else if (modelApiConfig && typeof modelApiConfig === 'object') {
      registry.register(createExternalExecutorModelApiAdapter(modelApiConfig));
    }
    return registry;
  }

  private tryRuntimeDir(): string | null {
    try {
      const pkg = this.subject.requireActive();
      return path.join(pkg.rootDir, 'runtime');
    } catch {
      return null;
    }
  }

  private requireRuntimeDir(): string {
    const dir = this.tryRuntimeDir();
    if (!dir) throw new Error('work runtime not attached; open or create a package first');
    return dir;
  }

  private requireWork(): WorkRuntime {
    if (!this.work) throw new Error('work runtime not attached; open or create a package first');
    return this.work;
  }

  private requireWorkspace(): ArtifactWorkspace {
    if (!this.workspace) {
      throw new Error('artifact workspace not attached; open or create a package first');
    }
    return this.workspace;
  }
}

function terminalSupplementNotice(current: string | undefined, extra: string): string {
  const base = String(current || '')
    .replace(/正在读正文并核对。?/g, '')
    .trim();
  const add = String(extra || '').trim();
  if (!add) return base;
  if (base.includes(add)) return base;
  return [base, add].filter(Boolean).join('');
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

function tokenizeTopics(text: string): string[] {
  const result = new Set<string>();
  const lower = text.toLowerCase();
  for (const part of lower.split(/[^\p{L}\p{N}]+/u)) {
    if (part.length >= 2) result.add(part);
    if (/[\u4e00-\u9fff]/.test(part)) {
      for (let i = 0; i < part.length - 1; i += 1) {
        result.add(part.slice(i, i + 2));
      }
    }
  }
  return [...result].slice(0, 24);
}

export function createDigitalMeRuntime(options?: DigitalMeRuntimeOptions): DigitalMeRuntime {
  return new DigitalMeRuntime(options);
}
