// Validação dos pedidos. Cada função devolve a lista `detalhes` do esquema Erro
// ([{ campo, problema }]); lista vazia = válido.

const { RAIOS } = require('./categorias.js');

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIXO_JPEG = 'data:image/jpeg;base64,';
const MAX_FOTOGRAFIA = 300 * 1024;   // 300 KB
const ESTADOS = ['aberta', 'em-resolucao', 'resolvida'];

const eUuid = (valor) => typeof valor === 'string' && PADRAO_UUID.test(valor);
const eNumero = (valor) => typeof valor === 'number' && Number.isFinite(valor);
const eObjeto = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor);

function validarCategoria(valor, detalhes) {
  if (!RAIOS.has(valor)) detalhes.push({ campo: 'categoria', problema: `tem de ser uma de: ${[...RAIOS.keys()].join(', ')}` });
}

function validarCoordenadas(lat, lng, detalhes, prefixo) {
  if (!eNumero(lat) || lat < -90 || lat > 90) detalhes.push({ campo: `${prefixo}lat`, problema: 'tem de ser um número entre -90 e 90' });
  if (!eNumero(lng) || lng < -180 || lng > 180) detalhes.push({ campo: `${prefixo}lng`, problema: 'tem de ser um número entre -180 e 180' });
}

// POST /v1/ocorrencias. Devolve { detalhes, fotografia } (fotografia em bytes, ou null).
function validarNovaOcorrencia(corpo) {
  const detalhes = [];
  if (!eObjeto(corpo)) return { detalhes: [{ campo: '(corpo)', problema: 'tem de ser um objeto JSON' }], fotografia: null };

  validarCategoria(corpo.categoria, detalhes);

  if (typeof corpo.descricao !== 'string' || corpo.descricao.trim().length < 10 || corpo.descricao.trim().length > 500) {
    detalhes.push({ campo: 'descricao', problema: 'tem de ter entre 10 e 500 caracteres' });
  }

  const l = corpo.localizacao;
  if (!eObjeto(l)) {
    detalhes.push({ campo: 'localizacao', problema: 'é obrigatória: { lat, lng, precisao }' });
  } else {
    validarCoordenadas(l.lat, l.lng, detalhes, 'localizacao.');
    if (!eNumero(l.precisao) || l.precisao < 0) detalhes.push({ campo: 'localizacao.precisao', problema: 'tem de ser um número de metros maior ou igual a 0' });
  }

  let fotografia = null;
  if (corpo.fotografia !== undefined) {
    if (typeof corpo.fotografia !== 'string' || !corpo.fotografia.startsWith(PREFIXO_JPEG)) {
      detalhes.push({ campo: 'fotografia', problema: 'tem de ser um data URL JPEG (data:image/jpeg;base64,…)' });
    } else {
      fotografia = Buffer.from(corpo.fotografia.slice(PREFIXO_JPEG.length), 'base64');
      if (fotografia.length > MAX_FOTOGRAFIA) {
        detalhes.push({ campo: 'fotografia', problema: 'tem de ter, no máximo, 300 KB' });
        fotografia = null;
      }
    }
  }

  if (corpo.recusadas !== undefined && (!Array.isArray(corpo.recusadas) || !corpo.recusadas.every(eUuid))) {
    detalhes.push({ campo: 'recusadas', problema: 'tem de ser uma lista de identificadores de ocorrências' });
  }
  return { detalhes, fotografia };
}

// POST /v1/ocorrencias/{id}/reforcos
function validarNovoReforco(corpo) {
  if (corpo === undefined) return [];
  if (!eObjeto(corpo)) return [{ campo: '(corpo)', problema: 'tem de ser um objeto JSON' }];
  if (corpo.comentario !== undefined && (typeof corpo.comentario !== 'string' || corpo.comentario.length > 500)) {
    return [{ campo: 'comentario', problema: 'tem de ser texto com até 500 caracteres' }];
  }
  return [];
}

// PATCH /v1/admin/ocorrencias/{id}
function validarAlteracaoEstado(corpo) {
  if (!eObjeto(corpo) || !ESTADOS.includes(corpo.estado)) {
    return [{ campo: 'estado', problema: `tem de ser um de: ${ESTADOS.join(', ')}` }];
  }
  return [];
}

// Parâmetros de consulta chegam como texto: converte-os só se forem números.
function numeroDeConsulta(texto) {
  return typeof texto === 'string' && /^-?\d+(\.\d+)?$/.test(texto) ? Number(texto) : NaN;
}

module.exports = {
  eUuid, numeroDeConsulta, validarCategoria, validarCoordenadas,
  validarNovaOcorrencia, validarNovoReforco, validarAlteracaoEstado
};
