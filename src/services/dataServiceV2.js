// =============================================================================
// ESTADO DA APLICAÇÃO & PERSISTÊNCIA (SUPABASE - TABELAS NORMALIZADAS V2)
// =============================================================================

import { supabase } from './supabaseClient.js';
import { formatTaskDeadline, deadlineInputToIso, toTaskDeadlineInput, DEADLINE_TIMEZONE } from '../utils/dateUtils.js';

const AVATAR_GRADIENTS = [
  'from-emerald-500 to-teal-600',
  'from-blue-600 to-indigo-600',
  'from-purple-600 to-violet-700',
  'from-amber-500 to-orange-600',
  'from-rose-500 to-red-600',
  'from-cyan-500 to-sky-600',
];

const STATUS_BLOCKED = 'Bloqueada / Aguardando';

const TASK_SELECT = `
  *,
  checklist:checklist_items(*),
  comments(*),
  attachments(*),
  audit:audit_log(*)
`;

// Extrai o número de um código "TASK-123". Devolve null se o formato não bater.
function taskNumber(code) {
  const m = /^TASK-(\d+)$/.exec(String(code || ''));
  return m ? parseInt(m[1], 10) : null;
}

// A coluna tasks.deadline_at ainda não existe? (migração dos lembretes não aplicada)
function isMissingDeadlineColumn(error) {
  const text = `${error?.code || ''} ${error?.message || ''}`;
  return /deadline_at|notification_revision/i.test(text) && /PGRST204|42703|column/i.test(text);
}

function newId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

class DataServiceV2 {
  constructor() {
    this.currentUser = null;
    this.users = [];
  }

  // Carrega os usuários e define quem está logado (o perfil é ligado pelo e-mail do login).
  async init(authUser) {
    const { data: users, error } = await supabase.from('users').select('*').order('name');
    if (error) throw new Error('Não foi possível carregar os usuários. Verifique a conexão e as permissões do Supabase.');

    this.users = users || [];
    this.currentUser = await this.resolveProfile(authUser);
    return { currentUser: this.currentUser, users: this.users };
  }

  // Acha o perfil da conta logada. Prefere o vínculo forte (users.auth_user_id); se ele ainda
  // não existir, usa o e-mail e pede ao banco para gravar o vínculo. Se não houver perfil, cria um.
  // Funciona mesmo se a migração dos lembretes ainda não foi aplicada (sem a coluna, só o e-mail vale).
  async resolveProfile(authUser) {
    const email = (authUser?.email || '').trim().toLowerCase();
    if (!email) throw new Error('A conta não tem e-mail.');

    const linked = this.users.find((u) => u.auth_user_id && u.auth_user_id === authUser.id);
    if (linked) return linked;

    const existing = this.users.find((u) => (u.email || '').trim().toLowerCase() === email);
    if (existing) {
      if (!existing.auth_user_id) {
        // Best effort: erro aqui (ex.: função ainda não criada) não pode impedir o login.
        const { error: linkError } = await supabase.rpc('link_current_profile');
        if (!linkError) existing.auth_user_id = authUser.id;
      }
      return existing;
    }

    const rawName = authUser.user_metadata?.name || email.split('@')[0].replace(/[._-]+/g, ' ');
    const name = rawName
      .trim()
      .split(/\s+/)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
    const initials = name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w.charAt(0).toUpperCase())
      .join('');
    const hash = [...email].reduce((acc, ch) => acc + ch.charCodeAt(0), 0);

    const profile = {
      id: `usr-${authUser.id.slice(0, 8)}`,
      name,
      email,
      role: 'Membro da equipe',
      initials: initials || 'TH',
      avatar_bg: AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length],
    };

    const { error } = await supabase.from('users').insert([profile]);
    if (error) {
      console.error('Erro ao criar perfil:', error);
      throw new Error('Não foi possível criar o seu perfil de usuário.');
    }

    this.users = [...this.users, profile].sort((x, y) => x.name.localeCompare(y.name));
    return profile;
  }

  // ---------------------------------------------------------------------------
  // Consultas
  // ---------------------------------------------------------------------------
  getCurrentUser() {
    return this.currentUser;
  }

  getUserById(userId) {
    return this.users.find(u => u.id === userId) || {
      id: userId,
      name: 'Não atribuído',
      role: '',
      initials: '--',
      avatar_bg: 'from-slate-400 to-slate-500',
    };
  }

  // Converte uma linha do banco (snake_case, com relações embutidas) para o formato usado pela interface.
  mapTask(t) {
    return {
      ...t,
      assignedToId: t.assigned_to_id,
      createdById: t.created_by_id,
      ticketNumber: t.ticket_number,
      deadlineAt: t.deadline_at || null,
      blockedReason: t.blocked_reason,
      createdAt: t.created_at,
      updatedAt: t.updated_at,
      completedAt: t.completed_at,
      checklist: t.checklist || [],
      comments: t.comments || [],
      attachments: (t.attachments || []).map(a => ({
        ...a,
        fileName: a.file_name,
        uploadedBy: a.uploaded_by,
        createdAt: a.created_at
      })),
      auditLog: (t.audit || []).map(a => ({
        ...a,
        actorName: a.actor_name,
        timestamp: a.created_at
      }))
    };
  }

  // Lança erro quando a leitura falha. Antes devolvia lista vazia, o que parecia perda de dados na tela.
  async getTasks() {
    const { data, error } = await supabase
      .from('tasks')
      .select(TASK_SELECT)
      .is('deleted_at', null)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Erro ao carregar tarefas:', error);
      throw new Error('Não foi possível carregar as tarefas. Verifique a conexão e tente de novo.');
    }

    return (data || []).map(t => this.mapTask(t));
  }

  // Busca só a tarefa pedida (antes baixava todas as tarefas e filtrava no navegador).
  async getTaskById(taskId) {
    const { data, error } = await supabase
      .from('tasks')
      .select(TASK_SELECT)
      .eq('id', taskId)
      .is('deleted_at', null)
      .maybeSingle();

    if (error) {
      console.error('Erro ao carregar tarefa:', error);
      throw new Error('Não foi possível carregar a tarefa.');
    }

    return data ? this.mapTask(data) : null;
  }

  // Registra um evento na trilha de auditoria.
  // touch=false evita atualizar tasks.updated_at (ex.: tarefa recém-excluída, que a RLS já não deixa alterar).
  async log(taskId, action, description, metadata = null, { touch = true } = {}) {
    const currentUser = this.getCurrentUser();
    const now = new Date().toISOString();

    const { error } = await supabase
      .from('audit_log')
      .insert({
        id: newId('aud'),
        task_id: taskId,
        action,
        description,
        actor_id: currentUser?.id,
        actor_name: currentUser?.name || 'Sistema',
        metadata,
        created_at: now
      });

    if (error) console.error('Erro ao registrar log:', error);

    if (touch) {
      await supabase
        .from('tasks')
        .update({ updated_at: now })
        .eq('id', taskId);
    }
  }

  // ---------------------------------------------------------------------------
  // Criação / edição / exclusão
  // ---------------------------------------------------------------------------
  async createTask(data) {
    const currentUser = this.getCurrentUser();
    const nowIso = new Date().toISOString();

    const assignedToId = data.assignedToId || currentUser.id;

    // Prazo obrigatório: data e hora na hora de Brasília ("AAAA-MM-DDTHH:mm").
    const deadlineValue = String(data.deadline || '').trim();
    const deadlineIso = deadlineInputToIso(deadlineValue);
    if (!deadlineIso) throw new Error('Informe o prazo (data e hora).');

    const taskData = {
      id: newId('task'),
      title: (data.title || '').trim() || 'Nova tarefa',
      description: data.description || '',
      status: 'Não Iniciada',
      blocked_reason: '',
      priority: data.priority || 'Média',
      system: data.system || '',
      client: data.client || '',
      ticket_number: data.ticketNumber || '',
      category: data.category || '',
      deadline: deadlineValue,
      assigned_to_id: assignedToId,
      created_by_id: currentUser.id,
      created_at: nowIso,
      updated_at: nowIso
    };

    // O próximo código é o maior número existente + 1 (comparação numérica: TASK-1000 vem depois de TASK-999).
    // A coluna `code` é UNIQUE. Se outra pessoa criar uma tarefa ao mesmo tempo, ou se o maior código
    // pertencer a uma tarefa excluída (que a RLS esconde da consulta), o insert falha com 23505
    // e tentamos de novo com o número seguinte.
    const MAX_ATTEMPTS = 8;
    let task = null;
    let nextNum = null;
    let includeDeadlineAt = true;

    for (let attempt = 0; attempt < MAX_ATTEMPTS && !task; attempt++) {
      if (nextNum === null) {
        const { data: rows, error: codesError } = await supabase.from('tasks').select('code');
        if (codesError) {
          console.error('Erro ao gerar código da tarefa:', codesError);
          throw new Error('Não foi possível gerar o código da tarefa.');
        }
        const numbers = (rows || []).map((r) => taskNumber(r.code)).filter((n) => n !== null);
        nextNum = Math.max(100, ...numbers) + 1;
      }

      const { data: inserted, error } = await supabase
        .from('tasks')
        .insert([{ ...taskData, ...(includeDeadlineAt ? { deadline_at: deadlineIso } : {}), code: `TASK-${nextNum}` }])
        .select()
        .single();

      if (!error) {
        task = inserted;
      } else if (error.code === '23505' && /code/i.test(`${error.message} ${error.details || ''}`)) {
        nextNum += 1; // código já usado: tenta o seguinte
      } else if (includeDeadlineAt && isMissingDeadlineColumn(error)) {
        includeDeadlineAt = false; // migração dos lembretes ainda não aplicada: grava só o texto do prazo
      } else if (error.code === '23514' && /prazo/i.test(error.message || '')) {
        throw new Error('Informe o prazo (data e hora).');
      } else {
        console.error('Erro ao criar tarefa:', error);
        throw error;
      }
    }

    if (!task) throw new Error('Não foi possível gerar um código único para a tarefa. Tente de novo.');

    // Criar checklist se houver
    if (data.checklist && data.checklist.length > 0) {
      const checklistData = data.checklist.map((item, i) => ({
        id: item.id || newId('chk'),
        task_id: task.id,
        text: item.text,
        done: item.done || false,
        position: i
      }));

      const { error: checklistError } = await supabase.from('checklist_items').insert(checklistData);
      if (checklistError) {
        console.error('Erro ao criar checklist:', checklistError);
        throw new Error(`${task.code} foi criada, mas o checklist não pôde ser salvo.`);
      }
    }

    // Registrar no histórico
    await this.log(
      task.id,
      'CRIAÇÃO',
      `Criada por ${currentUser.name} e atribuída a ${this.getUserById(assignedToId).name}.`
    );

    return {
      ...task,
      assignedToId: task.assigned_to_id,
      createdById: task.created_by_id,
      createdAt: task.created_at,
      updatedAt: task.updated_at
    };
  }

  async updateTaskField(taskId, field, value) {
    const task = await this.getTaskById(taskId);
    if (!task) return null;

    const fieldMap = {
      title: 'title',
      priority: 'priority',
      deadline: 'deadline',
      description: 'description',
      system: 'system',
      client: 'client',
      ticketNumber: 'ticket_number',
      category: 'category',
      assignedToId: 'assigned_to_id'
    };

    const dbField = fieldMap[field] || field;
    let clean = field === 'title' ? value.trim() || task.title : value;

    // Prazo: precisa ter data e hora válidas (hora de Brasília). Nunca pode ficar vazio.
    let deadlineIso = null;
    if (field === 'deadline') {
      clean = String(value || '').trim();
      deadlineIso = deadlineInputToIso(clean);
      if (!deadlineIso) throw new Error('O prazo precisa ter data e hora.');
      if (toTaskDeadlineInput(task) === clean) return task;
    } else if (task[field] === clean) {
      return task;
    }

    // Atualizar no banco
    const patch = { [dbField]: clean, updated_at: new Date().toISOString() };
    if (deadlineIso) patch.deadline_at = deadlineIso;
    let { error } = await supabase.from('tasks').update(patch).eq('id', taskId);

    // Migração dos lembretes ainda não aplicada: grava só o texto do prazo.
    if (error && deadlineIso && isMissingDeadlineColumn(error)) {
      delete patch.deadline_at;
      ({ error } = await supabase.from('tasks').update(patch).eq('id', taskId));
    }

    if (error) {
      console.error('Erro ao atualizar campo:', error);
      if (error.code === '23514' && /prazo/i.test(error.message || '')) throw new Error('O prazo precisa ter data e hora.');
      throw new Error('Não foi possível salvar a alteração.');
    }

    // Registrar no histórico
    if (field === 'assignedToId') {
      const from = this.getUserById(task.assignedToId).name;
      const to = this.getUserById(value).name;
      await this.log(taskId, 'REATRIBUIÇÃO', `Reatribuída de ${from} para ${to}.`);
    } else if (field !== 'description') {
      const labels = {
        title: 'Título',
        priority: 'Prioridade',
        deadline: 'Prazo',
        system: 'Sistema',
        client: 'Cliente',
        ticketNumber: 'Número do chamado',
        category: 'Categoria'
      };
      if (field === 'deadline') {
        const before = formatTaskDeadline(task) || '-';
        const after = formatTaskDeadline({ deadlineAt: deadlineIso, deadline: clean }) || '-';
        await this.log(taskId, 'EDIÇÃO', `Prazo alterado de "${before}" para "${after}" (horário de Brasília).`, {
          field: 'deadline',
          timezone: DEADLINE_TIMEZONE,
          before: { deadline: task.deadline || '', deadlineAt: task.deadlineAt || null },
          after: { deadline: clean, deadlineAt: deadlineIso },
        });
      } else {
        const show = (v) => v || '-';
        await this.log(
          taskId,
          'EDIÇÃO',
          `${labels[field] || field} alterado de "${show(task[field])}" para "${show(clean)}".`
        );
      }
    }

    return await this.getTaskById(taskId);
  }

  async updateTaskStatus(taskId, newStatus, blockedReason = '') {
    const task = await this.getTaskById(taskId);
    if (!task) return null;

    // Mesmo status: nada a gravar (evita "alterado de X para X" no histórico).
    // Bloqueada é exceção, pois reenviar pode atualizar o motivo.
    if (task.status === newStatus && newStatus !== STATUS_BLOCKED) return task;

    const nowIso = new Date().toISOString();
    const updateData = {
      status: newStatus,
      blocked_reason: newStatus === STATUS_BLOCKED ? blockedReason.trim() || 'Aguardando dependência' : '',
      updated_at: nowIso
    };

    // Ao concluir grava a data; ao reabrir (qualquer outro status) limpa, senão a tarefa fica com data de conclusão antiga.
    updateData.completed_at = newStatus === 'Concluída' ? nowIso : null;

    const { error } = await supabase
      .from('tasks')
      .update(updateData)
      .eq('id', taskId);

    if (error) {
      console.error('Erro ao atualizar status:', error);
      throw new Error('Não foi possível alterar o status.');
    }

    // Registrar no histórico
    if (newStatus === STATUS_BLOCKED) {
      await this.log(taskId, 'BLOQUEIO', `Bloqueada. Motivo: ${updateData.blocked_reason}`);
    } else if (newStatus === 'Concluída') {
      await this.log(taskId, 'CONCLUSÃO', `Concluída (antes: ${task.status}).`);
    } else {
      await this.log(taskId, 'STATUS', `Status alterado de '${task.status}' para '${newStatus}'.`);
    }

    return await this.getTaskById(taskId);
  }

  async takeoverTask(taskId) {
    const task = await this.getTaskById(taskId);
    if (!task) return null;

    const me = this.getCurrentUser();
    if (task.assignedToId === me.id) return task;

    const from = this.getUserById(task.assignedToId).name;
    const newStatus = task.status === 'Não Iniciada' ? 'Em Andamento' : task.status;

    const { error } = await supabase
      .from('tasks')
      .update({
        assigned_to_id: me.id,
        status: newStatus,
        updated_at: new Date().toISOString()
      })
      .eq('id', taskId);

    if (error) {
      console.error('Erro ao assumir tarefa:', error);
      throw new Error('Não foi possível assumir a tarefa.');
    }

    await this.log(taskId, 'TAKEOVER', `Assumida por ${me.name} (antes: ${from}).`);

    return await this.getTaskById(taskId);
  }

  async deleteTask(taskId) {
    // Exclusão "de leve" (preenche deleted_at) feita por uma função no banco.
    // Um UPDATE direto é recusado pela RLS, que esconde linhas excluídas e checa a linha nova.
    // A função é criada por sql/CORRIGIR_EXCLUSAO_TAREFAS.sql.
    const { data: deleted, error } = await supabase.rpc('soft_delete_task', { p_task_id: taskId });

    if (error) {
      console.error('Erro ao deletar tarefa:', error);
      const missing = error.code === 'PGRST202' || /soft_delete_task/i.test(error.message || '');
      throw new Error(
        missing
          ? 'Falta criar a função de exclusão no Supabase. Rode o arquivo sql/CORRIGIR_EXCLUSAO_TAREFAS.sql.'
          : 'Não foi possível excluir a tarefa.'
      );
    }

    // false = já estava excluída (ex.: outra pessoa excluiu antes). O resultado final é o esperado; não duplica o histórico.
    if (deleted === false) return true;

    // touch:false, pois a tarefa já está excluída e a RLS não deixa atualizá-la.
    await this.log(taskId, 'EXCLUSÃO', 'Tarefa excluída.', null, { touch: false });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Checklist
  // ---------------------------------------------------------------------------
  async toggleChecklistItem(taskId, checkId) {
    const { data: item } = await supabase
      .from('checklist_items')
      .select('*')
      .eq('id', checkId)
      .maybeSingle();

    if (!item) return null;

    const { error } = await supabase
      .from('checklist_items')
      .update({ done: !item.done, updated_at: new Date().toISOString() })
      .eq('id', checkId);

    if (error) {
      console.error('Erro ao atualizar item da checklist:', error);
      throw new Error('Não foi possível atualizar o item do checklist.');
    }

    await this.log(
      taskId,
      'CHECKLIST',
      `${!item.done ? 'Concluído' : 'Desmarcado'}: "${item.text}"`
    );

    return await this.getTaskById(taskId);
  }

  async addChecklistItem(taskId, text) {
    if (!text.trim()) return null;

    const { error } = await supabase
      .from('checklist_items')
      .insert({
        id: newId('chk'),
        task_id: taskId,
        text: text.trim(),
        done: false
      });

    if (error) {
      console.error('Erro ao adicionar item da checklist:', error);
      throw new Error('Não foi possível adicionar o item ao checklist.');
    }

    return await this.getTaskById(taskId);
  }

  async deleteChecklistItem(taskId, checkId) {
    const { error } = await supabase
      .from('checklist_items')
      .delete()
      .eq('id', checkId);

    if (error) {
      console.error('Erro ao remover item da checklist:', error);
      throw new Error('Não foi possível remover o item do checklist.');
    }

    return await this.getTaskById(taskId);
  }

  // ---------------------------------------------------------------------------
  // Comentários
  // ---------------------------------------------------------------------------
  async addComment(taskId, text) {
    if (!text.trim()) return null;

    const me = this.getCurrentUser();
    const nowIso = new Date().toISOString();

    const { error } = await supabase
      .from('comments')
      .insert({
        id: newId('cmt'),
        task_id: taskId,
        author_id: me.id,
        author_name: me.name,
        text: text.trim(),
        created_at: nowIso
      });

    if (error) {
      console.error('Erro ao adicionar comentário:', error);
      throw new Error('Não foi possível salvar o comentário.');
    }

    await this.log(taskId, 'COMENTÁRIO', `Comentário de ${me.name}.`);

    return await this.getTaskById(taskId);
  }

  // ---------------------------------------------------------------------------
  // Anexos
  // ---------------------------------------------------------------------------
  async uploadFile(dataUrl, fileName = 'print_evidencia.png') {
    try {
      const response = await fetch(dataUrl);
      const blob = await response.blob();
      
      const timestamp = new Date().getTime();
      const randomId = Math.random().toString(36).substring(2, 10);
      const ext = fileName.split('.').pop() || 'png';
      const storagePath = `${timestamp}_${randomId}.${ext}`;
      
      const { error } = await supabase.storage
        .from('taskhub-uploads')
        .upload(storagePath, blob, {
          contentType: blob.type,
          cacheControl: '3600',
          upsert: false
        });

      if (error) {
        // Não salva o arquivo em base64 no banco: isso inflava a tabela e mascarava a falha como sucesso.
        console.error('❌ Erro no upload:', error);
        return { success: false, error: 'Não foi possível enviar o arquivo. Verifique a conexão e as permissões do bucket.' };
      }

      const { data: { publicUrl } } = supabase.storage
        .from('taskhub-uploads')
        .getPublicUrl(storagePath);

      return { 
        success: true, 
        url: publicUrl, 
        fileName,
        storagePath,
        mimeType: blob.type,
        size: `${Math.round(blob.size / 1024)} KB`
      };
    } catch (err) {
      console.error('❌ Falha no upload:', err);
      return { success: false, error: 'Falha ao enviar o arquivo. Tente de novo.' };
    }
  }

  async addAttachment(taskId, { fileName, url, size, storagePath, mimeType }) {
    const me = this.getCurrentUser();
    const nowIso = new Date().toISOString();

    const { error } = await supabase
      .from('attachments')
      .insert({
        id: newId('att'),
        task_id: taskId,
        file_name: fileName,
        url: url,
        size: size,
        mime_type: mimeType,
        storage_path: storagePath,
        uploaded_by: me.name,
        uploaded_by_id: me.id,
        created_at: nowIso
      });

    if (error) {
      console.error('Erro ao adicionar anexo:', error);
      // O arquivo já subiu para o bucket; remove para não deixar órfão.
      if (storagePath) await supabase.storage.from('taskhub-uploads').remove([storagePath]);
      throw new Error('O arquivo foi enviado, mas não consegui registrar o anexo na tarefa.');
    }

    await this.log(taskId, 'ANEXO', `Anexo adicionado: "${fileName}".`);

    return await this.getTaskById(taskId);
  }

  // Extrai o caminho do arquivo no bucket a partir da URL pública (anexos antigos não têm storage_path).
  storagePathFromUrl(url) {
    const m = (url || '').match(/\/storage\/v1\/object\/(?:public|sign)\/taskhub-uploads\/([^?]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  }

  // Exclui o anexo: primeiro o arquivo no bucket, depois o registro. Se o bucket falhar, nada é apagado.
  async deleteAttachment(taskId, attachmentId) {
    const { data: att, error: findError } = await supabase
      .from('attachments')
      .select('*')
      .eq('id', attachmentId)
      .single();

    if (findError || !att) {
      console.error('Erro ao localizar anexo:', findError);
      return { success: false, error: 'Anexo não encontrado.' };
    }

    const path = att.storage_path || this.storagePathFromUrl(att.url);

    if (path) {
      const { data: removed, error: removeError } = await supabase.storage
        .from('taskhub-uploads')
        .remove([path]);

      if (removeError) {
        console.error('Erro ao apagar do bucket:', removeError);
        return { success: false, error: 'Não consegui apagar o arquivo do bucket.' };
      }

      // O Storage devolve lista vazia, sem erro, quando não achou o arquivo OU quando a política bloqueou.
      // Confere se o arquivo ainda existe para não deixar lixo no bucket.
      if (!removed || removed.length === 0) {
        const slash = path.lastIndexOf('/');
        const folder = slash >= 0 ? path.slice(0, slash) : '';
        const name = slash >= 0 ? path.slice(slash + 1) : path;
        const { data: found } = await supabase.storage
          .from('taskhub-uploads')
          .list(folder, { search: name });

        if ((found || []).some((f) => f.name === name)) {
          console.error('Arquivo continua no bucket após remove(): falta política de DELETE em storage.objects?');
          return {
            success: false,
            error: 'O bucket não permitiu apagar o arquivo (verifique a política de DELETE em storage.objects).',
          };
        }
      }
    }

    const { error: deleteError } = await supabase.from('attachments').delete().eq('id', attachmentId);
    if (deleteError) {
      console.error('Erro ao apagar registro do anexo:', deleteError);
      return { success: false, error: 'Arquivo apagado do bucket, mas falhou ao remover o registro.' };
    }

    await this.log(taskId, 'ANEXO', `Anexo removido: "${att.file_name}".`);
    return { success: true };
  }

  // ---------------------------------------------------------------------------
  // Queries avançadas para relatórios
  // ---------------------------------------------------------------------------
  async getTasksByClient(client) {
    const { data } = await supabase
      .from('tasks')
      .select('*')
      .eq('client', client)
      .is('deleted_at', null)
      .order('created_at', { ascending: false });

    return data || [];
  }

  async getTaskStats() {
    const { data } = await supabase
      .from('tasks')
      .select('status, priority, client')
      .is('deleted_at', null);

    if (!data) return {};

    return {
      total: data.length,
      byStatus: data.reduce((acc, t) => {
        acc[t.status] = (acc[t.status] || 0) + 1;
        return acc;
      }, {}),
      byPriority: data.reduce((acc, t) => {
        acc[t.priority] = (acc[t.priority] || 0) + 1;
        return acc;
      }, {}),
      byClient: data.reduce((acc, t) => {
        if (t.client) acc[t.client] = (acc[t.client] || 0) + 1;
        return acc;
      }, {})
    };
  }

  // ---------------------------------------------------------------------------
  // Central de notificações (sino). Criadas pelo banco; cada pessoa lê só as suas.
  // As tabelas e funções vêm de sql/ADICIONAR_LEMBRETES_NOTIFICACOES.sql.
  // ---------------------------------------------------------------------------
  notificationsError(error, fallback) {
    console.error(fallback, error);
    if (['42P01', 'PGRST205', 'PGRST202', '42883'].includes(error?.code)) {
      const err = new Error('Falta aplicar o SQL das notificações no Supabase (sql/ADICIONAR_LEMBRETES_NOTIFICACOES.sql).');
      err.notMigrated = true;
      return err;
    }
    return new Error(fallback);
  }

  // Últimos 30 dias, no máximo 100, mais recentes primeiro.
  async getNotifications() {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabase
      .from('notifications')
      .select('id, task_id, kind, title, body, published_at, read_at')
      .gte('published_at', since)
      .order('published_at', { ascending: false })
      .limit(100);
    if (error) throw this.notificationsError(error, 'Não foi possível carregar as notificações.');
    return data || [];
  }

  async getUnreadNotificationCount() {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const { count, error } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .is('read_at', null)
      .gte('published_at', since);
    if (error) throw this.notificationsError(error, 'Não foi possível contar as notificações.');
    return Math.min(count || 0, 100);
  }

  async markNotificationRead(id) {
    const { error } = await supabase.rpc('mark_notification_read', { p_id: id });
    if (error) throw this.notificationsError(error, 'Não foi possível marcar como lida.');
  }

  async markAllNotificationsRead() {
    const { error } = await supabase.rpc('mark_all_notifications_read');
    if (error) throw this.notificationsError(error, 'Não foi possível marcar todas como lidas.');
  }

  // ---------------------------------------------------------------------------
  // Documentos (aba "Documentos"): clientes e links de documentos/procedimentos
  // As tabelas são criadas por sql/ADICIONAR_MODULO_DOCUMENTOS.sql.
  // ---------------------------------------------------------------------------
  documentsError(error, fallback) {
    console.error(fallback, error);
    if (error?.code === '23505') return new Error('Já existe um cliente com esse nome.');
    if (error?.code === '23514') return new Error('Confira os dados: o título é obrigatório e o link precisa começar com https://');
    // Tabela ou função inexistente (migração ainda não aplicada)
    if (['42P01', 'PGRST205', 'PGRST202'].includes(error?.code)) {
      return new Error('Falta criar as tabelas de documentos no Supabase. Rode o arquivo sql/ADICIONAR_MODULO_DOCUMENTOS.sql.');
    }
    return new Error(fallback);
  }

  // Valida e normaliza a URL de um documento. Só aceita https.
  normalizeDocumentUrl(raw) {
    const value = String(raw || '').trim();
    if (!value) throw new Error('Informe o link do documento.');
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error('Link inválido. Cole o endereço completo, começando com https://');
    }
    if (parsed.protocol !== 'https:') throw new Error('O link precisa começar com https://');
    return parsed.href;
  }

  mapDocumentClient(row) {
    return { id: row.id, name: row.name, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  mapDocumentLink(row) {
    return {
      id: row.id,
      clientId: row.client_id,
      linkType: row.link_type,
      title: row.title,
      description: row.description || '',
      url: row.url,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async getDocumentsWorkspace() {
    const [clientsRes, linksRes] = await Promise.all([
      supabase.from('document_clients').select('*').order('name'),
      supabase.from('document_links').select('*').order('title'),
    ]);
    const error = clientsRes.error || linksRes.error;
    if (error) throw this.documentsError(error, 'Não foi possível carregar os documentos.');

    const byName = (a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' });
    return {
      clients: (clientsRes.data || []).map((r) => this.mapDocumentClient(r)).sort((a, b) => byName(a.name, b.name)),
      links: (linksRes.data || []).map((r) => this.mapDocumentLink(r)).sort((a, b) => byName(a.title, b.title)),
    };
  }

  // Registra um evento de documentos no Histórico (não pertence a nenhuma tarefa).
  async logDocument(action, description, { clientId = null, linkId = null, metadata = null } = {}) {
    const currentUser = this.getCurrentUser();
    const { error } = await supabase.from('audit_log').insert({
      id: newId('aud'),
      task_id: null,
      document_client_id: clientId,
      document_link_id: linkId,
      action,
      description,
      actor_id: currentUser?.id,
      actor_name: currentUser?.name || 'Sistema',
      metadata,
      created_at: new Date().toISOString(),
    });
    if (error) console.error('Erro ao registrar histórico de documentos:', error);
  }

  async createDocumentClient(name) {
    const clean = String(name || '').trim().replace(/\s+/g, ' ');
    if (!clean) throw new Error('Informe o nome do cliente.');
    const me = this.getCurrentUser();
    const now = new Date().toISOString();

    const { data, error } = await supabase
      .from('document_clients')
      .insert({ id: newId('dcli'), name: clean, created_by_id: me?.id, updated_by_id: me?.id, created_at: now, updated_at: now })
      .select()
      .single();
    if (error) throw this.documentsError(error, 'Não foi possível cadastrar o cliente.');

    await this.logDocument('CRIAÇÃO', `Cliente "${clean}" cadastrado em Documentos.`, {
      clientId: data.id,
      metadata: { clientName: clean },
    });
    return this.mapDocumentClient(data);
  }

  async updateDocumentClient(clientId, name) {
    const clean = String(name || '').trim().replace(/\s+/g, ' ');
    if (!clean) throw new Error('Informe o nome do cliente.');

    const { data: before, error: readError } = await supabase.from('document_clients').select('*').eq('id', clientId).maybeSingle();
    if (readError) throw this.documentsError(readError, 'Não foi possível carregar o cliente.');
    if (!before) throw new Error('Este cliente não existe mais.');
    if (before.name === clean) return this.mapDocumentClient(before);

    const me = this.getCurrentUser();
    const { data, error } = await supabase
      .from('document_clients')
      .update({ name: clean, updated_by_id: me?.id, updated_at: new Date().toISOString() })
      .eq('id', clientId)
      .select()
      .single();
    if (error) throw this.documentsError(error, 'Não foi possível salvar o cliente.');

    await this.logDocument('EDIÇÃO', `Cliente renomeado de "${before.name}" para "${clean}".`, {
      clientId,
      metadata: { clientName: clean, before: { name: before.name }, after: { name: clean } },
    });
    return this.mapDocumentClient(data);
  }

  // Exclui o cliente e arquiva os links dele. Devolve quantos links foram arquivados.
  async deleteDocumentClient(clientId, clientName = '') {
    const { data, error } = await supabase.rpc('soft_delete_document_client', { p_client_id: clientId });
    if (error) throw this.documentsError(error, 'Não foi possível excluir o cliente.');
    if (data === -1) return 0; // já estava excluído: nada a registrar

    await this.logDocument(
      'EXCLUSÃO',
      `Cliente "${clientName}" excluído${data > 0 ? ` junto com ${data} link${data === 1 ? '' : 's'}` : ''}.`,
      { clientId, metadata: { clientName, linksRemoved: data } }
    );
    return data;
  }

  async createDocumentLink({ clientId, linkType, title, url, description }) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) throw new Error('Informe o título.');
    if (!['documento', 'procedimento'].includes(linkType)) throw new Error('Tipo inválido.');
    const cleanUrl = this.normalizeDocumentUrl(url);
    const cleanDescription = String(description || '').trim() || null;
    const me = this.getCurrentUser();
    const now = new Date().toISOString();

    const { data, error } = await supabase
      .from('document_links')
      .insert({
        id: newId('dlnk'),
        client_id: clientId,
        link_type: linkType,
        title: cleanTitle,
        description: cleanDescription,
        url: cleanUrl,
        created_by_id: me?.id,
        updated_by_id: me?.id,
        created_at: now,
        updated_at: now,
      })
      .select()
      .single();
    if (error) throw this.documentsError(error, 'Não foi possível salvar o link.');

    const { data: client } = await supabase.from('document_clients').select('name').eq('id', clientId).maybeSingle();
    const label = linkType === 'documento' ? 'Documento' : 'Procedimento';
    await this.logDocument('CRIAÇÃO', `${label} "${cleanTitle}" adicionado ao cliente "${client?.name || ''}".`, {
      clientId,
      linkId: data.id,
      metadata: { clientName: client?.name || '', linkTitle: cleanTitle, linkType, url: cleanUrl },
    });
    return this.mapDocumentLink(data);
  }

  async updateDocumentLink(linkId, { title, url, description }) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) throw new Error('Informe o título.');
    const cleanUrl = this.normalizeDocumentUrl(url);
    const cleanDescription = String(description || '').trim() || null;

    const { data: before, error: readError } = await supabase.from('document_links').select('*').eq('id', linkId).maybeSingle();
    if (readError) throw this.documentsError(readError, 'Não foi possível carregar o link.');
    if (!before) throw new Error('Este link não existe mais.');

    const changes = [];
    if (before.title !== cleanTitle) changes.push(`título de "${before.title}" para "${cleanTitle}"`);
    if (before.url !== cleanUrl) changes.push('endereço do link');
    if ((before.description || null) !== cleanDescription) changes.push('descrição');
    if (changes.length === 0) return this.mapDocumentLink(before);

    const me = this.getCurrentUser();
    const { data, error } = await supabase
      .from('document_links')
      .update({ title: cleanTitle, url: cleanUrl, description: cleanDescription, updated_by_id: me?.id, updated_at: new Date().toISOString() })
      .eq('id', linkId)
      .select()
      .single();
    if (error) throw this.documentsError(error, 'Não foi possível salvar o link.');

    const { data: client } = await supabase.from('document_clients').select('name').eq('id', before.client_id).maybeSingle();
    const label = before.link_type === 'documento' ? 'Documento' : 'Procedimento';
    await this.logDocument('EDIÇÃO', `${label} "${before.title}" (${client?.name || ''}) alterado: ${changes.join(', ')}.`, {
      clientId: before.client_id,
      linkId,
      metadata: {
        clientName: client?.name || '',
        linkTitle: cleanTitle,
        linkType: before.link_type,
        before: { title: before.title, url: before.url, description: before.description },
        after: { title: cleanTitle, url: cleanUrl, description: cleanDescription },
      },
    });
    return this.mapDocumentLink(data);
  }

  async deleteDocumentLink(link, clientName = '') {
    const { data, error } = await supabase.rpc('soft_delete_document_link', { p_link_id: link.id });
    if (error) throw this.documentsError(error, 'Não foi possível excluir o link.');
    if (data === false) return true; // já estava excluído

    const label = link.linkType === 'documento' ? 'Documento' : 'Procedimento';
    await this.logDocument('EXCLUSÃO', `${label} "${link.title}" excluído do cliente "${clientName}".`, {
      clientId: link.clientId,
      linkId: link.id,
      metadata: { clientName, linkTitle: link.title, linkType: link.linkType, url: link.url },
    });
    return true;
  }

  async getAuditHistory(filters = {}) {
    let query = supabase
      .from('audit_log')
      .select(`
        *,
        task:tasks(code, title, client)
      `)
      .order('created_at', { ascending: false });

    if (filters.taskId) {
      query = query.eq('task_id', filters.taskId);
    }
    // A interface envia `userId`. Mantém a mesma regra do filtro na tela: a pessoa fez a ação
    // OU é citada na descrição (ex.: "Reatribuída de A para B"). Sem isso o filtro só valia para os 500 registros mais recentes.
    const personId = filters.userId && filters.userId !== 'ALL' ? filters.userId : filters.actorId;
    if (personId && personId !== 'ALL') {
      const person = this.users.find((u) => u.id === personId);
      const quote = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
      const conditions = [`actor_id.eq.${quote(personId)}`];
      if (person?.name) conditions.push(`description.ilike.${quote(`*${person.name}*`)}`);
      query = query.or(conditions.join(','));
    }
    if (filters.action && filters.action !== 'ALL') {
      query = query.eq('action', filters.action);
    }
    if (filters.date) {
      const startOfDay = new Date(filters.date);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(filters.date);
      endOfDay.setHours(23, 59, 59, 999);
      query = query.gte('created_at', startOfDay.toISOString())
                   .lte('created_at', endOfDay.toISOString());
    }

    const { data, error } = await query.limit(500);

    if (error) {
      console.error('❌ Erro ao carregar histórico:', error);
      throw new Error('Não foi possível carregar o histórico.');
    }

    return data || [];
  }
}

export const db = new DataServiceV2();
