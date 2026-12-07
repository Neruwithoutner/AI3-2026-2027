// Idempotency-Key nos dois POST.
// Por cidadão, guarda cada chave com o corpo recebido e a resposta dada, durante 24 horas.

const VALIDADE_MS = 24 * 60 * 60 * 1000;
const porCidadao = new Map();   // cidadão → Map(chave → { corpo, codigo, location, resposta, expiraEm })

function procurarChave(cidadao, chave) {
  const registo = porCidadao.get(cidadao)?.get(chave);
  if (!registo) return null;
  if (registo.expiraEm <= Date.now()) {
    porCidadao.get(cidadao).delete(chave);
    return null;
  }
  return registo;
}

function guardarChave(cidadao, chave, registo) {
  if (!porCidadao.has(cidadao)) porCidadao.set(cidadao, new Map());
  porCidadao.get(cidadao).set(chave, { ...registo, expiraEm: Date.now() + VALIDADE_MS });
}

// Compara dois corpos JSON sem depender da ordem dos campos.
function mesmoCorpo(a, b) {
  const ordenar = (v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.keys(v).sort().reduce((o, k) => ({ ...o, [k]: ordenar(v[k]) }), {})
    : Array.isArray(v) ? v.map(ordenar) : v);
  return JSON.stringify(ordenar(a)) === JSON.stringify(ordenar(b));
}

module.exports = { procurarChave, guardarChave, mesmoCorpo };
