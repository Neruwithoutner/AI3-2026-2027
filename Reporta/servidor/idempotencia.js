// Idempotency-Key nos dois POST, guardadas na coleção ChaveIdempotencia.

const { ChaveIdempotencia } = require('./modelos.js');

function procurarChave(cidadao, chave) {
  return ChaveIdempotencia.findOne({ cidadao, chave }).lean();
}

// Guarda a chave depois de o pedido ter sucesso. Se já existir (erro 11000: outro pedido com a
// mesma chave ganhou a corrida), devolve a que ficou guardada, para o pedido ser tratado como repetição.
async function guardarChave(cidadao, chave, registo) {
  try {
    await ChaveIdempotencia.create({ cidadao, chave, ...registo });
    return null;
  } catch (erro) {
    if (erro.code === 11000) return procurarChave(cidadao, chave);
    throw erro;
  }
}

// Compara dois corpos JSON sem depender da ordem dos campos.
function mesmoCorpo(a, b) {
  const ordenar = (v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.keys(v).sort().reduce((o, k) => ({ ...o, [k]: ordenar(v[k]) }), {})
    : Array.isArray(v) ? v.map(ordenar) : v);
  return JSON.stringify(ordenar(a)) === JSON.stringify(ordenar(b));
}

module.exports = { procurarChave, guardarChave, mesmoCorpo };
