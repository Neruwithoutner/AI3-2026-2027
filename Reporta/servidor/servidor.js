// Reporta · servidor Express (API /v1 e PWA). Sprint 3: dados em MongoDB (Mongoose).
//
// Arranque:  npm install  →  cp .env.exemplo .env  →  node --env-file=.env servidor.js
// Contrato:  ../reporta.openapi.yaml (sem alterações neste sprint)
//
// Módulos:
//   modelos.js      Ocorrencia, Fotografia, ChaveIdempotencia, Contador; proximaVersao()
//   categorias.js   as cinco categorias e os raios
//   semelhantes.js  procurarSemelhantes(): função pura (usa geo.js)
//   fila.js         emSerie(): uma tarefa de cada vez por chave
//   idempotencia.js Idempotency-Key na coleção ChaveIdempotencia
//   validacao.js    validação dos pedidos → `detalhes` do esquema Erro

const path = require('node:path');
const mongoose = require('mongoose');
const express = require('express');

const { CATEGORIAS } = require('./categorias.js');
const { procurarSemelhantes } = require('./semelhantes.js');
const { emSerie } = require('./fila.js');
const {
  eUuid, numeroDeConsulta, validarCategoria, validarCoordenadas,
  validarNovaOcorrencia, validarNovoReforco, validarAlteracaoEstado
} = require('./validacao.js');
const { procurarChave, guardarChave, mesmoCorpo } = require('./idempotencia.js');
const { Ocorrencia, Fotografia, ChaveIdempotencia, Contador, paraApi, proximaVersao } = require('./modelos.js');

const PORTO = Number(process.env.PORTO) || 3000;
const MONGODB_URI = process.env.MONGODB_URI || '';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const SIMULAR_PERDA_RESPOSTA = process.env.SIMULAR_PERDA_RESPOSTA === '1';
let restantes503 = Number.parseInt(process.env.SIMULAR_503, 10) || 0;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));   // a fotografia (até 300 KB) chega em base64, ~400 KB

// ---------- Utilitários ----------

// Todas as respostas de erro usam o esquema Erro: { codigo, mensagem, detalhes? }.
function enviarErro(res, codigo, mensagem, detalhes) {
  const corpo = { codigo, mensagem };
  if (detalhes && detalhes.length) corpo.detalhes = detalhes;
  res.status(codigo).set('Cache-Control', 'no-store').json(corpo);
}

// Dá à ocorrência uma nova versao, DEPOIS de a alteração estar feita. $max garante que a versao
// de uma ocorrência nunca desce, mesmo que duas alterações terminem por ordem diferente.
async function carimbar(id) {
  const versao = await proximaVersao();
  await Ocorrencia.updateOne({ _id: id }, { $max: { versao }, $set: { atualizadaEm: new Date() } });
  return Ocorrencia.findById(id).lean();
}

// Reforço numa única operação atómica: só altera se o cidadão ainda não consta e não está resolvida.
// O resultado decide entre reforcada, ja-comunicada, resolvida (410) e inexistente (404).
async function reforcar(id, cidadao) {
  const r = await Ocorrencia.updateOne(
    { _id: id, estado: { $ne: 'resolvida' }, cidadaos: { $ne: cidadao } },
    { $inc: { comunicacoes: 1 }, $addToSet: { cidadaos: cidadao } }
  );
  if (r.modifiedCount === 1) return { resultado: 'reforcada', ocorrencia: await carimbar(id) };
  const o = await Ocorrencia.findById(id).lean();
  if (!o) return { resultado: 'inexistente' };
  if (o.estado === 'resolvida') return { resultado: 'resolvida', ocorrencia: o };
  return { resultado: 'ja-comunicada', ocorrencia: o };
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

function responderGuardada(res, guardada) {
  res.status(guardada.codigo)
    .set({ Location: guardada.location, 'Cache-Control': 'no-store', 'Idempotent-Replayed': 'true' })
    .json(guardada.resposta);
}

// Idempotency-Key nos dois POST. `executar(req)` devolve { codigo, ocorrencia, corpo } ou { erro }.
function comIdempotencia(executar) {
  return async (req, res) => {
    const chave = req.get('Idempotency-Key');
    if (chave !== undefined && !eUuid(chave)) {
      return enviarErro(res, 400, 'O cabeçalho Idempotency-Key tem de ser um UUID.',
        [{ campo: 'Idempotency-Key', problema: 'tem de ser um UUID' }]);
    }
    const pedido = { caminho: req.originalUrl, corpo: req.body ?? {} };

    if (chave) {
      const guardada = await procurarChave(req.cidadao, chave);
      if (guardada && !mesmoCorpo(guardada.pedido, pedido)) {
        return enviarErro(res, 409, 'A Idempotency-Key já foi usada com um corpo diferente.');
      }
      if (guardada) return responderGuardada(res, guardada);
    }

    const resultado = await executar(req);
    if (resultado.erro) {
      return enviarErro(res, resultado.erro.codigo, resultado.erro.mensagem, resultado.erro.detalhes);
    }
    const location = `/v1/ocorrencias/${resultado.ocorrencia._id}`;

    // A chave só se guarda depois de a operação ter sucesso. Se já existir (11000), outro pedido
    // com a mesma chave terminou primeiro: este é tratado como uma repetição.
    if (chave) {
      const existente = await guardarChave(req.cidadao, chave, { pedido, codigo: resultado.codigo, location, resposta: resultado.corpo });
      if (existente) {
        if (!mesmoCorpo(existente.pedido, pedido)) return enviarErro(res, 409, 'A Idempotency-Key já foi usada com um corpo diferente.');
        return responderGuardada(res, existente);
      }
      // SIMULAR_PERDA_RESPOSTA=1: o pedido foi executado e guardado; fecha a ligação sem responder.
      if (SIMULAR_PERDA_RESPOSTA) {
        console.log(`[ensaio] resposta perdida em ${req.method} ${req.originalUrl}`);
        return req.socket.destroy();
      }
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

// Candidatas lidas da base (mesma categoria, não resolvidas), no formato que procurarSemelhantes usa.
async function candidatasDe(categoria) {
  const lista = await Ocorrencia.find({ categoria, estado: { $ne: 'resolvida' } }).lean();
  return lista.map((o) => ({ ...o, id: o._id }));
}

// GET /v1/ocorrencias/semelhantes?categoria=&lat=&lng= → até 5, por distância
api.get('/ocorrencias/semelhantes', async (req, res) => {
  const detalhes = [];
  validarCategoria(req.query.categoria, detalhes);
  const lat = numeroDeConsulta(req.query.lat);
  const lng = numeroDeConsulta(req.query.lng);
  validarCoordenadas(lat, lng, detalhes, '');
  if (detalhes.length) return enviarErro(res, 400, 'Parâmetros inválidos.', detalhes);

  const candidatas = procurarSemelhantes(req.query.categoria, { lat, lng }, [], await candidatasDe(req.query.categoria))
    .slice(0, 5)
    .map((c) => ({ ocorrencia: paraApi(c.ocorrencia), distancia: c.distancia }));
  res.set('Cache-Control', 'no-store').json({ candidatas });
});

// GET /v1/ocorrencias/alteracoes?desde= → as do cidadão com versao > desde
api.get('/ocorrencias/alteracoes', identificarCidadao, async (req, res) => {
  const desde = req.query.desde;
  if (typeof desde !== 'string' || !/^\d+$/.test(desde)) {
    return enviarErro(res, 400, 'O parâmetro desde tem de ser um inteiro maior ou igual a 0.',
      [{ campo: 'desde', problema: 'tem de ser um inteiro maior ou igual a 0' }]);
  }
  const n = Number(desde);
  const lista = await Ocorrencia.find({ cidadaos: req.cidadao, versao: { $gt: n } }).sort({ versao: 1 }).lean();
  const alteracoes = lista.map(paraApi);
  const cursor = alteracoes.length ? alteracoes[alteracoes.length - 1].versao : n;
  res.set('Cache-Control', 'private, no-store').json({ alteracoes, cursor });
});

// GET /v1/ocorrencias?bbox=oeste,sul,este,norte → não resolvidas dentro da caixa
api.get('/ocorrencias', async (req, res) => {
  const partes = typeof req.query.bbox === 'string' ? req.query.bbox.split(',').map(numeroDeConsulta) : [];
  const [oeste, sul, este, norte] = partes;
  if (partes.length !== 4 || !partes.every(Number.isFinite) || oeste >= este || sul >= norte) {
    return enviarErro(res, 400, 'Parâmetro bbox inválido.',
      [{ campo: 'bbox', problema: 'tem de ser oeste,sul,este,norte, com oeste < este e sul < norte' }]);
  }
  const lista = await Ocorrencia.find({
    estado: { $ne: 'resolvida' },
    'localizacao.lng': { $gte: oeste, $lte: este },
    'localizacao.lat': { $gte: sul, $lte: norte }
  }).lean();
  res.set('Cache-Control', 'no-cache').json(lista.map(paraApi));
});

// POST /v1/ocorrencias → 201 criada | 200 reforcada | 200 ja-comunicada
// Com MongoDB há await entre a procura e a escrita: a secção procurar → decidir → escrever corre
// em série por categoria (fila.js), para dois pedidos do mesmo problema não criarem duas ocorrências.
api.post('/ocorrencias', simular503, identificarCidadao, comIdempotencia(async (req) => {
  const { detalhes, fotografia } = validarNovaOcorrencia(req.body);
  if (detalhes.length) return { erro: { codigo: 400, mensagem: 'O pedido tem campos inválidos.', detalhes } };

  const { categoria, localizacao, recusadas = [] } = req.body;

  return emSerie(categoria, async () => {
    const [maisProxima] = procurarSemelhantes(categoria, localizacao, recusadas, await candidatasDe(categoria));

    if (maisProxima) {
      const r = await reforcar(maisProxima.ocorrencia._id, req.cidadao);
      if (r.resultado === 'reforcada' || r.resultado === 'ja-comunicada') {
        return { codigo: 200, ocorrencia: r.ocorrencia, corpo: { resultado: r.resultado, ocorrencia: paraApi(r.ocorrencia) } };
      }
      // Resolvida ou apagada entretanto (por exemplo, por um PATCH): cria uma nova.
    }

    const o = await Ocorrencia.create({
      categoria,
      descricao: req.body.descricao.trim(),
      localizacao: { lat: localizacao.lat, lng: localizacao.lng, precisao: localizacao.precisao },
      temFotografia: fotografia !== null,
      cidadaos: [req.cidadao],
      comunicacoes: 1,
      versao: await proximaVersao()
    });
    if (fotografia) await Fotografia.create({ _id: o._id, dados: fotografia });
    const criada = o.toObject();
    return { codigo: 201, ocorrencia: criada, corpo: { resultado: 'criada', ocorrencia: paraApi(criada) } };
  });
}));

// POST /v1/ocorrencias/{id}/reforcos → 201 reforcada | 200 ja-comunicada | 404 | 410
api.post('/ocorrencias/:id/reforcos', simular503, identificarCidadao, comIdempotencia(async (req) => {
  const detalhes = validarNovoReforco(req.body);
  if (detalhes.length) return { erro: { codigo: 400, mensagem: 'O pedido tem campos inválidos.', detalhes } };

  const r = await reforcar(req.params.id, req.cidadao);
  if (r.resultado === 'inexistente') return { erro: { codigo: 404, mensagem: 'A ocorrência não existe.' } };
  if (r.resultado === 'resolvida') {
    return { erro: { codigo: 410, mensagem: 'A ocorrência já foi resolvida. Comunique o problema como nova ocorrência.' } };
  }
  const codigo = r.resultado === 'reforcada' ? 201 : 200;
  return { codigo, ocorrencia: r.ocorrencia, corpo: { resultado: r.resultado, ocorrencia: paraApi(r.ocorrencia) } };
}));

// GET /v1/ocorrencias/{id}/fotografia → image/jpeg | 404
api.get('/ocorrencias/:id/fotografia', async (req, res) => {
  const f = await Fotografia.findById(req.params.id).lean();
  if (!f) return enviarErro(res, 404, 'A ocorrência não existe ou não tem fotografia.');
  res.set('Cache-Control', 'public, max-age=86400').type('image/jpeg').send(Buffer.from(f.dados.buffer ?? f.dados));
});

// PATCH /v1/admin/ocorrencias/{id} → muda o estado (X-Admin-Token igual a ADMIN_TOKEN)
api.patch('/admin/ocorrencias/:id', async (req, res) => {
  if (!ADMIN_TOKEN || req.get('X-Admin-Token') !== ADMIN_TOKEN) {
    return enviarErro(res, 403, 'É necessário um X-Admin-Token válido.');
  }
  if (!(await Ocorrencia.exists({ _id: req.params.id }))) return enviarErro(res, 404, 'A ocorrência não existe.');
  const detalhes = validarAlteracaoEstado(req.body);
  if (detalhes.length) return enviarErro(res, 400, 'O pedido tem campos inválidos.', detalhes);

  await Ocorrencia.updateOne({ _id: req.params.id }, { $set: { estado: req.body.estado } });
  const o = await carimbar(req.params.id);
  res.set('Cache-Control', 'no-store').json(paraApi(o));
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

// Erros: endereço com % mal formado (por exemplo, %ID% por preencher) → 404; JSON inválido ou corpo
// grande demais → 400; o resto → 500.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof URIError) {
    return enviarErro(res, 404, `Recurso inexistente: o endereço ${req.originalUrl} não é válido.`);
  }
  if (err.type === 'entity.parse.failed') return enviarErro(res, 400, 'O corpo do pedido não é JSON válido.');
  if (err.type === 'entity.too.large') {
    return enviarErro(res, 400, 'O corpo do pedido é demasiado grande.',
      [{ campo: 'fotografia', problema: 'tem de ter, no máximo, 300 KB' }]);
  }
  console.error(err);
  enviarErro(res, 500, 'Erro interno do servidor.');
});

// ---------- Arranque ----------
async function arrancar() {
  if (!MONGODB_URI) {
    console.error('Erro: falta MONGODB_URI no .env (por exemplo, mongodb://127.0.0.1:27017/reporta).');
    process.exit(1);
  }
  try {
    await mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
    // Cria os índices definidos nos modelos (incluindo o único e o TTL das chaves).
    await Promise.all([Ocorrencia.init(), Fotografia.init(), ChaveIdempotencia.init(), Contador.init()]);
  } catch (erro) {
    console.error(`Erro: não foi possível ligar ao MongoDB em ${MONGODB_URI}.`);
    console.error(`  ${erro.message}`);
    console.error('  Confirme que o MongoDB está a correr e que MONGODB_URI está certo no .env.');
    process.exit(1);
  }
  app.listen(PORTO, async (erro) => {
    if (erro) {
      console.error(`Erro: não foi possível usar o porto ${PORTO} (${erro.code}). Já há outro servidor a correr?`);
      process.exit(1);
    }
    console.log(`Reporta em http://localhost:${PORTO}  (API em /v1)`);
    console.log(`MongoDB: ${mongoose.connection.name} (${await Ocorrencia.countDocuments()} ocorrências)`);
    if (!ADMIN_TOKEN) console.log('Aviso: ADMIN_TOKEN vazio no .env — PATCH /v1/admin/… responde sempre 403.');
    if (SIMULAR_PERDA_RESPOSTA) console.log('[ensaio] SIMULAR_PERDA_RESPOSTA=1');
    if (restantes503 > 0) console.log(`[ensaio] SIMULAR_503=${restantes503}`);
  });
}

arrancar();
