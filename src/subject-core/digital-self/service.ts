import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import { extractFile } from '../../infrastructure/extract';
import { contentDigest } from '../../infrastructure/digest';
import { nowIso } from '../../shared/ids';
import {
  applyConfirm,
  applyCorrect,
  applyDelete,
  applyImportProposals,
  applyTellProposals,
} from './apply';
import { interpretWithModel, type DigitalSelfChatFn } from './interpret';
import {
  extractExternalAiMaterial,
  materialFromPastedSummary,
  type ExternalAiImportMaterial,
} from './external-ai-import';
import { readDigitalSelf, writeDigitalSelf, writeSourceCopy } from './store';
import type {
  DigitalSelfCommandInput,
  DigitalSelfCommandOutput,
  DigitalSelfImportPreview,
  DigitalSelf,
  ModelUnderstandingProposal,
} from './types';
import { projectDigitalSelfView } from './view';

export const NO_MODEL_NOTICE = '需要先连接 AI 能力，才能理解关于你的话。';
export const NO_PACKAGE_NOTICE = '还没有可用的数字之我。';

export interface DigitalSelfPackageRef {
  rootDir: string;
  subjectId: string;
}

interface PendingImportPreview {
  id: string;
  subjectId: string;
  baseDigest: string;
  material: ExternalAiImportMaterial;
  proposals: ModelUnderstandingProposal[];
  preview: DigitalSelfImportPreview;
}

export class DigitalSelfService {
  private writeChain: Promise<void> = Promise.resolve();
  private pendingImport: PendingImportPreview | null = null;

  constructor(
    private readonly resolvePackage: () => DigitalSelfPackageRef | null,
    private readonly chat: DigitalSelfChatFn | null,
    private readonly now: () => string = nowIso,
    private readonly onMaterialImported?: (sourceCopy: string) => Promise<void>,
  ) {}

  async invoke(
    input: DigitalSelfCommandInput,
    taskContext?: string,
    signal?: AbortSignal,
  ): Promise<DigitalSelfCommandOutput> {
    const run = this.writeChain.then(() => this.invokeNow(input, taskContext, signal));
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async invokeNow(
    input: DigitalSelfCommandInput,
    taskContext?: string,
    signal?: AbortSignal,
  ): Promise<DigitalSelfCommandOutput> {
    const pkg = this.resolvePackage();
    if (!pkg) {
      return {
        view: projectDigitalSelfView(
          {
            schemaVersion: 1,
            subjectId: '',
            updatedAt: this.now(),
            understandings: [],
          },
          { notice: NO_PACKAGE_NOTICE },
        ),
      };
    }
    const self = await readDigitalSelf(pkg.rootDir, pkg.subjectId, this.now());
    const action = input.action;

    if (action === 'read') {
      return { view: projectDigitalSelfView(self) };
    }

    if (action === 'confirm' && input.understandingId) {
      const result = applyConfirm(self, input.understandingId, this.now());
      await writeDigitalSelf(pkg.rootDir, result.self);
      return { view: projectDigitalSelfView(result.self) };
    }

    if (action === 'delete' && input.understandingId) {
      const result = applyDelete(self, input.understandingId, this.now());
      await writeDigitalSelf(pkg.rootDir, result.self);
      return { view: projectDigitalSelfView(result.self) };
    }

    if (action === 'ignore' && input.understandingId) {
      const result = applyDelete(self, input.understandingId, this.now());
      await writeDigitalSelf(pkg.rootDir, result.self);
      return { view: projectDigitalSelfView(result.self) };
    }

    if (action === 'correct' && input.understandingId && input.text?.trim()) {
      const result = applyCorrect(
        self,
        input.understandingId,
        input.text,
        this.now(),
      );
      await writeDigitalSelf(pkg.rootDir, result.self);
      return { view: projectDigitalSelfView(result.self) };
    }

    if (action === 'tell') {
      const text = (input.text || '').trim();
      if (!text) return { view: projectDigitalSelfView(self) };
      if (!this.chat) {
        return {
          view: projectDigitalSelfView(self, { notice: NO_MODEL_NOTICE }),
        };
      }
      const interpreted = await interpretWithModel({
        chat: this.chat,
        mode: 'tell',
        self,
        text,
        ...(taskContext ? {taskContext} : {}),
        ...(signal ? { signal } : {}),
      });
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('已取消。');
      const result = applyTellProposals(self, interpreted.understandings, this.now());
      await writeDigitalSelf(pkg.rootDir, result.self);
      const notice = interpreted.notice || result.notice;
      return {
        ...(taskContext && interpreted.goalUpdate ? { goalUpdate: interpreted.goalUpdate } : {}),
        view: projectDigitalSelfView(result.self, {
          ...(notice ? { notice } : {}),
          ...(result.asked ? { asked: true } : {}),
        }),
      };
    }

    if (action === 'previewImportText') {
      this.pendingImport = null;
      const text = (input.text || '').trim();
      if (!text) {
        return { view: projectDigitalSelfView(self, { notice: '请先粘贴其它 AI 对你的总结。' }) };
      }
      return this.previewImport(
        pkg,
        self,
        materialFromPastedSummary(
          text,
          (input.materialName || '').trim() || '其它 AI 对我的总结.txt',
        ),
        signal,
      );
    }

    if (action === 'previewImportFile') {
      this.pendingImport = null;
      const filePath = (input.filePath || '').trim();
      if (!filePath) {
        return { view: projectDigitalSelfView(self, { notice: '请选择一份资料或 AI 导出包。' }) };
      }
      let material: ExternalAiImportMaterial;
      try {
        material = await extractExternalAiMaterial(filePath);
      } catch (error) {
        return {
          view: projectDigitalSelfView(self, {
            notice: String(error instanceof Error ? error.message : error) || '这份资料没能读出来。',
          }),
        };
      }
      return this.previewImport(pkg, self, material, signal);
    }

    if (action === 'cancelImportPreview') {
      if (!input.previewId || this.pendingImport?.id === input.previewId) this.pendingImport = null;
      return { view: projectDigitalSelfView(self) };
    }

    if (action === 'applyImportPreview') {
      const previewId = (input.previewId || '').trim();
      const pending = this.pendingImport;
      if (!pending || pending.id !== previewId || pending.subjectId !== pkg.subjectId) {
        return {
          view: projectDigitalSelfView(self, { notice: '这次导入预览已失效，请重新预览。' }),
        };
      }
      if (contentDigest(JSON.stringify(self)) !== pending.baseDigest) {
        this.pendingImport = null;
        return {
          view: projectDigitalSelfView(self, {
            notice: '预览后数字之我已经变化。为避免覆盖新内容，请重新预览。',
          }),
        };
      }
      const result = applyImportProposals(
        self,
        pending.proposals,
        this.now(),
        pending.material.materialName,
      );
      await writeDigitalSelf(pkg.rootDir, result.self);
      const sourceCopy = await writeSourceCopy(
        pkg.rootDir,
        pending.material.digest,
        pending.material.text,
      );
      await this.onMaterialImported?.(path.join(pkg.rootDir, sourceCopy));
      this.pendingImport = null;
      return {
        view: projectDigitalSelfView(result.self, {
          notice: pending.preview.items.length
            ? `已加入 ${pending.preview.items.length} 条候选；尚未把它们当作已确认事实。`
            : '没有发现需要加入数字之我的内容。',
          ...(result.asked ? { asked: true } : {}),
        }),
      };
    }

    if (action === 'import') {
      const filePath = (input.filePath || '').trim();
      if (!filePath) return { view: projectDigitalSelfView(self) };
      if (!this.chat) {
        return {
          view: projectDigitalSelfView(self, { notice: NO_MODEL_NOTICE }),
        };
      }
      const extracted = await extractFile(filePath);
      if (extracted.status !== 'ok' || !extracted.text) {
        return {
          view: projectDigitalSelfView(self, {
            notice: extracted.warning || '这份资料没能读出来。',
          }),
        };
      }
      const materialName = path.basename(filePath);
      const digest = extracted.digest || contentDigest(extracted.text);
      let interpreted;
      try {
        interpreted = await interpretWithModel({
          chat: this.chat,
          mode: 'import',
          self,
          text: extracted.text,
          materialName,
          ...(signal ? { signal } : {}),
        });
      } catch (err) {
        const reason = String(err instanceof Error ? err.message : err).trim() || '理解这份资料时失败。';
        return {
          view: projectDigitalSelfView(self, { notice: reason }),
        };
      }
      const result = applyImportProposals(
        self,
        interpreted.understandings,
        this.now(),
        materialName,
      );
      await writeDigitalSelf(pkg.rootDir, result.self);
      const sourceCopy = await writeSourceCopy(pkg.rootDir, digest, extracted.text);
      await this.onMaterialImported?.(path.join(pkg.rootDir, sourceCopy));
      const notice =
        interpreted.notice ||
        result.notice ||
        (interpreted.understandings.length === 0
          ? '这份资料里没有发现需要记入数字之我的内容。'
          : undefined);
      return {
        view: projectDigitalSelfView(result.self, {
          ...(notice ? { notice } : {}),
          ...(result.asked ? { asked: true } : {}),
        }),
      };
    }

    return { view: projectDigitalSelfView(self) };
  }

  private async previewImport(
    pkg: DigitalSelfPackageRef,
    self: DigitalSelf,
    material: ExternalAiImportMaterial,
    signal?: AbortSignal,
  ): Promise<DigitalSelfCommandOutput> {
    if (!this.chat) {
      return { view: projectDigitalSelfView(self, { notice: NO_MODEL_NOTICE }) };
    }
    let interpreted;
    try {
      interpreted = await interpretWithModel({
        chat: this.chat,
        mode: 'import',
        self,
        text: material.text,
        materialName: material.materialName,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      const reason = String(error instanceof Error ? error.message : error).trim() || '理解这份资料时失败。';
      return { view: projectDigitalSelfView(self, { notice: reason }) };
    }
    if (signal?.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error('已取消。');
    }

    const draft = structuredClone(self);
    const beforeIds = new Set(draft.understandings.map((item) => item.id));
    applyImportProposals(draft, interpreted.understandings, this.now(), material.materialName);
    const items = draft.understandings
      .filter((item) => !beforeIds.has(item.id) && (item.status === 'candidate' || item.status === 'needs_ask'))
      .map((item) => ({
        text: item.text,
        facet: item.facet,
        confirmationLabel: item.status === 'needs_ask'
          ? ('需要你重点确认' as const)
          : ('将作为候选' as const),
      }));
    const id = `dsimport_${randomBytes(9).toString('hex')}`;
    const preview: DigitalSelfImportPreview = {
      id,
      materialName: material.materialName,
      formatLabel: material.formatLabel,
      items,
      ...(material.messageCount !== undefined ? { messageCount: material.messageCount } : {}),
      ...(material.conversationCount !== undefined
        ? { conversationCount: material.conversationCount }
        : {}),
      ...(material.warning ? { warning: material.warning } : {}),
    };
    this.pendingImport = {
      id,
      subjectId: pkg.subjectId,
      baseDigest: contentDigest(JSON.stringify(self)),
      material,
      proposals: interpreted.understandings,
      preview,
    };
    return {
      view: projectDigitalSelfView(self, {
        notice: items.length
          ? `已找到 ${items.length} 条候选，确认导入前不会写入数字之我。`
          : '没有发现需要加入数字之我的内容；尚未写入任何内容。',
      }),
      importPreview: preview,
    };
  }
}
