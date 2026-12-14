// Modelos Mongoose: Ocorrencia, Fotografia, ChaveIdempotencia e Contador.

const mongoose = require('mongoose');
const { randomUUID } = require('node:crypto');

const { Schema } = mongoose;
const iso = (data) => data.toISOString().replace(/\.\d{3}Z$/, 'Z');

// ---------- Ocorrencia ----------
// `cidadaos` guarda quem a comunicou ou reforçou; nunca sai na API (ver paraApi).
const ocorrenciaSchema = new Schema({
  _id: { type: String, default: () => randomUUID() },
  categoria: { type: String, required: true },
  descricao: { type: String, required: true },
  localizacao: {
    lat: { type: Number, required: true },
    lng: { type: Number, required: true },
    precisao: { type: Number, required: true }
  },
  temFotografia: { type: Boolean, default: false },
  estado: { type: String, enum: ['aberta', 'em-resolucao', 'resolvida'], default: 'aberta' },
  comunicacoes: { type: Number, default: 1 },
  cidadaos: { type: [String], default: [] },
  versao: { type: Number, required: true },
  criadaEm: { type: Date, default: Date.now },
  atualizadaEm: { type: Date, default: Date.now }
}, { versionKey: false });

// Procura de semelhantes: mesma categoria e não resolvida.
ocorrenciaSchema.index({ categoria: 1, estado: 1 });
// Alterações de um cidadão por ordem de versao.
ocorrenciaSchema.index({ cidadaos: 1, versao: 1 });

// Conversão para o esquema Ocorrencia do contrato.
function paraApi(o) {
  return {
    id: o._id,
    categoria: o.categoria,
    descricao: o.descricao,
    localizacao: { lat: o.localizacao.lat, lng: o.localizacao.lng, precisao: o.localizacao.precisao },
    temFotografia: o.temFotografia,
    estado: o.estado,
    comunicacoes: o.comunicacoes,
    criadaEm: iso(o.criadaEm),
    atualizadaEm: iso(o.atualizadaEm),
    versao: o.versao
  };
}
ocorrenciaSchema.set('toJSON', { transform: (doc, ret) => paraApi(ret) });

// ---------- Fotografia ----------
// Separada da ocorrência: _id = id da ocorrência, JPEG em Buffer.
const fotografiaSchema = new Schema({
  _id: { type: String },
  dados: { type: Buffer, required: true },
  tipo: { type: String, default: 'image/jpeg' }
}, { versionKey: false });

// ---------- ChaveIdempotencia ----------
// Uma por cidadão e chave (índice único); apagada pelo MongoDB 24 h depois (índice TTL em criadaEm).
const chaveSchema = new Schema({
  cidadao: { type: String, required: true },
  chave: { type: String, required: true },
  pedido: { type: Schema.Types.Mixed, required: true },     // { caminho, corpo } recebido
  codigo: { type: Number, required: true },
  location: { type: String, required: true },
  resposta: { type: Schema.Types.Mixed, required: true },   // corpo da resposta dada
  criadaEm: { type: Date, default: Date.now, expires: 24 * 60 * 60 }
}, { versionKey: false, minimize: false });
chaveSchema.index({ cidadao: 1, chave: 1 }, { unique: true });

// ---------- Contador ----------
// { _id: 'versao', valor }: incrementado só com findOneAndUpdate atómico.
const contadorSchema = new Schema({
  _id: { type: String },
  valor: { type: Number, default: 0 }
}, { versionKey: false });

const Ocorrencia = mongoose.model('Ocorrencia', ocorrenciaSchema, 'ocorrencias');
const Fotografia = mongoose.model('Fotografia', fotografiaSchema, 'fotografias');
const ChaveIdempotencia = mongoose.model('ChaveIdempotencia', chaveSchema, 'chavesIdempotencia');
const Contador = mongoose.model('Contador', contadorSchema, 'contadores');

// Próxima versao: uma só operação atómica ($inc com upsert), nunca ler → somar → gravar.
async function proximaVersao() {
  const c = await Contador.findOneAndUpdate(
    { _id: 'versao' },
    { $inc: { valor: 1 } },
    { upsert: true, returnDocument: 'after' }
  );
  return c.valor;
}

module.exports = { Ocorrencia, Fotografia, ChaveIdempotencia, Contador, paraApi, proximaVersao };
