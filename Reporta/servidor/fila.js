// Fila de promessas por chave (por exemplo, por categoria).
//
// emSerie(chave, tarefa) só começa `tarefa` quando a anterior com a mesma chave terminar,
// com sucesso ou com erro. Tarefas com chaves diferentes correm em paralelo.

const filas = new Map();   // chave → promessa da última tarefa (nunca rejeitada)

function emSerie(chave, tarefa) {
  const anterior = filas.get(chave) ?? Promise.resolve();
  const atual = anterior.then(tarefa);
  const fim = atual.catch(() => {});
  filas.set(chave, fim);
  fim.then(() => { if (filas.get(chave) === fim) filas.delete(chave); });
  return atual;
}

module.exports = { emSerie };
