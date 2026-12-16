// =============================================================================
// SERVICE WORKER — TaskHub
// Responsável por: registrar o app como instalável, receber notificações push,
// avisar as abas abertas (para atualizar o contador do sino) e abrir a tarefa
// certa quando a notificação é tocada.
// =============================================================================

self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Manda uma mensagem para todas as abas/janelas do TaskHub abertas.
async function broadcast(message) {
  const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  list.forEach((client) => client.postMessage(message));
}

// Chega uma notificação push do servidor (via Web Push / APNs)
self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (err) {
    payload = { title: "TaskHub", body: event.data ? event.data.text() : "" };
  }

  const title = payload.title || "TaskHub";
  const options = {
    body: payload.body || "",
    icon: "/img/tarefa-concluida.png",
    badge: "/img/tarefa-concluida.png",
    data: { taskId: payload.taskId || null, notificationId: payload.notificationId || null, url: payload.url || "/" },
    tag: payload.tag || undefined,
  };

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, options),
      broadcast({ type: "push-received", taskId: payload.taskId || null, notificationId: payload.notificationId || null }),
    ])
  );
});

// Pessoa tocou na notificação: foca uma aba já aberta (indo para a tarefa certa) ou abre uma nova.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || "/";

  event.waitUntil(
    (async () => {
      const clientsList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clientsList) {
        if ("focus" in client) {
          try {
            // Espera a navegação terminar antes de focar; se falhar, cai para abrir uma janela nova.
            const navigated = await client.navigate(targetUrl);
            return await (navigated || client).focus();
          } catch (err) {
            break;
          }
        }
      }
      return self.clients.openWindow(targetUrl);
    })()
  );
});

// O navegador trocou/expirou a inscrição push. Tentamos renovar e avisamos o app,
// que grava a nova inscrição no servidor na próxima vez que estiver aberto.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const options = event.oldSubscription?.options;
        if (options?.applicationServerKey) {
          await self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: options.applicationServerKey,
          });
        }
      } catch (err) {
        // Sem permissão ou sem chave: o app reinscreve quando for aberto.
      }
      await broadcast({ type: "push-subscription-change" });
    })()
  );
});
