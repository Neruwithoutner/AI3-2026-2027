// Deteção de duplicados.
//
// procurarSemelhantes(categoria, localizacao, excluir, ocorrencias) é uma função pura: só lê os
// argumentos e não altera nada. Recebe também a lista de ocorrências onde procurar.
//
// Uma ocorrência é semelhante quando: tem a mesma categoria, não está resolvida, não consta de
// `excluir` e está a uma distância menor ou igual ao raio da categoria.
// Resultado: [{ ocorrencia, distancia }] por distância crescente.

const { distanciaEmMetros } = require('./geo.js');
const { RAIOS } = require('./categorias.js');

function procurarSemelhantes(categoria, localizacao, excluir, ocorrencias) {
  const raio = RAIOS.get(categoria);
  const candidatas = [];

  for (const ocorrencia of ocorrencias) {
    if (ocorrencia.categoria !== categoria) continue;
    if (ocorrencia.estado === 'resolvida') continue;
    if (excluir.includes(ocorrencia.id)) continue;
    const distancia = distanciaEmMetros(ocorrencia.localizacao, localizacao);
    if (distancia <= raio) candidatas.push({ ocorrencia, distancia });
  }

  return candidatas.sort((a, b) => a.distancia - b.distancia);
}

module.exports = { procurarSemelhantes };
