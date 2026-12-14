// Reporta · IndexedDB (base reporta-bd).
// Partilhado pela página (<script src="/bd.js">) e pelo service worker (importScripts('/bd.js')):
// script clássico, sem window, document nem localStorage. As funções ficam em self.bd.
//
//   ocorrencias  chave id                       índice porEstado      Ocorrencia recebidas do servidor
//   pendentes    chave idLocal (autoIncrement)  índice porCidadao     fila de saída
//   minhas       chave idLocal                  índice porOcorrencia  resultado de cada pendente enviada
//   meta         chave chave                    —                     cidadao, categorias, cursor:<cidadao>
//
// Cada função devolve uma Promise resolvida no evento complete da transação (não no success do pedido).

(() => {
  const NOME_BD = 'reporta-bd';
  const VERSAO_BD = 1;
  let ligacao = null;

  function abrirBD() {
    if (ligacao) return ligacao;
    ligacao = new Promise((resolver, rejeitar) => {
      const pedido = indexedDB.open(NOME_BD, VERSAO_BD);
      pedido.onupgradeneeded = () => {
        const bd = pedido.result;
        bd.createObjectStore('ocorrencias', { keyPath: 'id' }).createIndex('porEstado', 'estado');
        bd.createObjectStore('pendentes', { keyPath: 'idLocal', autoIncrement: true }).createIndex('porCidadao', 'cidadao');
        bd.createObjectStore('minhas', { keyPath: 'idLocal' }).createIndex('porOcorrencia', 'ocorrenciaId');
        bd.createObjectStore('meta', { keyPath: 'chave' });
      };
      pedido.onsuccess = () => {
        const bd = pedido.result;
        bd.onversionchange = () => { bd.close(); ligacao = null; };
        resolver(bd);
      };
      pedido.onerror = () => { ligacao = null; rejeitar(pedido.error); };
    });
    return ligacao;
  }

  // Corre `trabalho(tx, definir)` numa transação; resolve com o valor definido, no complete.
  async function transacao(lojas, modo, trabalho) {
    const bd = await abrirBD();
    return new Promise((resolver, rejeitar) => {
      const tx = bd.transaction(lojas, modo);
      let resultado;
      tx.oncomplete = () => resolver(resultado);
      tx.onerror = () => rejeitar(tx.error);
      tx.onabort = () => rejeitar(tx.error ?? new DOMException('Transação cancelada.', 'AbortError'));
      trabalho(tx, (valor) => { resultado = valor; });
    });
  }

  const ler = (loja, chave) => transacao([loja], 'readonly', (tx, definir) => {
    const p = tx.objectStore(loja).get(chave);
    p.onsuccess = () => definir(p.result);
  });
  const lerTodos = (loja) => transacao([loja], 'readonly', (tx, definir) => {
    const p = tx.objectStore(loja).getAll();
    p.onsuccess = () => definir(p.result);
  });
  const agora = () => new Date().toISOString();

  // ---------- meta ----------

  // Identificador do cidadão: gerado com crypto.randomUUID() na primeira utilização.
  function obterCidadao() {
    return transacao(['meta'], 'readwrite', (tx, definir) => {
      const meta = tx.objectStore('meta');
      const p = meta.get('cidadao');
      p.onsuccess = () => {
        if (p.result) return definir(p.result.valor);
        const novo = crypto.randomUUID();
        meta.put({ chave: 'cidadao', valor: novo });
        definir(novo);
      };
    });
  }

  const lerCidadao = () => ler('meta', 'cidadao').then((r) => r?.valor ?? null);
  const guardarCategorias = (categorias) => transacao(['meta'], 'readwrite', (tx) => {
    tx.objectStore('meta').put({ chave: 'categorias', valor: categorias });
  });
  const lerCategorias = () => ler('meta', 'categorias').then((r) => r?.valor ?? null);
  const lerCursor = (cidadao) => ler('meta', `cursor:${cidadao}`).then((r) => r?.valor ?? 0);

  // ---------- pendentes (fila de saída) ----------

  // dados = { tipo: 'ocorrencia' | 'reforco', pedido, fotografia (Blob ou null), resumo }
  // A Idempotency-Key nasce aqui e acompanha a pendente em todas as tentativas.
  function acrescentarPendente(dados, cidadao) {
    return transacao(['pendentes'], 'readwrite', (tx, definir) => {
      const p = tx.objectStore('pendentes').add({
        tipo: dados.tipo,
        pedido: dados.pedido,             // corpo do POST (ou { ocorrenciaId, comentario } no reforço)
        fotografia: dados.fotografia ?? null,
        resumo: dados.resumo,             // categoria e descrição, para a vista
        cidadao,
        chave: crypto.randomUUID(),
        criadaEm: agora(),
        tentativas: 0,
        ultimaTentativa: null,
        erro: null,
        codigoErro: null
      });
      p.onsuccess = () => definir(p.result);
    });
  }

  const lerPendentes = () => lerTodos('pendentes');

  // Pendentes do cidadão ainda por enviar (sem erro), por ordem de idLocal.
  function lerPendentesDe(cidadao) {
    return transacao(['pendentes'], 'readonly', (tx, definir) => {
      const p = tx.objectStore('pendentes').index('porCidadao').getAll(IDBKeyRange.only(cidadao));
      p.onsuccess = () => definir(p.result.filter((x) => x.erro === null).sort((a, b) => a.idLocal - b.idLocal));
    });
  }

  function alterarPendente(idLocal, alterar) {
    return transacao(['pendentes'], 'readwrite', (tx) => {
      const loja = tx.objectStore('pendentes');
      const p = loja.get(idLocal);
      p.onsuccess = () => { if (p.result) loja.put(alterar(p.result)); };
    });
  }

  const registarTentativa = (idLocal) =>
    alterarPendente(idLocal, (p) => ({ ...p, tentativas: p.tentativas + 1, ultimaTentativa: agora() }));

  const marcarErro = (idLocal, mensagem, codigo = null) =>
    alterarPendente(idLocal, (p) => ({ ...p, erro: mensagem, codigoErro: codigo }));

  const descartarPendente = (idLocal) => transacao(['pendentes'], 'readwrite', (tx) => {
    tx.objectStore('pendentes').delete(idLocal);
  });

  // Uma só transação: apaga a pendente, grava o resultado em minhas e faz put da ocorrência.
  function confirmarPendente(idLocal, resultado, ocorrencia) {
    return transacao(['pendentes', 'minhas', 'ocorrencias'], 'readwrite', (tx) => {
      const pendentes = tx.objectStore('pendentes');
      const p = pendentes.get(idLocal);
      p.onsuccess = () => {
        const pendente = p.result;
        pendentes.delete(idLocal);
        tx.objectStore('minhas').put({
          idLocal,
          ocorrenciaId: ocorrencia.id,
          resultado,
          tipo: pendente?.tipo,
          resumo: pendente?.resumo,
          criadaEm: pendente?.criadaEm,
          enviadaEm: agora()
        });
        tx.objectStore('ocorrencias').put(ocorrencia);
      };
    });
  }

  // ---------- pull ----------

  // Uma só transação: grava as ocorrências recebidas e avança o cursor.
  function aplicarAlteracoes(cidadao, alteracoes, cursor) {
    return transacao(['ocorrencias', 'meta'], 'readwrite', (tx, definir) => {
      const ocorrencias = tx.objectStore('ocorrencias');
      for (const o of alteracoes) ocorrencias.put(o);
      tx.objectStore('meta').put({ chave: `cursor:${cidadao}`, valor: cursor });
      definir(alteracoes.length);
    });
  }

  const lerMinhas = () => lerTodos('minhas');
  const lerOcorrencias = () => lerTodos('ocorrencias');
  const contarPendentes = (cidadao) => lerPendentesDe(cidadao).then((l) => l.length);

  self.bd = Object.freeze({
    abrirBD, obterCidadao, lerCidadao, guardarCategorias, lerCategorias, lerCursor,
    acrescentarPendente, lerPendentes, lerPendentesDe, registarTentativa, marcarErro, descartarPendente,
    confirmarPendente, aplicarAlteracoes, lerMinhas, lerOcorrencias, contarPendentes
  });
})();
