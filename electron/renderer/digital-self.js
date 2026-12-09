'use strict';
/**
 * 数字之我页：只投影 Digital Self 唯一权威。
 * 围绕：现在怎样理解我 / 为什么（来源）/ 我可以纠正。
 * 不展示 Event / Store / Candidate ID / confidence / provenance 结构。
 */
(function () {
  const rendererScriptUrl = document.currentScript && document.currentScript.src;
  const defaultAvatar = document.querySelector('#ds-identity-avatar-fallback img');
  if (defaultAvatar) defaultAvatar.src = new URL('assets/brand-mark.svg', rendererScriptUrl || document.baseURI).href;
  const CURRENT_ORDER = ['about_me', 'goals', 'preferences', 'boundaries'];
  const GROUP_TITLE = {
    learning: '新认识（待确认）',
    about_me: '关于我',
    goals: '关心与目标',
    preferences: '偏好与判断',
    boundaries: '边界',
  };
  let ledgerOpen = false;
  let lastGroups = null;
  let lastIdentity = null;
  let identityAvatarFilePath = '';
  let activeImportPreviewId = '';
  let activeImportPreviewItemCount = 0;
  let identityLoginEpoch = 0;
  let identityLoginFlowId = '';

  function api() {
    return window.digitalMe;
  }

  function $(id) {
    return document.getElementById(id);
  }

  function setBusy(busy) {
    const tell = $('btn-ds-tell');
    const submit = $('btn-ds-tell-submit');
    const imp = $('btn-ds-import');
    const exportBtn = $('btn-ds-export');
    const restoreBtn = $('btn-ds-restore');
    const importControls = [
      $('btn-ds-preview-import-text'),
      $('btn-ds-pick-import-file'),
      $('btn-ds-apply-import'),
      $('btn-ds-cancel-import'),
    ];
    if (tell) tell.disabled = busy;
    if (submit) submit.disabled = busy;
    if (imp) imp.disabled = busy;
    if (exportBtn) exportBtn.disabled = busy;
    if (restoreBtn) restoreBtn.disabled = busy;
    for (const control of importControls) {
      if (!control) continue;
      control.disabled = busy || (control.id === 'btn-ds-apply-import' && activeImportPreviewItemCount === 0);
    }
  }

  function setNotice(text) {
    const el = $('ds-notice');
    if (!el) return;
    el.textContent = text || '';
  }

  function setProjectionNotice(text) {
    const el = $('ds-capability-notice');
    if (el) el.textContent = text || '';
  }

  function setPortabilityNotice(text) {
    const el = $('ds-portability-note');
    if (el) el.textContent = text || '';
  }

  function setImportStatus(text) {
    const el = $('ds-import-status');
    if (el) el.textContent = text || '';
  }

  function showImportPanel(show) {
    const panel = $('ds-import-panel');
    if (!panel) return;
    panel.hidden = !show;
    if (show) {
      panel.removeAttribute('hidden');
      panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function clearImportPreview() {
    activeImportPreviewId = '';
    activeImportPreviewItemCount = 0;
    const preview = $('ds-import-preview');
    const list = $('ds-import-preview-list');
    if (preview) preview.hidden = true;
    if (list) list.textContent = '';
    setText('ds-import-preview-meta', '');
    setText('ds-import-preview-count', '0');
    const warning = $('ds-import-preview-warning');
    if (warning) {
      warning.textContent = '';
      warning.hidden = true;
    }
  }

  function importFacetLabel(facet) {
    if (facet === 'goals' || facet === 'context') return '关心与目标';
    if (facet === 'preferences') return '偏好与判断';
    if (facet === 'boundaries') return '边界';
    return '关于我';
  }

  function renderImportPreview(data) {
    const preview = $('ds-import-preview');
    const list = $('ds-import-preview-list');
    const empty = $('ds-import-preview-empty');
    const apply = $('btn-ds-apply-import');
    if (!preview || !list) return;
    const items = data && Array.isArray(data.items) ? data.items : [];
    activeImportPreviewId = data && data.id ? String(data.id) : '';
    activeImportPreviewItemCount = items.length;
    preview.hidden = false;
    preview.removeAttribute('hidden');
    list.textContent = '';
    for (const item of items) {
      const li = document.createElement('li');
      const text = document.createElement('p');
      text.textContent = item.text || '';
      const meta = document.createElement('span');
      meta.textContent = `${importFacetLabel(item.facet)} · ${item.confirmationLabel || '将作为候选'}`;
      if (item.confirmationLabel === '需要你重点确认') meta.className = 'needs-attention';
      li.appendChild(text);
      li.appendChild(meta);
      list.appendChild(li);
    }
    const parts = [data && data.formatLabel, data && data.materialName].filter(Boolean);
    if (data && Number.isFinite(data.conversationCount) && data.conversationCount > 0) {
      parts.push(`${data.conversationCount} 个对话`);
    }
    if (data && Number.isFinite(data.messageCount)) parts.push(`${data.messageCount} 条用户发言`);
    setText('ds-import-preview-meta', parts.join(' · '));
    setText('ds-import-preview-count', String(items.length));
    if (empty) empty.hidden = items.length > 0;
    if (apply) apply.disabled = items.length === 0;
    const warning = $('ds-import-preview-warning');
    if (warning) {
      warning.textContent = (data && data.warning) || '';
      warning.hidden = !warning.textContent;
    }
    preview.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function setText(id, text) {
    const el = $(id);
    if (el) el.textContent = text || '';
  }

  function renderIdentity(info) {
    if (!info) return;
    lastIdentity = info;
    const layers = info.identityLayers || {};
    const contacts = layers.contacts || {};
    const email = contacts.email || {};
    const phone = contacts.phone || {};
    const tujimiId = layers.tujimiId || {};
    const tujimiService = info.tujimiIdentity || {};
    const displayName = info.displayName && info.displayName !== '我的数字之我' ? info.displayName : '';
    setText('ds-identity-name', displayName || '尚未设置昵称');
    let tujimiIdText = '状态未知';
    if (tujimiService.readFailed) {
      tujimiIdText = '暂时无法更新';
    } else if (tujimiId.status === 'not_opened') {
      tujimiIdText = tujimiService.available
        ? '尚未开通'
        : '暂未开放';
    } else if (tujimiId.status === 'active') {
      tujimiIdText = tujimiId.value;
    } else if (tujimiId.status === 'frozen') {
      tujimiIdText = `${tujimiId.value} · 已冻结`;
    } else if (tujimiId.status === 'last_verified') {
      tujimiIdText = `${tujimiId.value} · 待更新`;
    }
    if (tujimiService.environment === 'development_sandbox') tujimiIdText += ' · 测试';
    setText('ds-identity-username', tujimiIdText);
    const handleLabel = $('ds-identity-username');
    if (handleLabel) {
      handleLabel.dataset.state = tujimiId.status || 'unknown';
      handleLabel.dataset.environment = tujimiService.environment || '';
    }
    document.dispatchEvent(new CustomEvent('tujimi-identity-updated'));
    const openTujimiId = $('btn-ds-open-tujimi-id');
    if (openTujimiId) {
      openTujimiId.hidden = !(
        tujimiService.available &&
        !tujimiService.readFailed &&
        tujimiId.status === 'not_opened'
      );
    }
    const refreshTujimiId = $('btn-ds-refresh-tujimi-id');
    if (refreshTujimiId) refreshTujimiId.hidden = !tujimiService.available || tujimiId.status === 'not_opened';
    const detail = tujimiService.readFailed ? '请稍后重试。'
      : tujimiId.status === 'frozen' ? '号码已停用。'
      : tujimiId.status === 'last_verified' ? '当前为上次保存的状态，请联网更新。'
      : '';
    setText('ds-identity-detail', detail);
    if ($('ds-identity-detail')) $('ds-identity-detail').hidden = !detail;
    setText('ds-identity-email', email.state === 'provided_unverified'
      ? `${email.hint || '已填写'} · 未验证`
      : '未填写');
    setText('ds-identity-phone', phone.state === 'provided_unverified'
      ? `${phone.hint || '已填写'} · 未验证`
      : '未填写');
    setText('ds-identity-subject-id', layers.subjectId && layers.subjectId.value
      ? layers.subjectId.value
      : info.subjectId || '暂时无法读取');
    setText('ds-institution-state', layers.realName && layers.realName.status === 'not_verified'
      ? '未认证'
      : '状态未知');
    setText('ds-identity-bio', info.bio || '');
    if ($('ds-identity-bio')) $('ds-identity-bio').hidden = !info.bio;
    const avatar = $('ds-identity-avatar');
    const fallback = $('ds-identity-avatar-fallback');
    if (avatar && info.avatarDataUrl) {
      avatar.src = info.avatarDataUrl;
      avatar.hidden = false;
      if (fallback) fallback.hidden = true;
    } else {
      if (avatar) {
        avatar.removeAttribute('src');
        avatar.hidden = true;
      }
      if (fallback) {
        fallback.hidden = false;
      }
    }
  }

  function showIdentityForm(show) {
    const form = $('ds-identity-form');
    if (!form) return;
    form.hidden = !show;
    if (!show) {
      identityAvatarFilePath = '';
      setText('ds-identity-avatar-choice', '');
      return;
    }
    const info = lastIdentity || {};
    const values = {
      'ds-identity-display-input': info.displayName === '我的数字之我' ? '' : info.displayName || '',
      'ds-identity-bio-input': info.bio || '',
      'ds-identity-email-input': info.email || '',
      'ds-identity-phone-input': info.phone || '',
    };
    for (const [id, value] of Object.entries(values)) {
      const input = $(id);
      if (input) input.value = value;
    }
    form.removeAttribute('hidden');
    const first = $('ds-identity-display-input');
    if (first) first.focus();
  }

  function formatInstitutionValidity(value) {
    if (!value) return '长期有效，直至机构或你撤销';
    const time = new Date(value);
    if (Number.isNaN(time.getTime())) return String(value);
    return `${time.toLocaleDateString('zh-CN')} 到期`;
  }

  function renderInstitution(info) {
    const card = $('ds-institution-card');
    const details = $('ds-institution-details');
    const disconnect = $('btn-ds-disconnect-institution');
    if (!info || !info.enabled || !info.institutionUserId) {
      if (card) card.hidden = true;
      setText('ds-institution-account', '尚未连接机构服务');
      setText('ds-institution-verification', '连接机构账号与真实身份认证是两件事。');
      setText('ds-institution-metering', '连接后可在这里查看权益、服务、授权范围和有效期。');
      setText('ds-institution-privacy', '机构不能读取你的 Digital Self、私人对话、本地文件或长期记忆。');
      if (details) details.hidden = true;
      if (disconnect) disconnect.hidden = true;
      return;
    }
    if (card) card.hidden = false;
    const overview = info.overview;
    setText('ds-institution-account', overview && overview.organization
      ? overview.organization.name
      : info.organizationName || '已连接机构服务');
    if (!info.overviewAvailable || !overview) {
      setText('ds-institution-verification', '机构连接仍保留；本次未能刷新权益详情。');
      setText('ds-institution-metering', '读取失败不表示权益已失效，请稍后重试。');
      setText('ds-institution-privacy', '机构不能读取你的 Digital Self、私人对话、本地文件或长期记忆。');
      if (details) details.hidden = true;
      if (disconnect) disconnect.hidden = false;
      return;
    }
    const entitlement = overview.entitlement || {};
    const services = Array.isArray(overview.services) ? overview.services : [];
    const scopes = overview.authorization && Array.isArray(overview.authorization.scopes)
      ? overview.authorization.scopes
      : [];
    const metering = overview.metering || {};
    setText('ds-institution-verification', overview.account.verificationLabel || '机构账号已验证');
    setText('ds-institution-entitlement', `${entitlement.label || '未配置权益'} · ${entitlement.status === 'active' ? '可用' : '不可用'}`);
    setText('ds-institution-services', services.length ? services.map((item) => item.name).join('、') : '暂无可用服务');
    setText('ds-institution-scope', scopes.includes('ai:talk') ? '可在同一对话使用机构 AI 服务' : '当前未授权服务调用');
    setText('ds-institution-validity', formatInstitutionValidity(entitlement.validTo));
    setText('ds-institution-metering', `机构侧仅能看到：${(metering.visibleToInstitution || []).join('、') || '必要账号与用量信息'}。`);
    setText('ds-institution-privacy', `机构不能读取：${(metering.neverShared || []).join('、') || 'Digital Self、私人对话、本地文件和长期记忆'}。`);
    if (details) details.hidden = false;
    if (disconnect) disconnect.hidden = false;
  }

  function collaborationLabel(item) {
    const role = item && item.role === 'responder' ? 'responder' : 'initiator';
    const status = item ? item.status : '';
    if (status === 'revoked' || status === 'withdrawn') return '已结束';
    if (status === 'failed') return '未完成';
    if (status === 'running') return role === 'responder' ? '你正在完成' : '对方正在处理';
    if (status === 'awaiting_owner') return role === 'responder' ? '等待你确认' : '等待对方确认';
    if (status === 'awaiting_clarification') return '等待补充说明';
    if (status === 'counter_proposed') return role === 'responder' ? '等待你确认调整' : '对方提出调整';
    if (status === 'proposed') return role === 'responder' ? '待你确认协作' : '等待对方确认';
    if (status === 'delivered') return role === 'initiator' ? '需要你确认结果' : '等待对方确认结果';
    if (status === 'authorized' || status === 'agreed') return '协作已建立';
    if (item && (item.ownerDecision === 'accept' || status === 'completed')) return '已完成';
    if (item && item.ownerDecision === 'reject' && item.returnedExcerpt) return '结果已退回';
    if (item && (item.ownerDecision === 'reject' || status === 'rejected')) return '暂未建立协作';
    return role === 'responder' ? '待你确认协作' : '等待开始';
  }

  function collaborationNeedsAttention(item) {
    const status = item ? item.status : '';
    if (status === 'awaiting_owner' || status === 'counter_proposed') return true;
    if (status === 'proposed') return item && item.role === 'responder';
    if (status === 'delivered') return !item || item.role !== 'responder';
    return false;
  }

  function collaborationCanRespond(item) {
    return Boolean(
      item &&
        item.role === 'responder' &&
        (item.status === 'proposed' || item.status === 'awaiting_owner'),
    );
  }

  function collaborationCanDecideResult(item) {
    return Boolean(item && item.role === 'initiator' && item.status === 'delivered');
  }

  function collaborationCanStop(item) {
    if (!item) return false;
    if (collaborationCanRespond(item) || collaborationCanDecideResult(item)) return false;
    return ![
      'completed',
      'rejected',
      'revoked',
      'withdrawn',
    ].includes(item.status);
  }

  function collaborationActionErrorMessage(err) {
    const message = err && err.message ? String(err.message) : String(err || '');
    if (/尚未配置远程端点|relay.*(?:missing|not configured)|中继.*(?:未配置|未连接)/i.test(message)) {
      return '还没有设置中继连接，暂时不能把这次操作发送给对方。本次结果尚未确认，请连接后刷新查看。';
    }
    if (/尚未与对方建立连接|peer.*(?:missing|not connected)/i.test(message)) {
      return '尚未与对方建立连接，暂时不能完成这次操作。本次结果尚未确认，请连接后刷新查看。';
    }
    if (/对方当前不可达|unreachable|ECONNREFUSED|fetch failed|network/i.test(message)) {
      return '已经有协作记录，但当前无法连接对方。本次结果尚未确认，请检查中继服务和网络后刷新查看。';
    }
    if (/协作对象暂不可达|对方主体包不可访问/i.test(message)) {
      return '无法连接协作对象。本次结果尚未确认，请重新连接对方后刷新查看。';
    }
    if (/ENOENT|not found|无法读取|openPackage|manifest/i.test(message)) {
      return '无法读取协作对象。本次结果尚未确认，请重新连接对方后刷新查看。';
    }
    return '这次协作操作的结果尚未确认，请刷新后再试。';
  }

  async function runCollaborationAction(item, action, row) {
    const peer = item.peerDisplayName || item.granteeDisplayName || '协作对象';
    let prompt = '';
    let success = '';
    let input;
    if (action === 'accept') {
      prompt = `接受后，兔机米会按当前目标和已选择的材料建立本次授权。确认接受与${peer}的协作吗？`;
      success = `已接受与${peer}的协作。`;
      input = { action: 'respond', recordId: item.recordId, decision: 'accept' };
    } else if (action === 'reject') {
      prompt = `确认拒绝与${peer}的这次协作吗？`;
      success = `已拒绝与${peer}的这次协作。`;
      input = { action: 'respond', recordId: item.recordId, decision: 'reject' };
    } else if (action === 'accept_result') {
      prompt = `确认采用${peer}交付的这份协作结果吗？`;
      success = `已采用${peer}交付的协作结果。`;
      input = { action: 'decideResult', recordId: item.recordId, decision: 'accept' };
    } else if (action === 'reject_result') {
      prompt = `退回后，这份结果不会被采用。确认退回${peer}交付的协作结果吗？`;
      success = `已退回${peer}交付的协作结果。`;
      input = { action: 'decideResult', recordId: item.recordId, decision: 'reject' };
    } else {
      prompt = `结束后，对方不能再使用本次授权继续处理。确认结束与${peer}的协作吗？`;
      success = `已结束与${peer}的协作。`;
      input = { action: 'revoke', recordId: item.recordId };
    }
    if (!window.confirm(prompt)) return;
    const buttons = row ? Array.from(row.querySelectorAll('button')) : [];
    for (const button of buttons) button.disabled = true;
    setProjectionNotice('正在更新协作…');
    try {
      await api().invoke('collab.interact', input);
      await refreshCapabilityProjection();
      setProjectionNotice(success);
    } catch (err) {
      setProjectionNotice(collaborationActionErrorMessage(err));
    } finally {
      for (const button of buttons) button.disabled = false;
    }
  }

  function appendCollaborationAction(actions, label, item, action, row) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = action === 'accept' || action === 'accept_result' ? 'primary' : 'ghost';
    button.textContent = label;
    button.addEventListener('click', () => runCollaborationAction(item, action, row));
    actions.appendChild(button);
  }

  function renderCollaborations(items) {
    const card = $('ds-collaboration-card');
    const list = $('ds-collaboration-list');
    const empty = $('ds-collaboration-empty');
    const rows = Array.isArray(items) ? items : [];
    renderRelationshipOverview(rows);
    if (card) card.hidden = rows.length === 0;
    const attention = rows.filter(collaborationNeedsAttention).length;
    setText(
      'ds-collaboration-summary',
      rows.length ? `${rows.length} 项协作${attention ? ` · ${attention} 项需要处理` : ''}` : '0 项协作',
    );
    if (empty) empty.hidden = rows.length > 0;
    if (!list) return;
    list.textContent = '';
    for (const item of rows.slice(0, 3)) {
      const li = document.createElement('li');
      li.className = 'ds-collaboration-item';
      const title = document.createElement('p');
      title.className = 'ds-collaboration-title';
      title.textContent = item.peerDisplayName || item.granteeDisplayName || '协作对象';
      const goal = document.createElement('p');
      goal.className = 'ds-collaboration-goal';
      goal.textContent = item.subtaskGoal || '协作事项';
      const meta = document.createElement('p');
      meta.className = 'muted tiny';
      meta.textContent = `${item.role === 'responder' ? '对方发来' : '你发起'} · ${collaborationLabel(item)}`;
      li.appendChild(title);
      li.appendChild(goal);
      li.appendChild(meta);
      if (Array.isArray(item.allowedMaterials)) {
        const scope = document.createElement('p');
        scope.className = 'muted tiny';
        scope.textContent = item.allowedMaterials.length
          ? `${item.role === 'responder' ? '对方计划提供' : '本次允许'} ${item.allowedMaterials.length} 份材料`
          : '本次没有文件材料';
        li.appendChild(scope);
      }
      if (item.returnedExcerpt) {
        const result = document.createElement('p');
        result.className = 'ds-collaboration-result';
        result.textContent = `结果：${String(item.returnedExcerpt).slice(0, 100)}`;
        li.appendChild(result);
      }
      if (
        collaborationCanRespond(item) ||
        collaborationCanDecideResult(item) ||
        collaborationCanStop(item)
      ) {
        const actions = document.createElement('div');
        actions.className = 'ds-collaboration-actions';
        if (collaborationCanRespond(item)) {
          appendCollaborationAction(actions, '接受', item, 'accept', li);
          appendCollaborationAction(actions, '拒绝', item, 'reject', li);
        } else if (collaborationCanDecideResult(item)) {
          appendCollaborationAction(actions, '采用结果', item, 'accept_result', li);
          appendCollaborationAction(actions, '退回结果', item, 'reject_result', li);
        } else if (collaborationCanStop(item)) {
          const stopLabel = item.status === 'proposed' ? '取消请求' : '结束协作';
          appendCollaborationAction(actions, stopLabel, item, 'revoke', li);
        }
        li.appendChild(actions);
      }
      list.appendChild(li);
    }
  }

  function renderRelationshipOverview(rows) {
    const card = $('ds-relation-overview-card');
    const list = $('ds-relation-overview-list');
    const items = Array.isArray(rows) ? rows : [];
    if (card) card.hidden = items.length === 0;
    if (!items.length) {
      if (list) list.textContent = '';
      setText('ds-relation-overview-summary', '');
      return;
    }
    const attention = items.filter(collaborationNeedsAttention).length;
    setText(
      'ds-relation-overview-summary',
      `${items.length} 项真实协作${attention ? ` · ${attention} 项需要处理` : ''}`,
    );
    if (!list) return;
    list.textContent = '';
    for (const item of items.slice(0, 3)) {
      const li = document.createElement('li');
      const peer = document.createElement('strong');
      peer.textContent = item.peerDisplayName || item.granteeDisplayName || '协作对象';
      const state = document.createElement('span');
      state.textContent = collaborationLabel(item);
      li.appendChild(peer);
      li.appendChild(state);
      list.appendChild(li);
    }
  }

  function automationTriggerLabel(item) {
    const trigger = item && item.trigger ? item.trigger.type : '';
    if (trigger === 'scheduled') return '按设定时间';
    if (trigger === 'file_arrival') return '有新文件到达时';
    if (trigger === 'institution_event') return '机构发来事件时';
    return '按已设条件';
  }

  function automationStateLabel(item) {
    if (!item) return '';
    if (item.lifecycle === 'paused') return '已暂停';
    if (item.lifecycle === 'revoked') return '已撤销';
    return item.humanInLoop === 'none' ? '运行中 · 自动执行' : '运行中';
  }

  async function runAutomationAction(item, action, receipt, row) {
    const labels = {
      automationPause: '暂停后，新事件不会触发这项自动化。确认暂停吗？',
      automationResume: '确认恢复这项自动化吗？',
      automationRevoke: '撤销后不能恢复，但已有结果会保留。确认撤销吗？',
      automationConfirm: `确认现在运行“${item.title || '这项自动化'}”吗？`,
    };
    if (!window.confirm(labels[action] || '确认继续吗？')) return;
    const buttons = row ? Array.from(row.querySelectorAll('button')) : [];
    for (const button of buttons) button.disabled = true;
    setProjectionNotice(action === 'automationConfirm' ? '正在完成这项自动化…' : '正在更新自动化…');
    try {
      await api().invoke('digitalSelf', {
        action,
        automationId: item.id,
        ...(receipt ? { receiptId: receipt.id } : {}),
      });
      await refreshCapabilityProjection();
      if (action === 'automationConfirm') {
        setProjectionNotice('已运行，结果已回到对话。');
        const nav = $('nav-chat');
        if (nav) nav.click();
      } else {
        setProjectionNotice('自动化设置已更新。');
      }
    } catch (_err) {
      setProjectionNotice('这次自动化操作没有完成，原设置保持不变。');
    } finally {
      for (const button of buttons) button.disabled = false;
    }
  }

  function appendAutomationAction(actions, label, item, action, receipt, row, primary) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = primary ? 'primary' : 'ghost';
    button.textContent = label;
    button.addEventListener('click', () => runAutomationAction(item, action, receipt, row));
    actions.appendChild(button);
  }

  function renderAutomations(items) {
    const card = $('ds-automation-card');
    const list = $('ds-automation-list');
    const empty = $('ds-automation-empty');
    const rows = Array.isArray(items) ? items : [];
    if (card) card.hidden = rows.length === 0;
    const active = rows.filter((item) => item.lifecycle === 'active').length;
    const pending = rows.reduce(
      (count, item) => count + (
        item.lifecycle === 'active' &&
        Array.isArray(item.receipts) &&
        item.receipts.some((receipt) => !receipt.confirmedAt && !receipt.executionClaimedAt)
          ? 1
          : 0
      ),
      0,
    );
    setText(
      'ds-automation-summary',
      rows.length ? `${active} 项运行中${pending ? ` · ${pending} 项需要确认` : ''}` : '0 项自动化',
    );
    if (empty) empty.hidden = rows.length > 0;
    if (!list) return;
    list.textContent = '';
    for (const item of rows.slice(0, 3)) {
      const li = document.createElement('li');
      li.className = 'ds-collaboration-item';
      const title = document.createElement('p');
      title.className = 'ds-collaboration-title';
      title.textContent = item.title || '自动化';
      const goal = document.createElement('p');
      goal.className = 'ds-collaboration-goal';
      goal.textContent = item.goalTemplate || '按已设目标处理';
      const meta = document.createElement('p');
      meta.className = 'muted tiny';
      meta.textContent = `${automationTriggerLabel(item)} · ${automationStateLabel(item)}`;
      li.appendChild(title);
      li.appendChild(goal);
      li.appendChild(meta);
      const receipts = Array.isArray(item.receipts) ? item.receipts : [];
      const pendingReceipt = receipts.find((receipt) => !receipt.confirmedAt && !receipt.executionClaimedAt);
      const latest = receipts[0];
      if (pendingReceipt || latest) {
        const result = document.createElement('p');
        result.className = 'muted tiny';
        result.textContent = pendingReceipt
          ? item.lifecycle === 'revoked'
            ? '撤销前收到的触发已取消，不会执行。'
            : item.lifecycle === 'paused'
              ? '有一次新触发；恢复后可由你确认。'
              : '有一次新触发，正在等你确认。'
          : latest.failureReason
            ? '最近一次未完成，详情在对话中。'
          : latest.artifactPaths && latest.artifactPaths.length
            ? '最近一次已完成，结果在对话中。'
            : '最近一次已处理，详情在对话中。';
        li.appendChild(result);
      }
      if (item.lifecycle !== 'revoked' || pendingReceipt) {
        const actions = document.createElement('div');
        actions.className = 'ds-collaboration-actions';
        if (pendingReceipt && item.lifecycle === 'active') {
          appendAutomationAction(actions, '确认运行', item, 'automationConfirm', pendingReceipt, li, true);
        }
        if (item.lifecycle === 'active') {
          appendAutomationAction(actions, '暂停', item, 'automationPause', null, li, false);
        } else if (item.lifecycle === 'paused') {
          appendAutomationAction(actions, '恢复', item, 'automationResume', null, li, true);
        }
        if (item.lifecycle !== 'revoked') {
          appendAutomationAction(actions, '撤销', item, 'automationRevoke', null, li, false);
        }
        li.appendChild(actions);
      }
      list.appendChild(li);
    }
  }

  async function refreshCapabilityProjection() {
    const client = api();
    if (!client || typeof client.invoke !== 'function') {
      setProjectionNotice('暂时无法读取身份与授权摘要。');
      return;
    }
    setProjectionNotice('');
    const requests = [
      client.invoke('subject.getOverview', {}),
      typeof client.getInstitutionStatus === 'function'
        ? client.getInstitutionStatus()
        : Promise.reject(new Error('institution status unavailable')),
      client.invoke('collab.interact', { action: 'list' }),
      client.invoke('digitalSelf', { action: 'automationList' }),
    ];
    const [identity, institution, collaboration, automation] = await Promise.allSettled(requests);

    if (identity.status === 'fulfilled' && identity.value) {
      renderIdentity(identity.value);
      setText('ds-identity-state', '本机主体已建立');
    } else {
      setText('ds-identity-name', '暂时无法读取');
      setText('ds-institution-state', '状态未知');
      setText('ds-identity-state', '本次未能确认本机主体状态');
      setProjectionNotice('部分身份信息暂时无法读取，请稍后重试。');
    }

    if (institution.status === 'fulfilled' && institution.value) {
      const info = institution.value;
      renderInstitution(info);
    } else {
      const card = $('ds-institution-card');
      if (card && !card.hidden) {
        setText('ds-institution-account', '机构连接状态暂时无法读取');
        setText('ds-institution-verification', '读取失败不表示连接已断开。');
        setText('ds-institution-privacy', '机构不能读取你的 Digital Self、私人对话、本地文件或长期记忆。');
        setProjectionNotice('机构连接状态暂时无法读取，请稍后重试。');
      }
    }

    if (collaboration.status === 'fulfilled' && collaboration.value) {
      renderCollaborations(collaboration.value.items);
    } else {
      setText('ds-collaboration-summary', '暂时无法读取');
      setText('ds-collaboration-empty', '读取失败不表示没有协作，请稍后重试。');
      const empty = $('ds-collaboration-empty');
      if (empty) empty.hidden = false;
      const list = $('ds-collaboration-list');
      if (list) list.textContent = '';
      const card = $('ds-collaboration-card');
      if (card && !card.hidden) {
        setProjectionNotice('协作信息暂时无法读取，请稍后重试。');
      }
      const overviewCard = $('ds-relation-overview-card');
      if (overviewCard && !overviewCard.hidden) {
        setText('ds-relation-overview-summary', '暂时无法读取；这不表示没有协作。');
      }
    }

    if (automation.status === 'fulfilled' && automation.value) {
      renderAutomations(automation.value.automations);
    } else {
      setText('ds-automation-summary', '暂时无法读取');
      const empty = $('ds-automation-empty');
      if (empty) {
        empty.textContent = '读取失败不表示没有自动化，请稍后重试。';
        empty.hidden = false;
      }
      const list = $('ds-automation-list');
      if (list) list.textContent = '';
      const card = $('ds-automation-card');
      if (card && !card.hidden) {
        setProjectionNotice('自动化信息暂时无法读取，请稍后重试。');
      }
    }
  }

  function showTellForm(show) {
    const form = $('ds-tell-form');
    if (!form) return;
    form.hidden = !show;
    if (show) {
      form.removeAttribute('hidden');
      const input = $('ds-tell-input');
      if (input) input.focus();
    } else {
      form.setAttribute('hidden', '');
    }
  }

  function flattenCurrent(groups) {
    const out = [];
    for (const key of CURRENT_ORDER) {
      for (const item of groups[key] || []) out.push(item);
    }
    return out;
  }

  function renderItem(item) {
    const li = document.createElement('li');
    li.className = 'ds-item';
    li.dataset.id = item.id;
    const text = document.createElement('p');
    text.className = 'ds-text';
    text.textContent = item.text;
    li.appendChild(text);

    const source = document.createElement('p');
    source.className = 'ds-source-line';
    const parts = [item.sourceLabel, item.confirmationLabel].filter(Boolean);
    source.textContent = parts.join(' · ');
    li.appendChild(source);

    const actions = document.createElement('div');
    actions.className = 'ds-item-actions';
    if (item.canConfirm) {
      const confirm = document.createElement('button');
      confirm.type = 'button';
      confirm.className = 'primary';
      confirm.dataset.act = 'confirm';
      confirm.textContent = '确认';
      actions.appendChild(confirm);
      const ignore = document.createElement('button');
      ignore.type = 'button';
      ignore.className = 'ghost';
      ignore.dataset.act = 'ignore';
      ignore.textContent = '忽略';
      actions.appendChild(ignore);
    }
    const correct = document.createElement('button');
    correct.type = 'button';
    correct.className = 'ghost';
    correct.dataset.act = 'correct';
    correct.textContent = '纠正';
    actions.appendChild(correct);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ghost';
    del.dataset.act = 'delete';
    del.textContent = '删除';
    actions.appendChild(del);
    li.appendChild(actions);
    return li;
  }

  function appendSection(parent, title, items, extraClass) {
    if (!items.length) return;
    const section = document.createElement('section');
    section.className = extraClass ? 'ds-group ' + extraClass : 'ds-group';
    const h2 = document.createElement('h2');
    h2.textContent = title;
    section.appendChild(h2);
    const ul = document.createElement('ul');
    ul.className = 'ds-list';
    for (const item of items) ul.appendChild(renderItem(item));
    section.appendChild(ul);
    parent.appendChild(section);
  }

  function appendRecognitionGrid(parent, groups) {
    const section = document.createElement('section');
    section.className = 'ds-recognition';
    const heading = document.createElement('div');
    heading.className = 'ds-recognition-heading';
    const h2 = document.createElement('h2');
    h2.textContent = '整体认知';
    const hint = document.createElement('p');
    hint.className = 'muted tiny';
    hint.textContent = '按你当前的事实归纳，不生成另一份档案。';
    heading.appendChild(h2);
    heading.appendChild(hint);
    section.appendChild(heading);
    const grid = document.createElement('div');
    grid.className = 'ds-recognition-grid';
    for (const key of CURRENT_ORDER) {
      const items = groups[key] || [];
      const card = document.createElement('article');
      card.className = 'ds-recognition-card';
      card.dataset.group = key;
      const title = document.createElement('h3');
      title.textContent = GROUP_TITLE[key] || key;
      const count = document.createElement('span');
      count.className = 'ds-recognition-count';
      count.textContent = String(items.length);
      title.appendChild(count);
      card.appendChild(title);
      if (!items.length) {
        const empty = document.createElement('p');
        empty.className = 'muted tiny ds-recognition-empty';
        empty.textContent = '还没有形成这方面的认知。';
        card.appendChild(empty);
      } else {
        const list = document.createElement('ul');
        list.className = 'ds-recognition-list';
        for (const item of items.slice(0, 2)) {
          const row = document.createElement('li');
          const text = document.createElement('p');
          text.className = 'ds-text ds-recognition-text';
          text.textContent = item.text;
          const source = document.createElement('span');
          source.textContent = [item.sourceLabel, item.confirmationLabel].filter(Boolean).join(' · ');
          row.appendChild(text);
          row.appendChild(source);
          list.appendChild(row);
        }
        card.appendChild(list);
      }
      grid.appendChild(card);
    }
    section.appendChild(grid);
    parent.appendChild(section);
  }

  function appendCollapsedGroup(parent, key, items, query) {
    if (!items.length) return;
    const details = document.createElement('details');
    details.className = 'ds-group ds-ledger-group';
    details.dataset.group = key;
    const q = String(query || '').trim().toLowerCase();
    const visible = q
      ? items.filter((item) => String(item.text || '').toLowerCase().includes(q) || String(item.sourceLabel || '').toLowerCase().includes(q))
      : items;
    if (!visible.length) return;
    if (q) details.open = true;
    const summary = document.createElement('summary');
    summary.textContent = `${GROUP_TITLE[key] || key}（${visible.length}）`;
    details.appendChild(summary);
    const ul = document.createElement('ul');
    ul.className = 'ds-list';
    for (const item of visible) ul.appendChild(renderItem(item));
    details.appendChild(ul);
    parent.appendChild(details);
  }

  function setLedgerOpen(open) {
    ledgerOpen = !!open;
    const overview = $('ds-overview');
    const ledger = $('ds-ledger');
    if (overview) overview.hidden = ledgerOpen;
    if (ledger) ledger.hidden = !ledgerOpen;
    if (!lastGroups) return;
    if (ledgerOpen) {
      renderLedger(lastGroups, $('ds-fact-search') ? $('ds-fact-search').value : '');
    } else {
      const groupsEl = $('ds-groups');
      if (groupsEl) groupsEl.textContent = '';
      renderOverview(lastGroups);
    }
  }

  let defaultHeadline = '兔机米现在怎样理解我';

  function applyBrand(brand) {
    if (brand && brand.strings && brand.strings.selfHeadline) {
      defaultHeadline = brand.strings.selfHeadline;
    }
    const headline = $('ds-headline');
    if (headline && (!headline.textContent || /兔机米现在怎样理解我|助手现在怎样理解我/.test(headline.textContent))) {
      headline.textContent = defaultHeadline;
    }
    const emptyEl = $('ds-empty');
    if (emptyEl && brand && brand.strings && brand.strings.talkTitle) {
      const talkName = brand.strings.talkTitle;
      emptyEl.textContent = `还没有任何了解。在「${talkName}」里说话，或在这里补充一件事。`;
    }
  }

  function renderOverview(groups) {
    const summary = $('ds-overview-summary');
    const body = $('ds-overview-body');
    if (!body) return;
    body.textContent = '';
    const recent = groups.learning || [];
    const current = flattenCurrent(groups);
    const sources = [];
    const seen = new Set();
    for (const item of recent.concat(current)) {
      const label = item.sourceLabel;
      if (!label || seen.has(label)) continue;
      seen.add(label);
      sources.push(label);
    }
    if (summary) {
      const pending = recent.filter((item) => item.canConfirm).length + current.filter((item) => item.canConfirm).length;
      const parts = [`已形成 ${current.length} 条当前认知`, `待确认的新认识 ${recent.length} 条`];
      if (pending) parts.push(`${pending} 条待你确认`);
      if (sources.length) parts.push(`${sources.length} 个来源`);
      summary.textContent = parts.join(' · ');
    }
    appendSection(body, '新发现，等待你确认', recent, 'ds-group-recent');
    appendRecognitionGrid(body, groups);
    const openBtn = $('btn-ds-open-ledger');
    if (openBtn) openBtn.hidden = recent.length + current.length === 0;
  }

  function renderLedger(groups, query) {
    const groupsEl = $('ds-groups');
    if (!groupsEl) return;
    groupsEl.textContent = '';
    appendCollapsedGroup(groupsEl, 'learning', groups.learning || [], query);
    for (const key of CURRENT_ORDER) {
      appendCollapsedGroup(groupsEl, key, groups[key] || [], query);
    }
  }

  function renderView(view) {
    const headline = $('ds-headline');
    if (headline) headline.textContent = (view && view.headline) || defaultHeadline;
    setNotice(view && view.notice ? view.notice : '');
    const groups = (view && view.groups) || {};
    lastGroups = groups;
    const recent = groups.learning || [];
    const current = flattenCurrent(groups);
    const any = recent.length + current.length > 0;
    if (ledgerOpen && any) {
      renderLedger(groups, $('ds-fact-search') ? $('ds-fact-search').value : '');
      if ($('ds-overview')) $('ds-overview').hidden = true;
      if ($('ds-ledger')) $('ds-ledger').hidden = false;
    } else {
      ledgerOpen = false;
      renderOverview(groups);
      const groupsEl = $('ds-groups');
      if (groupsEl) groupsEl.textContent = '';
      if ($('ds-overview')) $('ds-overview').hidden = !any;
      if ($('ds-ledger')) $('ds-ledger').hidden = true;
    }
    const emptyEl = $('ds-empty');
    if (emptyEl) {
      emptyEl.hidden = any || (view && view.empty === false);
      if (!emptyEl.hidden) emptyEl.removeAttribute('hidden');
      else emptyEl.setAttribute('hidden', '');
    }
  }

  async function invoke(action, extra) {
    const client = api();
    if (!client || typeof client.invoke !== 'function') {
      throw new Error('应用命令通道不可用');
    }
    return client.invoke('digitalSelf', Object.assign({ action: action }, extra || {}));
  }

  async function refresh() {
    try {
      const result = await invoke('read');
      renderView(result && result.view);
    } catch (err) {
      setNotice('没能读取数字之我。');
    }
    await refreshCapabilityProjection();
  }

  function bind() {
    const tellBtn = $('btn-ds-tell');
    const cancel = $('btn-ds-tell-cancel');
    const form = $('ds-tell-form');
    const importBtn = $('btn-ds-import');
    const fileInput = $('ds-import-file');
    const importClose = $('btn-ds-import-close');
    const copyImportPrompt = $('btn-ds-copy-import-prompt');
    const previewImportText = $('btn-ds-preview-import-text');
    const pickImportFile = $('btn-ds-pick-import-file');
    const applyImport = $('btn-ds-apply-import');
    const cancelImport = $('btn-ds-cancel-import');
    const page = $('digital-self-page');
    const openLedger = $('btn-ds-open-ledger');
    const closeLedger = $('btn-ds-close-ledger');
    const search = $('ds-fact-search');
    const disconnectInstitution = $('btn-ds-disconnect-institution');
    const editIdentity = $('btn-ds-edit-identity');
    const identityForm = $('ds-identity-form');
    const cancelIdentity = $('btn-ds-cancel-identity');
    const pickAvatar = $('btn-ds-pick-avatar');
    const copySubjectId = $('btn-ds-copy-subject-id');
    const openTujimiId = $('btn-ds-open-tujimi-id');
    const refreshTujimiId = $('btn-ds-refresh-tujimi-id');
    const tujimiIdForm = $('ds-tujimi-id-form');
    const cancelTujimiId = $('btn-ds-cancel-tujimi-id');
    const exportBtn = $('btn-ds-export');
    const restoreBtn = $('btn-ds-restore');
    const restoreFile = $('ds-restore-file');
    if (tellBtn) {
      tellBtn.addEventListener('click', () => showTellForm(true));
    }
    if (editIdentity) editIdentity.addEventListener('click', () => showIdentityForm(true));
    if (openTujimiId && tujimiIdForm) {
      openTujimiId.addEventListener('click', () => {
        tujimiIdForm.hidden = false;
        const input = $('ds-tujimi-id-input');
        if (input) input.focus();
      });
    }
    if (cancelTujimiId && tujimiIdForm) {
      cancelTujimiId.addEventListener('click', async () => {
        const flowId = identityLoginFlowId;
        if (flowId) {
          cancelTujimiId.disabled = true;
          try {
            await invoke('tujimiIdCancelLogin', { tujimiIdFlowId: flowId });
          } catch (err) {
            setText('ds-tujimi-id-notice', '当前核验已结束，请查看号码状态。');
          } finally {
            cancelTujimiId.disabled = false;
          }
        }
        identityLoginEpoch += 1;
        identityLoginFlowId = '';
        tujimiIdForm.hidden = true;
        const claim = $('btn-ds-claim-tujimi-id');
        if (claim) { claim.disabled = false; claim.hidden = false; }
        const input = $('ds-tujimi-id-input');
        if (input) {
          input.disabled = false;
          const field = input.closest('.field');
          if (field) field.hidden = false;
        }
        if (openTujimiId) openTujimiId.disabled = false;
        if (refreshTujimiId) refreshTujimiId.disabled = false;
        setText('ds-tujimi-id-notice', flowId ? '已取消本次等待；再次登录可核验号码状态。' : '');
      });
    }
    if (cancelIdentity) cancelIdentity.addEventListener('click', () => showIdentityForm(false));
    if (copySubjectId) {
      copySubjectId.addEventListener('click', async () => {
        const subjectId = String(($('ds-identity-subject-id') && $('ds-identity-subject-id').textContent) || '').trim();
        if (!subjectId || subjectId === '暂时无法读取' || subjectId === '正在读取…') return;
        try {
          await navigator.clipboard.writeText(subjectId);
          setProjectionNotice('已复制本机主体编号。');
        } catch {
          setProjectionNotice('无法自动复制，请展开后手动复制本机主体编号。');
        }
      });
    }
    if (tujimiIdForm) {
      const runIdentityLogin = async (handle) => {
        const epoch = ++identityLoginEpoch;
        const input = $('ds-tujimi-id-input');
        const claim = $('btn-ds-claim-tujimi-id');
        const field = input && input.closest('.field');
        const refreshing = handle === undefined;
        tujimiIdForm.hidden = false;
        if (field) field.hidden = refreshing;
        if (input) input.disabled = true;
        if (claim) claim.hidden = refreshing;
        if (claim) claim.disabled = true;
        if (openTujimiId) openTujimiId.disabled = true;
        if (refreshTujimiId) refreshTujimiId.disabled = true;
        if (cancelTujimiId) cancelTujimiId.disabled = true;
        setText('ds-tujimi-id-notice', '正在准备安全登录…');
        try {
          const started = await invoke('tujimiIdStartLogin', refreshing ? {} : { tujimiIdHandle: handle });
          const flow = started && started.tujimiIdClaim;
          if (!flow || !flow.authorizationUrl || !flow.flowId) {
            throw new Error('没有取得安全登录入口');
          }
          identityLoginFlowId = flow.flowId;
          if (cancelTujimiId) cancelTujimiId.disabled = false;
          window.open(flow.authorizationUrl, '_blank', 'noopener,noreferrer');
          setText('ds-tujimi-id-notice', '请在系统浏览器使用合成账号完成登录；兔机米不会读取或保存密码。');
          const finished = await invoke('tujimiIdFinishLogin', { tujimiIdFlowId: flow.flowId });
          if (epoch !== identityLoginEpoch) return;
          renderIdentity(finished && finished.identity);
          tujimiIdForm.hidden = true;
          setText('ds-tujimi-id-notice', '已更新。');
        } catch (err) {
          if (epoch !== identityLoginEpoch) return;
          const raw = err && err.message ? String(err.message) : '兔机米号没有开通成功。';
          const friendly = raw.includes('IDENTITY_NOT_FOUND')
            ? '当前登录账号尚未开通兔机米号，请选择开通。'
            : raw.includes('SUBJECT_BINDING_MISMATCH')
              ? '当前账号的号码已绑定另一份数字之我；需要完成身份恢复与安全重绑定，不能直接覆盖。'
              : raw.includes('HANDLE_TAKEN')
            ? '这个兔机米号已被使用，请换一个。'
            : raw.includes('HANDLE_RESERVED')
              ? '这个兔机米号属于保留名称，请换一个。'
              : raw.includes('AUTHENTICATION_REQUIRED')
                ? '登录状态无效，请重新开始。'
                : raw.includes('CONTRACT_INVALID')
                  ? '未能核验登记服务的回执，暂时无法确认开通结果。'
                  : raw.includes('SERVICE_UNAVAILABLE')
                    ? '暂时无法连接账号服务，请稍后再试。'
                    : raw.replace(/^Error invoking remote method '[^']+':\s*(?:\w+Error:\s*)?/, '');
          setText('ds-tujimi-id-notice', friendly);
        } finally {
          if (epoch === identityLoginEpoch) {
            identityLoginFlowId = '';
            if (claim) { claim.disabled = false; claim.hidden = false; }
            if (field) field.hidden = false;
            if (input) input.disabled = false;
            if (openTujimiId) openTujimiId.disabled = false;
            if (refreshTujimiId) refreshTujimiId.disabled = false;
            if (cancelTujimiId) cancelTujimiId.disabled = false;
          }
        }
      };
      tujimiIdForm.addEventListener('submit', (evt) => {
        evt.preventDefault();
        const handle = String(($('ds-tujimi-id-input') || {}).value || '').trim().toLowerCase();
        if (handle) void runIdentityLogin(handle);
      });
      if (refreshTujimiId) refreshTujimiId.addEventListener('click', () => { void runIdentityLogin(); });
    }
    if (exportBtn) {
      exportBtn.addEventListener('click', async () => {
        const client = api();
        if (!client || !client.dialogs || typeof client.dialogs.pickDigitalSelfExportPath !== 'function') {
          setPortabilityNotice('暂时无法选择数据包的保存位置。');
          return;
        }
        const targetPath = await client.dialogs.pickDigitalSelfExportPath();
        if (!targetPath) return;
        setBusy(true);
        setPortabilityNotice('正在整理并校验你的数字之我…');
        try {
          const result = await invoke('export', { targetPath: targetPath });
          const name = String((result && result.exportPath) || '').split(/[\\/]/).pop() || '数字之我数据包';
          const checksum = result && result.portability && result.portability.checksum
            ? String(result.portability.checksum).slice(0, 12)
            : '';
          setPortabilityNotice(`已下载 ${name}${checksum ? ` · 校验值 ${checksum}…` : ''}`);
        } catch (err) {
          setPortabilityNotice(err && err.message ? String(err.message) : '数字之我没有下载成功。');
        } finally {
          setBusy(false);
        }
      });
    }
    if (restoreBtn && restoreFile) {
      restoreBtn.addEventListener('click', () => restoreFile.click());
      restoreFile.addEventListener('change', async () => {
        const file = restoreFile.files && restoreFile.files[0];
        restoreFile.value = '';
        if (!file) return;
        const client = api();
        const filePath = (client.pathForFile && client.pathForFile(file)) || file.path || '';
        if (!filePath) {
          setPortabilityNotice('没能取得数据包的位置。');
          return;
        }
        setBusy(true);
        setPortabilityNotice('正在校验数据包，尚未写入任何内容…');
        try {
          const inspected = await invoke('inspectRestore', { filePath: filePath });
          const preview = inspected && inspected.portability;
          const summary = preview
            ? `${preview.displayName} · ${preview.factCount} 条事实 · ${preview.evidenceCount} 份证据`
            : '已通过校验';
          const confirmed = window.confirm(`数据包已通过完整性校验：${summary}\n\n下一步会在你选择的位置新建另一套数字之我，不会覆盖当前内容。继续吗？`);
          if (!confirmed) {
            setPortabilityNotice('已完成预检，没有执行恢复。');
            return;
          }
          if (!client.dialogs || typeof client.dialogs.pickSaveDirectory !== 'function') {
            throw new Error('恢复目录选择器不可用。');
          }
          const targetDir = await client.dialogs.pickSaveDirectory();
          if (!targetDir) {
            setPortabilityNotice('已完成预检，没有执行恢复。');
            return;
          }
          setPortabilityNotice('正在新建隔离的数字之我…');
          const restored = await invoke('restore', { filePath: filePath, targetDir: targetDir });
          const restoredName = String((restored && restored.restorePath) || '').split(/[\\/]/).pop() || '新目录';
          setPortabilityNotice(`恢复完成：${restoredName}。当前数字之我没有被覆盖。`);
        } catch (err) {
          setPortabilityNotice(err && err.message ? String(err.message) : '数据包校验或恢复失败，未覆盖当前内容。');
        } finally {
          setBusy(false);
        }
      });
    }
    if (pickAvatar) {
      pickAvatar.addEventListener('click', async () => {
        const client = api();
        if (!client || !client.dialogs || typeof client.dialogs.pickOpenFiles !== 'function') return;
        const picked = await client.dialogs.pickOpenFiles();
        const first = Array.isArray(picked) ? picked[0] : '';
        if (!first) return;
        identityAvatarFilePath = String(first);
        setText('ds-identity-avatar-choice', identityAvatarFilePath.split(/[\\/]/).pop() || '已选择头像');
      });
    }
    if (identityForm) {
      identityForm.addEventListener('submit', async (evt) => {
        evt.preventDefault();
        const value = (id) => String(($(id) && $(id).value) || '').trim();
        const save = $('btn-ds-save-identity');
        if (save) save.disabled = true;
        setProjectionNotice('正在保存个人身份…');
        try {
          const result = await invoke('identityUpdate', {
            displayName: value('ds-identity-display-input'),
            bio: value('ds-identity-bio-input'),
            email: value('ds-identity-email-input'),
            phone: value('ds-identity-phone-input'),
            ...(identityAvatarFilePath ? { avatarFilePath: identityAvatarFilePath } : {}),
          });
          renderIdentity(result && result.identity);
          showIdentityForm(false);
          setProjectionNotice('个人资料已保存；联系方式仍是未验证状态。');
        } catch (err) {
          setProjectionNotice(err && err.message ? String(err.message) : '个人身份没有保存成功。');
        } finally {
          if (save) save.disabled = false;
        }
      });
    }
    if (cancel) {
      cancel.addEventListener('click', () => {
        showTellForm(false);
        const input = $('ds-tell-input');
        if (input) input.value = '';
      });
    }
    if (form) {
      form.addEventListener('submit', async (evt) => {
        evt.preventDefault();
        const input = $('ds-tell-input');
        const text = input ? String(input.value || '').trim() : '';
        if (!text) return;
        setBusy(true);
        try {
          const result = await invoke('tell', { text: text });
          if (input) input.value = '';
          showTellForm(false);
          renderView(result && result.view);
        } catch (err) {
          setNotice('没能记下这件事。');
        } finally {
          setBusy(false);
        }
      });
    }
    if (importBtn) importBtn.addEventListener('click', () => showImportPanel(true));
    if (importClose) {
      importClose.addEventListener('click', async () => {
        if (activeImportPreviewId) {
          await invoke('cancelImportPreview', { previewId: activeImportPreviewId }).catch(() => undefined);
        }
        clearImportPreview();
        showImportPanel(false);
      });
    }
    if (copyImportPrompt) {
      copyImportPrompt.addEventListener('click', async () => {
        const prompt = $('ds-import-prompt');
        const value = prompt ? String(prompt.value || '') : '';
        try {
          await navigator.clipboard.writeText(value);
          setImportStatus('提示词已复制，可以粘贴到原来的 AI。');
        } catch {
          if (prompt) {
            prompt.focus();
            prompt.select();
          }
          setImportStatus('已选中提示词，请按 Ctrl+C 复制。');
        }
      });
    }
    if (previewImportText) {
      previewImportText.addEventListener('click', async () => {
        const input = $('ds-import-summary-input');
        const text = input ? String(input.value || '').trim() : '';
        if (!text) {
          setImportStatus('请先粘贴其它 AI 对你的总结。');
          return;
        }
        setBusy(true);
        setImportStatus('正在理解材料并生成候选；尚未写入数字之我…');
        try {
          const result = await invoke('previewImportText', {
            text: text,
            materialName: '其它 AI 对我的总结.txt',
          });
          renderView(result && result.view);
          if (result && result.importPreview) renderImportPreview(result.importPreview);
          else clearImportPreview();
          setImportStatus(result && result.view && result.view.notice ? result.view.notice : '候选预览已生成。');
        } catch (err) {
          setImportStatus(err && err.message ? String(err.message) : '没能生成候选预览。');
        } finally {
          setBusy(false);
        }
      });
    }
    if (pickImportFile && fileInput) pickImportFile.addEventListener('click', () => fileInput.click());
    if (fileInput) {
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        fileInput.value = '';
        if (!file) {
          return;
        }
        const filePath =
          (api().pathForFile && api().pathForFile(file)) || file.path || '';
        if (!filePath) {
          setImportStatus('没能取得这份资料的位置。');
          return;
        }
        setText('ds-import-file-name', file.name || filePath.split(/[\\/]/).pop());
        setBusy(true);
        setImportStatus('正在本机读取文件并生成候选；尚未写入数字之我…');
        try {
          const result = await invoke('previewImportFile', { filePath: filePath });
          renderView(result && result.view);
          if (result && result.importPreview) renderImportPreview(result.importPreview);
          else clearImportPreview();
          setImportStatus(result && result.view && result.view.notice ? result.view.notice : '候选预览已生成。');
        } catch (err) {
          setImportStatus(err && err.message ? String(err.message) : '没能从资料里生成候选。');
        } finally {
          setBusy(false);
        }
      });
    }
    if (applyImport) {
      applyImport.addEventListener('click', async () => {
        if (!activeImportPreviewId) return;
        setBusy(true);
        setImportStatus('正在把预览内容加入候选并保存来源…');
        try {
          const result = await invoke('applyImportPreview', { previewId: activeImportPreviewId });
          renderView(result && result.view);
          clearImportPreview();
          const input = $('ds-import-summary-input');
          if (input) input.value = '';
          setText('ds-import-file-name', '');
          setImportStatus(result && result.view && result.view.notice ? result.view.notice : '已加入候选。');
        } catch (err) {
          setImportStatus(err && err.message ? String(err.message) : '本次导入没有完成。');
        } finally {
          setBusy(false);
        }
      });
    }
    if (cancelImport) {
      cancelImport.addEventListener('click', async () => {
        const previewId = activeImportPreviewId;
        clearImportPreview();
        if (previewId) await invoke('cancelImportPreview', { previewId: previewId }).catch(() => undefined);
        setImportStatus('已取消本次导入，没有写入任何内容。');
      });
    }
    if (openLedger) {
      openLedger.addEventListener('click', () => setLedgerOpen(true));
    }
    if (closeLedger) {
      closeLedger.addEventListener('click', () => setLedgerOpen(false));
    }
    if (search) {
      search.addEventListener('input', () => {
        if (lastGroups) renderLedger(lastGroups, search.value);
      });
    }
    if (disconnectInstitution) {
      disconnectInstitution.addEventListener('click', async () => {
        if (!window.confirm('撤销后将不能继续使用当前机构权益。确认撤销机构连接吗？')) return;
        disconnectInstitution.disabled = true;
        try {
          await api().disconnectInstitution();
          await refreshCapabilityProjection();
          setProjectionNotice('机构连接已撤销。');
        } catch {
          setProjectionNotice('没能撤销机构连接，请稍后重试。');
        } finally {
          disconnectInstitution.disabled = false;
        }
      });
    }
    if (page) {
      page.addEventListener('click', async (evt) => {
        const btn = evt.target && evt.target.closest ? evt.target.closest('button[data-act]') : null;
        if (!btn) return;
        const item = btn.closest('.ds-item');
        const id = item && item.dataset.id;
        if (!id) return;
        const act = btn.dataset.act;
        if (act === 'correct') {
          let formEl = item.querySelector('.ds-correct-form');
          if (formEl) {
            formEl.remove();
            return;
          }
          formEl = document.createElement('form');
          formEl.className = 'ds-correct-form';
          const label = document.createElement('label');
          label.className = 'field';
          const span = document.createElement('span');
          span.textContent = '更正为';
          const textarea = document.createElement('textarea');
          textarea.rows = 2;
          textarea.className = 'ds-correct-input';
          label.appendChild(span);
          label.appendChild(textarea);
          const row = document.createElement('div');
          row.className = 'row';
          const save = document.createElement('button');
          save.type = 'submit';
          save.className = 'primary';
          save.textContent = '保存纠正';
          row.appendChild(save);
          formEl.appendChild(label);
          formEl.appendChild(row);
          formEl.addEventListener('submit', async (sub) => {
            sub.preventDefault();
            const text = String(textarea.value || '').trim();
            if (!text) return;
            setBusy(true);
            try {
              const result = await invoke('correct', { understandingId: id, text: text });
              renderView(result && result.view);
            } catch (err) {
              setNotice('没能保存纠正。');
            } finally {
              setBusy(false);
            }
          });
          item.appendChild(formEl);
          textarea.focus();
          return;
        }
        if (act === 'delete' || act === 'confirm' || act === 'ignore') {
          setBusy(true);
          try {
            const result = await invoke(act, { understandingId: id });
            renderView(result && result.view);
          } catch (err) {
            setNotice('没能完成这项操作。');
          } finally {
            setBusy(false);
          }
        }
      });
    }
  }

  window.DigitalSelfPage = {
    refresh: refresh,
    show: refresh,
    applyBrand: applyBrand,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();
