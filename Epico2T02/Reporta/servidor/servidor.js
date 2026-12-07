// Reporta · servidor Express (API /v1 e PWA). Sprint 2: servidor.
//
// Arranque:  npm install  →  cp .env.exemplo .env  →  node --env-file=.env servidor.js
// Contrato:  ../reporta.openapi.yaml
//
// Módulos:
//   categorias.js   as cinco categorias e os raios
//   semelhantes.js  procurarSemelhantes(): deteção de duplicados (usa geo.js)
//   validacao.js    validação dos pedidos → `detalhes` do esquema Erro
//   idempotencia.js Idempotency-Key por cidadão, 24 h
//   dados.js        ocorrências em memória + cópia em dados/ocorrencias.json

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');

const { CATEGORIAS } = require('./categorias.js');
const { procurarSemelhantes } = require('./semelhantes.js');
const {
  eUuid, numeroDeConsulta, validarCategoria, validarCoordenadas,
  validarNovaOcorrencia, validarNovoReforco, validarAlteracaoEstado
} = require('./validacao.js');
const { procurarChave, guardarChave, mesmoCorpo } = require('./idempotencia.js');
const dados = require('./dados.js');

const PORTO = Number(process.env.PORTO) || 3000;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const SIMULAR_PERDA_RESPOSTA = process.env.SIMULAR_PERDA_RESPOSTA === '1';
let restantes503 = Number.parseInt(process.env.SIMULAR_503, 10) || 0;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));   // a fotografia (até 300 KB) chega em base64, ~400 KB

// ---------- Utilitários ----------

const agora = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

// Todas as respostas de erro usam o esquema Erro: { codigo, mensagem, detalhes? }.
function enviarErro(res, codigo, mensagem, detalhes) {
  const corpo = { codigo, mensagem };
  if (detalhes && detalhes.length) corpo.detalhes = detalhes;
  res.status(codigo).set('Cache-Control', 'no-store').json(corpo);
}

// Ocorrência tal como sai na API (sem a lista interna de quem a comunicou).
function publica(o) {
  return {
    id: o.id,
    categoria: o.categoria,
    descricao: o.descricao,
    localizacao: o.localizacao,
    temFotografia: o.temFotografia,
    estado: o.estado,
    comunicacoes: o.cidadaos.length,
    criadaEm: o.criadaEm,
    atualizadaEm: o.atualizadaEm,
    versao: o.versao
  };
}

// Nova versao e atualizadaEm: em cada criação, reforço ou mudança de estado.
function novaVersao(o) {
  o.versao = dados.proximaVersao();
  o.atualizadaEm = agora();
}

// ---------- Middlewares ----------

// X-Cidadao: UUID. Sem ele, ou inválido → 401.
function identificarCidadao(req, res, next) {
  const cidadao = req.get('X-Cidadao');
  if (!eUuid(cidadao)) return enviarErro(res, 401, 'É necessário o cabeçalho X-Cidadao com um UUID.');
  req.cidadao = cidadao.toLowerCase();
  next();
}

// SIMULAR_503=n: os próximos n POST recebem 503 com Retry-After: 2, sem efeitos.
function simular503(req, res, next) {
  if (restantes503 <= 0) return next();
  restantes503 -= 1;
  res.set('Retry-After', '2');
  enviarErro(res, 503, 'Serviço temporariamente indisponível. Tente de novo dentro de 2 s.');
}

// Idempotency-Key nos dois POST. `executar(req)` devolve { codigo, ocorrencia, corpo } ou { erro }.
function comIdempotencia(executar) {
  return (req, res) => {
    const chave = req.get('Idempotency-Key');
    if (chave !== undefined && !eUuid(chave)) {
      return enviarErro(res, 400, 'O cabeçalho Idempotency-Key tem de ser um UUID.',
        [{ campo: 'Idempotency-Key', problema: 'tem de ser um UUID' }]);
    }
    const pedido = { caminho: req.originalUrl, corpo: req.body ?? {} };

    if (chave) {
      const guardada = procurarChave(req.cidadao, chave);
      if (guardada && !mesmoCorpo(guardada.pedido, pedido)) {
        return enviarErro(res, 409, 'A Idempotency-Key já foi usada com um corpo diferente.');
      }
      if (guardada) {
        // Mesma chave e mesmo corpo: a resposta guardada, sem voltar a executar.
        return res.status(guardada.codigo)
          .set({ Location: guardada.location, 'Cache-Control': 'no-store', 'Idempotent-Replayed': 'true' })
          .json(guardada.resposta);
      }
    }

    const resultado = executar(req);
    if (resultado.erro) {
      return enviarErro(res, resultado.erro.codigo, resultado.erro.mensagem, resultado.erro.detalhes);
    }

    const location = `/v1/ocorrencias/${resultado.ocorrencia.id}`;
    dados.guardar();
    // A chave só se guarda depois de o pedido ter sucesso.
    if (chave) guardarChave(req.cidadao, chave, { pedido, codigo: resultado.codigo, location, resposta: resultado.corpo });

    // SIMULAR_PERDA_RESPOSTA=1: o pedido já foi executado e guardado; fecha a ligação sem responder.
    // Cada chave só chega aqui uma vez (as repetições saem acima).
    if (chave && SIMULAR_PERDA_RESPOSTA) {
      console.log(`[ensaio] resposta perdida em ${req.method} ${req.originalUrl}`);
      return req.socket.destroy();
    }

    res.status(resultado.codigo).set({ Location: location, 'Cache-Control': 'no-store' }).json(resultado.corpo);
  };
}

// ---------- Rotas /v1 ----------

const api = express.Router();

// GET /v1/categorias
api.get('/categorias', (req, res) => {
  res.set('Cache-Control', 'public, max-age=86400').json(CATEGORIAS);
});

// GET /v1/ocorrencias/semelhantes?categoria=&lat=&lng= → até 5, por distância
api.get('/ocorrencias/semelhantes', (req, res) => {
  const detalhes = [];
  validarCategoria(req.query.categoria, detalhes);
  const lat = numeroDeConsulta(req.query.lat);
  const lng = numeroDeConsulta(req.query.lng);
  validarCoordenadas(lat, lng, detalhes, '');
  if (detalhes.length) return enviarErro(res, 400, 'Parâmetros inválidos.', detalhes);

  const candidatas = procurarSemelhantes(req.query.categoria, { lat, lng }, [], dados.ocorrencias.values())
    .slice(0, 5)
    .map((c) => ({ ocorrencia: publica(c.ocorrencia), distancia: c.distancia }));
  res.set('Cache-Control', 'no-store').json({ candidatas });
});

// GET /v1/ocorrencias/alteracoes?desde= → as do cidadão com versao > desde
api.get('/ocorrencias/alteracoes', identificarCidadao, (req, res) => {
  const desde = req.query.desde;
  if (typeof desde !== 'string' || !/^\d+$/.test(desde)) {
    return enviarErro(res, 400, 'O parâmetro desde tem de ser um inteiro maior ou igual a 0.',
      [{ campo: 'desde', problema: 'tem de ser um inteiro maior ou igual a 0' }]);
  }
  const n = Number(desde);
  const alteracoes = [...dados.ocorrencias.values()]
    .filter((o) => o.versao > n && o.cidadaos.includes(req.cidadao))
    .sort((a, b) => a.versao - b.versao)
    .map(publica);
  const cursor = alteracoes.length ? alteracoes[alteracoes.length - 1].versao : n;
  res.set('Cache-Control', 'private, no-store').json({ alteracoes, cursor });
});

// GET /v1/ocorrencias?bbox=oeste,sul,este,norte → não resolvidas dentro da caixa
api.get('/ocorrencias', (req, res) => {
  const partes = typeof req.query.bbox === 'string' ? req.query.bbox.split(',').map(numeroDeConsulta) : [];
  const [oeste, sul, este, norte] = partes;
  if (partes.length !== 4 || !partes.every(Number.isFinite) || oeste >= este || sul >= norte) {
    return enviarErro(res, 400, 'Parâmetro bbox inválido.',
      [{ campo: 'bbox', problema: 'tem de ser oeste,sul,este,norte, com oeste < este e sul < norte' }]);
  }
  const lista = [...dados.ocorrencias.values()]
    .filter((o) => o.estado !== 'resolvida'
      && o.localizacao.lng >= oeste && o.localizacao.lng <= este
      && o.localizacao.lat >= sul && o.localizacao.lat <= norte)
    .map(publica);
  res.set('Cache-Control', 'no-cache').json(lista);
});

// POST /v1/ocorrencias → 201 criada | 200 reforcada | 200 ja-comunicada
// Não há nenhum await entre a procura e a escrita.
api.post('/ocorrencias', simular503, identificarCidadao, comIdempotencia((req) => {
  const { detalhes, fotografia } = validarNovaOcorrencia(req.body);
  if (detalhes.length) return { erro: { codigo: 400, mensagem: 'O pedido tem campos inválidos.', detalhes } };

  const { categoria, localizacao, recusadas = [] } = req.body;
  const [maisProxima] = procurarSemelhantes(categoria, localizacao, recusadas, dados.ocorrencias.values());

  if (maisProxima) {
    const o = maisProxima.ocorrencia;
    if (o.cidadaos.includes(req.cidadao)) {
      return { codigo: 200, ocorrencia: o, corpo: { resultado: 'ja-comunicada', ocorrencia: publica(o) } };
    }
    o.cidadaos.push(req.cidadao);
    novaVersao(o);
    return { codigo: 200, ocorrencia: o, corpo: { resultado: 'reforcada', ocorrencia: publica(o) } };
  }

  const o = {
    id: crypto.randomUUID(),
    categoria,
    descricao: req.body.descricao.trim(),
    localizacao: { lat: localizacao.lat, lng: localizacao.lng, precisao: localizacao.precisao },
    temFotografia: fotografia !== null,
    estado: 'aberta',
    cidadaos: [req.cidadao],
    criadaEm: agora()
  };
  novaVersao(o);
  if (fotografia) dados.guardarFotografia(o.id, fotografia);
  dados.ocorrencias.set(o.id, o);
  return { codigo: 201, ocorrencia: o, corpo: { resultado: 'criada', ocorrencia: publica(o) } };
}));

// POST /v1/ocorrencias/{id}/reforcos → 201 reforcada | 200 ja-comunicada | 404 | 410
api.post('/ocorrencias/:id/reforcos', simular503, identificarCidadao, comIdempotencia((req) => {
  const o = dados.ocorrencias.get(req.params.id);
  if (!o) return { erro: { codigo: 404, mensagem: 'A ocorrência não existe.' } };
  const detalhes = validarNovoReforco(req.body);
  if (detalhes.length) return { erro: { codigo: 400, mensagem: 'O pedido tem campos inválidos.', detalhes } };
  if (o.estado === 'resolvida') {
    return { erro: { codigo: 410, mensagem: 'A ocorrência já foi resolvida. Comunique o problema como nova ocorrência.' } };
  }
  if (o.cidadaos.includes(req.cidadao)) {
    return { codigo: 200, ocorrencia: o, corpo: { resultado: 'ja-comunicada', ocorrencia: publica(o) } };
  }
  o.cidadaos.push(req.cidadao);
  novaVersao(o);
  return { codigo: 201, ocorrencia: o, corpo: { resultado: 'reforcada', ocorrencia: publica(o) } };
}));

// GET /v1/ocorrencias/{id}/fotografia → image/jpeg | 404
api.get('/ocorrencias/:id/fotografia', (req, res) => {
  const o = dados.ocorrencias.get(req.params.id);
  if (!o || !o.temFotografia || !fs.existsSync(dados.caminhoFotografia(o.id))) {
    return enviarErro(res, 404, 'A ocorrência não existe ou não tem fotografia.');
  }
  res.set('Cache-Control', 'public, max-age=86400').type('image/jpeg').sendFile(dados.caminhoFotografia(o.id));
});

// PATCH /v1/admin/ocorrencias/{id} → muda o estado (X-Admin-Token igual a ADMIN_TOKEN)
api.patch('/admin/ocorrencias/:id', (req, res) => {
  if (!ADMIN_TOKEN || req.get('X-Admin-Token') !== ADMIN_TOKEN) {
    return enviarErro(res, 403, 'É necessário um X-Admin-Token válido.');
  }
  const o = dados.ocorrencias.get(req.params.id);
  if (!o) return enviarErro(res, 404, 'A ocorrência não existe.');
  const detalhes = validarAlteracaoEstado(req.body);
  if (detalhes.length) return enviarErro(res, 400, 'O pedido tem campos inválidos.', detalhes);

  o.estado = req.body.estado;
  novaVersao(o);
  dados.guardar();
  res.set('Cache-Control', 'no-store').json(publica(o));
});

// Qualquer outro caminho dentro de /v1 → 404
api.use((req, res) => enviarErro(res, 404, `Recurso inexistente: ${req.method} ${req.originalUrl}.`));

app.use('/v1', api);

// ---------- PWA ----------
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, ficheiro) {
    if (ficheiro.endsWith('.webmanifest')) res.type('application/manifest+json');
    if (path.basename(ficheiro) === 'sw.js') res.set('Cache-Control', 'no-cache');
  }
}));

app.use((req, res) => enviarErro(res, 404, `Recurso inexistente: ${req.method} ${req.originalUrl}.`));

// Erros: JSON inválido ou corpo grande demais → 400; o resto → 500.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === 'entity.parse.failed') return enviarErro(res, 400, 'O corpo do pedido não é JSON válido.');
  if (err.type === 'entity.too.large') {
    return enviarErro(res, 400, 'O corpo do pedido é demasiado grande.',
      [{ campo: 'fotografia', problema: 'tem de ter, no máximo, 300 KB' }]);
  }
  console.error(err);
  enviarErro(res, 500, 'Erro interno do servidor.');
});

// ---------- Arranque ----------
dados.carregar();
app.listen(PORTO, () => {
  console.log(`Reporta em http://localhost:${PORTO}  (API em /v1)`);
  console.log(`Dados: ${dados.FICHEIRO} (${dados.ocorrencias.size} ocorrências)`);
  if (!ADMIN_TOKEN) console.log('Aviso: ADMIN_TOKEN vazio no .env — PATCH /v1/admin/… responde sempre 403.');
  if (SIMULAR_PERDA_RESPOSTA) console.log('[ensaio] SIMULAR_PERDA_RESPOSTA=1');
  if (restantes503 > 0) console.log(`[ensaio] SIMULAR_503=${restantes503}`);
});
