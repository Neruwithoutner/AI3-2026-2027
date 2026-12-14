// Reporta · página.
//   - cidadão (UUID em meta), categorias (GET /v1/categorias, com cópia em meta);
//   - grava pendentes em IndexedDB e pede a sincronização ao service worker (pedirSync);
//   - plano B sem Background Sync, com tempoDeEspera() do Anexo;
//   - vista «As minhas comunicações», atualizada com cada mensagem do service worker.

import { iniciarFormulario } from './formulario.js';

const bd = self.bd;
const ETIQUETA_SYNC = 'sincronizar-reporta';
const $ = (id) => document.getElementById(id);

// Categorias do enunciado: só usadas se a aplicação abrir sem rede antes da primeira ligação.
const CATEGORIAS_BASE = [
  { codigo: 'buraco', nome: 'Buraco', raio: 15 },
  { codigo: 'semaforo', nome: 'Semáforo', raio: 40 },
  { codigo: 'iluminacao', nome: 'Iluminação', raio: 20 },
  { codigo: 'sinalizacao', nome: 'Sinalização', raio: 20 },
  { codigo: 'outro', nome: 'Outro', raio: 10 }
];
const NOMES_ESTADO = { aberta: 'aberta', 'em-resolucao': 'em resolução', resolvida: 'resolvida' };

let cidadao = null;
let nomesCategorias = new Map();

// ---------- Anexo: tempo de espera do plano B ----------

// Tempo de espera, em milissegundos, depois de `falhas` falhas seguidas (1, 2, 3…)
export function tempoDeEspera(falhas) {
  const segundos = [1, 2, 4, 8, 16, 32, 60];
  const base = segundos[Math.min(falhas, segundos.length) - 1];
  const variacao = 0.7 + Math.random() * 0.6;   // entre 70 % e 130 % do valor base
  return Math.round(base * variacao * 1000);
}

// ---------- Pedir a sincronização ----------

let usaSync = null;      // true: Background Sync; false: plano B (mensagem)
let falhas = 0;          // falhas seguidas no plano B
let agendamento = null;  // só um agendamento de cada vez

export async function pedirSync() {
  if (!('serviceWorker' in navigator)) return;
  const registo = await navigator.serviceWorker.ready;
  if ('sync' in registo) {
    try {
      await registo.sync.register(ETIQUETA_SYNC);
      usaSync = true;
      return;
    } catch {
      // permissão recusada: segue para o plano B
    }
  }
  usaSync = false;
  (navigator.serviceWorker.controller ?? registo.active)?.postMessage({ tipo: 'sincronizar' });
}

// Plano B: nova tentativa com tempoDeEspera(falhas); um sucesso repõe o contador.
function tratarResultadoPlanoB(resultado) {
  if (resultado.tipo === 'sincronizado') {
    falhas = 0;
    clearTimeout(agendamento);
    agendamento = null;
    return;
  }
  const falhou = resultado.tipo === 'sem-rede' || resultado.tipo === 'erro-servidor';
  if (!falhou || usaSync !== false || agendamento) return;
  falhas += 1;
  const espera = tempoDeEspera(falhas);
  console.info(`[plano B] ${new Date().toISOString()} ${resultado.tipo}: falha ${falhas}, nova tentativa dentro de ${(espera / 1000).toFixed(1)} s`);
  agendamento = setTimeout(() => { agendamento = null; pedirSync(); }, espera);
}

// ---------- Vista «As minhas comunicações» ----------

const curto = (id) => id.slice(0, 8);
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

function elemento(tag, classe, texto) {
  const e = document.createElement(tag);
  if (classe) e.className = classe;
  if (texto !== undefined) e.textContent = texto;
  return e;
}

function botao(texto, classe, aoClicar) {
  const b = elemento('button', classe, texto);
  b.type = 'button';
  b.onclick = aoClicar;
  return b;
}

async function mostrarLista() {
  const [pendentes, minhas, ocorrencias] = await Promise.all([bd.lerPendentes(), bd.lerMinhas(), bd.lerOcorrencias()]);
  const porId = new Map(ocorrencias.map((o) => [o.id, o]));
  const itens = [
    ...pendentes.filter((p) => p.cidadao === cidadao).map((p) => ({ tipo: 'pendente', quando: p.criadaEm, p })),
    ...minhas.map((m) => ({ tipo: 'minha', quando: m.criadaEm ?? m.enviadaEm, m }))
  ].sort((a, b) => (b.quando ?? '').localeCompare(a.quando ?? ''));

  const lista = $('lista');
  lista.replaceChildren();
  if (!itens.length) lista.append(elemento('li', 'vazio', 'Ainda não há comunicações.'));

  for (const item of itens) {
    const li = elemento('li');
    if (item.tipo === 'pendente') {
      const { p } = item;
      li.classList.add('pendente');
      li.append(elemento('h3', '', p.resumo.descricao));
      li.append(elemento('p', 'meta',
        `${nomesCategorias.get(p.resumo.categoria) ?? p.resumo.categoria}${p.tipo === 'reforco' ? ` · reforço da n.º ${curto(p.pedido.ocorrenciaId)}` : ''}`));
      if (p.erro) {
        li.classList.add('com-erro');
        li.append(elemento('span', 'estado com-erro', `⚠ Erro: ${p.erro}`));
        const acoes = elemento('div', 'acoes');
        if (p.codigoErro === 410 && p.tipo === 'reforco') {
          // Resolvida entretanto: propõe comunicar o problema como uma ocorrência nova.
          acoes.append(botao('Comunicar como nova', '', async () => {
            await bd.acrescentarPendente({
              tipo: 'ocorrencia',
              pedido: { categoria: p.resumo.categoria, descricao: p.resumo.descricao, localizacao: p.resumo.localizacao },
              fotografia: p.fotografia,
              resumo: { categoria: p.resumo.categoria, descricao: p.resumo.descricao, localizacao: p.resumo.localizacao }
            }, cidadao);
            await bd.descartarPendente(p.idLocal);
            await mostrarLista();
            pedirSync();
          }));
        }
        acoes.append(botao('Descartar', 'secundario', async () => { await bd.descartarPendente(p.idLocal); mostrarLista(); }));
        li.append(acoes);
      } else {
        li.append(elemento('span', 'estado por-enviar',
          `⏳ Por enviar${p.tentativas ? ` (${plural(p.tentativas, 'tentativa', 'tentativas')})` : ''}`));
      }
    } else {
      const { m } = item;
      const o = porId.get(m.ocorrenciaId);
      li.append(elemento('h3', '', m.resumo?.descricao ?? o?.descricao ?? ''));
      li.append(elemento('p', 'meta', nomesCategorias.get(o?.categoria ?? m.resumo?.categoria) ?? ''));
      const n = curto(m.ocorrenciaId);
      let texto;
      let classe;
      if (m.resultado === 'criada') { texto = `✓ Criada — n.º ${n}`; classe = 'criada'; }
      else if (m.resultado === 'reforcada') {
        texto = `🔗 Juntada à n.º ${n}${o ? ` (${plural(o.comunicacoes, 'comunicação', 'comunicações')})` : ''}`;
        classe = 'juntada';
      } else { texto = `↺ Já tinha comunicado — n.º ${n}`; classe = 'ja-comunicada'; }
      li.append(elemento('span', `estado ${classe}`, texto));
      if (o) li.append(elemento('p', 'meta', `Estado atual: ${NOMES_ESTADO[o.estado] ?? o.estado}${m.resultado === 'criada' ? ` · ${plural(o.comunicacoes, 'comunicação', 'comunicações')}` : ''}`));
    }
    lista.append(li);
  }
}

// ---------- Mensagens do service worker ----------

let temporizadorMensagem = null;
function mostrarMensagem(texto, duracaoMs = 5000) {
  $('sincronizacao').textContent = texto;
  clearTimeout(temporizadorMensagem);
  if (duracaoMs) temporizadorMensagem = setTimeout(() => { $('sincronizacao').textContent = ''; }, duracaoMs);
}

async function receberResultado(resultado) {
  await mostrarLista();
  tratarResultadoPlanoB(resultado);
  if (resultado.tipo === 'sincronizado') {
    const partes = [];
    if (resultado.criadas) partes.push(plural(resultado.criadas, 'criada', 'criadas'));
    if (resultado.reforcadas) partes.push(plural(resultado.reforcadas, 'juntada', 'juntadas'));
    if (resultado.recusadas) partes.push(plural(resultado.recusadas, 'com erro', 'com erro'));
    if (resultado.recebidas) partes.push(plural(resultado.recebidas, 'atualização recebida', 'atualizações recebidas'));
    mostrarMensagem(partes.length ? `Sincronizado: ${partes.join(', ')}.` : 'Sincronizado.');
  } else if (resultado.tipo === 'sem-rede' || resultado.tipo === 'erro-servidor') {
    const n = await bd.contarPendentes(cidadao);
    mostrarMensagem(`${resultado.tipo === 'sem-rede' ? 'Sem ligação' : 'O servidor falhou'}. Por enviar: ${n}. Nova tentativa automática.`, 0);
  } else if (resultado.tipo === 'nao-identificado') {
    mostrarMensagem('O servidor não aceitou a identificação deste dispositivo.', 0);
  }
}

// ---------- Arranque ----------

function mostrarLigacao() {
  const comRede = navigator.onLine;
  $('estado-ligacao').textContent = comRede ? 'Com rede' : 'Sem rede';
  $('estado-ligacao').classList.toggle('com-rede', comRede);
  $('estado-ligacao').classList.toggle('sem-rede', !comRede);
}

async function carregarCategorias() {
  try {
    const resposta = await fetch('/v1/categorias');
    if (resposta.ok) {
      const categorias = await resposta.json();
      await bd.guardarCategorias(categorias);
      return categorias;
    }
  } catch { /* sem rede: usa a cópia */ }
  return (await bd.lerCategorias()) ?? CATEGORIAS_BASE;
}

async function gravarPendente(dados) {
  await bd.acrescentarPendente(dados, cidadao);
  await mostrarLista();
  mostrarMensagem('Guardada. Será enviada assim que houver ligação.');
  pedirSync();
}

// Pede ao browser que não apague o IndexedDB (pendentes por enviar) quando faltar espaço.
// O resultado fica no rodapé e na consola, para o registo.
async function pedirPersistencia() {
  const saida = $('estado-armazenamento');
  if (!navigator.storage?.persist) {
    saida.textContent = 'persist() não suportado';
    return;
  }
  try {
    const jaEra = await navigator.storage.persisted();
    const concedida = jaEra || await navigator.storage.persist();
    saida.textContent = concedida ? 'persistente' : 'não persistente (o browser pode apagá-lo)';
    console.info(`[armazenamento] persisted() antes: ${jaEra}; persist(): ${concedida}`);
  } catch (erro) {
    saida.textContent = 'erro ao pedir persistência';
    console.warn('[armazenamento]', erro);
  }
}

async function arrancar() {
  mostrarLigacao();
  pedirPersistencia();
  window.addEventListener('online', () => { mostrarLigacao(); pedirSync(); });
  window.addEventListener('offline', mostrarLigacao);
  document.addEventListener('visibilitychange', () => { if (document.hidden === false) pedirSync(); });

  cidadao = await bd.obterCidadao();
  $('cidadao').textContent = curto(cidadao);

  const categorias = await carregarCategorias();
  nomesCategorias = new Map(categorias.map((c) => [c.codigo, c.nome]));
  iniciarFormulario(categorias, gravarPendente);
  await mostrarLista();

  $('sincronizar').addEventListener('click', () => { mostrarMensagem('Sincronização pedida.'); pedirSync(); });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (e) => receberResultado(e.data));
    try {
      await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      $('estado-sw').textContent = 'ativo';
      pedirSync();                               // ao arrancar
    } catch (erro) {
      console.error('[app] falha ao registar o service worker:', erro);
      $('estado-sw').textContent = 'falhou o registo';
    }
  } else {
    $('estado-sw').textContent = 'não suportado';
  }
}

arrancar();
