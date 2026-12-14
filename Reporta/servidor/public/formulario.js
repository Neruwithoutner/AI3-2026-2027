// Reporta · formulário: fotografia, localização, mapa e candidatas.
// A página só lê da rede (semelhantes, fotografias, mosaicos). Nunca envia POST: grava uma pendente
// em IndexedDB (via aoGravar) e o service worker envia-a.

const MAX_FOTOGRAFIA = 300 * 1024;
const TEMPO_SEMELHANTES_MS = 3000;

const $ = (id) => document.getElementById(id);

let fotografia = null;      // Blob JPEG já reduzido
let localizacao = null;     // { lat, lng, precisao }
let mapa = null;
let marcador = null;
let raios = new Map();      // categoria → raio

// ---------- Fotografia ----------

// Reduz a imagem num canvas até caber em 300 KB (baixa a qualidade e, se preciso, o tamanho).
export async function reduzirFotografia(ficheiro, maximo = MAX_FOTOGRAFIA) {
  const imagem = await createImageBitmap(ficheiro);
  let escala = Math.min(1, 1600 / Math.max(imagem.width, imagem.height));
  let qualidade = 0.85;
  for (;;) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(imagem.width * escala);
    canvas.height = Math.round(imagem.height * escala);
    canvas.getContext('2d').drawImage(imagem, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', qualidade));
    if (blob.size <= maximo) return blob;
    if (qualidade > 0.5) qualidade -= 0.1;
    else escala *= 0.8;
  }
}

function limparFotografia() {
  fotografia = null;
  $('fotografia').value = '';
  $('fotografia-previa').hidden = true;
  const img = $('fotografia-imagem');
  if (img.src) URL.revokeObjectURL(img.src);
  img.removeAttribute('src');
}

async function aoEscolherFotografia() {
  const ficheiro = $('fotografia').files[0];
  if (!ficheiro) return limparFotografia();
  $('fotografia-info').textContent = 'A reduzir…';
  $('fotografia-previa').hidden = false;
  try {
    fotografia = await reduzirFotografia(ficheiro);
    $('fotografia-imagem').src = URL.createObjectURL(fotografia);
    $('fotografia-info').textContent = `${Math.round(ficheiro.size / 1024)} KB → ${Math.round(fotografia.size / 1024)} KB (JPEG)`;
  } catch {
    limparFotografia();
    $('erros-formulario').textContent = 'Não foi possível ler a fotografia.';
  }
}

// ---------- Localização e mapa ----------

export function obterLocalizacao() {
  return new Promise((resolver, rejeitar) => {
    if (!('geolocation' in navigator)) return rejeitar(new Error('Este browser não tem geolocalização.'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolver({ lat: p.coords.latitude, lng: p.coords.longitude, precisao: Math.round(p.coords.accuracy) }),
      (e) => rejeitar(new Error(e.code === 1 ? 'Permissão de localização recusada.' : 'Não foi possível obter a localização.')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  });
}

function mostrarLocalizacao(ajustada = false) {
  if (!localizacao) return;
  $('localizacao-info').textContent =
    `${localizacao.lat.toFixed(5)}, ${localizacao.lng.toFixed(5)} · precisão ±${localizacao.precisao} m` +
    (ajustada ? ' · ponto ajustado no mapa' : '');
  avisarPrecisao(ajustada);
}

// Aviso quando a precisão é pior do que o raio da categoria escolhida.
function avisarPrecisao(ajustada = false) {
  const aviso = $('aviso-precisao');
  const raio = raios.get($('categoria').value);
  if (!localizacao || !raio || ajustada || localizacao.precisao <= raio) {
    aviso.hidden = true;
    return;
  }
  aviso.hidden = false;
  aviso.textContent = `A precisão (±${localizacao.precisao} m) é pior do que o raio desta categoria (${raio} m): `
    + (navigator.onLine && window.L ? 'arraste o marcador no mapa para o sítio exato.' : 'indique o sítio exato na descrição.');
}

function mostrarMapa() {
  const semMapa = !navigator.onLine || !window.L;
  $('mapa').hidden = semMapa || !localizacao;
  $('mapa-indisponivel').hidden = !semMapa || !localizacao;
  if (semMapa || !localizacao) return;

  const ponto = [localizacao.lat, localizacao.lng];
  if (!mapa) {
    mapa = L.map('mapa').setView(ponto, 18);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; contribuidores do OpenStreetMap'
    }).addTo(mapa);
    marcador = L.marker(ponto, { draggable: true }).addTo(mapa);
    marcador.on('dragend', () => {
      const { lat, lng } = marcador.getLatLng();
      localizacao = { ...localizacao, lat, lng };
      mostrarLocalizacao(true);
    });
  } else {
    mapa.setView(ponto, 18);
    marcador.setLatLng(ponto);
  }
  setTimeout(() => mapa.invalidateSize(), 0);
}

async function aoPedirLocalizacao() {
  const botao = $('obter-localizacao');
  botao.disabled = true;
  $('localizacao-info').textContent = 'A obter a localização…';
  try {
    localizacao = await obterLocalizacao();
    mostrarLocalizacao();
    mostrarMapa();
  } catch (erro) {
    $('localizacao-info').textContent = erro.message;
  } finally {
    botao.disabled = false;
  }
}

// ---------- Candidatas ----------

// GET /v1/ocorrencias/semelhantes, com 3 s no máximo (AbortController). Falha → [].
export async function procurarSemelhantes(categoria, ponto) {
  if (!navigator.onLine) return [];
  const controlo = new AbortController();
  const temporizador = setTimeout(() => controlo.abort(), TEMPO_SEMELHANTES_MS);
  try {
    const url = `/v1/ocorrencias/semelhantes?categoria=${encodeURIComponent(categoria)}&lat=${ponto.lat}&lng=${ponto.lng}`;
    const resposta = await fetch(url, { signal: controlo.signal });
    if (!resposta.ok) return [];
    return (await resposta.json()).candidatas;
  } catch {
    return [];                       // sem rede ou mais de 3 s
  } finally {
    clearTimeout(temporizador);
  }
}

// Mostra as candidatas e espera pela escolha:
//   «É esta»  → { tipo: 'reforco', ocorrencia }
//   «É outra» em todas → { tipo: 'ocorrencia', recusadas: [ids] }
//   Cancelar → null
function escolherCandidata(candidatas, nomes) {
  return new Promise((resolver) => {
    const seccao = $('seccao-candidatas');
    const lista = $('lista-candidatas');
    const recusadas = [];
    let restantes = candidatas.length;
    lista.replaceChildren();

    const terminar = (escolha) => {
      seccao.hidden = true;
      lista.replaceChildren();
      $('cancelar-candidatas').onclick = null;
      resolver(escolha);
    };

    for (const { ocorrencia, distancia } of candidatas) {
      const li = document.createElement('li');
      if (ocorrencia.temFotografia) {
        const img = document.createElement('img');
        img.src = `/v1/ocorrencias/${ocorrencia.id}/fotografia`;
        img.alt = `Fotografia da ocorrência ${ocorrencia.id.slice(0, 8)}`;
        img.loading = 'lazy';
        li.append(img);
      }
      const titulo = document.createElement('h3');
      titulo.textContent = `${nomes.get(ocorrencia.categoria) ?? ocorrencia.categoria} · a ${distancia} m`;
      const descricao = document.createElement('p');
      descricao.textContent = ocorrencia.descricao;
      const meta = document.createElement('p');
      meta.className = 'meta';
      meta.textContent = `n.º ${ocorrencia.id.slice(0, 8)} · ${ocorrencia.comunicacoes} ${ocorrencia.comunicacoes === 1 ? 'comunicação' : 'comunicações'} · ${ocorrencia.estado}`;

      const acoes = document.createElement('div');
      acoes.className = 'acoes';
      const esta = document.createElement('button');
      esta.type = 'button';
      esta.textContent = 'É esta';
      esta.setAttribute('aria-label', `É esta: ${titulo.textContent}, n.º ${ocorrencia.id.slice(0, 8)}`);
      esta.onclick = () => terminar({ tipo: 'reforco', ocorrencia });
      const outra = document.createElement('button');
      outra.type = 'button';
      outra.className = 'secundario';
      outra.textContent = 'É outra';
      outra.setAttribute('aria-label', `É outra: não é a n.º ${ocorrencia.id.slice(0, 8)}`);
      outra.onclick = () => {
        recusadas.push(ocorrencia.id);
        li.remove();
        restantes -= 1;
        if (restantes === 0) terminar({ tipo: 'ocorrencia', recusadas });
      };
      acoes.append(esta, outra);
      li.append(titulo, descricao, meta, acoes);
      lista.append(li);
    }

    $('cancelar-candidatas').onclick = () => terminar(null);
    seccao.hidden = false;
    seccao.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

// ---------- Formulário ----------

function validar() {
  const erros = [];
  if (!raios.has($('categoria').value)) erros.push('Escolha uma categoria.');
  const n = $('descricao').value.trim().length;
  if (n < 10 || n > 500) erros.push(`A descrição tem de ter entre 10 e 500 caracteres (tem ${n}).`);
  if (!localizacao) erros.push('Falta a localização: use «Usar a minha localização».');
  return erros;
}

function limparFormulario() {
  $('formulario').reset();
  $('contador-descricao').textContent = '0';
  limparFotografia();
  localizacao = null;
  $('localizacao-info').textContent = 'Ainda sem localização.';
  $('aviso-precisao').hidden = true;
  $('mapa').hidden = true;
  $('mapa-indisponivel').hidden = true;
}

// categorias: [{ codigo, nome, raio }]; aoGravar(dados) grava a pendente (app.js).
export function iniciarFormulario(categorias, aoGravar) {
  raios = new Map(categorias.map((c) => [c.codigo, c.raio]));
  const nomes = new Map(categorias.map((c) => [c.codigo, c.nome]));
  const select = $('categoria');
  for (const c of categorias) {
    const opcao = document.createElement('option');
    opcao.value = c.codigo;
    opcao.textContent = `${c.nome} (raio ${c.raio} m)`;
    select.append(opcao);
  }

  select.addEventListener('change', () => avisarPrecisao());
  $('descricao').addEventListener('input', () => {
    $('contador-descricao').textContent = String($('descricao').value.trim().length);
  });
  $('fotografia').addEventListener('change', aoEscolherFotografia);
  $('fotografia-remover').addEventListener('click', limparFotografia);
  $('obter-localizacao').addEventListener('click', aoPedirLocalizacao);
  window.addEventListener('online', mostrarMapa);
  window.addEventListener('offline', mostrarMapa);

  $('formulario').addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const erros = validar();
    $('erros-formulario').textContent = erros.join(' ');
    if (erros.length) return;

    const botao = $('botao-comunicar');
    botao.disabled = true;
    try {
      const pedido = {
        categoria: $('categoria').value,
        descricao: $('descricao').value.trim(),
        localizacao: { ...localizacao }
      };
      const resumo = { categoria: pedido.categoria, descricao: pedido.descricao, localizacao: pedido.localizacao };

      // Com ligação: perguntar antes de gravar (no máximo 3 s). Sem ligação: gravar diretamente.
      const candidatas = await procurarSemelhantes(pedido.categoria, pedido.localizacao);
      let escolha = { tipo: 'ocorrencia', recusadas: [] };
      if (candidatas.length) {
        escolha = await escolherCandidata(candidatas, nomes);
        if (!escolha) return;                                   // cancelou: o formulário fica como estava
      }

      if (escolha.tipo === 'reforco') {
        await aoGravar({
          tipo: 'reforco',
          pedido: { ocorrenciaId: escolha.ocorrencia.id },
          fotografia,                                           // guardada para «comunicar como nova» (410)
          resumo: { ...resumo, ocorrenciaId: escolha.ocorrencia.id }
        });
      } else {
        if (escolha.recusadas.length) pedido.recusadas = escolha.recusadas;
        await aoGravar({ tipo: 'ocorrencia', pedido, fotografia, resumo });
      }
      limparFormulario();
    } finally {
      botao.disabled = false;
    }
  });
}
