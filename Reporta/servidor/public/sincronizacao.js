// Reporta · sincronização, executada pelo service worker (importScripts('/sincronizacao.js')).
// Script clássico; usa self.bd (bd.js).
//
//   1. push: envia as pendentes do cidadão, uma de cada vez, por ordem de idLocal, com a Idempotency-Key;
//   2. pull (só com a fila vazia): GET /v1/ocorrencias/alteracoes?desde=<cursor> e aplicarAlteracoes.
//
// Resultado: { tipo: 'sincronizado', criadas, reforcadas, recusadas, recebidas, porEnviar }
//         ou { tipo: 'nao-identificado', porEnviar } (401: pára sem erro).
// Falha de rede ou 5xx: lança um erro com tipo 'sem-rede' ou 'erro-servidor' (nada é apagado).

function erroSincronizacao(tipo, mensagem) {
  return Object.assign(new Error(mensagem), { tipo });
}

// Blob → data URL JPEG, sem FileReader (funciona no service worker).
async function paraDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binario = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binario += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(binario)}`;
}

async function mensagemDoErro(resposta) {
  try {
    const corpo = await resposta.json();
    const detalhes = Array.isArray(corpo.detalhes) ? corpo.detalhes.map((d) => `${d.campo} ${d.problema}`).join('; ') : '';
    return detalhes ? `${corpo.mensagem} (${detalhes})` : corpo.mensagem;
  } catch {
    return `O servidor respondeu ${resposta.status}.`;
  }
}

async function enviarPendente(pendente) {
  const cabecalhos = {
    'Content-Type': 'application/json',
    'X-Cidadao': pendente.cidadao,
    'Idempotency-Key': pendente.chave
  };
  if (pendente.tipo === 'reforco') {
    const corpo = pendente.pedido.comentario ? { comentario: pendente.pedido.comentario } : {};
    return fetch(`/v1/ocorrencias/${encodeURIComponent(pendente.pedido.ocorrenciaId)}/reforcos`,
      { method: 'POST', headers: cabecalhos, body: JSON.stringify(corpo) });
  }
  const corpo = { ...pendente.pedido };
  if (pendente.fotografia) corpo.fotografia = await paraDataUrl(pendente.fotografia);
  return fetch('/v1/ocorrencias', { method: 'POST', headers: cabecalhos, body: JSON.stringify(corpo) });
}

async function executarSincronizacao() {
  const bd = self.bd;
  const cidadao = await bd.lerCidadao();
  if (!cidadao) return { tipo: 'sincronizado', criadas: 0, reforcadas: 0, recusadas: 0, recebidas: 0, porEnviar: 0 };

  let criadas = 0;
  let reforcadas = 0;
  let recusadas = 0;

  // ---------- push ----------
  for (const pendente of await bd.lerPendentesDe(cidadao)) {
    await bd.registarTentativa(pendente.idLocal);

    let resposta;
    try {
      resposta = await enviarPendente(pendente);
    } catch {
      throw erroSincronizacao('sem-rede', 'Sem ligação ao servidor.');   // a pendente fica, com a mesma chave
    }

    if (resposta.status === 201 || resposta.status === 200) {
      const { resultado, ocorrencia } = await resposta.json();
      await bd.confirmarPendente(pendente.idLocal, resultado, ocorrencia);
      if (resultado === 'criada') criadas++;
      if (resultado === 'reforcada') reforcadas++;
    } else if ([400, 404, 409, 410].includes(resposta.status)) {
      // O pedido está errado ou já não é possível: marca e passa à seguinte.
      await bd.marcarErro(pendente.idLocal, await mensagemDoErro(resposta), resposta.status);
      recusadas++;
    } else if (resposta.status === 401) {
      return { tipo: 'nao-identificado', porEnviar: await bd.contarPendentes(cidadao) };   // pára sem erro
    } else if (resposta.status >= 500) {
      throw erroSincronizacao('erro-servidor', `O servidor respondeu ${resposta.status}.`);
    } else {
      await bd.marcarErro(pendente.idLocal, await mensagemDoErro(resposta), resposta.status);
      recusadas++;
    }
  }

  // ---------- pull ----------
  const desde = await bd.lerCursor(cidadao);
  let resposta;
  try {
    resposta = await fetch(`/v1/ocorrencias/alteracoes?desde=${desde}`, { headers: { 'X-Cidadao': cidadao } });
  } catch {
    throw erroSincronizacao('sem-rede', 'Sem ligação ao servidor.');
  }
  if (resposta.status === 401) return { tipo: 'nao-identificado', porEnviar: await bd.contarPendentes(cidadao) };
  if (!resposta.ok) throw erroSincronizacao('erro-servidor', `O servidor respondeu ${resposta.status}.`);
  const { alteracoes, cursor } = await resposta.json();
  const recebidas = await bd.aplicarAlteracoes(cidadao, alteracoes, cursor);

  return { tipo: 'sincronizado', criadas, reforcadas, recusadas, recebidas, porEnviar: await bd.contarPendentes(cidadao) };
}
