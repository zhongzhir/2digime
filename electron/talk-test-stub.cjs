'use strict';
/**
 * 仅测试注入：让 2digime talk 循环可在无真实模型时走通工具调用。
 * 不是产品路由，不得迁入 runtime。
 */
function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') return String(messages[i].content || '');
  }
  return '';
}

function systemText(messages) {
  const sys = messages.find((m) => m.role === 'system');
  return String((sys && sys.content) || '');
}

function lastRole(messages) {
  const last = messages[messages.length - 1];
  return last ? last.role : '';
}

function pickSubjectFromCards(sys, skillHint) {
  const blocks = String(sys || '').split('- subjectId: ').slice(1);
  for (const block of blocks) {
    const id = (block.split('\n')[0] || '').trim();
    if (id && block.includes(skillHint)) return id;
  }
  const first = blocks[0] ? (blocks[0].split('\n')[0] || '').trim() : '';
  return first;
}

async function chat({ messages, tools }) {
  if (process.env.DIGITALME_V2_TALK_STUB_HANG === '1') {
    await new Promise(() => {});
  }
  const delayMs = Number(process.env.DIGITALME_V2_TALK_STUB_DELAY_MS || '');
  if (Number.isFinite(delayMs) && delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  const sys = systemText(messages);
  if (/另一主体发来合作请求/.test(sys)) {
    const requestBlob = messages
      .filter((m) => m.role === 'user')
      .map((m) => String(m.content || ''))
      .join('\n');
    const refuse =
      /不处理工程|不承担工程|只写现代诗|超出我目前愿意/.test(sys) &&
      /工艺安全|化工厂|改造/.test(sys + requestBlob);
    if (refuse) {
      return {
        text: JSON.stringify({
          decision: 'decline',
          reply: '这件事超出我目前愿意承担的范围。',
          contribution: '',
        }),
      };
    }
    return {
      text: JSON.stringify({
        decision: 'accept',
        reply: '可以提供工艺安全方面的补充判断。',
        contribution: '工艺安全初步判断：当前设想在低风险范围内可继续评估，需补齐物料平衡。',
      }),
    };
  }

  if (/正在独立验收本轮结果/.test(sys)) {
    const failed = /actualSuccess=false/.test(sys);
    const files = /已产生文件：([^\n]+)/.exec(sys);
    if (failed) {
      return {
        text: JSON.stringify({
          deliver: true,
          userReply: '这件事还没有做成。外部能力这次没能完成。',
          askUser: '',
          openGoal: '',
          revision: '',
        }),
      };
    }
    const where = files ? files[1] : '工作区';
    return {
      text: JSON.stringify({
        deliver: true,
        userReply: `已经完成。结果在 ${where}。`,
        askUser: '',
        openGoal: '',
        revision: '',
      }),
    };
  }

  if (/正在独立验收另一次主体合作/.test(sys)) {
    const failed = /actualSuccess=false/.test(sys);
    if (failed) {
      return {
        text: JSON.stringify({
          deliver: true,
          userReply: '这次合作没有成立。我先按现有材料自己看，不把没谈成的事说成已经完成。',
          askUser: '',
          openGoal: '',
          revision: '',
        }),
      };
    }
    return {
      text: JSON.stringify({
        deliver: true,
        userReply: '我综合了补充判断：当前设想在低风险范围内可继续评估，但需补齐物料平衡。',
        askUser: '',
        openGoal: '',
        revision: '',
      }),
    };
  }

  const text = lastUserText(messages);

  if (lastRole(messages) !== 'tool' && Array.isArray(tools) && tools.some(t => t.function?.name === 'delegate') &&
      /沙箱测试文件报价验收/.test(text)) {
    return { text: '', toolCalls: [{ id: 'call_sandbox_quote_1', name: 'delegate',
      arguments: JSON.stringify({ capabilityId: 'paypal-sandbox-sample-file', instruction: '取得测试文件报价' }) }] };
  }

  if (lastRole(messages) === 'tool' && /文件工作区验收：编辑/.test(text)) {
    const toolMsg = messages[messages.length - 1];
    let parsed = {};
    try {
      parsed = JSON.parse(toolMsg.content || '{}');
    } catch {
      parsed = {};
    }
    if (parsed.actualSuccess === true && parsed.capabilityId === 'read_file') {
      return {
        text: '',
        toolCalls: [{
          id: 'call_workspace_edit_1',
          name: 'edit_file',
          arguments: JSON.stringify({
            path: 'note.txt',
            replacements: [{ from: '修改前', to: '修改后', expectedCount: 1 }],
          }),
        }],
      };
    }
  }

  if (lastRole(messages) === 'tool') {
    const toolMsg = messages[messages.length - 1];
    let parsed = {};
    try {
      parsed = JSON.parse(toolMsg.content || '{}');
    } catch {
      parsed = {};
    }
    if (parsed.actualSuccess === false) {
      return {
        text: String(parsed.failureReason || parsed.reply || '这次合作没有成立，尚未收到可用成果。'),
      };
    }
    if (parsed.actualSuccess === true && parsed.artifactRef) {
      return {
        text: String(parsed.contribution || parsed.reply || '已经收到对方的可用成果。'),
      };
    }
    const summary = String(parsed.summary || parsed.error || '');
    return {
      text: summary ? `已经完成。\n\n${summary.slice(0, 800)}` : '已经完成你要的这件事。',
    };
  }

  if (/工具执行记录/.test(text) && /consult_subject\s*\|\s*failed/.test(text)) {
    return { text: '这次合作没有成立，尚未收到对方的可用成果。我可以改用本地能力继续。' };
  }
  if (/工具执行记录/.test(text) && /prepare_delete_file\s*\|\s*ok/.test(text)) {
    const target = /等待主人确认删除\s+([^（\n]+)/.exec(text)?.[1]?.trim() || '这个文件';
    return { text: `尚未删除。将删除“${target}”，请确认是否继续。` };
  }
  if (/工具执行记录/.test(text) && /consult_subject\s*\|\s*ok/.test(text)) {
    return { text: '我综合了对方返回的工艺安全补充判断：当前设想可继续评估，但需补齐物料平衡。' };
  }
  const hasConsult =
    Array.isArray(tools) && tools.some((t) => t.function && t.function.name === 'consult_subject');
  if (hasConsult && /找|更懂|补充判断|工艺安全/.test(text)) {
    const subjectId = pickSubjectFromCards(sys, '工艺安全');
    if (subjectId) {
      return {
        text: '',
        toolCalls: [
          {
            id: 'call_consult_1',
            name: 'consult_subject',
            arguments: JSON.stringify({
              subjectId,
              goal: text,
              hopedContribution: '工艺安全方面的补充判断',
              disclosure: '一份脱敏后的改造设想摘要，不含私人住址或完整数字之我。',
            }),
          },
        ],
      };
    }
  }

  if (/了解我|你知道我|我是谁/.test(text)) {
    const start = sys.indexOf('当前对用户的必要理解');
    const endExternal = sys.indexOf('当前已连接的外部能力');
    const endLegacy = sys.indexOf('当前已连接的专业能力');
    const end = endExternal >= 0 ? endExternal : endLegacy;
    const slice = start >= 0 ? sys.slice(start, end >= 0 ? end : undefined) : '';
    const facts = slice
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- ') && !line.startsWith('- id:'))
      .map((line) => line.slice(2));
    const body = facts.length
      ? `我现在这样理解你：\n${facts.map((f) => `· ${f}`).join('\n')}`
      : '我还没有记下关于你的认识。';
    return { text: body };
  }

  if (/改得更简洁|更简洁/.test(text)) {
    return {
      text: '开会讨论了很多，下周再确认方案细节。',
    };
  }

  if (/邮箱|发给|寄给|邮件/.test(text) && !/@/.test(text)) {
    return { text: '把说明发给谁可以，但我还没有对方的邮箱。请告诉我邮箱地址，我继续原来这件事。' };
  }

  if (/@/.test(text) && /继续|邮箱|发给|寄/.test(sys + text)) {
    return { text: '好，我记下这个地址，继续原来要把说明发出去这件事。这一步还缺真正的发信能力，所以先停在这里，不会假装已经发出。' };
  }

  const hasWrite =
    Array.isArray(tools) && tools.some((t) => t.function && t.function.name === 'write_file');
  if (hasWrite && /README\.md/.test(text)) {
    return {
      text: '',
      toolCalls: [
        {
          id: 'call_write_1',
          name: 'write_file',
          arguments: JSON.stringify({
            relativePath: 'README.md',
            content: '# 项目说明\n\n简短说明。\n',
          }),
        },
      ],
    };
  }

  const toolNames = new Set(
    Array.isArray(tools) ? tools.map((t) => t.function && t.function.name).filter(Boolean) : [],
  );
  if (toolNames.has('search_files') && /文件工作区验收：搜索/.test(text)) {
    return {
      text: '',
      toolCalls: [{ id: 'call_workspace_search_1', name: 'search_files', arguments: JSON.stringify({ query: '修改前' }) }],
    };
  }
  if (toolNames.has('read_file') && /文件工作区验收：编辑/.test(text)) {
    return {
      text: '',
      toolCalls: [{ id: 'call_workspace_read_1', name: 'read_file', arguments: JSON.stringify({ path: 'note.txt' }) }],
    };
  }
  if (toolNames.has('copy_file') && /文件工作区验收：复制/.test(text)) {
    return {
      text: '',
      toolCalls: [{ id: 'call_workspace_copy_1', name: 'copy_file', arguments: JSON.stringify({ sourcePath: 'note.txt', destinationPath: 'note-copy.txt' }) }],
    };
  }
  if (toolNames.has('move_file') && /文件工作区验收：重命名/.test(text)) {
    return {
      text: '',
      toolCalls: [{ id: 'call_workspace_move_1', name: 'move_file', arguments: JSON.stringify({ sourcePath: 'note-copy.txt', destinationPath: 'note-renamed.txt' }) }],
    };
  }
  if (toolNames.has('prepare_delete_file') && /文件工作区验收：删除/.test(text)) {
    return {
      text: '',
      toolCalls: [{ id: 'call_workspace_prepare_delete_1', name: 'prepare_delete_file', arguments: JSON.stringify({ path: 'delete-me.txt' }) }],
    };
  }
  if (toolNames.has('delete_file') && /文件工作区验收：确认删除/.test(text)) {
    const token = /一次性 confirmationToken：([^\s]+)/.exec(sys)?.[1];
    if (token) {
      return {
        text: '',
        toolCalls: [{ id: 'call_workspace_delete_1', name: 'delete_file', arguments: JSON.stringify({ confirmationToken: token }) }],
      };
    }
  }
  const hasArtifact =
    Array.isArray(tools) && tools.some((t) => t.function && t.function.name === 'write_artifact');
  const hasDocxRevision =
    Array.isArray(tools) && tools.some((t) => t.function && t.function.name === 'revise_docx');
  if (hasDocxRevision && /DOCX修订验证/.test(text)) {
    const source = /^- (.+\.docx)$/mi.exec(sys)?.[1]?.trim();
    if (source) {
      return {
        text: '',
        toolCalls: [{
          id: 'call_docx_revision_1',
          name: 'revise_docx',
          arguments: JSON.stringify({
            sourcePath: source,
            fileName: 'DOCX修订验证_修订版.docx',
            replacements: [{ from: '待替换原文', to: '已完成替换', expectedCount: 1 }],
          }),
        }],
      };
    }
  }
  if (hasArtifact && /Office成果验证/.test(text)) {
    return {
      text: '',
      toolCalls: [
        {
          id: 'call_office_artifact_1',
          name: 'write_artifact',
          arguments: JSON.stringify({
            fileName: 'Office成果验证.docx',
            content: '# Office成果验证\n\n## 结论\n\nWord 已由 Talk 应用成果区生成并真实回读。',
          }),
        },
      ],
    };
  }
  if (hasArtifact && /PDF成果验证/.test(text)) {
    return {
      text: '',
      toolCalls: [
        {
          id: 'call_pdf_artifact_1',
          name: 'write_artifact',
          arguments: JSON.stringify({
            fileName: 'PDF成果验证.pdf',
            content: '# PDF成果验证\n\n## 结论\n\nPDF 已由成熟渲染能力生成并真实回读。',
          }),
        },
      ],
    };
  }
  if (hasArtifact && /PPT成熟成果验证/.test(text)) {
    return {
      text: '',
      toolCalls: [
        {
          id: 'call_ppt_artifact_1',
          name: 'write_artifact',
          arguments: JSON.stringify({
            fileName: 'PPT成熟成果验证.pptx',
            content: '# PPT成熟成果验证\n\n## 结论\n\n- PowerPoint 已由成熟生成能力创建\n- 文件已经真实回读',
          }),
        },
      ],
    };
  }
  if (hasArtifact && /无付费成果打开验证/.test(text)) {
    return {
      text: '',
      toolCalls: [
        {
          id: 'call_artifact_open_1',
          name: 'write_artifact',
          arguments: JSON.stringify({
            fileName: 'artifact-open-test.txt',
            content: '公开虚构数据：无付费成果打开验证。',
          }),
        },
      ],
    };
  }
  if (hasArtifact && /低风险自动成果验证/.test(text)) {
    return {
      text: '',
      toolCalls: [
        {
          id: 'call_low_risk_automation_1',
          name: 'write_artifact',
          arguments: JSON.stringify({
            fileName: '低风险自动成果验证.md',
            content: '# 低风险自动成果验证\n\n这是由测试机构事件触发的本机成果。',
          }),
        },
      ],
    };
  }

  const hasTools = Array.isArray(tools) && tools.some((t) => t.function && t.function.name === 'delegate');

  if (hasTools && /(写|备忘|文档|说明|待办|三件)/.test(text)) {
    const fakeDoc = /cap_fake_document/.test(sys);
    return {
      text: '',
      toolCalls: [
        {
          id: 'call_delegate_1',
          name: 'delegate',
          arguments: JSON.stringify({
            instruction: text,
            ...(fakeDoc ? { capabilityId: 'cap_fake_document' } : {}),
          }),
        },
      ],
    };
  }

  return { text: '我在。你可以直接说想了解的事，或想让我做成的事。' };
}

module.exports = { chat };
