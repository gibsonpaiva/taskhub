// =============================================================================
// NOTIFICAÇÕES PUSH (PWA no iOS 16.4+ / Android / desktop)
// Registra o Service Worker, pede permissão, inscreve no push e salva a
// inscrição no Supabase para o servidor poder enviar notificações depois.
//
// O usuário dono da inscrição é definido pelo banco (a partir da sessão), não
// pelo navegador. O estado "ativado" só vale se navegador E banco concordam.
// =============================================================================

import { supabase } from './supabaseClient.js';

// Chave pública VAPID (não é segredo — identifica o servidor que pode te notificar).
// A chave PRIVADA correspondente fica só na Vercel, nunca no navegador.
const VAPID_PUBLIC_KEY = 'BLpvKySHWtp_2c012E3vemy7hk_vIAxc5h3XwKRx_K60Ls61w256ts-M2BInpjowgpwd5XEFx9nZArI4Rx_dTxY';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  return Uint8Array.from([...rawData].map((c) => c.charCodeAt(0)));
}

// A função do banco ainda não existe (migração dos lembretes não aplicada)?
const isMissingRpc = (error) => ['PGRST202', '42883', 'PGRST205'].includes(error?.code);

// A inscrição do navegador foi criada com a chave VAPID atual? (null = não dá para saber)
function matchesVapidKey(subscription) {
  const key = subscription?.options?.applicationServerKey;
  if (!key) return null;
  const a = new Uint8Array(key);
  const b = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function isPushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

// iPhone/iPad: o push só existe quando o TaskHub está instalado na Tela de Início.
export function isIosNotInstalled() {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches;
  return ios && !standalone;
}

export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js');
  } catch (err) {
    console.error('Falha ao registrar Service Worker:', err);
    return null;
  }
}

// Já tem uma inscrição ativa neste aparelho/navegador?
export async function getExistingSubscription() {
  if (!isPushSupported()) return null;
  // `ready` nunca resolve se o Service Worker não registrou: não deixa a tela esperando.
  const reg = await Promise.race([
    navigator.serviceWorker.ready.catch(() => null),
    new Promise((resolve) => setTimeout(() => resolve(null), 4000)),
  ]);
  if (!reg) return null;
  return reg.pushManager.getSubscription();
}

// Grava a inscrição no banco para o usuário logado. Antes da migração, usa o caminho antigo.
async function saveSubscription(subscription, currentUser) {
  const json = subscription.toJSON();
  const { error } = await supabase.rpc('register_push_subscription', {
    p_endpoint: json.endpoint,
    p_p256dh: json.keys?.p256dh,
    p_auth: json.keys?.auth,
    p_user_agent: navigator.userAgent,
  });
  if (!error) return null;
  if (!isMissingRpc(error) || !currentUser) return error;

  const { error: legacyError } = await supabase.from('push_subscriptions').upsert(
    {
      user_id: currentUser.id,
      endpoint: json.endpoint,
      p256dh: json.keys?.p256dh,
      auth: json.keys?.auth,
      user_agent: navigator.userAgent,
    },
    { onConflict: 'endpoint' }
  );
  return legacyError || null;
}

async function deleteSubscriptionRow(endpoint) {
  const { error } = await supabase.rpc('unregister_push_subscription', { p_endpoint: endpoint });
  if (!error) return null;
  if (!isMissingRpc(error)) return error;
  const { error: legacyError } = await supabase.from('push_subscriptions').delete().eq('endpoint', endpoint);
  return legacyError || null;
}

// Confere o estado REAL: permissão, inscrição no navegador, chave VAPID e linha no banco.
// Se o navegador tem inscrição válida mas o banco não (ou é de outra pessoa), regrava para o usuário atual.
// Devolve { status }: 'unsupported' | 'denied' | 'off' | 'on'
export async function verifyPushState(currentUser) {
  if (!isPushSupported()) return { status: 'unsupported' };
  if (Notification.permission === 'denied') return { status: 'denied' };

  const subscription = await getExistingSubscription().catch(() => null);
  if (!subscription) return { status: 'off' };

  if (matchesVapidKey(subscription) === false) {
    // Inscrição criada com outra chave VAPID: o servidor não consegue enviar. Descarta.
    await subscription.unsubscribe().catch(() => {});
    return { status: 'off', reason: 'chave' };
  }

  const { data, error } = await supabase
    .from('push_subscriptions')
    .select('id')
    .eq('endpoint', subscription.endpoint)
    .maybeSingle();

  if (error) return { status: 'on', unverified: true }; // não deu para checar o banco agora
  if (data) return { status: 'on' }; // a política só devolve linhas do usuário atual

  const saveError = await saveSubscription(subscription, currentUser);
  return saveError ? { status: 'off', reason: 'banco' } : { status: 'on', healed: true };
}

// Pede permissão, cria a inscrição push e salva no Supabase ligada ao usuário atual.
export async function enablePushNotifications(currentUser) {
  if (!isPushSupported()) {
    return { ok: false, error: 'Este navegador não suporta notificações push.' };
  }
  if (VAPID_PUBLIC_KEY.startsWith('SUBSTITUA')) {
    return { ok: false, error: 'Chave VAPID ainda não configurada no projeto.' };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, error: 'Permissão de notificação não foi concedida.' };
  }

  const reg = await registerServiceWorker();
  if (!reg) return { ok: false, error: 'Não foi possível registrar o Service Worker.' };
  await navigator.serviceWorker.ready;

  let subscription = await reg.pushManager.getSubscription();
  if (subscription && matchesVapidKey(subscription) === false) {
    await subscription.unsubscribe().catch(() => {});
    subscription = null;
  }

  let created = false;
  if (!subscription) {
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    });
    created = true;
  }

  const saveError = await saveSubscription(subscription, currentUser);
  if (saveError) {
    console.error('Erro ao salvar inscrição push:', saveError);
    // Não deixa o navegador "inscrito" sem o servidor saber: desfaz.
    if (created) await subscription.unsubscribe().catch(() => {});
    return { ok: false, error: 'Não foi possível salvar a inscrição no servidor. Tente de novo.' };
  }

  return { ok: true };
}

// Desativa neste aparelho. Só confirma se o banco e o navegador concluíram.
export async function disablePushNotifications() {
  const subscription = await getExistingSubscription();
  if (!subscription) return { ok: true };

  const rowError = await deleteSubscriptionRow(subscription.endpoint);
  if (rowError) {
    console.error('Erro ao remover inscrição push:', rowError);
    return { ok: false, error: 'Não foi possível desativar no servidor. Tente de novo.' };
  }

  const done = await subscription.unsubscribe().catch(() => false);
  if (!done) return { ok: false, error: 'Não foi possível desativar neste aparelho. Tente de novo.' };
  return { ok: true };
}

// No logout: o servidor para de mandar push para este aparelho em nome de quem saiu.
// A inscrição do navegador fica; ao entrar de novo, verifyPushState religa para quem logou.
export async function detachPushOnLogout() {
  try {
    const subscription = await getExistingSubscription();
    if (subscription) await deleteSubscriptionRow(subscription.endpoint);
  } catch (err) {
    console.error('Erro ao desvincular push no logout:', err);
  }
}
