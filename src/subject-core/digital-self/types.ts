/**
 * Digital Self — 唯一「这个用户的数字之我」权威。
 *
 * 一条 Understanding 就是当前对用户的一条理解，自带最小 provenance。
 * 不是 GrowthEvent、不是 Profile、不是 memory store、也不是 Event/Claim 账本。
 * facet 只用于页面分组，不得作为语义封闭枚举去限制模型理解。
 */

export const DIGITAL_SELF_SCHEMA_VERSION = 1 as const;

export type DigitalSelfOrigin = 'user_statement' | 'material' | 'inference';

export type DigitalSelfStatus =
  | 'current'
  | 'candidate'
  | 'needs_ask'
  | 'superseded'
  | 'deleted';

/** 展示分组。未知值按 about_me 展示，不拒绝写入。 */
export type DigitalSelfFacet =
  | 'about_me'
  | 'goals'
  | 'preferences'
  | 'boundaries'
  | 'context';

export interface DigitalSelfProvenance {
  origin: DigitalSelfOrigin;
  actor: 'owner' | 'model';
  statedAt: string;
  excerpt?: string;
  materialName?: string;
}

export interface Understanding {
  id: string;
  text: string;
  facet: DigitalSelfFacet;
  status: DigitalSelfStatus;
  confirmed: boolean;
  provenance: DigitalSelfProvenance;
  conflictsWithId?: string;
  supersededBy?: string;
  updatedAt: string;
}

export interface DigitalSelf {
  schemaVersion: typeof DIGITAL_SELF_SCHEMA_VERSION;
  subjectId: string;
  updatedAt: string;
  understandings: Understanding[];
}

export interface ModelUnderstandingProposal {
  text: string;
  facet: DigitalSelfFacet;
  aboutUser: boolean;
  origin: DigitalSelfOrigin;
  /** 多资料批量判断时回指 runtime 给出的短引用；只用于机械绑定来源，不持久化。 */
  materialRef?: string;
  /** 资料学习时由模型回指本轮给出的精确资料名；runtime 会校验，不直接信任。 */
  materialName?: string;
  excerpt?: string;
  /** 模型判断：是否值得进入长期数字之我。false 时 runtime 不写入 current。 */
  lasting?: boolean;
  isCoreIdentity?: boolean;
  isSensitive?: boolean;
  isMajorGoal?: boolean;
  isBoundary?: boolean;
  mustAsk?: boolean;
  mergeWithId?: string;
  conflictsWithId?: string;
  replacesId?: string;
}

export interface CurrentGoalUpdate { request?: string; revoke?: boolean; }

export interface ModelInterpretResult {
  goalUpdate?: CurrentGoalUpdate;
  understandings: ModelUnderstandingProposal[];
  notice?: string;
}

export type DigitalSelfAction =
  | 'read'
  | 'tell'
  | 'import'
  | 'previewImportText'
  | 'previewImportFile'
  | 'applyImportPreview'
  | 'cancelImportPreview'
  | 'confirm'
  | 'correct'
  | 'delete'
  | 'ignore';

export interface DigitalSelfViewItem {
  id: string;
  text: string;
  group: 'about_me' | 'goals' | 'preferences' | 'boundaries' | 'learning';
  sourceLabel: string;
  confirmationLabel: string;
  canConfirm: boolean;
  canIgnore: boolean;
}

export interface DigitalSelfView {
  headline: string;
  empty: boolean;
  notice?: string;
  asked?: boolean;
  groups: {
    about_me: DigitalSelfViewItem[];
    goals: DigitalSelfViewItem[];
    preferences: DigitalSelfViewItem[];
    boundaries: DigitalSelfViewItem[];
    learning: DigitalSelfViewItem[];
  };
}

export interface DigitalSelfCommandInput {
  action: DigitalSelfAction;
  text?: string;
  materialName?: string;
  previewId?: string;
  understandingId?: string;
  filePath?: string;
}

export interface DigitalSelfImportPreviewItem {
  text: string;
  facet: DigitalSelfFacet;
  confirmationLabel: '将作为候选' | '需要你重点确认';
}

export interface DigitalSelfImportPreview {
  id: string;
  materialName: string;
  formatLabel: '普通资料' | 'JSON 资料' | 'AI 对话导出包';
  messageCount?: number;
  conversationCount?: number;
  items: DigitalSelfImportPreviewItem[];
  warning?: string;
}

export interface DigitalSelfCommandOutput {
  /** 本轮模型提议；不写 self，交由同一 Thread 持久化。 */
  goalUpdate?: CurrentGoalUpdate;
  importPreview?: DigitalSelfImportPreview;
  view: DigitalSelfView;
}
