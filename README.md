# TaskHub

Gestão de tarefas da equipe com Supabase: um quadro, poucos cliques, histórico completo de tudo que acontece na nuvem.

![TaskHub](https://img.shields.io/badge/status-ativo-success)
![Supabase](https://img.shields.io/badge/database-Supabase-green)
![Deploy](https://img.shields.io/badge/deploy-Vercel-black)

## ✨ Funcionalidades

- **Quadro Kanban:** Visualização clara das tarefas em colunas de status
- **Drag & Drop:** Arraste tarefas entre colunas para mudar o status
- **Checklist:** Adicione itens de checklist em cada tarefa
- **Comentários:** Comunique-se com a equipe em tempo real
- **Anexos:** Cole prints (Ctrl+V) ou arraste arquivos para anexar
- **Histórico completo:** Auditoria de todas as ações (quem fez o quê e quando)
- **Filtros:** Busque por texto, responsável ou prioridade
- **Modo lista/quadro:** Alterne entre visualizações
- **Documentos:** Pastas por cliente com links do SharePoint, separados em Documentos e Procedimentos
- **Lembretes de prazo:** aviso 1 hora e 30 minutos antes do prazo, só para o responsável (horário de Brasília)
- **Central de notificações:** o sino mostra as notificações recentes, com contador de não lidas
- **Atalhos de teclado:** Produtividade máxima
- **Movimento estilo iOS:** pílula deslizante nas abas e filtros, troca de aba com deslize lateral, modais que sobem como "sheet" no celular (`src/utils/motion.js` e `style.css`). Respeita a opção do sistema "reduzir movimento"

## 🚀 Como usar

### **Criar tarefa:**
Digite o título no topo e aperte Enter, ou use "Mais opções" para o formulário completo.

### **Avançar tarefa:**
Cada card tem um botão que muda conforme a situação: *Iniciar*, *Concluir*, *Retomar*, *Reabrir* ou *Assumir*.

### **Editar:**
Clique no card. Todos os campos são editáveis e salvam automaticamente.

### **Anexos:**
- Cole um print: `⌘V` / `Ctrl+V`
- Arraste um arquivo para a área de anexos
- Clique para selecionar arquivo

### **Comentários:**
Digite e aperte `⌘/Ctrl + Enter` para enviar.

### **Histórico:**
Aba própria, filtrável por colaborador, data, tipo de ação e texto livre.

### **Prazo:**
O prazo tem **data e hora** e é obrigatório em tarefa nova. O horário é sempre o de **Brasília** (America/Sao_Paulo), qualquer que seja o fuso do aparelho. Na inclusão rápida (título + Enter) o formulário completo abre com o título já preenchido, para você confirmar o prazo. Prazos antigos em texto livre (ex.: "Hoje, 18:00") continuam sendo exibidos e passam a valer quando forem editados.

### **Notificações e lembretes:**
- O **sino** abre a central: notificações dos últimos 30 dias (até 100), com contador de não lidas, "Marcar todas como lidas" e clique para abrir a tarefa.
- Entram na central: **tarefa nova** (todos recebem) e **lembretes de prazo** (1 hora e 30 minutos antes, só o responsável atual).
- Sem lembrete para tarefa concluída, excluída ou cujo horário do lembrete já passou. Mudar prazo ou responsável recalcula os lembretes futuros; os já enviados continuam na central.
- No rodapé da central fica o botão **Notificações neste aparelho**, que liga/desliga o push (aviso com o app fechado). A central funciona mesmo com o push desligado.
- Como funciona e como configurar: veja `CONFIGURAR_PUSH.md`.

### **Documentos:**
Aba ao lado de Histórico, com duas caixas: **Documentos** e **Procedimentos**.
- Cada cliente tem uma pasta (envelope) em cada caixa. Passe o mouse para ver a animação e clique para abrir.
- Dentro da pasta ficam os links. Clique no título para abrir o link em uma nova aba.
- **Novo cliente** cadastra o cliente (nas duas caixas). O lápis renomeia e a lixeira exclui o cliente e os links dele.
- **Adicionar documento/procedimento** pede título, link (precisa começar com `https://`) e descrição opcional.
- A busca encontra o nome do cliente ou o título do link e abre a pasta correspondente.
- Todo usuário logado pode cadastrar, editar e excluir. Cada ação aparece no Histórico.
- Os clientes de Documentos são cadastrados à parte; não vêm do campo "cliente" das tarefas.
- A exclusão é "de leve" (preenche `deleted_at`), então o registro no Histórico continua legível.

## ⌨️ Atalhos

| Tecla | Ação |
|-------|------|
| `n` | Focar no campo de nova tarefa |
| `/` | Focar na busca |
| `Esc` | Fechar modal |
| `⌘/Ctrl + Enter` | Enviar comentário |

---

## 🛠️ Configuração Local

### **Pré-requisitos:**
- Python 3.7+
- Conta no [Supabase](https://supabase.com) (grátis)

### **1. Clone o repositório:**
```bash
git clone https://github.com/seu-usuario/taskhub.git
cd taskhub
```

### **2. Configure o Supabase:**

1. Crie um projeto no [Supabase](https://app.supabase.com)
2. Execute os scripts SQL do arquivo `SUPABASE_SETUP.md`
3. Crie o bucket `taskhub-uploads` (público)
4. Para a aba Documentos, rode também `sql/ADICIONAR_MODULO_DOCUMENTOS.sql` no SQL Editor (pode rodar mais de uma vez; não altera dados existentes)
5. Para lembretes e central de notificações, rode `sql/ADICIONAR_LEMBRETES_NOTIFICACOES.sql` e depois `sql/AGENDAR_LEMBRETES_CRON.sql` (veja `CONFIGURAR_PUSH.md`)

> O app local e a Vercel usam o **mesmo** Supabase (URL e chave estão em `src/services/supabaseClient.js`). Rodar o SQL ou cadastrar dados no `localhost` vale para produção também.

### **3. Configure as variáveis de ambiente:**

```bash
cp .env.example .env
```

Edite o `.env` e adicione suas credenciais do Supabase.

### **4. Inicie o servidor:**
```bash
python3 server.py
```

Abre em `http://localhost:5176`

---

## 🌐 Deploy na Vercel

### **Opção 1: Via GitHub (recomendado)**

1. Suba o projeto para o GitHub (sem o `.env`!)
2. Acesse [vercel.com](https://vercel.com) e conecte com GitHub
3. Importe o repositório `taskhub`
4. Clique em **Deploy**
5. Pronto! ✨

O site em si não precisa de variáveis (a chave do Supabase no navegador é pública). **As notificações push precisam**: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `WEBHOOK_SECRET` e `CRON_SECRET`. Veja `CONFIGURAR_PUSH.md`.

### **Opção 2: Via Vercel CLI**

```bash
# Instalar Vercel CLI
npm i -g vercel

# Deploy
cd taskhub
vercel

# Primeira vez: responda as perguntas
# Depois: apenas 'vercel' para atualizar
```

---

## 📁 Estrutura do Projeto

```
taskhub/
├── index.html                    # Página principal
├── style.css                     # Estilos e animações
├── server.py                     # Servidor Python (dev local)
├── vercel.json                   # Configuração Vercel (prod)
├── sw.js                         # Service Worker (push e abertura da tarefa)
├── api/                          # Funções da Vercel (envio de push)
│   ├── notify-task-created.js    # Push de tarefa nova (webhook do Supabase)
│   ├── dispatch-due-notifications.js  # Push dos lembretes (chamada pelo Supabase Cron)
│   └── _lib/push.js              # Código compartilhado de envio
├── .env                          # Credenciais (NÃO COMMITAR)
├── .env.example                  # Template de credenciais
├── .gitignore                    # Arquivos ignorados pelo Git
├── SUPABASE_SETUP.md            # Instruções de setup do banco
├── sql/                          # Scripts SQL (ex.: ADICIONAR_MODULO_DOCUMENTOS.sql)
└── src/
    ├── main.js                   # App principal
    ├── services/
    │   └── dataServiceV2.js      # Integração Supabase
    ├── components/               # Componentes UI
    │   ├── Header.js
    │   ├── KanbanView.js
    │   ├── TaskDetailModal.js
    │   ├── NewTaskModal.js
    │   ├── AuditTimelineView.js
    │   ├── NotificationCenter.js # Central de notificações (sino)
    │   ├── DocumentsView.js      # Aba Documentos (pastas/envelopes)
    │   └── DocumentModal.js      # Formulários de cliente e link
    └── utils/                    # Utilitários
        ├── markdown.js
        └── motion.js             # Pílula deslizante e transição entre abas
```

---

## 🔒 Segurança

### **Arquivos sensíveis:**
- ✅ `.env` está no `.gitignore`
- ✅ Nunca commite credenciais
- ✅ Use chave **pública** (PUBLISHABLE_KEY) no frontend
- ✅ Row Level Security (RLS) configurado no Supabase

### **Para produção:**
1. Configure RLS mais restritivo no Supabase
2. Adicione autenticação de usuários (Supabase Auth)
3. Use HTTPS (Vercel já faz isso automaticamente)

---

## 🧪 Tecnologias

- **Frontend:** Vanilla JavaScript (ES6 Modules)
- **CSS:** Tailwind CSS (via CDN)
- **Ícones:** Lucide Icons
- **Backend:** Supabase (PostgreSQL + Storage)
- **Deploy:** Vercel
- **Dev Server:** Python 3

---

## 📝 Como Contribuir

1. Fork o projeto
2. Crie uma branch: `git checkout -b minha-feature`
3. Commit suas mudanças: `git commit -m 'feat: Minha nova feature'`
4. Push para a branch: `git push origin minha-feature`
5. Abra um Pull Request

---

## 📄 Licença

Este projeto é de código aberto sob a licença MIT.

---

## 🆘 Suporte

Encontrou um bug ou tem uma sugestão? [Abra uma issue](https://github.com/seu-usuario/taskhub/issues)!

---

## 👤 Autor

**Gibson Paiva**
- GitHub: [@gibsonpaiva](https://github.com/gibsonpaiva)

---

**Desenvolvido com ❤️ e ☕**
