// Testes dos critérios de aceitação do sprint 2.  Executar com:  npm test
// Só usam o que vem com o Node (node:test, fetch): nenhuma dependência nova.
// Cada servidor de teste arranca noutro porto, com uma base MongoDB própria (apagada no fim).
// Precisa de um MongoDB a correr: MONGODB_URI_TESTES, ou mongodb://127.0.0.1:27017 por omissão.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');

const MONGO = (process.env.MONGODB_URI_TESTES || 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
const bases = [];
const novaBase = () => { const b = `${MONGO}/reporta-teste-${randomUUID().slice(0, 8)}`; bases.push(b); return b; };

const SERVIDOR = path.join(__dirname, '..', 'servidor.js');
const ADMIN = 'token-de-teste';

// Cidadãos e pontos de teste (Rua Formosa, Viseu). 0,00007° de latitude ≈ 7,8 m.
const ANA = 'a0a0a0a0-0000-4000-8000-000000000001';
const BRUNO = 'b0b0b0b0-0000-4000-8000-000000000002';
const CARLA = 'c0c0c0c0-0000-4000-8000-000000000003';
const PONTO = { lat: 40.65780, lng: -7.91310, precisao: 6 };
const A_8M = { lat: 40.65787, lng: -7.91310, precisao: 9 };
const A_25M = { lat: 40.65802, lng: -7.91310, precisao: 5 };
const JPEG_PEQUENO = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]).toString('base64');

async function arrancar(env = {}, base = novaBase()) {
  const porto = 3100 + Math.floor(Math.random() * 800);
  const filho = spawn(process.execPath, [SERVIDOR], {
    env: { ...process.env, PORTO: String(porto), MONGODB_URI: base, ADMIN_TOKEN: ADMIN, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolver, rejeitar) => {
    filho.stdout.on('data', (d) => { if (String(d).includes('Reporta em')) resolver(); });
    filho.on('exit', (c) => rejeitar(new Error(`servidor saiu com ${c}`)));
  });
  return { filho, uri: base, base: `http://localhost:${porto}/v1`, parar: () => new Promise((r) => { filho.once('exit', r); filho.kill(); }) };
}

function pedido(base, metodo, caminho, { cidadao, corpo, chave, cabecalhos = {} } = {}) {
  const h = { ...cabecalhos };
  if (cidadao) h['X-Cidadao'] = cidadao;
  if (chave) h['Idempotency-Key'] = chave;
  if (corpo !== undefined) h['Content-Type'] = 'application/json';
  return fetch(base + caminho, { method: metodo, headers: h, body: corpo === undefined ? undefined : JSON.stringify(corpo) })
    .then(async (r) => ({ status: r.status, h: r.headers, corpo: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.arrayBuffer() }));
}

const buraco = (localizacao, extra = {}) => ({ categoria: 'buraco', descricao: 'Buraco fundo na Rua Formosa, junto à passadeira', localizacao, ...extra });

let s;
before(async () => { s = await arrancar(); });
after(async () => {
  await s.parar();
  for (const b of bases) { const c = await mongoose.createConnection(b).asPromise(); await c.dropDatabase(); await c.close(); }
});

test('nenhuma rota responde 501; erros seguem o esquema Erro', async () => {
  const rotas = [
    ['GET', '/categorias'], ['GET', '/ocorrencias/semelhantes?categoria=buraco&lat=40&lng=-7'],
    ['GET', '/ocorrencias?bbox=-8,40,-7,41'], ['POST', '/ocorrencias'], ['POST', `/ocorrencias/${randomUUID()}/reforcos`],
    ['GET', `/ocorrencias/${randomUUID()}/fotografia`], ['GET', '/ocorrencias/alteracoes?desde=0'],
    ['PATCH', `/admin/ocorrencias/${randomUUID()}`]
  ];
  for (const [m, c] of rotas) {
    const r = await pedido(s.base, m, c, { cidadao: ANA, corpo: m === 'GET' ? undefined : {} });
    assert.notEqual(r.status, 501, `${m} ${c}`);
    if (r.status >= 400) {
      assert.equal(r.corpo.codigo, r.status);
      assert.equal(typeof r.corpo.mensagem, 'string');
    }
  }
});

test('categorias: cinco, com raio', async () => {
  const r = await pedido(s.base, 'GET', '/categorias');
  assert.equal(r.status, 200);
  assert.equal(r.h.get('cache-control'), 'public, max-age=86400');
  assert.deepEqual(r.corpo.map((c) => [c.codigo, c.raio]),
    [['buraco', 15], ['semaforo', 40], ['iluminacao', 20], ['sinalizacao', 20], ['outro', 10]]);
});

test('sem X-Cidadao válido → 401', async () => {
  assert.equal((await pedido(s.base, 'POST', '/ocorrencias', { corpo: buraco(PONTO) })).status, 401);
  assert.equal((await pedido(s.base, 'POST', '/ocorrencias', { cidadao: 'ana', corpo: buraco(PONTO) })).status, 401);
  assert.equal((await pedido(s.base, 'GET', '/ocorrencias/alteracoes?desde=0')).status, 401);
});

let primeira;
test('criar, reforçar e já comunicada', async () => {
  const a = await pedido(s.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo: buraco(PONTO) });
  assert.equal(a.status, 201);
  assert.equal(a.corpo.resultado, 'criada');
  assert.equal(a.corpo.ocorrencia.comunicacoes, 1);
  primeira = a.corpo.ocorrencia;

  const b = await pedido(s.base, 'POST', '/ocorrencias', { cidadao: BRUNO, corpo: buraco(A_8M) });
  assert.equal(b.status, 200);
  assert.equal(b.corpo.resultado, 'reforcada');
  assert.equal(b.corpo.ocorrencia.comunicacoes, 2);
  assert.equal(b.h.get('location'), a.h.get('location'));

  const b2 = await pedido(s.base, 'POST', '/ocorrencias', { cidadao: BRUNO, corpo: buraco(A_8M) });
  assert.equal(b2.status, 200);
  assert.equal(b2.corpo.resultado, 'ja-comunicada');
  assert.equal(b2.corpo.ocorrencia.comunicacoes, 2);
});

test('outra categoria, fora do raio, ou recusada → 201', async () => {
  const sem = await pedido(s.base, 'POST', '/ocorrencias', { cidadao: CARLA, corpo: { ...buraco(A_8M), categoria: 'semaforo' } });
  assert.equal(sem.status, 201);
  const longe = await pedido(s.base, 'POST', '/ocorrencias', { cidadao: CARLA, corpo: buraco(A_25M) });
  assert.equal(longe.status, 201);
  const recusada = await pedido(s.base, 'POST', '/ocorrencias', { cidadao: randomUUID(), corpo: buraco(PONTO, { recusadas: [primeira.id] }) });
  assert.equal(recusada.status, 201);
});

test('validação: descrição curta ou fotografia grande → 400', async () => {
  const curta = await pedido(s.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo: { ...buraco(PONTO), descricao: 'Buraco' } });
  assert.equal(curta.status, 400);
  assert.equal(curta.corpo.detalhes[0].campo, 'descricao');

  const grande = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(310 * 1024)]).toString('base64');
  const g = await pedido(s.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo: buraco(PONTO, { fotografia: grande }) });
  assert.equal(g.status, 400);
  assert.equal(g.corpo.detalhes[0].campo, 'fotografia');

  const enorme = 'data:image/jpeg;base64,' + Buffer.alloc(900 * 1024).toString('base64');
  assert.equal((await pedido(s.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo: buraco(PONTO, { fotografia: enorme }) })).status, 400);

});

test('fotografia guardada à parte e servida como image/jpeg', async () => {
  const c = await pedido(s.base, 'POST', '/ocorrencias', {
    cidadao: ANA, corpo: { categoria: 'outro', descricao: 'Banco de jardim partido', localizacao: { lat: 40.64, lng: -7.9, precisao: 4 }, fotografia: JPEG_PEQUENO }
  });
  assert.equal(c.corpo.ocorrencia.temFotografia, true);
  const f = await pedido(s.base, 'GET', `/ocorrencias/${c.corpo.ocorrencia.id}/fotografia`);
  assert.equal(f.status, 200);
  assert.equal(f.h.get('content-type'), 'image/jpeg');
  assert.equal(Buffer.from(f.corpo).toString('base64'), JPEG_PEQUENO.split(',')[1]);
  assert.equal((await pedido(s.base, 'GET', `/ocorrencias/${primeira.id}/fotografia`)).status, 404);
});

test('idempotência: repetição, 409, chave inválida', async () => {
  const chave = randomUUID();
  const corpo = { categoria: 'sinalizacao', descricao: 'Sinal de stop rodado 90 graus', localizacao: { lat: 40.661, lng: -7.909, precisao: 7 } };
  const r1 = await pedido(s.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo, chave });
  const r2 = await pedido(s.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo, chave });
  assert.equal(r1.status, 201);
  assert.equal(r2.status, 201);
  assert.equal(r2.h.get('idempotent-replayed'), 'true');
  assert.deepEqual(r2.corpo, r1.corpo);
  const r3 = await pedido(s.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo: { ...corpo, descricao: 'Sinal de stop caído no chão' }, chave });
  assert.equal(r3.status, 409);
  assert.equal((await pedido(s.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo, chave: 'abc' })).status, 400);
  // A mesma chave noutro cidadão é independente.
  assert.equal((await pedido(s.base, 'POST', '/ocorrencias', { cidadao: CARLA, corpo, chave })).corpo.resultado, 'reforcada');
});

test('reforço direto: 201, ja-comunicada, 404; repetição não muda o contador', async () => {
  const chave = randomUUID();
  const r1 = await pedido(s.base, 'POST', `/ocorrencias/${primeira.id}/reforcos`, { cidadao: CARLA, corpo: { comentario: 'Está maior' }, chave });
  assert.equal(r1.status, 201);
  assert.equal(r1.corpo.ocorrencia.comunicacoes, 3);
  const r2 = await pedido(s.base, 'POST', `/ocorrencias/${primeira.id}/reforcos`, { cidadao: CARLA, corpo: { comentario: 'Está maior' }, chave });
  assert.equal(r2.h.get('idempotent-replayed'), 'true');
  assert.equal(r2.corpo.ocorrencia.comunicacoes, 3);
  const r3 = await pedido(s.base, 'POST', `/ocorrencias/${primeira.id}/reforcos`, { cidadao: CARLA, corpo: {} });
  assert.equal(r3.corpo.resultado, 'ja-comunicada');
  assert.equal((await pedido(s.base, 'POST', `/ocorrencias/${randomUUID()}/reforcos`, { cidadao: CARLA, corpo: {} })).status, 404);
});

test('leituras: semelhantes e bbox', async () => {
  const sem = await pedido(s.base, 'GET', `/ocorrencias/semelhantes?categoria=buraco&lat=${A_8M.lat}&lng=${A_8M.lng}`);
  assert.equal(sem.status, 200);
  assert.equal(sem.h.get('cache-control'), 'no-store');
  assert.ok(sem.corpo.candidatas.length <= 5);
  const d = sem.corpo.candidatas.map((c) => c.distancia);
  assert.deepEqual(d, [...d].sort((x, y) => x - y));
  assert.equal((await pedido(s.base, 'GET', '/ocorrencias/semelhantes?categoria=buraco&lat=abc&lng=1')).status, 400);

  const caixa = await pedido(s.base, 'GET', '/ocorrencias?bbox=-7.92,40.65,-7.90,40.66');
  assert.equal(caixa.status, 200);
  assert.equal(caixa.h.get('cache-control'), 'no-cache');
  assert.ok(caixa.corpo.some((o) => o.id === primeira.id));
  assert.equal((await pedido(s.base, 'GET', '/ocorrencias?bbox=1,2,3')).status, 400);
});

test('administração, alterações por cidadão e 410', async () => {
  const antes = await pedido(s.base, 'GET', '/ocorrencias/alteracoes?desde=0', { cidadao: ANA });
  const cursorAna = antes.corpo.cursor;
  const cursorCarla = (await pedido(s.base, 'GET', '/ocorrencias/alteracoes?desde=0', { cidadao: CARLA })).corpo.cursor;
  const intruso = randomUUID();

  assert.equal((await pedido(s.base, 'PATCH', `/admin/ocorrencias/${primeira.id}`, { corpo: { estado: 'resolvida' } })).status, 403);
  assert.equal((await pedido(s.base, 'PATCH', `/admin/ocorrencias/${primeira.id}`, { corpo: { estado: 'resolvida' }, cabecalhos: { 'X-Admin-Token': 'errado' } })).status, 403);
  const p = await pedido(s.base, 'PATCH', `/admin/ocorrencias/${primeira.id}`, { corpo: { estado: 'resolvida' }, cabecalhos: { 'X-Admin-Token': ADMIN } });
  assert.equal(p.status, 200);
  assert.equal(p.corpo.estado, 'resolvida');

  const ana = await pedido(s.base, 'GET', `/ocorrencias/alteracoes?desde=${cursorAna}`, { cidadao: ANA });
  assert.deepEqual(ana.corpo.alteracoes.map((o) => [o.id, o.estado]), [[primeira.id, 'resolvida']]);
  const outro = await pedido(s.base, 'GET', `/ocorrencias/alteracoes?desde=${cursorAna}`, { cidadao: intruso });
  assert.deepEqual(outro.corpo.alteracoes, []);
  assert.ok((await pedido(s.base, 'GET', `/ocorrencias/alteracoes?desde=${cursorCarla}`, { cidadao: CARLA })).corpo.alteracoes.some((o) => o.id === primeira.id));

  assert.equal((await pedido(s.base, 'POST', `/ocorrencias/${primeira.id}/reforcos`, { cidadao: intruso, corpo: {} })).status, 410);
  // Resolvida: uma nova comunicação no mesmo sítio já não a reforça (vai para outra, ou cria uma nova).
  const depois = await pedido(s.base, 'POST', '/ocorrencias', { cidadao: intruso, corpo: buraco(PONTO) });
  assert.notEqual(depois.corpo.ocorrencia.id, primeira.id);
  assert.equal((await pedido(s.base, 'GET', '/ocorrencias/alteracoes?desde=abc', { cidadao: ANA })).status, 400);
});

test('SIMULAR_503: 503 com Retry-After: 2, sem efeitos', async () => {
  const t = await arrancar({ SIMULAR_503: '2' });
  try {
    const r1 = await pedido(t.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo: buraco(PONTO) });
    assert.equal(r1.status, 503);
    assert.equal(r1.h.get('retry-after'), '2');
    assert.equal((await pedido(t.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo: buraco(PONTO) })).status, 503);
    const r3 = await pedido(t.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo: buraco(PONTO) });
    assert.equal(r3.status, 201);
    const lista = await pedido(t.base, 'GET', '/ocorrencias?bbox=-8,40,-7,41');
    assert.equal(lista.corpo.length, 1);   // os 503 não criaram nada
  } finally { await t.parar(); }
});

test('SIMULAR_PERDA_RESPOSTA: a 1.ª fica sem resposta; a repetição não duplica', async () => {
  const t = await arrancar({ SIMULAR_PERDA_RESPOSTA: '1' });
  try {
    const chave = randomUUID();
    await assert.rejects(pedido(t.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo: buraco(PONTO), chave }));
    const r2 = await pedido(t.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo: buraco(PONTO), chave });
    assert.equal(r2.status, 201);
    assert.equal(r2.h.get('idempotent-replayed'), 'true');
    const lista = await pedido(t.base, 'GET', '/ocorrencias?bbox=-8,40,-7,41');
    assert.equal(lista.corpo.length, 1);
  } finally { await t.parar(); }
});

test('os dados e as chaves sobrevivem a um reinício', async () => {
  const uri = novaBase();
  const chave = randomUUID();
  let t = await arrancar({}, uri);
  const r1 = await pedido(t.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo: buraco(PONTO), chave });
  await t.parar();
  t = await arrancar({}, uri);
  try {
    const lista = await pedido(t.base, 'GET', '/ocorrencias?bbox=-8,40,-7,41');
    assert.deepEqual(lista.corpo.map((o) => o.id), [r1.corpo.ocorrencia.id]);
    const repeticao = await pedido(t.base, 'POST', '/ocorrencias', { cidadao: ANA, corpo: buraco(PONTO), chave });
    assert.equal(repeticao.h.get('idempotent-replayed'), 'true');                   // a chave está no MongoDB
    const b = await pedido(t.base, 'POST', '/ocorrencias', { cidadao: BRUNO, corpo: buraco(A_8M) });
    assert.equal(b.corpo.resultado, 'reforcada');                                  // continua a saber quem comunicou
    assert.ok(b.corpo.ocorrencia.versao > r1.corpo.ocorrencia.versao);             // o contador continua
  } finally { await t.parar(); }
});

test('concorrência: dois POST simultâneos do mesmo buraco → uma ocorrência com 2 comunicações', async () => {
  const sitio = { lat: 40.6600, lng: -7.9100, precisao: 5 };
  const [a, b] = await Promise.all([
    pedido(s.base, 'POST', '/ocorrencias', { cidadao: randomUUID(), corpo: buraco(sitio) }),
    pedido(s.base, 'POST', '/ocorrencias', { cidadao: randomUUID(), corpo: buraco(sitio) })
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  assert.equal(a.corpo.ocorrencia.id, b.corpo.ocorrencia.id);
  assert.equal(Math.max(a.corpo.ocorrencia.comunicacoes, b.corpo.ocorrencia.comunicacoes), 2);
});

test('concorrência: reforços simultâneos do mesmo cidadão sobem o contador uma vez; versões nunca repetem', async () => {
  const c = await pedido(s.base, 'POST', '/ocorrencias', { cidadao: randomUUID(), corpo: { ...buraco({ lat: 40.67, lng: -7.92, precisao: 3 }), categoria: 'outro' } });
  const id = c.corpo.ocorrencia.id;
  const mesmo = randomUUID();
  const rs = await Promise.all(Array.from({ length: 5 }, () => pedido(s.base, 'POST', `/ocorrencias/${id}/reforcos`, { cidadao: mesmo, corpo: {} })));
  assert.equal(rs.filter((r) => r.corpo.resultado === 'reforcada').length, 1);
  assert.equal(rs.filter((r) => r.corpo.resultado === 'ja-comunicada').length, 4);

  const varios = await Promise.all(Array.from({ length: 20 }, () => pedido(s.base, 'POST', `/ocorrencias/${id}/reforcos`, { cidadao: randomUUID(), corpo: {} })));
  assert.ok(varios.every((r) => r.status === 201));
  const final = await pedido(s.base, 'GET', '/ocorrencias?bbox=-7.93,40.66,-7.91,40.68');
  assert.equal(final.corpo.find((o) => o.id === id).comunicacoes, 1 + 1 + 20);   // nenhum reforço perdido

  // 20 ocorrências diferentes alteradas ao mesmo tempo: cada alteração recebe uma versao diferente.
  const novas = await Promise.all(Array.from({ length: 20 }, (_, i) => pedido(s.base, 'POST', '/ocorrencias', {
    cidadao: randomUUID(), corpo: { ...buraco({ lat: 41 + i * 0.01, lng: -8, precisao: 3 }), categoria: 'outro' } })));
  const versoes = novas.map((r) => r.corpo.ocorrencia.versao);
  assert.equal(new Set(versoes).size, 20);
});

test('concorrência: dois pedidos com a mesma Idempotency-Key ao mesmo tempo → um efeito, o outro é repetição', async () => {
  const chave = randomUUID();
  const quem = randomUUID();
  const corpo = { ...buraco({ lat: 40.68, lng: -7.93, precisao: 3 }), categoria: 'sinalizacao' };
  const [a, b] = await Promise.all([
    pedido(s.base, 'POST', '/ocorrencias', { cidadao: quem, corpo, chave }),
    pedido(s.base, 'POST', '/ocorrencias', { cidadao: quem, corpo, chave })
  ]);
  assert.equal(a.corpo.ocorrencia.id, b.corpo.ocorrencia.id);
  assert.equal(a.corpo.ocorrencia.comunicacoes, 1);
  assert.equal(b.corpo.ocorrencia.comunicacoes, 1);
});
